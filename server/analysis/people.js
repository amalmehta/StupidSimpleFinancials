// Payments to people: Venmo, Zelle, Cash App.
//
// A bank file can't tell dinner paid back to a friend from money moved to
// your own account elsewhere, so these rows start as transfers and count as
// nothing. Twelve $40 Venmo payments read as $0 spent, with no word about
// it. The app now asks, once for each person, and goes by the answer. Money
// from someone is asked about too: a client paying by Zelle wasn't income.

import { addMoney } from '../money.js';
import { addMonthsKeepDay, dropLocation, median, round2 } from '../util.js';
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

// Who holds savings, and pays them out: money from an IRA is what many people live on.
const HOLDERS = [
  [/\bFID BKG|FIDELITY/, 'Fidelity'], [/VANGUARD/, 'Vanguard'], [/SCHWAB/, 'Charles Schwab'], [/\bTIAA\b/, 'TIAA'], [/\bT\.? ?ROWE/, 'T. Rowe Price'],
  [/MORGAN STANLEY/, 'Morgan Stanley'], [/MERRILL/, 'Merrill'], [/EDWARD ?JONES/, 'Edward Jones'], [/AMERIPRISE/, 'Ameriprise'], [/EMPOWER/, 'Empower'],
];

/** The brokerage money came in from, as personOf gives a person, or null. */
export function holderOf(description, amount) {
  if (!(amount > 0)) return null;
  const s = String(description || '').toUpperCase();
  const name = HOLDERS.find(([re]) => re.test(s))?.[1];
  return name && !personOf(s) ? { key: `(${name})`, name, app: '', holder: true } : null;
}

/**
 * Cashed out of Venmo or Cash App: what friends paid you there. It is your own
 * balance, but that balance isn't here, so half the rent paid back that way
 * was counted nowhere.
 */
function cashedOut(description, amount) {
  if (!(amount > 0)) return null;
  const s = String(description || '').toUpperCase();
  const app = /CASH ?OUT/.test(s) && APPS.find(([re]) => re.test(s))?.[1];
  return app ? { key: `(${app} cash-outs)`, name: app, app: '', sentAs: `(${app})` } : null;
}

/**
 * Whoever a row's money came from or went to, when the app asks about them.
 * @param {Set} invested  investment accounts, whose own rows all name the holder
 */
export const partyOf = (t, invested = new Set()) => personOf(t.description) || cashedOut(t.description, t.amount) || (invested.has(t.accountId) || t.investment ? null : holderOf(t.description, t.amount));
const asksAbout = (t) => t.category === 'Transfer' || (t.category === 'Savings' && t.amount > 0);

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
export function applyPeople(transactions, people = {}, overrides = {}, invested = new Set()) {
  if (!Object.keys(people).length) return transactions;
  let changed = false;
  const out = transactions.map((t) => {
    if (!asksAbout(t) || overrides[t.id] || String(t.categorySource || '').startsWith('rule:')) return t;
    const key = partyOf(t, invested)?.key;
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
export function peopleToAsk(transactions, people = {}, overrides = {}, paired = new Map(), month = '', invested = new Set()) {
  const ask = new Map();
  const answered = new Map();
  const from = new Map();
  const months = {}; // the months a brokerage sent money in
  let thisMonth = 0;
  const sent = {}; // what was sent and not said, by month
  for (const t of transactions) {
    if (t.splitOf || t.hidden) continue;
    const who = partyOf(t, invested);
    if (!who) continue;
    const said = t.amount > 0 && people[fromKey(who.key)];
    if (said) { answered.set(fromKey(who.key), { ...who, key: fromKey(who.key), answer: said }); continue; }
    if (people[who.key]) { answered.set(who.key, { ...who, answer: people[who.key] }); continue; }
    if (!(isTransfer(t.category) || (who.holder && asksAbout(t))) || overrides[t.id] || paired.has(t.id)
      || String(t.categorySource || '').startsWith('rule:')) continue;
    if (t.amount > 0) {
      if (!who.name) continue; // "ZELLE CREDIT" could be anyone, you included
      const got = from.get(who.key) || { ...who, key: fromKey(who.key), count: 0, total: 0, last: t.date };
      if (who.holder) (months[who.key] ||= new Set()).add(t.date.slice(0, 7));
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
    sent[t.date.slice(0, 7)] = addMoney(sent[t.date.slice(0, 7)] || 0, -t.amount);
    if (cur.app !== who.app) cur.app = 'Venmo, Zelle or Cash App';
    if (month && t.date.startsWith(month)) thisMonth = addMoney(thisMonth, -t.amount);
    ask.set(who.key, cur);
  }
  return {
    ask: [...ask.values()].sort((a, b) => b.total - a.total),
    // Money back from savings once is a move. Month after month, someone may be living on it.
    from: [...from].filter(([key, p]) => (!p.holder || (months[key].size >= 3 && month && addMonthsKeepDay(`${month}-01`, -2).slice(0, 7) <= p.last.slice(0, 7))) && p.total - (ask.get(p.sentAs || key)?.total || 0) >= WORTH_ASKING).map(([, p]) => p).sort((a, b) => b.total - a.total),
    answered: [...answered.values()],
    thisMonth,
    usual: month ? round2(median(lastMonths(month).map((m) => sent[m] || 0))) : 0,
  };
}

/** The three full months before this one, latest first. */
const lastMonths = (month) => [1, 2, 3].map((n) => addMonthsKeepDay(`${month}-01`, -n).slice(0, 7));

/**
 * Money sent to people and not explained yet, when it is a real part of the
 * month: "$146 a day looks safe" left out $2,700 of rent sent by Zelle.
 * `now` when it is this month's own, not what a usual month has.
 */
export function unsaid({ thisMonth, usual }, income) {
  const sum = Math.max(thisMonth, usual);
  return sum > 0 && sum >= (income || 0) * 0.1 ? { sum, now: thisMonth >= usual } : null;
}

/** What people pay you back in a usual month: a flatmate's share of the rent, say. */
export function paidBack(transactions, month) {
  const by = {};
  for (const t of transactions) if (t.amount > 0 && t.categorySource === 'person' && t.category !== 'Income') by[t.date.slice(0, 7)] = addMoney(by[t.date.slice(0, 7)] || 0, t.amount);
  return round2(median(lastMonths(month).map((m) => by[m] || 0)));
}
