// Money that leaves the bank on a day that can be known and isn't spending:
// the next card payment, and transfers you make regularly.
//
// A card payment isn't spending (what was bought is counted already), so no list of bills
// had it. But it is often the most that leaves in a month, and "$26,969 left by
// payday, Jan 15" said nothing of the $2,171 going to Citi the day before.

import { isAdvance, isCardPaymentSent, isTransfer, lenderOf } from './categorize.js';
import { creditIds, transferPartners } from './transfers.js';
import { buildUpcoming } from './insights.js';
import { couldTake, hasCash, normalizeAccount } from './networth.js';
import { detectRecurring, nextOnCadence } from './recurring.js';
import { addMoney } from '../money.js';
import { addDays, addMonthsKeepDay, diffDays, median, round2, today } from '../util.js';

const TIMES = 3;       // paid this many times running before the next is expected
// A purchase can post after the statement closes, so a bill and what was bought
// by then differ a little. At 10% the wrong closing day begins to fit.
const FITS = 0.06;
const LATE_DAYS = 7;   // past its day by more than this, it isn't coming as expected

/** The last day a statement closing on day `n` of the month closed before `date`. */
function closedBefore(date, n) {
  const same = addMonthsKeepDay(date, 0, n);
  return same < date ? same : addMonthsKeepDay(date, -1, n);
}

/**
 * What the card's next bill comes to, from its own rows. Nobody tells us the
 * day its statement closes, so it is the day that explains the last three
 * payments: what was bought in the month up to it is what was then paid.
 * @returns {{sum: number, closed: boolean}|null} null when no day does, as when a
 *   bill isn't paid in full; not `closed` when there may be more to come on it
 */
function billFrom(rows, payments, next) {
  if (!rows.length) return null;
  const from = rows[0].date;
  const to = rows[rows.length - 1].date;
  const bill = (date, n) => {
    const close = closedBefore(date, n);
    const open = addMonthsKeepDay(close, -1, n);
    let sum = 0;
    for (const t of rows) if (t.date > open && t.date <= close) sum = addMoney(sum, -t.amount);
    return { open, close, sum };
  };
  let best = null;
  for (let n = 1; n <= 31; n++) {
    // The first month here may be cut short, so it proves nothing.
    const tried = payments.map((p) => ({ paid: p.amount, ...bill(p.date, n) })).filter((b) => b.open >= addDays(from, -1));
    if (tried.length < 2) continue;
    const off = Math.max(...tried.map((b) => Math.abs(b.sum - b.paid) / b.paid));
    // A bill is due about 25 days after it closes, which settles a tie.
    const far = Math.abs(diffDays(next, closedBefore(next, n)) - 25);
    if (off <= FITS && (!best || off < best.off - 1e-9 || (off <= best.off + 1e-9 && far < best.far))) best = { n, off, far };
  }
  if (!best) return null;
  const b = bill(next, best.n);
  return b.sum > 0 ? { sum: b.sum, closed: b.close <= to } : null;
}

/**
 * The next payment to each card paid once a month from a bank account here.
 * @returns {Array<{accountId: string|null, merchant: string, amount: number, date: string, inDays: number, from: 'bought'|'usual'}>}
 *   soonest first; `accountId` is the card's when it is here, and `from` says whether
 *   the amount is what was bought or what is usually paid
 */
export function cardPayments(transactions, accounts, asOf = today()) {
  const cards = new Set(creditIds(accounts));
  const partners = transferPartners(transactions);
  const sent = transactions.filter((t) => t.amount < 0 && isTransfer(t.category) && !cards.has(t.accountId)
    && (cards.has(partners.get(t.id)?.accountId) || isCardPaymentSent(t.description, t.amount)));
  // The newest payment may be in before the card's side of it. The bank words
  // it as it always has, so it goes to the one card those words have paid.
  const paid = new Map();
  for (const t of sent) {
    const card = partners.get(t.id)?.accountId;
    if (card) paid.set(t.merchant, (paid.get(t.merchant) || new Set()).add(card));
  }
  const byCard = new Map();
  for (const t of sent) {
    const known = paid.get(t.merchant);
    const accountId = partners.get(t.id)?.accountId || (known?.size === 1 ? [...known][0] : null);
    const key = accountId || t.merchant;
    const cur = byCard.get(key) || { accountId, merchant: t.merchant, payments: [] };
    cur.payments.push({ date: t.date, amount: round2(-t.amount) });
    byCard.set(key, cur);
  }

  const out = [];
  for (const { accountId, merchant, payments } of byCard.values()) {
    payments.sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = payments.slice(-TIMES);
    if (last.length < TIMES || last.some((p, i) => i && Math.abs(diffDays(p.date, last[i - 1].date) - 30.4) > 7)) continue;
    const dayOfMonth = Math.round(median(last.map((p) => +p.date.slice(8, 10))));
    const due = nextOnCadence({ cadence: 'monthly', cadenceDays: 30, dayOfMonth }, last[TIMES - 1].date);
    if (diffDays(asOf, due) > LATE_DAYS) continue;
    const date = due < asOf ? asOf : due; // past its day, and not seen to leave yet
    const rows = accountId ? transactions.filter((t) => t.accountId === accountId && !isTransfer(t.category)) : [];
    const usual = round2(median(last.map((p) => p.amount)));
    // A bill still open comes to its usual, or what is on it already if that is more.
    const bill = billFrom(rows, last, due);
    const bought = bill && (bill.closed || bill.sum >= usual);
    out.push({
      accountId, merchant, date, inDays: diffDays(date, asOf),
      amount: bought ? bill.sum : usual,
      from: bought ? 'bought' : 'usual',
    });
  }
  return out.sort((a, b) => a.inDays - b.inDays);
}

