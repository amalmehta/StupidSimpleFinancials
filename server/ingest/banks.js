// Exports from specific banks that the generic parser reads wrongly.
//
// Most bank CSVs are a date, a description and an amount, and csv.js handles
// them. Fidelity's are not: the merchant is in "Action" while "Description"
// says "No Description", one file can mix every account you hold there, and
// half the rows are fund purchases that are your own money changing form, not
// spending. Its positions file isn't transactions at all — it's what you own.
//
// Each format is recognised by its header row, so a file that merely looks
// similar falls through to the generic parser rather than being mangled.

import { parseDelimited, parseAmount, parseDate } from './csv.js';
import { categorize } from '../analysis/categorize.js';
import { assignStableIds, round2, today } from '../util.js';

const norm = (h) => String(h ?? '').trim().toLowerCase().replace(/^\uFEFF/, '');

/** The first row (within the first few) whose headers satisfy `test`. */
function findHeader(rows, test) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const headers = rows[i].map(norm);
    if (test(headers)) return { index: i, headers };
  }
  return null;
}

/** Column index by exact name, else by "name (" prefix — "amount ($)", "price ($)". */
function column(headers, ...names) {
  for (const name of names) {
    const exact = headers.indexOf(name);
    if (exact !== -1) return exact;
    const prefixed = headers.findIndex((h) => h.startsWith(`${name} (`));
    if (prefixed !== -1) return prefixed;
  }
  return -1;
}

const last4 = (s) => String(s || '').replace(/[^0-9A-Za-z]/g, '').slice(-4).toLowerCase();

/**
 * One id per Fidelity account number, whatever the file was called — so the
 * activity file and the positions file for the same account land on the same
 * account rather than two that look identical.
 */
const fidelityAccountId = (number) => `fidelity-${last4(number)}`;

