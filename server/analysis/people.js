// Payments to people: Venmo, Zelle, Cash App.
//
// A bank file can't tell dinner paid back to a friend from money moved to
// your own account elsewhere, so these rows start as transfers and count as
// nothing. Twelve $40 Venmo payments read as $0 spent, with no word about
// it. The app now asks, once for each person, and goes by the answer. Money
// from someone is asked about too: a client paying by Zelle wasn't income.

import { addMoney } from '../money.js';
import { dropLocation } from '../util.js';
import { isTransfer } from './categorize.js';

const APPS = [
  [/\bVENMO\b/, 'Venmo'],
  [/\bZELLE\b/, 'Zelle'],
  [/\bCASH ?APP\b/, 'Cash App'],
];
// Your own balance being moved to or from the bank: nobody was paid.
const OWN_BALANCE = /CASH ?OUT|STANDARD TRANSFER|INSTANT TRANSFER|TRANSFER TO BANK|ADD(ED)? (MONEY|FUNDS|CASH)/;
const NOISE = new Set(['VENMO', 'ZELLE', 'CASH', 'APP', 'CASHAPP', 'PAYMENT', 'PMT', 'PAY', 'TO', 'FROM', 'SENT', 'RECEIVED',
  'INST', 'XFER', 'TRANSFER', 'DEBIT', 'CREDIT', 'CARD', 'PURCHASE', 'RECURRING', 'WEB', 'PPD', 'ACH', 'VISA', 'DIRECT', 'P2P', 'SQ', 'THE', 'MONEY']);

/**
 * Who a payment was to: { key, name, app }, or null when it isn't one. The
 * name is empty when the bank only says "VENMO PAYMENT 1032391827"; those
 * share one question for the app as a whole.
 */
export function personOf(description) {
  const s = String(description || '').toUpperCase();
  const app = APPS.find(([re]) => re.test(s))?.[1];
  if (!app || OWN_BALANCE.test(s)) return null;
  const name = dropLocation(s)
    .replace(/\s(FOR\b|ON \d{1,2}\/\d{1,2}|REF\b|CONF\b|CONF#|WEB ID|PPD ID|DES:|ID:|INDN:|CO ID|TRANSACTION#).*$/, '')
    .split(/[\s*]+/)
    .map((w) => w.replace(/[^A-Z0-9'&.-]/g, ''))
    // Reference codes ("JPM99A1B2C3", "1032391827") are not part of a name.
    .filter((w) => w && !/\d/.test(w) && !NOISE.has(w))
    .slice(0, 3)
    .join(' ');
  return name
    ? { key: name, name: name.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\bLlc\b/, 'LLC'), app }
    : { key: `(${app})`, name: '', app };
}

/**
 * Money that came from someone has its own answer, so a client you also pay
 * back for lunch can be income one way and Dining the other.
 */
export const fromKey = (key) => `from:${key}`;
// $20 back for pizza isn't worth a question. This much more than you sent them is.
const WORTH_ASKING = 200;

/**
 * The answers applied: a row still filed as a transfer, to someone you have
 * said is spending, takes the category you gave. Money that person sends
 * back lands there too, so it comes off what you spent on them, unless you
 * have said what comes from them is income. A rule or a
 * category you chose for the row itself wins.
 * @param {object} people  person key -> category, 'Transfer' for "not spending"
 */
export function applyPeople(transactions, people = {}, overrides = {}) {
  if (!Object.keys(people).length) return transactions;
  let changed = false;
  const out = transactions.map((t) => {
    if (t.category !== 'Transfer' || overrides[t.id] || String(t.categorySource || '').startsWith('rule:')) return t;
    const key = personOf(t.description)?.key;
    const category = (t.amount > 0 && people[fromKey(key)]) || people[key];
    if (!category || category === 'Transfer') return t;
    changed = true;
    return { ...t, category, categorySource: 'person' };
  });
  return changed ? out : transactions;
}

/**
 * Who there is still a question about, biggest first, and what you said
 * about the rest. A payment matched to money arriving in another of your
 * accounts is a move between them, not a question.
 */
export function peopleToAsk(transactions, people = {}, overrides = {}, paired = new Map(), month = '') {
  const ask = new Map();
  const answered = new Map();
  const from = new Map();
  let thisMonth = 0;
  for (const t of transactions) {
    if (t.splitOf || t.hidden) continue;
    const who = personOf(t.description);
    if (!who) continue;
    const said = t.amount > 0 && people[fromKey(who.key)];
    if (said) { answered.set(fromKey(who.key), { ...who, key: fromKey(who.key), answer: said }); continue; }
    if (people[who.key]) { answered.set(who.key, { ...who, answer: people[who.key] }); continue; }
    if (!isTransfer(t.category) || overrides[t.id] || paired.has(t.id)
      || String(t.categorySource || '').startsWith('rule:')) continue;
    if (t.amount > 0) {
      if (!who.name) continue; // "ZELLE CREDIT" could be anyone, you included
      const got = from.get(who.key) || { ...who, key: fromKey(who.key), count: 0, total: 0, last: t.date };
      got.count++;
      got.total = addMoney(got.total, t.amount);
      if (t.date > got.last) got.last = t.date;
      from.set(who.key, got);
      continue;
    }
    const cur = ask.get(who.key) || { ...who, count: 0, total: 0, last: t.date };
    cur.count++;
    cur.total = addMoney(cur.total, -t.amount);
    if (t.date > cur.last) cur.last = t.date;
    if (cur.app !== who.app) cur.app = 'Venmo, Zelle or Cash App';
    if (month && t.date.startsWith(month)) thisMonth = addMoney(thisMonth, -t.amount);
    ask.set(who.key, cur);
  }
  return {
    ask: [...ask.values()].sort((a, b) => b.total - a.total),
    from: [...from].filter(([key, p]) => p.total - (ask.get(key)?.total || 0) >= WORTH_ASKING).map(([, p]) => p).sort((a, b) => b.total - a.total),
    answered: [...answered.values()],
    thisMonth,
  };
}
