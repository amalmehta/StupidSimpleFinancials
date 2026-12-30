// CSV import. Every bank exports a slightly different shape, so this sniffs the
// delimiter, maps headers by synonym, and works out which sign means "money
// out" — then reports what it decided so the UI can show its work.

import { readBalances } from '../analysis/adds-up.js';
import { assignStableIds, round2, toISO } from '../util.js';
import { categorize } from '../analysis/categorize.js';

/** RFC4180-ish parser: handles quotes, escaped quotes, and embedded newlines. */
export function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === delimiter) { row.push(field); field = ''; continue; }
    if (c === '\r') continue;
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

function sniffDelimiter(text) {
  const head = text.split('\n').slice(0, 5).join('\n');
  const counts = [',', ';', '\t', '|'].map((d) => [d, (head.match(new RegExp(`\\${d}`, 'g')) || []).length]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

const FIELD_SYNONYMS = {
  date: ['date', 'transaction date', 'trans date', 'posted date', 'post date', 'posting date', 'date posted', 'booking date', 'value date'],
  description: ['description', 'name', 'payee', 'merchant', 'memo', 'details', 'transaction description', 'narrative', 'reference', 'particulars'],
  amount: ['amount', 'transaction amount', 'amount (usd)', 'value', 'net amount'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'amount debit', 'money out', 'paid out', 'debit amount'],
  credit: ['credit', 'deposit', 'deposits', 'amount credit', 'money in', 'paid in', 'credit amount'],
  type: ['type', 'transaction type', 'debit/credit', 'dr/cr', 'cr/dr'],
  category: ['category', 'classification'],
  account: ['account', 'account name', 'account number', 'card'],
  balance: ['balance', 'running balance', 'running bal'],
  status: ['status'],
};

/**
 * Which column holds what. Names are tried in the order listed, not the order
 * the columns appear: Chase's checking export starts with a "Details" column
 * holding DEBIT or CREDIT, two columns before "Description". Taking the
 * leftmost match read every purchase as "DEBIT" — merchant unknown, category
 * Other — on the most common bank export there is.
 */
function mapHeaders(header) {
  // "Trans. Date" (Discover) and "Running Bal." (Bank of America) are the
  // same words with dots in.
  const norm = header.map((h) => String(h).trim().toLowerCase().replace(/^\uFEFF/, '').replace(/\./g, '').trim());
  const map = {};
  for (const [field, synonyms] of Object.entries(FIELD_SYNONYMS)) {
    let idx = -1;
    for (const s of synonyms) { idx = norm.indexOf(s); if (idx !== -1) break; }
    if (idx === -1) {
      for (const s of synonyms) { idx = norm.findIndex((h) => h.includes(s)); if (idx !== -1) break; }
    }
    if (idx !== -1) map[field] = idx;
  }
  return map;
}

/**
 * Columns for a file with no header: the one that parses as a date in most
 * rows, the first other one that parses as money, and the longest text.
 */
function guessHeaderless(rows) {
  const sample = rows.slice(0, 20);
  const width = Math.max(...sample.map((r) => r.length));
  const share = (test) => (i) => sample.filter((r) => test(String(r[i] ?? '').trim())).length / sample.length;
  const isDate = share((v) => /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(v) && parseDate(v) != null);
  const isMoney = share((v) => /^\(?-?\$?[\d,]+(\.\d{1,2})?\)?-?$/.test(v) && /\d/.test(v));
  const cols = [...Array(width).keys()];
  const date = cols.find((i) => isDate(i) >= 0.8);
  if (date == null) return null;
  const amount = cols.find((i) => i !== date && isMoney(i) >= 0.8);
  if (amount == null) return null;
  const avgLen = (i) => sample.reduce((n, r) => n + String(r[i] ?? '').length, 0) / sample.length;
  const description = cols.filter((i) => i !== date && i !== amount).sort((a, b) => avgLen(b) - avgLen(a))[0];
  if (description == null || avgLen(description) < 3) return null;
  return { date, amount, description };
}

/**
 * Which bank a file came from, by its layout. Each of these exports is
 * distinctive in its first line; none says the bank's name outright.
 * Layouts as widely reported; no bank publishes one.
 */
const LAYOUTS = [
  [/^description,,summary amt/, 'Bank of America', null],
  [/^posted date,reference number,payee,address,amount/, 'Bank of America', 'credit'],
  [/^"\d{2}\/\d{2}\/\d{4}","-?[\d.]+","\*",/, 'Wells Fargo', null],
  [/^trans\. date,post date,description,amount,category/, 'Discover', 'credit'],
  [/^transaction date,clearing date,description,merchant,category,type,amount \(usd\)/, 'Apple Card', 'credit'],
  [/^transaction date,posted date,card no\.,description,category,debit,credit/, 'Capital One', 'credit'],
  [/card member|appears on your statement as/, 'Amex', 'credit'],
  [/^"?date"?,"?transaction"?,"?name"?,"?memo"?,"?amount"?/, 'US Bank', null],
  [/^"?status"?,"?date"?,"?description"?,"?debit"?,"?credit"?/, 'Citi', 'credit'],
  [/^details,posting date,description,amount,type,balance/, 'Chase', 'checking'],
  [/^transaction date,post date,description,category,type,amount/, 'Chase', 'credit'],
];

// Citi's cards and its checking come in the same columns; what the rows say tells them apart.
export const CITI_CHECKING = /(^|[,"])(ACH Electronic (Debit|Credit)|Debit (PIN|Card) Purchase|Mobile Purchase|Deposit Teller|Cash Withdrawal)\b/im;

export function sniffInstitution(content) {
  const first = String(content || '').replace(/^\uFEFF/, '').split(/\r?\n/).find((l) => l.trim()) || '';
  const line = first.trim().toLowerCase();
  for (const [re, institution, accountType] of LAYOUTS) {
    if (re.test(line)) return { institution, accountType: institution === 'Citi' && CITI_CHECKING.test(content) ? 'checking' : accountType };
  }
  return { institution: null, accountType: null };
}

// What an export calls itself rather than the account: "stmt", "Activity",
// "transaction download", "AllAvailable", a month and a year.
const EXPORT_WORDS = /\b(stmt|statements?|activity|transactions?|transaction ?download|download(ed)?|export(ed)?|all ?available|current ?transactions?|history|data|ytd|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|(19|20)\d{2})\b/gi;
// The period a download covers, said in words: "Since Dec 1, 2026", "Statement
// closed Nov 28, 2026", "Year to date". Left in, one card became an account
// per download: "Citi Since 1," and "Citi closed 28,".
const DATE_WORDS = '(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?[ _]\\d{1,2}(?:st|nd|rd|th)?,?(?:[ _](?:19|20)\\d{2})?|\\d{1,2}[_-]\\d{1,2}[_-](?:\\d{4}|\\d{2}))(?!\\d)';
const PERIOD_WORDS = [
  // "since" and "from" go only with the date after them: a name you gave the
  // file can have either in it.
  new RegExp(`(?<![a-z\\d])(?:(?:statement[ _])?(?:closed|closing|ending|since|from)[ _](?:on[ _])?)?${DATE_WORDS}`, 'gi'),
  /(?<![a-z\d])(?:year[ _]to[ _]date|last[ _]statement|current[ _]view)(?![a-z\d])/gi,
];
const TYPE_WORDS = [[/^credit ?card$/i, 'card'], [/^checking$/i, 'checking'], [/^savings?$/i, 'savings']];

/**
 * The account a file belongs to, from its name. Banks stamp the download date
 * into the filename ("Chase1234_Activity_20261219.CSV"), and naming the
 * account after the whole name made next month's export a second account.
 * A name that is only the export's own words ("stmt.csv", "Checking1.csv")
 * takes the bank's name from the layout, so it says whose it is.
 */
export function accountNameFromFile(filename, sniffed = {}, { periods = true } = {}) {
  const base = String(filename || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  const chase = base.match(/^chase(\d{4})_activity/i);
  if (chase) return `Chase ··${chase[1]}`;
  const { institution, accountType } = sniffed;
  let name = (periods ? PERIOD_WORDS.reduce((s, re) => s.replace(re, ' '), base) : base)
    .replace(/\s*\(\d+\)\s*$/, '')                                  // "export (1)" from a second download
    .replace(/[\s_-]+copy(\s*\d+)?$/i, '')                         // "… copy", "… copy 2" from Finder
    .replace(/\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4}|(?<!\d)\d{8}(?!\d)/g, ' ') // dates
    .replace(/([a-z])([A-Z])/g, '$1 $2')                           // "CreditCard1", "AllAvailable"
    .replace(/([A-Za-z])(\d{1,2})$/, '$1 $2')                      // Wells Fargo numbers its accounts: Checking1
    .replace(/[_\s-]+/g, ' ')
    .replace(/\b(to|through|thru)\b/gi, ' ')
    .replace(EXPORT_WORDS, ' ')
    .replace(/(?<!\d)(\d{4})(?!\d)/, '··$1')                     // last four of the account number
    .replace(/\s+/g, ' ')
    .trim();
  // A name with nothing left but a number is not a name.
  if (/^(\d{1,2})?$/.test(name)) name = '';
  if (/^··\d{4}$/.test(name)) name = `Account ${name}`;
  if (institution && !name.toLowerCase().includes(institution.toLowerCase())) {
    // After the bank's name, the export's own word for the account reads as
    // a description: "Wells Fargo checking 1", not "Wells Fargo Checking 1".
    name = name.replace(/\bcredit card\b/i, 'card').split(' ').map((w) => {
      const t = TYPE_WORDS.find(([re]) => re.test(w));
      return t ? t[1] : w;
    }).join(' ');
    const kind = name ? '' : accountType === 'credit' && !/card/i.test(institution) ? ' card' : accountType === 'checking' ? ' checking' : '';
    name = `${institution}${kind}${name ? ` ${name}` : ''}`;
  }
  return name || 'Imported';
}

/**
 * The account a second download of the same file belongs to. Safari saves it
 * as "Citi Custom Cash-2.csv" and Finder as "Citi Custom Cash 2.csv", and each
 * became an account of its own, splitting one card three ways. A trailing
 * number only means a copy when the account without it already exists and
 * none with it does: Wells Fargo's Checking1 and Checking2 are two accounts.
 */
export function sameAccountAsCopy(label, existingNames) {
  const names = new Set([...existingNames].map((n) => String(n).toLowerCase()));
  if (names.has(label.toLowerCase())) return label;
  const m = label.match(/^(.*\S)\s+\d{1,2}$/);
  if (!m) return label;
  const base = [...existingNames].find((n) => String(n).toLowerCase() === m[1].toLowerCase());
  return base || label;
}

// Which way a row went, as type columns spell it (Apple Card: Purchase,
// Payment, Credit; Chase card: Sale, Payment, Return).
const TYPE_OUT = /^(DEBIT|WITHDRAWAL|DR|PURCHASE|SALE)$/;
const TYPE_IN = /^(CREDIT|DEPOSIT|CR|PAYMENT|RETURN|REFUND)$/;
// How a card issuer words a payment received, on the card's own statement.
// "AUTOPAY" alone is not enough: a checking account's payment to the card
// says it too, and is negative there for the opposite reason.
const CARD_SIDE_PAYMENT = /THANK YOU|PAYMENT RECEIVED/;

// Rows whose words say which way the money went. "INTEREST CHARGE" is a
// card's, and is left out.
const SAYS_IN = /^DEPOSIT\b|\b(ACH|MOBILE|REMOTE|ONLINE|CHECK|DIRECT|ATM|CASH|BRANCH|COUNTER|ELECTRONIC) DEP(OSIT)?\b|\bPAYROLL\b|\bINTEREST (PAID|PAYMENT|EARNED|CREDIT)|\bTRANSFER FROM\b/;
const SAYS_OUT = /\bWITHDRAWAL\b|\bTRANSFER TO\b/;
const NOT_A_SHOP = new Set(['Other', 'Income', 'Transfer', 'Savings', 'Cash', 'Fees']);

/**
 * How many rows say money out is negative here, less how many say it is
 * positive. A deposit or a withdrawal says so in words; a shop the app knows
 * is money out, bar the odd refund. Above zero is a bank's file, below zero a
 * card's that lists charges as positive, zero is no help.
 */
function signVotes(raw) {
  let votes = 0;
  for (const r of raw) {
    const d = r.description.toUpperCase();
    const way = SAYS_IN.test(d) ? 1 : SAYS_OUT.test(d) || !NOT_A_SHOP.has(categorize(d, -1).category) ? -1 : 0;
    votes += way * Math.sign(r.amount);
  }
  return votes;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Parse the date formats banks actually emit. Returns ISO or null. */
export function parseDate(raw, dayFirst = false) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) {
    return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  }
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) {
    let [, a, b, y] = m;
    let month = Number(a);
    let day = Number(b);
    if (dayFirst || month > 12) { day = Number(a); month = Number(b); }
    if (y.length === 2) y = String(2000 + Number(y));
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  if ((m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})/))) {
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mo) return `${m[3]}-${String(mo).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  }
  if ((m = s.match(/^([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/))) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo) return `${m[3]}-${String(mo).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : toISO(d);
}

/** Money strings: "$1,234.56", "(45.00)" for negatives, "1.234,56" European. */
export function parseAmount(raw) {
  let s = String(raw ?? '').trim();
  // "--" and "n/a" are no amount, not nothing owed.
  if (!/\d/.test(s)) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/-\s*$/.test(s)) { neg = true; s = s.replace(/-\s*$/, ''); }
  s = s.replace(/[^0-9.,-]/g, '');
  if (s.startsWith('-')) { neg = true; s = s.slice(1); }
  // European "1.234,56" — comma is the decimal separator.
  if (/,\d{1,2}$/.test(s) && /\./.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/**
 * @param {string} text raw CSV
 * @param {object} opts {accountId, accountName, signHint: 'auto'|'spend_positive'|'spend_negative', dayFirst}
 */
export function parseCSV(text, opts = {}) {
  const delimiter = sniffDelimiter(text);
  const rows = parseDelimited(text, delimiter);
  if (rows.length < 2) return { transactions: [], errors: ['File has no data rows.'], meta: { delimiter } };

  // Some exports put junk above the real header; find the row that maps best.
  let headerIdx = 0;
  let map = mapHeaders(rows[0]);
  for (let i = 0; i < Math.min(rows.length, 8); i++) {
    const candidate = mapHeaders(rows[i]);
    const score = (c) => (c.date != null ? 2 : 0) + (c.description != null ? 2 : 0) + (c.amount != null || c.debit != null || c.credit != null ? 2 : 0);
    if (score(candidate) > score(map)) { map = candidate; headerIdx = i; }
  }

  // Wells Fargo exports have no header row at all: date, amount, "*", an
  // empty column, description. When nothing maps and the first row is
  // already data, find the columns by what they hold.
  if (map.date == null && map.amount == null) {
    const guessed = guessHeaderless(rows);
    if (guessed) { map = guessed; headerIdx = -1; }
  }

  const errors = [];
  if (map.date == null) errors.push('No date column found (looked for: date, transaction date, posted date…).');
  if (map.amount == null && map.debit == null && map.credit == null) errors.push('No amount column found (looked for: amount, debit, credit…).');
  if (errors.length) return { transactions: [], errors, meta: { delimiter, headers: rows[headerIdx] } };

  const body = rows.slice(headerIdx + 1);
  const headerRow = headerIdx >= 0 ? rows[headerIdx] : rows[0].map((_, i) => `column ${i + 1}`);

  // Ambiguous dd/mm vs mm/dd: if any first component exceeds 12, it's day-first.
  let dayFirst = !!opts.dayFirst;
  if (!dayFirst) {
    for (const r of body) {
      const m = String(r[map.date] || '').match(/^(\d{1,2})[-/.](\d{1,2})[-/.]/);
      if (m && Number(m[1]) > 12) { dayFirst = true; break; }
      if (m && Number(m[2]) > 12) break;
    }
  }

  const raw = [];
  let skipped = 0;
  let pending = 0;
  for (const r of body) {
    // Citi and others include pending charges. They often settle at another
    // amount (a tip added) or another date, so importing them now leaves a
    // stray row beside the settled one later. They arrive in the next export.
    if (map.status != null && /^pending$/i.test(String(r[map.status] || '').trim())) { pending++; continue; }
    const date = parseDate(r[map.date], dayFirst);
    if (!date) { skipped++; continue; }

    let amount = null;
    if (map.debit != null || map.credit != null) {
      const d = map.debit != null ? parseAmount(r[map.debit]) : null;
      const c = map.credit != null ? parseAmount(r[map.credit]) : null;
      if (d) amount = -Math.abs(d);
      else if (c) amount = Math.abs(c);
    }
    if (amount == null && map.amount != null) amount = parseAmount(r[map.amount]);
    if (amount == null || amount === 0) { skipped++; continue; }

    const description = [map.description != null ? r[map.description] : '', map.description == null && map.type != null ? r[map.type] : '']
      .filter(Boolean).join(' ').trim() || 'UNKNOWN';
    const typeRaw = map.type != null ? String(r[map.type] || '').toUpperCase() : '';
    raw.push({
      date, amount, description, typeRaw,
      categoryHint: map.category != null ? r[map.category] : null,
      accountRaw: map.account != null ? r[map.account] : null,
      balance: map.balance != null ? parseAmount(r[map.balance]) : null,
    });
  }

  // A running-balance column means the file knows what the account held. The
  // newest row's balance is the account's balance: the first of the latest
  // day in a newest-first file, the last of it in an oldest-first one.
  let balance = null;
  const withBalance = raw.filter((r) => r.balance != null);
  if (withBalance.length) {
    const newestFirst = withBalance[0].date >= withBalance[withBalance.length - 1].date;
    const latestDay = withBalance.reduce((d, r) => (r.date > d ? r.date : d), withBalance[0].date);
    const sameDay = withBalance.filter((r) => r.date === latestDay);
    const pick = newestFirst ? sameDay[0] : sameDay[sameDay.length - 1];
    balance = { amount: round2(pick.balance), asOf: latestDay };
  }
  // Chase's two layouts say which kind of account they came from.
  const heads = headerRow.map((h) => String(h).trim().toLowerCase());
  const accountType = heads.includes('details') && heads.includes('posting date') ? 'checking'
    : heads.includes('transaction date') && heads.includes('post date') ? 'credit'
    : null;

  // --- Which sign means "money out"?
  let signMode = opts.signHint || 'auto';
  let signNote = null;
  const usedDebitCredit = map.debit != null || map.credit != null;
  const typed = raw.filter((r) => TYPE_OUT.test(r.typeRaw) || TYPE_IN.test(r.typeRaw));
  // In a file whose type column says which way each row went, rows it does
  // not label (a fee, an adjustment) follow the file's own convention.
  const outRows = raw.filter((r) => TYPE_OUT.test(r.typeRaw));
  const outPositive = outRows.length > 0 && outRows.filter((r) => r.amount > 0).length > outRows.length / 2;
  if (signMode === 'auto') {
    // The card issuer's own payment line ("PAYMENT - THANK YOU") is money in
    // on a card. Written negative, it says this file shows charges as
    // positive, whatever share of rows happens to be positive this month. A
    // ratio alone read a quiet month of an Amex or Discover export backwards:
    // purchases as income, the payment as $800 of spending.
    const thanks = raw.filter((r) => CARD_SIDE_PAYMENT.test(r.description.toUpperCase()));
    const thanksNegative = thanks.filter((r) => r.amount < 0).length;
    if (usedDebitCredit) { signMode = 'spend_negative'; } // its own columns say which way: nothing to check
    else if (outRows.length && typed.length >= raw.length * 0.9) {
      signMode = 'type_column';
    } else if (thanks.length && thanksNegative > thanks.length / 2) {
      signMode = 'spend_positive';
    } else if (thanks.length) {
      signMode = 'spend_negative';
    } else {
      // What the rows say comes before how many are positive: a savings
      // account is mostly deposits, and by the count alone it was read as a
      // card, each $450 put away as $450 spent.
      const votes = signVotes(raw);
      const pos = raw.filter((r) => r.amount > 0).length;
      const ratio = raw.length ? pos / raw.length : 0;
      if (votes > 0) signMode = 'spend_negative';
      else if (votes < 0) signMode = 'spend_positive';
      else if (ratio > 0.7) { signMode = 'spend_positive'; signNote = 'Most amounts in this file are positive, so positive was read as spending.'; }
      else { signMode = 'spend_negative'; signNote = 'Negative amounts read as spending.'; }
    }
  }

  // Only a bank's file says what kind of row each is, or when it posted. A list
  // of your own keeps every category as you have it.
  const bankLabels = map.type != null || headerRow.some((h) => /^post(ed|ing)? date$/i.test(String(h).trim()));
  const accountId = opts.accountId || 'imported';
  const transactions = raw.map((r) => {
    let amount = r.amount;
    if (signMode === 'spend_positive') amount = -amount;
    else if (signMode === 'type_column') {
      if (TYPE_OUT.test(r.typeRaw)) amount = -Math.abs(amount);
      else if (TYPE_IN.test(r.typeRaw)) amount = Math.abs(amount);
      else if (outPositive) amount = -amount;
    }
    amount = round2(amount);
    // A row the bank itself labels a payment, coming in, is the card being
    // paid off. Capital One's is "CAPITAL ONE MOBILE PYMT" and Apple's reads
    // "INTERNET TRANSFER"; neither says THANK YOU, and both read as pay.
    const paymentLabel = /^PAYMENTS?$/i.test(r.typeRaw) || /^PAYMENTS?$|^PAYMENT\/CREDIT$/i.test(String(r.categoryHint || '').trim());
    const hint = amount > 0 && paymentLabel && !/REFUND|RETURN/i.test(r.description) ? 'Transfer' : r.categoryHint;
    const { category, merchant } = categorize(r.description, amount, hint, { bank: bankLabels });
    return {
      accountId,
      date: r.date,
      description: r.description.trim(),
      amount,
      category,
      merchant,
      source: 'csv',
    };
  });

  // Whether those amounts, read this way, move the file's own balance as it says.
  const balances = withBalance.length ? readBalances(raw.map((r, i) => ({ date: r.date, amount: transactions[i].amount, balance: r.balance }))) : null;
  if (balances && !balances.owed) {
    const { to, close } = balances.list.at(-1);
    if (to === balance.asOf) balance.amount = close;
    signNote = null; // no guess about which way is out: the balance settles it
  }

  transactions.sort((a, b) => (a.date < b.date ? -1 : 1));
  assignStableIds(transactions, accountId);
  return {
    transactions,
    errors: [],
    meta: {
      delimiter: delimiter === '\t' ? 'tab' : delimiter,
      headers: headerRow,
      headerless: headerIdx === -1,
      mapped: Object.fromEntries(Object.entries(map).map(([k, v]) => [k, headerRow[v]])),
      signMode,
      signNote,
      dayFirst,
      skipped,
      pending,
      parsed: transactions.length,
      balance,
      balances,
      accountType,
    },
  };
}