/** What a Fidelity account is, from the name Fidelity gives it. */
export function fidelityAccountType(name = '') {
  const n = String(name).toUpperCase();
  if (/CASH MANAGEMENT/.test(n)) return 'checking';
  if (/\bIRA\b|ROTH|401\s?\(?K|403\s?\(?B|457|\bSEP\b|SIMPLE IRA|ROLLOVER|RETIREMENT|PENSION|KEOGH/.test(n)) return 'retirement';
  return 'investment';
}

// ------------------------------------------------------- Fidelity: activity

const isFidelityHistory = (h) => h.includes('run date') && h.includes('action') && column(h, 'amount') !== -1;

/**
 * Activity involving a security never leaves the portfolio: a purchase is
 * cash becoming shares, a sale is shares becoming cash, a dividend lands in
 * the same account and is usually reinvested. None of it is spending, and
 * counting a sale or a dividend as income would inflate what the app thinks
 * you have to spend. Moving money in (a contribution, a transfer of assets)
 * is the same: it was already yours.
 */
// Retirement money arriving is a contribution, not pay: an IRA's
// "Contributions" and a 401(k)'s "PARTIC CONTR CURRENT" were read as income.
export const CONTRIBUTION_ACTION = /\b(CONTRIBUTIONS?|(PARTIC(IPANT)?|EMPLOYER|CO|ROTH|PRE-?TAX|AFTER-?TAX) CONTR(IB)?|CONTR (CURRENT|PRIOR)( YEAR| YR)?)\b/;
const INVESTMENT_ACTION =
  /\b(YOU BOUGHT|YOU SOLD|BOUGHT|SOLD|REINVEST(MENT)?|DIVIDEND RECEIVED|DIVIDEND|INTEREST EARNED|LONG-TERM CAP GAIN|SHORT-TERM CAP GAIN|CAP(ITAL)? GAIN|RETURN OF CAPITAL|CONTRIBUTION|ROLLOVER|CONVERSION|TRANSFER OF ASSETS|TRANSFERRED (FROM|TO)|JOURNALED|EXCHANGED|EXCHANGE (IN|OUT)|REDEMPTION|ASSIGNED|EXPIRED|STOCK SPLIT|MERGER|SPIN ?OFF|FOREIGN TAX)\b/;

/** "DEBIT CARD PURCHASE STARBUCKS … (Cash)" → "STARBUCKS …". */
function cleanAction(action) {
  return String(action || '')
    .replace(/\s*\((Cash|Margin|Shares|Short)\)\s*$/i, '')
    .replace(/^(DEBIT CARD PURCHASE|BILL PAYMENT|DIRECT DEBIT)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Fidelity names a single account's activity download after the account:
// "History_for_Account_Z12345678.csv". Read there, the rows join the account
// its positions file makes, instead of a second one called "for-account-z".
function accountFromFilename(filename) {
  const m = String(filename || '').match(/History_for_Account_([A-Z0-9]{4,})/i);
  return m ? m[1] : null;
}

function parseFidelityHistory(rows, found, accountId, { accountName, filename } = {}) {
  const h = found.headers;
  const col = {
    date: column(h, 'run date'),
    action: column(h, 'action'),
    symbol: column(h, 'symbol'),
    description: column(h, 'description'),
    amount: column(h, 'amount'),
    account: column(h, 'account'),
    number: column(h, 'account number'),
  };
  const get = (row, i) => (i === -1 ? '' : String(row[i] ?? '').trim());

  const transactions = [];
  const accounts = new Map();
  let skipped = 0;
  let invested = 0;

  for (const row of rows.slice(found.index + 1)) {
    // The footer is prose in one cell — the disclaimer, "Date downloaded …" —
    // and not a row anyone would miss, so it isn't counted as skipped.
    if (row.length < 4) continue;
    const date = parseDate(get(row, col.date));
    const amount = parseAmount(get(row, col.amount));
    if (!date || amount == null || amount === 0) { skipped++; continue; }

    // An "All accounts" download mixes every account; split it back out.
    const fromFile = accountFromFilename(filename);
    const number = get(row, col.number);
    const name = get(row, col.account);
    const id = number ? fidelityAccountId(number) : fromFile ? fidelityAccountId(fromFile) : accountId;
    if (!accounts.has(id)) {
      accounts.set(id, number ? `Fidelity · ${name || 'Account'} ····${last4(number).toUpperCase()}`
        : fromFile ? `Fidelity ····${last4(fromFile).toUpperCase()}`
        : accountName || 'Fidelity');
    }

    const action = get(row, col.action).toUpperCase();
    const symbol = get(row, col.symbol);
    const descriptionCol = get(row, col.description);
    const description = cleanAction(action)
      || (descriptionCol && !/^no description$/i.test(descriptionCol) ? descriptionCol : '')
      || 'UNKNOWN';
    const investing = !!symbol || INVESTMENT_ACTION.test(action) || CONTRIBUTION_ACTION.test(action);
    if (investing) invested++;
    const { category, merchant } = categorize(description, amount, investing ? 'Savings' : undefined);
    transactions.push({
      accountId: id,
      date,
      description: description.slice(0, 200),
      amount: round2(amount),
      category,
      merchant,
      source: 'fidelity',
      // A trade, dividend or reinvestment: money moving inside the brokerage.
      ...(investing ? { trade: true } : {}),
    });
  }

  for (const id of accounts.keys()) {
    assignStableIds(transactions.filter((t) => t.accountId === id), id);
  }
  transactions.sort((a, b) => (a.date < b.date ? -1 : 1));
  return {
    transactions,
    errors: [],
    meta: {
      format: 'fidelity',
      headers: rows[found.index],
      skipped,
      signNote: invested
        ? `${invested} trade${invested === 1 ? '' : 's'}, dividend${invested === 1 ? '' : 's'} or contribution${invested === 1 ? '' : 's'} kept out of spending and income — money that stayed invested.`
        : null,
    },
    summary: {
      format: 'fidelity',
      formatName: 'Fidelity activity',
      parsed: transactions.length,
      skipped,
      accounts: [...accounts].map(([id, name]) => ({ id, name, type: fidelityAccountType(name) })),
      categoriesMapped: 0,
      categoriesKeptAsTags: [],
    },
  };
}

// ------------------------------------------------------ Fidelity: positions

const isFidelityPositions = (h) =>
  h.includes('symbol') && column(h, 'current value') !== -1 && (h.includes('account number') || h.includes('account name'));

/**
 * What you own, per account, as of the download — the same shape a synced
 * brokerage arrives in, so Investments and Net worth treat it the same way.
 * Not transactions: re-importing a newer file replaces the holdings.
 */
function parseFidelityPositions(rows, found, accountId, asOf) {
  const h = found.headers;
  const col = {
    number: column(h, 'account number'),
    name: column(h, 'account name'),
    symbol: column(h, 'symbol'),
    description: column(h, 'description'),
    quantity: column(h, 'quantity'),
    value: column(h, 'current value'),
    cost: column(h, 'cost basis total', 'cost basis'),
  };
  const get = (row, i) => (i === -1 ? '' : String(row[i] ?? '').trim());
  const money = (s) => (/^-*$/.test(s) ? null : parseAmount(s));

  // "Date downloaded 12/19/2026 1:23 pm" sits in the footer.
  let downloaded = null;
  for (const row of rows) {
    const m = String(row[0] || '').match(/Date downloaded\s+(\S+)/i);
    if (m) downloaded = parseDate(m[1]);
  }

  const accounts = new Map();
  let skipped = 0;
  for (const row of rows.slice(found.index + 1)) {
    const number = get(row, col.number);
    if (row.length < 4) continue; // the prose footer
    const value = money(get(row, col.value));
    if (!number || value == null) { skipped++; continue; }
    const id = fidelityAccountId(number);
    if (!accounts.has(id)) {
      accounts.set(id, {
        id,
        name: `Fidelity · ${get(row, col.name) || 'Account'} ····${last4(number).toUpperCase()}`,
        type: fidelityAccountType(get(row, col.name)),
        organization: 'Fidelity',
        currency: 'USD',
        balance: 0,
        balanceDate: downloaded || asOf,
        holdings: [],
        holdingsValue: 0,
      });
    }
    const account = accounts.get(id);
    account.balance = round2(account.balance + value);

    // "Pending Activity" is cash in flight: part of the balance, not a holding.
    const symbol = get(row, col.symbol).replace(/\*+$/, '');
    if (!symbol || /^pending activity$/i.test(symbol)) continue;
    const description = get(row, col.description);
    const cash = /HELD IN MONEY MARKET|^CORE\b/i.test(description) || /\*\*$/.test(get(row, col.symbol));
    // An empty sweep ("CORE** … $0.00") is not something you hold.
    if (cash && value === 0) continue;
    account.holdings.push({
      id: null,
      symbol,
      description: cash ? `${description || symbol} (cash)` : description || null,
      shares: cash ? null : parseAmount(get(row, col.quantity)),
      marketValue: round2(value),
      costBasis: cash ? null : money(get(row, col.cost)),
      currency: 'USD',
    });
    account.holdingsValue = round2(account.holdingsValue + value);
  }

  return {
    holdings: true,
    errors: accounts.size ? [] : ['No positions found in that file.'],
    accounts: [...accounts.values()],
    meta: { format: 'fidelity-positions', headers: rows[found.index], skipped, asOf: downloaded || asOf },
  };
}

// -------------------------------------------------------------------- entry

/**
 * @returns a parse result in the same shape as parseMigration (transactions,
 *   meta, summary.accounts), a holdings result ({holdings: true, accounts}),
 *   or null when the file is not a format this module knows.
 */
export function parseBankExport(text, { accountId = 'imported', asOf = today(), accountName, filename } = {}) {
  const rows = parseDelimited(text, ',');
  if (rows.length < 2) return null;

  const history = findHeader(rows, isFidelityHistory);
  if (history) return parseFidelityHistory(rows, history, accountId, { accountName, filename });

  const positions = findHeader(rows, isFidelityPositions);
  if (positions) return parseFidelityPositions(rows, positions, accountId, asOf);

  return null;
}
