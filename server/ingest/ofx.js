// OFX and QFX: what banks offer for Quicken. The format is SGML-ish with
// frequently-unclosed tags, so this reads it with tolerant patterns rather
// than pretending it's XML.
//
// It says more than a CSV does: which bank, which account, whether that is a
// card, and the balance. One file can hold several accounts.

import { assignStableIds, diffDays, hashId, round2, setRowId, today } from '../util.js';
import { joinBalances } from '../analysis/adds-up.js';
import { categorize } from '../analysis/categorize.js';
import { parseAmount } from './csv.js';
import { merchantsMatch } from './dedupe.js';

// What a bank calls itself in the file, where that isn't what people call it.
const BANKS = [
  [/chase|^b1$/i, 'Chase'],
  [/citi/i, 'Citi'],
  [/bank ?of ?america|^(han|bac|boa)$/i, 'Bank of America'],
  [/wells ?fargo|^wf$/i, 'Wells Fargo'],
  [/american ?express|amex/i, 'Amex'],
  [/discover/i, 'Discover'],
  [/capital ?one|^c1$/i, 'Capital One'],
  [/u\.?s\.? ?bank/i, 'US Bank'],
  [/fidelity|fmr/i, 'Fidelity'],
];

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', amp: '&' };
/** "AT&amp;T" is AT&T: left as it came, it was another shop than the CSV's. */
export const plain = (s) => s.replace(/&(?:#(\d{1,5})|([a-z]{2,4}));/gi, (all, n, name) => (n ? String.fromCharCode(Number(n)) : ENTITIES[name.toLowerCase()] ?? all));

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'));
  return m ? plain(m[1]).replace(/\s+/g, ' ').trim() : '';
}

function ofxDate(raw) {
  const m = String(raw).match(/^(\d{4})(\d{2})(\d{2})/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

/** The format has no thousands separator and may use a decimal comma ("-45,20"); banks write "-1,234.56" anyway. */
const amountOf = (raw) => parseAmount(/^[+-]?\d+,\d{1,2}$/.test(raw) ? raw.replace(',', '.') : raw);

const isOFX = (text) => /<OFX>|<STMTTRN>|OFXHEADER/i.test(text);

function bankName(text) {
  const org = tag(text, 'ORG');
  const known = BANKS.find(([re]) => re.test(org));
  if (known) return known[1];
  // A code ("B1", "ISC") names nobody.
  if (!/[a-z]{4}/i.test(org)) return null;
  return /[a-z]/.test(org) ? org.slice(0, 40) : org.slice(0, 40).toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * The accounts in a file, or null when it isn't this format.
 * `key` is how the next file for the same account is recognised: the last four
 * digits and a check on the rest too short to work the number back from.
 * @returns {Array<{key, last4, institution, accountType, currency, blocks: string[]}>|null}
 */
export function ofxAccounts(text) {
  if (!isOFX(text)) return null;
  const institution = bankName(text);
  const found = new Map();
  const statements = text.match(/<(STMTRS|CCSTMTRS|INVSTMTRS)>[\s\S]*?(?:<\/\1>|(?=<(?:STMTRS|CCSTMTRS|INVSTMTRS)>)|$)/gi) || [text];
  for (const block of statements) {
    const number = tag(block, 'ACCTID');
    const said = tag(block, 'ACCTTYPE').toUpperCase();
    const accountType = /^<CCSTMTRS>/i.test(block) ? 'credit' : /^<INVSTMTRS>/i.test(block) ? 'investment'
      : { CHECKING: 'checking', SAVINGS: 'savings', MONEYMRKT: 'savings', CD: 'savings', CREDITLINE: 'loan' }[said] || null;
    const last4 = number.match(/(\d{4})\D*$/)?.[1] || null;
    const key = number ? [accountType || 'account', last4 || '', hashId('ofx', tag(block, 'BANKID') || institution, number).slice(-2)].join('-') : '';
    // A statement for each month is still one account.
    if (!found.has(key)) {
      found.set(key, { key, last4, institution, accountType, currency: tag(block, 'CURDEF').toUpperCase() || null, blocks: [] });
    }
    found.get(key).blocks.push(block);
  }
  return [...found.values()];
}

/** What to call an account the file's name doesn't: "Chase ··1234", "Citi card ··4821". */
export function ofxLabel({ institution, accountType, last4 }) {
  const kind = { credit: 'card', savings: 'savings', loan: 'loan', investment: 'investments' }[accountType] || '';
  return `${[institution || (kind ? '' : 'Account'), kind].filter(Boolean).join(' ')}${last4 ? ` ··${last4}` : ''}`.replace(/^[a-z]/, (c) => c.toUpperCase());
}

function balanceIn(statement, card) {
  const ledger = statement.match(/<LEDGERBAL>[\s\S]*?(?:<\/LEDGERBAL>|<AVAILBAL>|$)/i)?.[0];
  const amount = ledger ? amountOf(tag(ledger, 'BALAMT')) : null;
  const asOf = ledger && (ofxDate(tag(ledger, 'DTASOF')) || ofxDate(tag(statement, 'DTEND')));
  if (amount == null || !asOf) return null;
  // Banks don't agree on the sign of what a card owes.
  return { amount: round2(card ? -Math.abs(amount) : amount), asOf: asOf > today() ? today() : asOf };
}

/**
 * The days one statement covers, as adds-up.js keeps them. It gives only the
 * balance at the end, so what it opened with is that less its own rows: right
 * or wrong shows once another file has to meet it. Null when the balance is
 * from later than the rows go, or a row couldn't be read.
 */
function stretchOf(statement, rows, skipped, balance) {
  const end = ofxDate(tag(statement, 'DTEND'));
  if (!balance || !end || skipped || diffDays(balance.asOf, end) > 1 || rows.some((r) => r.date > balance.asOf)) return null;
  const total = (list) => round2(list.reduce((s, r) => s + r.amount, 0));
  // Whether the balance counts its own day's rows, no bank says.
  const thatDay = total(rows.filter((r) => r.date === balance.asOf));
  return {
    from: rows.map((r) => r.date).sort()[0] || balance.asOf,
    to: balance.asOf,
    open: round2(balance.amount - total(rows)),
    close: balance.amount,
    by: 'ofx',
    loose: [thatDay, thatDay],
  };
}

/**
 * One account's rows.
 * @param {object} opts {accountId, key: which account, when the file has several}
 */
export function parseOFX(text, opts = {}) {
  const accounts = ofxAccounts(text) || [];
  const account = accounts.find((a) => a.key === opts.key) || accounts[0];
  const accountId = opts.accountId || (account?.last4 ? `ofx-${account.last4}` : 'imported');
  const statements = (account?.blocks || [text]).map((s) => ({
    text: s,
    blocks: s.match(/<STMTTRN>[\s\S]*?(?:<\/STMTTRN>|(?=<STMTTRN>|<\/BANKTRANLIST>)|$)/gi) || [],
    balance: account && account.accountType !== 'investment' ? balanceIn(s, account.accountType === 'credit') : null,
  }));
  const balance = statements.map((s) => s.balance).filter(Boolean).sort((a, b) => (a.asOf < b.asOf ? 1 : -1))[0] || null;
  const stretches = [];
  const balances = () => (stretches.length ? { balances: { list: joinBalances([], stretches), owed: false } } : {});
  if (!statements.some((s) => s.blocks.length)) {
    stretches.push(...statements.map((s) => stretchOf(s.text, [], 0, s.balance)).filter(Boolean));
    return {
      transactions: [],
      errors: [account?.accountType === 'investment'
        ? "This is an investment download made for Quicken, which this app can't read. Download the CSV from the same bank instead."
        : 'There are no transactions in this file. Download it again with a longer range of dates.'],
      meta: { ...(account?.accountType ? { accountType: account.accountType } : {}), ...(balance ? { balance } : {}), ...balances() },
    };
  }

  const read = [];
  let skipped = 0;
  for (const s of statements) {
    const [readBefore, skippedBefore] = [read.length, skipped];
    for (const b of s.blocks) {
      const date = ofxDate(tag(b, 'DTPOSTED'));
      const amount = amountOf(tag(b, 'TRNAMT'));
      if (amount === 0) continue;
      if (!date || amount == null) { skipped++; continue; }
      const name = tag(b, 'NAME');
      const memo = tag(b, 'MEMO');
      // NAME stops at 32 letters, and some banks give the whole of it in MEMO.
      const description = (memo.toLowerCase().startsWith(name.toLowerCase()) ? memo : [name, memo].filter(Boolean).join(' ')) || 'UNKNOWN';
      read.push({ fitid: tag(b, 'FITID'), row: { id: null, accountId, date, description, amount: round2(amount), ...categorize(description, amount), source: 'ofx' } });
    }
    const shows = stretchOf(s.text, read.slice(readBefore).map((r) => r.row), skipped - skippedBefore, s.balance);
    if (shows) stretches.push(shows);
  }

  // FITID is the bank's own name for a row, so it is preferred. But one given
  // to several different rows ("0" for all of them) made each replace the last.
  const what = ({ row }) => `${row.date}|${row.amount}|${row.description}`;
  const uses = new Map();
  for (const r of read) uses.set(r.fitid, (uses.get(r.fitid) || new Set()).add(what(r)));
  const once = new Set();
  const transactions = [];
  const byContent = [];
  for (const r of read) {
    if (r.fitid && uses.get(r.fitid).size === 1) {
      if (once.has(r.fitid)) continue; // the same row, in two statements of one file
      once.add(r.fitid);
      setRowId(r.row, accountId, 'fitid', r.fitid);
    } else byContent.push(r.row);
    transactions.push(r.row);
  }
  transactions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  assignStableIds(byContent, accountId);
  return {
    transactions,
    errors: [],
    meta: {
      accountId,
      parsed: transactions.length,
      skipped,
      signMode: 'spend_negative',
      ...(account?.accountType ? { accountType: account.accountType } : {}),
      ...(account?.currency ? { currency: account.currency } : {}),
      ...(balance ? { balance } : {}),
      ...balances(),
    },
  };
}

/**
 * Some banks number the rows 1, 2, 3 in every download, so February's first
 * would take the place of January's. A row whose id is already another row's
 * goes by what it says instead.
 */
export function apartFrom(existing, rows) {
  const byId = new Map(existing.map((t) => [t.id, t]));
  const clash = rows.filter((r) => {
    const t = byId.get(r.id);
    return t && (Math.abs(diffDays(t.date, r.date)) > 10 || (t.amount !== r.amount && !merchantsMatch(t.description, r.description)));
  });
  if (clash.length) assignStableIds(clash, rows[0].accountId);
  return rows;
}

export function detectAndParse(text, opts = {}) {
  return isOFX(text) ? parseOFX(text, opts) : null;
}
