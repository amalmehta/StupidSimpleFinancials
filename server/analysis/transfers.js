// Pairing transfers between your own accounts.
//
// Moving £500 from checking to savings produces two rows: −500 in one account
// and +500 in the other. Category rules catch the obvious wording, but a bank
// that calls it "ONLINE BANKING" on one side and "DEPOSIT" on the other slips
// through — and then the app counts a transfer as spending and the matching
// deposit as income, inflating both sides of the picture.
//
// Matching on the money rather than the words finds those: equal and opposite
// amounts, in different accounts, within a few days. The page then asks.

import { isCardPaymentSent, isTransfer, withName } from './categorize.js';
import { addMoney } from '../money.js';
import { normalizeAccount } from './networth.js';
import { addDays, dayNumber, diffDays, round2 } from '../util.js';

const WINDOW_DAYS = 4;
const filed = (t) => isTransfer(t.category);

/**
 * Money out of one account matched to the same money into another, nearest
 * day first. Rows already filed as transfers find each other before anything
 * else does, so a purchase that happens to be the size of a card payment
 * can't take its other half.
 * @returns {Array<{out: object, in: object, gap: number}>}
 */
function pairUp(transactions) {
  // Outgoing rows by amount in cents, so the search stays cheap.
  const outgoing = new Map();
  for (const t of transactions) {
    if (t.amount >= 0) continue;
    const cents = Math.round(Math.abs(t.amount) * 100);
    if (!outgoing.has(cents)) outgoing.set(cents, []);
    outgoing.get(cents).push(t);
  }

  const pairs = [];
  const used = new Set();
  for (const known of [true, false]) {
    for (const t of transactions) {
      if (t.amount <= 0 || used.has(t.id) || (known && !filed(t))) continue;
      const day = dayNumber(t.date);
      let best = null;
      let gap = Infinity;
      for (const c of outgoing.get(Math.round(t.amount * 100)) || []) {
        if (used.has(c.id) || c.accountId === t.accountId || (known && !filed(c))) continue;
        if ((c.currency || '') !== (t.currency || '')) continue;
        const apart = Math.abs(dayNumber(c.date) - day);
        if (apart <= WINDOW_DAYS && apart < gap) { best = c; gap = apart; }
      }
      if (!best) continue;
      used.add(t.id);
      used.add(best.id);
      pairs.push({ out: best, in: t, gap });
    }
  }
  return pairs;
}

/** @returns {{pairs: Array}} newest first, `alreadyTagged` when both rows are filed as transfers */
export function findTransferPairs(transactions) {
  const slim = ({ id, accountId, date, description, amount }) => ({ id, accountId, date, description, amount });
  const pairs = pairUp(transactions).map((p) => ({
    out: slim(p.out),
    in: slim(p.in),
    amount: round2(Math.abs(p.out.amount)),
    daysApart: p.gap,
    alreadyTagged: filed(p.out) && filed(p.in),
  }));
  pairs.sort((a, b) => (a.out.date < b.out.date ? 1 : -1));
  return { pairs };
}

// ------------------------------------------------- the ones worded vaguely
// "ONLINE BANKING" out and "DEPOSIT" in is read as money spent and money
// earned. The same amount leaving one account and reaching another is a good
// reason to ask, not to assume: $25 of lunch and $25 back from a friend match
// too. So it is asked about only when neither row says what it was, once for
// each pair of accounts and wordings, and the answer covers the next one.

const SAYS_WHAT_IT_WAS = /PAYROLL|PAYCHECK|SALARY|DIRECT DEP|EMPLOYER|INTEREST|DIVIDEND|REIMBURSE|CASH ?BACK|DAILY CASH|REWARD|REFUND|RETURN|TAX REF/;

/** Filed where rows go when nothing recognised them, and not put there by you. */
const vague = (t, overrides) => !t.splitOf && !overrides[t.id]
  && !String(t.categorySource || '').startsWith('rule:')
  && (t.amount < 0
    // "WITHDRAWAL" is filed as Cash; from a machine it was cash.
    ? t.category === 'Other' || (t.category === 'Cash' && !/\bATM\b|\bCASH\b/i.test(t.description || ''))
    : ['Income', 'Other'].includes(t.category) && !SAYS_WHAT_IT_WAS.test(String(t.description || '').toUpperCase()));

// Rows that say what they are step aside first, so dinner for the same amount
// can't stand where the real other half should.
const doubtful = (transactions, overrides) => pairUp(transactions.filter((t) => filed(t) || vague(t, overrides)))
  .filter((p) => !(filed(p.out) && filed(p.in)));

/** Rows that may be your own money on its way to another account here. */
export const maybeMoved = (transactions, overrides = {}) => new Set(doubtful(transactions, overrides).flatMap((p) => [p.out.id, p.in.id]));

const bankName = (t) => t.aliasOf || t.merchant || '';
const moveKey = (p) => [p.out.accountId, bankName(p.out), p.in.accountId, bankName(p.in)].join('|');

/**
 * Your answers applied: pairs you said were your own money moving count as
 * neither spending nor income. A category you chose for a row itself wins.
 * @param {object} moves  pair key -> true (I moved it) or false (I didn't)
 */
export function applyMoves(transactions, moves = {}, overrides = {}) {
  if (!Object.values(moves).includes(true)) return transactions;
  const mine = new Set(doubtful(transactions, overrides)
    .filter((p) => moves[moveKey(p)] === true)
    .flatMap((p) => [p.out, p.in]).filter((t) => !filed(t)).map((t) => t.id));
  return mine.size ? transactions.map((t) => (mine.has(t.id) ? { ...t, category: 'Transfer', categorySource: 'move' } : t)) : transactions;
}