/**
 * Borrowed from a cash-advance app and not paid back yet. The day and the
 * amount go by how earlier ones went: EarnIn two days on, Dave nine days on
 * and $5 more. A first advance has nothing to go by, so nothing is said.
 * @returns {Array<{merchant, name, accountId, amount, date, inDays, owed}>} soonest first
 */
export function advancesOwed(transactions, asOf = today()) {
  const by = new Map();
  for (const t of transactions) {
    const name = t.date <= asOf && isTransfer(t.category) && lenderOf(t.description);
    if (name) by.set(name, [...(by.get(name) || []), t]);
  }
  const out = [];
  for (const [name, list] of by) {
    list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.amount - b.amount));
    const past = [];
    let open = null;
    for (const t of list) {
      if (t.amount > 0) open = { sum: addMoney(open?.sum || 0, t.amount), row: t };
      else if (open) { past.push({ days: diffDays(t.date, open.row.date), times: -t.amount / open.sum }); open = null; }
    }
    if (!open || !past.length) continue;
    const due = addDays(open.row.date, Math.round(median(past.map((p) => p.days))));
    if (diffDays(asOf, due) > LATE_DAYS) continue;
    const date = due < asOf ? asOf : due;
    out.push({ merchant: open.row.merchant, name, accountId: open.row.accountId, amount: round2(open.sum * Math.max(1, median(past.map((p) => p.times)))), date, inDays: diffDays(date, asOf), owed: true });
  }
  return out.sort((a, b) => a.inDays - b.inDays);
}

/**
 * Transfers you make regularly to somewhere that isn't checking or savings
 * here: $1,000 to Fidelity on the 1st isn't spending, but it won't be there on
 * payday. The same amount in the same words, on a rhythm, three times or more.
 * `away` when it goes to an account that isn't here at all, as far as the rows can say.
 * @returns {Array<{merchant, category, accountId, amount, date, inDays, away}>} those due in 30 days, soonest first
 */
export function regularMoves(transactions, accounts, asOf = today(), seen = new Map()) {
  // Only what "left by payday" starts from can be taken off it.
  const cash = accounts.filter((a) => hasCash(a) && Number.isFinite(a.balance));
  const own = new Map(cash.map((a) => [a.id, a]));
  const cards = new Set(creditIds(accounts));
  const partners = transferPartners(transactions);
  // Between your own checking and savings nothing leaves: known by the other
  // side of it, or by the last four digits when that side isn't in yet.
  const stays = (t) => own.has(partners.get(t.id)?.accountId)
    || cash.some((a) => { const last4 = a.id !== t.accountId && String(a.name || '').match(/(\d{4})$/)?.[1]; return last4 && String(t.description || '').includes(last4); });
  // An account here with no rows can't show what arrives, so it may be the one.
  const active = new Set(transactions.map((t) => t.accountId));
  const quiet = accounts.filter((a) => !active.has(a.id)).map(normalizeAccount);
  const series = new Map();
  const staying = new Set();
  for (const t of transactions) {
    if (t.amount >= 0 || !own.has(t.accountId) || !isTransfer(t.category) || cards.has(partners.get(t.id)?.accountId) || isCardPaymentSent(t.description, t.amount) || isAdvance(t.description)) continue;
    const key = `${t.accountId}|${t.merchant}|${Math.round(-t.amount * 100)}`;
    if (stays(t)) staying.add(key);
    series.set(key, [...(series.get(key) || []), t]);
  }
  const rows = [...series].filter(([key]) => !staying.has(key))
    // Transfers are passed over when looking for bills, so here they go by another name.
    .flatMap(([key, list]) => list.map((t) => ({ ...t, merchant: key, category: 'Other' })));
  const known = detectRecurring(rows, asOf, seen).filter((r) => r.count >= TIMES);
  return buildUpcoming(known, asOf, 30).items.map((i) => {
    const list = series.get(i.merchant);
    const { merchant, category, accountId } = list.at(-1);
    return { away: !list.some((t) => partners.has(t.id)) && !quiet.some((a) => couldTake(a, list.at(-1).description)), merchant, category, accountId, amount: i.amount, date: i.date, inDays: i.inDays };
  });
}
