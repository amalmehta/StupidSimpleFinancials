// Per-category budgets, with rollover and goals.
//
// The app has had one number — a single discretionary allowance — which
// answers "am I overspending?" but not "on what, and what was the plan?".
// Every serious budgeting product works per category, and the good ones carry
// the leftover forward: underspend on groceries becomes money you still have,
// and overspend is a hole you have to climb out of. That carry is the whole
// difference between a budget and a report.
//
// Budgets are stored per category, optionally per month, so changing this
// month's grocery budget does not rewrite history.

import { isEssential, isTransfer } from './categorize.js';
import { isMovedToSavings } from './report.js';
import { addMoney, subMoney, sumMoney } from '../money.js';
import { daysInMonth, lastMonths, monthKey, round2, today } from '../util.js';

/**
 * @typedef {object} CategoryBudget
 * @property {string} category
 * @property {number} amount      planned spend for a month
 * @property {boolean} rollover   carry leftover (and overspend) into next month
 * @property {string|null} from   'YYYY-MM' this amount takes effect from
 */

/** The budget in force for a category in a given month. */
export function budgetFor(budgets, category, month) {
  const candidates = (budgets || [])
    .filter((b) => b.category === category && (!b.from || b.from <= month))
    .sort((a, b) => String(b.from || '').localeCompare(String(a.from || '')));
  return candidates[0] || null;
}

export function budgetedCategories(budgets) {
  return [...new Set((budgets || []).map((b) => b.category))];
}

/**
 * Walk the budgeted months in order so rollover accumulates. Returns the
 * envelope state for `month`, plus the running carry for each category.
 *
 * Spend is taken from `monthlyByCategory`, a map of 'YYYY-MM' to category
 * totals, which the report already computes.
 */
export function runEnvelopes(budgets, monthlyByCategory, month, historyMonths = 12) {
  // Carry starts when the budget starts. Walking all of history would credit
  // a brand-new budget with a year of imaginary underspend — the envelope
  // would open with thousands in it on day one.
  const earliest = (budgets || [])
    .map((b) => b.from)
    .filter(Boolean)
    .sort()[0] || month;
  const months = lastMonths(month, historyMonths).filter((m) => m >= earliest);
  const carry = new Map();
  let state = [];

  for (const m of months) {
    const spentIn = monthlyByCategory.get(m) || {};
    state = [];
    for (const category of budgetedCategories(budgets)) {
      const plan = budgetFor(budgets, category, m);
      if (!plan) continue;
      const broughtForward = plan.rollover ? (carry.get(category) || 0) : 0;
      const available = addMoney(plan.amount, broughtForward);
      const spent = round2(spentIn[category] || 0);
      const remaining = subMoney(available, spent);

      state.push({
        category,
        budgeted: round2(plan.amount),
        broughtForward: round2(broughtForward),
        available: round2(available),
        spent,
        remaining,
        rollover: !!plan.rollover,
        essential: isEssential(category),
        overspent: remaining < 0,
        usedPct: available > 0 ? Math.round((spent / available) * 100) : (spent > 0 ? 100 : 0),
      });

      // Overspend carries forward as a negative, which is the point: the hole
      // has to be filled from somewhere, and pretending otherwise is how a
      // budget quietly stops meaning anything.
      carry.set(category, plan.rollover ? remaining : 0);
    }
  }

  state.sort((a, b) => b.budgeted - a.budgeted);
  return state;
}

/**
 * Envelope view for one month, with the pacing a month-in-progress needs:
 * being 60% through the grocery budget is fine on day 20 and not on day 3.
 */
export function buildBudget(report, budgets, asOf = today()) {
  const month = report.currentMonth;
  const byCategory = new Map(report.monthly.map((m) => [m.key, m.byCategory]));
  const envelopes = runEnvelopes(budgets, byCategory, month);

  const elapsed = report.elapsedDays;
  const total = report.totalDays;
  const throughMonth = elapsed / total;
  // How much of this category normally lands by this day of the month. Rent
  // leaves on the 1st, so prorating its budget would call it 300% ahead every
  // month; the paced baseline already knows the real shape.
  const paced = report.pacedBaseline?.monthsUsed >= 2 ? report.pacedBaseline.byCategory : null;
  const fullBaseline = report.baseline?.byCategory || {};

  for (const e of envelopes) {
    const normalByNow = paced?.[e.category];
    const shapeKnown = Number.isFinite(normalByNow) && (fullBaseline[e.category] || 0) > 0;
    // Share of the month's spending that has normally happened by now.
    const shape = shapeKnown
      ? Math.min(1, normalByNow / fullBaseline[e.category])
      : throughMonth;

    e.expectedByNow = round2(e.available * shape);
    e.pace = e.expectedByNow > 0 ? round2(e.spent / e.expectedByNow) : 0;
    e.projected = shape > 0 ? round2(e.spent / shape) : 0;
    e.pacedFromHistory = shapeKnown;
    // Pace alone is misleading for anything paid in a lump — rent leaves on
    // the 1st and would read as 300% ahead every month. Only call it ahead
    // when the projection actually overruns the envelope.
    const willOverrun = e.projected > e.available;
    e.status = e.remaining < 0 ? 'over'
      : (willOverrun && e.pace >= 1.25) ? 'ahead'
      : willOverrun ? 'tight'
      : 'ok';
    e.safePerDay = total > elapsed ? round2(Math.max(0, e.remaining) / (total - elapsed)) : 0;
  }

  const budgeted = sumMoney(envelopes, (e) => e.budgeted);
  const spent = sumMoney(envelopes, (e) => e.spent);
  const available = sumMoney(envelopes, (e) => e.available);

  // Anything spent outside a budgeted category is money the plan never saw.
  const unbudgeted = [];
  for (const [category, amount] of Object.entries(report.thisMonth.byCategory)) {
    if (isTransfer(category)) continue;
    if (envelopes.some((e) => e.category === category)) continue;
    unbudgeted.push({ category, amount: round2(amount), essential: isEssential(category) });
  }
  unbudgeted.sort((a, b) => b.amount - a.amount);

  return {
    month,
    configured: envelopes.length > 0,
    envelopes,
    unbudgeted,
    unbudgetedTotal: sumMoney(unbudgeted, (u) => u.amount),
    totals: {
      budgeted,
      available,
      spent,
      remaining: subMoney(available, spent),
      overspentCategories: envelopes.filter((e) => e.remaining < 0).length,
      daysLeft: total - elapsed,
    },
  };
}

