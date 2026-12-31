// Moving home, or a mortgage passed to another company.
//
// A usual month is the middle one of the last three, so for months after a
// move it was a month at the old place: someone whose rent went from $1,650
// to $2,150 was told $129 a day was safe, $500 a month too much. And a part
// month paid first breaks the pattern a bill is known by, so the new rent
// wasn't expected at all, three payments in.

import { RENT_SIZED } from './checks.js';
import { addMonthsKeepDay, diffDays, median, monthKey, stepIn } from '../util.js';

const DEPOSIT = /\bDEP(OSIT)?\b/i;
/** Held by a landlord, or handed back by one: not a month's rent. */
const isDeposit = (t) => t.category === 'Housing' && DEPOSIT.test(String(t.description || ''));
const level = (amounts) => Math.max(...amounts) <= Math.min(...amounts) * 1.15;
/** How long after the old place's last payment a usual month still has it in. */
const RECENT = 130;

/**
 * Who you pay for your home now, when that changed: the old payee was paid
 * monthly, has missed a month, and another was paid from about then on.
 * Null when there was no move, or it isn't certain yet.
 */
export function homeNow(txns, asOf) {
  const by = new Map();
  let through = '';
  for (const t of txns) {
    if (t.date > asOf) continue;
    if (t.date > through) through = t.date;
    if (!(t.amount < 0) || t.category !== 'Housing' || isDeposit(t) || t.returnedOn) continue;
    by.set(t.merchant, [...(by.get(t.merchant) || []), t]);
  }
  if (by.size < 2) return null;
  const payees = [...by].map(([merchant, rows]) => ({ merchant, rows: rows.sort((a, b) => (a.date < b.date ? -1 : 1)) }));
  const paid = (t) => -t.amount;
  let found = null;
  for (const old of payees) {
    const last = old.rows.slice(-3);
    if (last.length < 3 || !level(last.map(paid)) || paid(last[2]) < RENT_SIZED) continue;
    if (last.slice(1).some((t, i) => { const gap = diffDays(t.date, last[i].date); return gap < 24 || gap > 38; })) continue;
    const left = last[2].date;
    // Five days for a payment that is only late.
    if (diffDays(through, addMonthsKeepDay(left, 1, Math.round(median(last.map((t) => +t.date.slice(8, 10)))))) < 5) continue;
    for (const now of payees) {
      if (now === old) continue;
      const from = diffDays(now.rows[0].date, left);
      if (from < -35 || from > 62 || diffDays(now.rows.at(-1).date, left) < 15) continue;
      // The first or second payment is often for part of a month.
      const lately = now.rows.slice(-3).map(paid);
      const amount = lately.length < 3 ? Math.max(...lately) : median(lately);
      if (amount < RENT_SIZED || amount < paid(last[2]) * 0.4 || amount > paid(last[2]) * 3) continue;
      const rows = now.rows.slice(now.rows.findIndex((t) => paid(t) >= amount * 0.9));
      if (!found || left > found.left) found = { from: old.merchant, to: now.merchant, was: paid(last[2]), amount, left, rows };
    }
  }
  return found;
}

/**
 * The same home for more or less: a rent put up in December was counted at the
 * old amount until February. One payment is enough to believe a rise; a fall
 * has to come twice, since it may be a part payment.
 */
export function rentStep(txns, asOf) {
  const by = new Map();
  for (const t of txns) {
    if (t.date > asOf || !(t.amount < 0) || t.category !== 'Housing' || isDeposit(t) || t.returnedOn) continue;
    by.set(t.merchant, [...(by.get(t.merchant) || []), t]);
  }
  let found = null;
  for (const [merchant, list] of by) {
    const rows = list.sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-8);
    const step = stepIn(rows.map((t) => ({ ...t, amount: -t.amount })));
    if (!step || step.was < RENT_SIZED || step.now > step.was * 1.6 || step.now < step.was * 0.5) continue;
    if (step.now < step.was && step.rows.length < 2) continue;
    if (rows.slice(1).some((t, i) => { const gap = diffDays(t.date, rows[i].date); return gap < 24 || gap > 38; })) continue;
    if (!found || step.left > found.left) found = { from: merchant, to: merchant, was: step.was, amount: step.now, left: step.left, rows: rows.slice(-step.rows.length) };
  }
  return found;
}

/**
 * The months behind this one as they would be at the new place, to tell a
 * usual month from. This month is left as it is.
 */
export function asIfHome(txns, home, asOf) {
  if (!home || diffDays(asOf, home.left) > RECENT) return txns;
  const current = monthKey(asOf);
  const months = new Set();
  const rest = txns.filter((t) => {
    const k = monthKey(t.date);
    if (k >= current) return true;
    months.add(k);
    return !(isDeposit(t) || (t.category === 'Housing' && (t.merchant === home.from || t.merchant === home.to)));
  });
  const last = home.rows.at(-1);
  const day = String(Math.min(28, +last.date.slice(8, 10))).padStart(2, '0');
  for (const k of months) rest.push({ ...last, id: `home:${k}`, date: `${k}-${day}`, amount: -home.amount });
  return rest;
}

/** Said beside the figures while it still changes them. */
export const homeChange = (home, asOf) => (home && diffDays(asOf, home.left) <= RECENT && Math.abs(home.amount - home.was) >= 5
  ? { name: home.to, amount: home.amount, was: home.was, since: home.rows[0].date, same: home.from === home.to } : null);
