// Checks: "CHECK 1042", "Check Paid #1042".
//
// The bank says a number and an amount, never who it was to. A check for the
// same amount month after month is a bill, most often the rent; as one
// merchant called "Check" it was read as a subscription, and $1,850 of rent
// as spending on extras. One that repeats is named for its amount, counted as
// Housing when it is rent-sized, and asked about once.
//
// So is a payment that size to a name the rules don't know, about the same
// every month. "PARKVIEW WEB PMTS" sat in Other, so $1,850 of rent was an extra
// to spend "a quarter less" on, and essentials came to $677 a month.

import { readableName } from './categorize.js';
import { maybeMoved } from './transfers.js';

const CHECK = /^(PAPER )?(CHECK|CHK)( PAID)?\s*(#|NO\.?)?\s*\d*\s*$/i;
/** Below this a repeating check could be anything, so it isn't guessed at. */
export const RENT_SIZED = 400;

const isCheck = (t) => t.amount < 0 && CHECK.test(String(t.description || ''));
const cents = (t) => Math.round(-t.amount * 100);

/** Checks of one amount, about one a month in two months or more, get a name of their own. */
export function nameChecks(transactions) {
  const by = new Map();
  for (const t of transactions) {
    if (!isCheck(t)) continue;
    const g = by.get(cents(t)) || { count: 0, months: new Set() };
    g.count++;
    g.months.add(t.date.slice(0, 7));
    by.set(cents(t), g);
  }
  // The 1st and the 31st can share a month, so one more than the months is still monthly.
  const steady = new Set([...by].filter(([, g]) => g.months.size >= 2 && g.count <= g.months.size + 1).map(([c]) => c));
  if (!steady.size) return transactions;
  return transactions.map((t) => {
    if (!isCheck(t) || !steady.has(cents(t))) return t;
    const amount = (cents(t) / 100).toLocaleString('en-US', { minimumFractionDigits: cents(t) % 100 ? 2 : 0 });
    const guess = t.category === 'Other' && -t.amount >= RENT_SIZED;
    return { ...t, check: true, merchant: `Check for ${amount}`, ...(guess ? { category: 'Housing', categorySource: 'check' } : {}) };
  });
}

const DAY = 86400000;
/** The same payee, once a month and for about the same, three times or twice to the cent. */
function monthly(rows) {
  const by = [...rows].sort((a, b) => (a.date < b.date ? -1 : 1));
  // Moved in partway through a month, the first payment is for part of it.
  if (by.length > 2 && cents(by[0]) * 1.15 < Math.max(...by.map(cents))) by.shift();
  const all = by.map(cents);
  const [low, high] = [Math.min(...all), Math.max(...all)];
  const gaps = by.slice(1).map((t, i) => (Date.parse(t.date) - Date.parse(by[i].date)) / DAY);
  return by.length >= (low === high ? 2 : 3) && low >= RENT_SIZED * 100 && high <= low * 1.15 && gaps.every((g) => g >= 24) && Math.min(...gaps) <= 38;
}

/** Big monthly payments left in Other, counted as Housing until you say what they are. Not one that may be a move to your own savings: that has its own question. */
export function guessBills(transactions, overrides = {}) {
  const by = new Map();
  for (const t of transactions) {
    if (!(t.amount < 0) || t.category !== 'Other' || t.categorySource || t.check || isCheck(t) || t.trade || t.investment || !t.merchant) continue;
    by.set(t.merchant, [...(by.get(t.merchant) || []), t]);
  }
  const bills = new Set([...by].filter(([, rows]) => rows.length > 1 && monthly(rows)).map(([m]) => m));
  if (!bills.size) return transactions;
  const moved = maybeMoved(transactions, overrides);
  for (const m of [...bills]) if (by.get(m).some((t) => moved.has(t.id))) bills.delete(m);
  return transactions.map((t) => (t.amount < 0 && t.category === 'Other' && !t.categorySource && bills.has(t.merchant) && !isCheck(t)
    ? { ...t, category: 'Housing', categorySource: 'check' } : t));
}

/** Where the answer about a row is kept: a check by its amount, a payee by its name. */
const answerKey = (t) => (t.check ? t.merchant : `bill:${t.aliasOf || t.merchant}`);

/** What you said a repeating check is for. A rule, or a category you chose for the row, wins. */
export function applyChecks(transactions, answers = {}) {
  return transactions.map((t) => {
    const said = t.categorySource === 'check' && answers[answerKey(t)];
    return said && said !== t.category ? { ...t, category: said } : t;
  });
}

/** Repeating checks and big monthly payments still counted on a guess, dearest first. */
export function checksToAsk(transactions, answers = {}) {
  const ask = new Map();
  for (const t of transactions) {
    const key = answerKey(t);
    if (t.categorySource !== 'check' || answers[key] || t.hidden || t.splitOf) continue;
    const cur = ask.get(key) || { key, to: t.check ? '' : t.name || readableName(t.description), amount: -t.amount, count: 0, last: t.date };
    cur.count++;
    if (t.date >= cur.last) { cur.last = t.date; cur.amount = -t.amount; }
    ask.set(key, cur);
  }
  return [...ask.values()].sort((a, b) => b.amount - a.amount);
}