/**
 * Savings goals: a target by a date, and whether the current pace gets there.
 * A goal tied to an account follows that account's balance, so it moves on
 * its own as money lands there; one that isn't uses the amount last entered.
 *
 * Pace is the average of the last three whole months. For a goal tied to an
 * account it is what that account took in, net; otherwise it is what moved
 * into savings (rows categorised Savings, counted from the side money left,
 * so a transfer seen from both accounts counts once). The monthly spending
 * totals can't supply this: savings moves are kept out of spending on purpose.
 *
 * @param {Array} goals         {id, name, target, saved, targetDate, accountId}
 * @param {Array} transactions  the visible rows
 * @param {Array} accounts      net worth's accounts: {id, name, signed, liability}
 */
export function buildGoals(goals, transactions = [], asOf = today(), accounts = []) {
  const whole = lastMonths(monthKey(asOf), 4).slice(0, 3);
  const firstDate = transactions.reduce((min, t) => (!min || t.date < min ? t.date : min), null);
  // A month before any data isn't a month of saving nothing.
  const covered = firstDate ? whole.filter((k) => k >= monthKey(firstDate)) : [];
  const perMonth = (pick) => {
    if (!covered.length) return 0;
    const inWindow = new Set(covered);
    let total = 0;
    for (const t of transactions) {
      if (t.hidden || !inWindow.has(monthKey(t.date))) continue;
      total = addMoney(total, pick(t));
    }
    return round2(total / covered.length);
  };
  const intoSavings = perMonth((t) => (isMovedToSavings(t) ? -t.amount : 0));
  const hasRows = new Set(transactions.map((t) => t.accountId));
  // Two goals on one account each counted its whole balance: an emergency
  // fund 70% there and a down payment with the same $20,874 toward it.
  const followers = new Map();
  for (const g of goals || []) {
    if (g.accountId) followers.set(g.accountId, [...(followers.get(g.accountId) || []), g.name]);
  }

  return (goals || []).map((g) => {
    const target = round2(Number(g.target) || 0);
    const account = g.accountId ? accounts.find((a) => a.id === g.accountId && !a.liability) : null;
    // An account that has gone (removed, or its balance unknown) falls back to
    // the last amount entered rather than reading as nothing saved.
    const follows = account && account.signed != null;
    // An account with no imported rows (a balance typed in by hand) has no
    // flow to read, so the savings transfers stand in for it.
    const observedMonthly = follows && hasRows.has(account.id)
      ? perMonth((t) => (t.accountId === account.id ? t.amount : 0))
      : intoSavings;
    const saved = follows ? round2(Math.max(0, account.signed)) : round2(Number(g.saved) || 0);
    const remaining = Math.max(0, subMoney(target, saved));
    const pct = target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0;

    let monthsNeeded = null;
    let onTrack = null;
    let requiredMonthly = null;
    if (g.targetDate) {
      const [ty, tm] = String(g.targetDate).slice(0, 7).split('-').map(Number);
      const [ny, nm] = asOf.slice(0, 7).split('-').map(Number);
      monthsNeeded = Math.max(0, (ty - ny) * 12 + (tm - nm));
      requiredMonthly = monthsNeeded > 0 ? round2(remaining / monthsNeeded) : remaining;
      onTrack = observedMonthly >= requiredMonthly;
    }

    return {
      ...g,
      target,
      saved,
      account: follows ? { id: account.id, name: account.name } : null,
      sharesWith: follows ? (followers.get(account.id) || []).filter((n) => n !== g.name) : [],
      accountMissing: !!g.accountId && !follows,
      remaining,
      pct,
      complete: remaining === 0 && target > 0,
      monthsNeeded,
      requiredMonthly,
      observedMonthly,
      onTrack,
      // At the current rate, when does it actually land?
      projectedMonths: observedMonthly > 0 ? Math.ceil(remaining / observedMonthly) : null,
    };
  });
}

/**
 * Suggest a starting budget from what someone actually spends, so the first
 * run is not a blank grid. The median of completed months is used rather than
 * the mean, so one unusual month does not set the plan.
 */
export function suggestBudgets(report) {
  const out = [];
  for (const [category, median] of Object.entries(report.baseline.byCategory)) {
    if (median <= 0) continue;
    if (isTransfer(category)) continue;
    out.push({
      category,
      amount: round2(Math.ceil(median / 5) * 5), // a round-ish number
      rollover: !isEssential(category),
      // Effective from this month, so a new budget starts with an empty
      // envelope rather than inheriting credit it never earned.
      from: report.currentMonth,
      suggested: true,
    });
  }
  out.sort((a, b) => b.amount - a.amount);
  return out;
}

export { daysInMonth, monthKey };