/** The pairs still to ask about, most money first, with the rows they cover. */
export function movesToAsk(transactions, moves = {}, overrides = {}) {
  const ask = new Map();
  for (const p of doubtful(transactions, overrides)) {
    const key = moveKey(p);
    if (moves[key] !== undefined) continue;
    const amount = round2(p.in.amount);
    const cur = ask.get(key) || { key, count: 0, total: 0, last: '', ids: [], from: p.out.accountId, to: p.in.accountId };
    cur.count++;
    cur.total = addMoney(cur.total, amount);
    cur.ids.push(p.out.id, p.in.id);
    if (p.out.date >= cur.last) Object.assign(cur, { last: p.out.date, arrived: p.in.date, out: withName(p.out).name, in: withName(p.in).name });
    ask.set(key, cur);
  }
  return [...ask.values()].sort((a, b) => b.total - a.total);
}

/**
 * Each leg of a money move, pointing at the other: a card payment was two rows,
 * "-$1,483.92 Citi Autopay" in checking and "+$1,483.92 Online Payment" on the
 * card, and read as money spent and money received. Only pairs where both rows
 * are already filed as transfers are joined; a guessed match is not.
 *
 * @returns {Map<string, {id: string, accountId: string}>}
 */
export function transferPartners(transactions) {
  const partners = new Map();
  for (const p of findTransferPairs(transactions).pairs) {
    if (!p.alreadyTagged) continue;
    partners.set(p.out.id, { id: p.in.id, accountId: p.in.accountId });
    partners.set(p.in.id, { id: p.out.id, accountId: p.out.accountId });
  }
  return partners;
}

/** The credit cards among these accounts. */
export const creditIds = (accounts) => accounts.filter((a) => normalizeAccount(a).kind === 'credit').map((a) => a.id);

/**
 * Your answer applied: the bill of a card that isn't here counts as spending,
 * all of it, since what it bought is counted nowhere else. A payment that
 * meets its other half on a card here never does. The answer lapses when
 * another card is added, which may be the very one: its purchases counted
 * beside its bills would be the same money twice.
 * @param {object} cards  merchant as the bank writes it -> { with: card ids here when you said so }
 */
export function applyCards(transactions, cards = {}, accounts = [], overrides = {}) {
  const here = creditIds(accounts);
  const counted = new Set(Object.keys(cards).filter((m) => here.every((id) => cards[m].with?.includes(id))));
  if (!counted.size) return transactions;
  const partners = transferPartners(transactions);
  return transactions.map((t) => (t.category === 'Transfer' && counted.has(t.aliasOf || t.merchant) && !overrides[t.id]
    && !String(t.categorySource || '').startsWith('rule:') && !here.includes(t.accountId)
    && !partners.has(t.id) && isCardPaymentSent(t.description, t.amount)
    ? { ...t, category: 'Card bills', categorySource: 'card' } : t));
}

/**
 * Cards paid from an account here that aren't here themselves. The payment is
 * a transfer, so what was bought with the card is counted nowhere: checking
 * alone, with an $842 card bill paid from it, said "$590 a day looks safe".
 *
 * A payment to a card that is here meets its other half on the card, so one
 * that never has is to another card, as long as the cards here have rows from
 * both sides of it, and list their payments at all. When they don't, it can't
 * be told, and nothing is said. Two cards from one bank are paid in the same
 * words, so where some meet and two or more don't, one of them isn't here.
 * @returns {Array<{key: string, merchant: string, amount: number, date: string}>} `key` is the merchant as the bank writes it
 */
export function cardsNotHere(transactions, accounts, asOf) {
  const cards = new Map(accounts.filter((a) => normalizeAccount(a).kind === 'credit').map((a) => [a.id, { from: '9999', to: '', paid: false }]));
  for (const t of transactions) {
    const c = cards.get(t.accountId);
    if (!c) continue;
    if (t.date < c.from) c.from = t.date;
    if (t.date > c.to) c.to = t.date;
    if (t.amount > 0 && filed(t)) c.paid = true;
  }
  const couldTell = (date) => [...cards.values()].every((c) => c.paid && c.from <= addDays(date, -WINDOW_DAYS) && c.to >= addDays(date, WINDOW_DAYS));
  const partners = transferPartners(transactions);
  const paid = new Map();
  for (const t of transactions) {
    if (cards.has(t.accountId) || !filed(t) || !isCardPaymentSent(t.description, t.amount)) continue;
    const cur = paid.get(t.merchant) || { key: t.aliasOf || t.merchant, here: false, alone: 0, date: '' };
    paid.set(t.merchant, cur);
    if (partners.has(t.id)) { cur.here = true; continue; }
    if (couldTell(t.date)) cur.alone++;
    if (t.date >= cur.date) Object.assign(cur, { merchant: t.merchant, amount: round2(-t.amount), date: t.date });
  }
  return [...paid.values()]
    .filter((p) => p.date && (!p.here || p.alone >= 2) && diffDays(asOf, p.date) <= 45 && couldTell(p.date))
    .map(({ key, merchant, amount, date }) => ({ key, merchant, amount, date }));
}

/**
 * What each account took in from your other accounts: for a card, the
 * payments from checking. Removing the card leaves those payments counted as
 * transfers in checking, so the spending they paid for is counted nowhere;
 * the page says so before it removes anything.
 */
export function paidInto(pairs, accounts = []) {
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const out = new Map();
  for (const p of pairs) {
    const into = out.get(p.in.accountId) || { total: 0, count: 0, from: [] };
    into.total = round2(into.total + p.amount);
    into.count += 1;
    const from = names.get(p.out.accountId) || p.out.accountId;
    if (!into.from.includes(from)) into.from.push(from);
    out.set(p.in.accountId, into);
  }
  return out;
}
