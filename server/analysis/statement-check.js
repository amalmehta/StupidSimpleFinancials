// Does the app have what the statement has?
//
// Everything on the Overview rests on the files being complete, and nothing
// said whether they were. This adds up one account over the statement's own
// dates and, when the two differ, looks for the difference among the usual
// reasons before leaving you to look.

import { sumMoney } from '../money.js';
import { addDays, diffDays, round2 } from '../util.js';

const same = (a, b) => Math.abs(a - b) < 0.005;
/** Close enough that no month's picture changes: the project's own yardstick. */
export const CLOSE_ENOUGH = 50;

/**
 * @param {Array} rows   every row of the account, as the bank sent them
 * @param {{from: string, to: string, total: number}} statement
 * @returns {{have, count, diff, verdict, reasons: Array<{kind, ...}>}}
 *   diff is what the app has over the statement; reasons only when it isn't exact
 */
export function checkStatement(rows, { from, to, total }) {
  const out = rows.filter((t) => t.amount < 0);
  const inside = out.filter((t) => t.date >= from && t.date <= to);
  const have = sumMoney(inside, (t) => -t.amount);
  const diff = round2(have - total);
  const verdict = same(diff, 0) ? 'match' : Math.abs(diff) <= CLOSE_ENOUGH ? 'close' : 'off';
  const reasons = [];
  const say = (t) => ({ date: t.date, description: t.description, amount: round2(-t.amount) });
  if (verdict !== 'match') {
    const gap = Math.abs(diff);
    // Fees and interest have a line of their own on a card statement.
    const fees = inside.filter((t) => t.category === 'Fees' || /INTEREST CHARGE|LATE FEE|ANNUAL (MEMBERSHIP )?FEE/i.test(t.description));
    const transfers = inside.filter((t) => t.category === 'Transfer' || t.category === 'Savings');
    const sum = (list) => sumMoney(list, (t) => -t.amount);
    if (diff > 0) {
      if (fees.length && same(sum(fees), gap)) reasons.push({ kind: 'fees', amount: gap });
      if (transfers.length && same(sum(transfers), gap)) reasons.push({ kind: 'transfers', amount: gap });
      const edge = inside.filter((t) => same(-t.amount, gap));
      const twice = edge.length > 1 && edge.find((t, i) => edge.some((u, j) => j > i && u.description === t.description && Math.abs(diffDays(u.date, t.date)) <= 3));
      if (twice) reasons.push({ kind: 'twice', ...say(twice) });
      else if (edge.length) reasons.push({ kind: 'extra', ...say(edge.at(-1)) });
      for (const [kind, day] of [['first-day', from], ['last-day', to]]) {
        const onDay = inside.filter((t) => t.date === day);
        if (onDay.length && same(sum(onDay), gap)) reasons.push({ kind, date: day, count: onDay.length });
      }
    } else {
      // Bought on the last day, posted after: the statement and the file can
      // put one purchase in different months.
      const near = out.filter((t) => (t.date < from && t.date >= addDays(from, -5)) || (t.date > to && t.date <= addDays(to, 5)));
      const just = near.find((t) => same(-t.amount, gap));
      if (just) reasons.push({ kind: 'just-outside', ...say(just) });
      const dates = rows.map((t) => t.date).sort();
      if (!dates.length || dates[0] > from) reasons.push({ kind: 'starts-late', date: dates[0] || null });
      if (dates.length && dates.at(-1) < to) reasons.push({ kind: 'ends-early', date: dates.at(-1) });
    }
  }
  return { have, count: inside.length, diff, verdict, reasons };
}
