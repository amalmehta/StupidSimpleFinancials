// The reports a person actually asks for: where did it all go, what is coming,
// and is this month unusual compared with the same month last year.
//
// The dashboard answers "this month versus normal" well. What it has never
// answered is anything across a year, anything forward-looking, or anything
// at the level of a single merchant.

import { isEssential, isTransfer } from './categorize.js';
import { isSpend, isEarning, isMovedToSavings, spendDate, spendOf } from './report.js';
import { hasCash } from './networth.js';
import { nextOnCadence } from './recurring.js';
import { addMoney, sumMoney } from '../money.js';
import {
  addDays, addMonthsKeepDay, dayNumber, diffDays, lastMonths, median, monthKey, monthLabel, monthLabelShort, monthStart, round2, today,
} from '../util.js';

/**
 * The first month pay could be seen in, when spending starts before it: a
 * card's file from September and the bank's from October made a month of
 * spending with no pay, and "you spent $98 more than came in". Null when
 * every month can be compared.
 */
function comparableFrom(txns) {
  const paid = new Set(txns.filter(isEarning).map((t) => t.accountId || ''));
  if (!paid.size) return null;
  let first = null, pay = null;
  for (const t of txns) {
    if (!first || t.date < first) first = t.date;
    if (paid.has(t.accountId || '') && (!pay || t.date < pay)) pay = t.date;
  }
  if (monthKey(pay) === monthKey(first)) return null;
  // From partway through a month, the next is the first whole one.
  return Number(pay.slice(8, 10)) <= 7 ? monthKey(pay) : monthKey(addDays(monthStart(monthKey(pay)), 32));
}

/**
 * The day Reports is worked out to. In a month's first week that is the end
 * of the month before: on January 1 an empty January pushed out the January
 * before it, so "kept $29,590 over 12 months" sat above a year in review
 * saying $31,679. With under three finished months, every day counts.
 */
export function reportsThrough(txns, asOf = today()) {
  if (Number(asOf.slice(8, 10)) > 7) return asOf;
  const first = txns.reduce((m, t) => (!m || t.date < m ? t.date : m), null);
  const [, , third] = lastMonths(monthKey(asOf), 4).reverse().slice(1);
  return first && monthKey(first) <= third ? addDays(monthStart(monthKey(asOf)), -1) : asOf;
}

/**
 * Cash flow: income against spending, month by month, with the net. This is
 * the shape of a year that a single month's dashboard cannot show.
 */
export function buildCashFlow(txns, months = 12, asOf = today()) {
  // Months before the first row are not months of earning and spending
  // nothing: seven months of history read as "$20,504 over 12 months" with
  // five empty bars in front.
  const first = txns.reduce((m, t) => (!m || t.date < m ? t.date : m), null);
  const keys = lastMonths(monthKey(asOf), months).filter((k) => first && k >= monthKey(first));
  const index = new Map(keys.map((k) => [k, { month: k, label: monthLabelShort(k), income: 0, spend: 0, net: 0, saved: 0 }]));

  for (const t of txns) {
    const row = index.get(monthKey(spendOf(t) ? spendDate(t) : t.date));
    if (!row) continue;
    if (isEarning(t)) row.income = addMoney(row.income, t.amount);
    else if (spendOf(t)) row.spend = addMoney(row.spend, spendOf(t));
    else if (isMovedToSavings(t)) row.saved = addMoney(row.saved, Math.abs(t.amount));
  }
  for (const row of index.values()) if (row.spend < 0) row.spend = 0;
  const series = keys.map((k) => {
    const row = index.get(k);
    row.net = round2(row.income - row.spend);
    row.savingsRate = row.income > 0 ? Math.round(((row.income - row.spend) / row.income) * 100) : null;
    return row;
  });

  // The month in progress has its paychecks and only part of its spending,
  // so it flatters any average or "best": those use whole months when there
  // are some.
  const current = monthKey(addDays(asOf, 1)) === monthKey(asOf) ? monthKey(asOf) : null;
  const whole = series.filter((s) => s.month !== current);
  const judged = whole.length ? whole : series;
  const from = comparableFrom(txns);
  const both = from ? series.filter((s) => s.month >= from) : series;
  const cut = both.length > 0 && both.length < series.length;
  return {
    series,
    months: series.length,
    wholeMonths: whole.length,
    totals: {
      income: sumMoney(series, (s) => s.income),
      spend: sumMoney(series, (s) => s.spend),
      net: sumMoney(cut ? both : series, (s) => s.net),
      // Of the pay in those same months. An average of each month's rate said
      // "kept $1,718, -7%" when one paycheck fell a day into the next month.
      netRate: (() => { const pay = sumMoney(cut ? both : series, (s) => s.income); return pay > 0 ? Math.round((sumMoney(cut ? both : series, (s) => s.net) / pay) * 100) : null; })(),
      // Set when earlier months had spending and no way to see the pay.
      netFrom: cut ? monthLabel(from) : null,
      // How much of what was kept went on to savings or a brokerage: the
      // $500 a month to Fidelity, counted once from the bank's side.
      saved: sumMoney(series, (s) => s.saved),
      bestMonth: judged.reduce((a, b) => (b.net > (a?.net ?? -Infinity) ? b : a), null),
      worstMonth: judged.reduce((a, b) => (b.net < (a?.net ?? Infinity) ? b : a), null),
    },
  };
}

/**
 * This period against the same period a year ago — the comparison that tells
 * you whether life got more expensive or you did.
 */
export function buildComparison(txns, month, asOf = today()) {
  const [y, m] = month.split('-').map(Number);
  const priorKey = `${y - 1}-${String(m).padStart(2, '0')}`;
  // Only compare the part of the month that has actually happened.
  const throughDay = month === monthKey(asOf) ? Number(asOf.slice(8, 10)) : 31;

  const bucket = (key) => {
    const rows = txns.filter((t) => monthKey(spendDate(t)) === key && Number(spendDate(t).slice(8, 10)) <= throughDay);
    const byCategory = new Map();
    for (const t of rows) {
      if (!spendOf(t)) continue;
      byCategory.set(t.category, addMoney(byCategory.get(t.category) || 0, spendOf(t)));
    }
    for (const [cat, amt] of byCategory) if (amt <= 0) byCategory.delete(cat);
    return {
      key,
      label: monthLabel(key),
      spend: Math.max(0, sumMoney(rows, spendOf)),
      income: sumMoney(rows.filter(isEarning), (t) => t.amount),
      byCategory,
      count: rows.filter(isSpend).length,
    };
  };

  const now = bucket(month);
  const prior = bucket(priorKey);
  // Whether last year's month is here to compare with. History that starts
  // partway through it is not the whole month; and a month that is here, with
  // nothing bought in its first days, is not missing.
  const first = txns.reduce((min, t) => (!min || t.date < min ? t.date : min), null);
  const reached = !!first && first <= `${priorKey}-${String(Math.min(throughDay, 7)).padStart(2, '0')}`;
  if (!prior.count || !reached) return { available: false, month, priorKey, throughDay, reached };

  const categories = [...new Set([...now.byCategory.keys(), ...prior.byCategory.keys()])]
    .map((category) => {
      const a = now.byCategory.get(category) || 0;
      const b = prior.byCategory.get(category) || 0;
      return {
        category,
        now: round2(a),
        then: round2(b),
        delta: round2(a - b),
        pct: b > 0 ? Math.round(((a - b) / b) * 100) : (a > 0 ? null : 0),
      };
    })
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  return {
    available: true,
    throughDay,
    now: { label: now.label, spend: now.spend, income: now.income },
    then: { label: prior.label, spend: prior.spend, income: prior.income },
    delta: round2(now.spend - prior.spend),
    pct: prior.spend > 0 ? Math.round(((now.spend - prior.spend) / prior.spend) * 100) : null,
    categories,
    risers: categories.filter((c) => c.delta > 0).slice(0, 5),
    fallers: categories.filter((c) => c.delta < 0).slice(0, 5),
  };
}

// A bill can leave a few days after its day, over a weekend or a holiday.
const lateDays = (r) => (r.cadenceDays >= 28 ? 5 : 2);

/**
 * What is coming. Known recurring charges projected forward, so "can I afford
 * this?" accounts for the rent that has not left yet. One whose day has just
 * passed is still coming until it is seen to leave: due the 28th and not in by
 * the 29th, $1,850 of rent used to drop out. Its `inDays` is below zero.
 */
export function buildUpcoming(recurring, asOf = today(), days = 30) {
  const horizon = addDays(asOf, days);
  const items = [];

  for (const r of recurring) {
    if (r.flags?.some((f) => f.type === 'lapsed')) continue;
    // Walk the cadence forward from the last charge until past the horizon.
    let next = r.nextExpected;
    let guard = 0;
    while (next <= horizon && guard++ < 40) {
      if (next >= asOf || r.notIn || diffDays(asOf, next) <= lateDays(r)) {
        items.push({
          merchant: r.merchant,
          accountId: r.accountId,
          category: r.category,
          amount: r.typicalAmount,
          date: next,
          inDays: diffDays(next, asOf),
          cadence: r.cadence,
          essential: r.essential,
          variable: r.variable,
          confidence: r.confidence,
        });
      }
      next = nextOnCadence(r, next);
    }
  }

  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    from: asOf,
    to: horizon,
    items,
    total: sumMoney(items, (i) => i.amount),
    essential: sumMoney(items.filter((i) => i.essential), (i) => i.amount),
    nextSevenDays: sumMoney(items.filter((i) => i.inDays <= 7), (i) => i.amount),
  };
}

/**
 * Of what comes in on a rhythm, what is pay. $11 of savings interest on the
 * 31st made that "payday": the sum stopped there, a day before the rent. Pay is
 * at least a tenth of what usually comes in, whether that repeats or not.
 */
/**
 * A new job's next payday. Pay is known from its third time; with the old job
 * paying as often, two are enough to say when the next one is.
 */
export function withNewJob(income, report, asOf = today()) {
  const c = report.affordability?.payChange;
  if (!c || c.count < 2 || c.from === c.merchant || income.some((r) => r.merchant === c.merchant)) return income;
  const every = [7, 14].find((n) => Math.abs(c.days - n) <= 1);
  if (!every || diffDays(asOf, c.last) > every + 5) return income;
  return [...income, { merchant: c.merchant, accountId: c.into, typicalAmount: c.each, cadence: every === 7 ? 'weekly' : 'biweekly', cadenceDays: every, nextExpected: addDays(c.last, every), flags: [] }];
}

export function paydays(income, report = {}) {
  const monthly = (r) => (r.typicalAmount || 0) * (30.4 / (r.cadenceDays || 30.4));
  const usual = Math.max(report.baseline?.income || 0, ...income.map(monthly));
  return income.filter((r) => monthly(r) >= usual / 10);
}

/**
 * Will the money last until the next payday?
 *
 * Balance today, minus the bills known to be coming, minus normal day-to-day
 * spending, against the date income usually arrives. This is the question the
 * app's own alerts imply it can answer and never actually did.
 *
 * @param {Array} cards  the next payment to each card, from cardPayments(). What
 *   is bought on those leaves the bank in the payment, so the report, bills and
 *   upcoming given with them are of the other accounts alone.
 * @param {Array} moves  regular transfers out, from regularMoves()
 * @param {Array} advances  borrowed and due back, from advancesOwed()
 * @param {number} paidBack  what people pay you back in a usual month, already off `report`'s spending and not off the bills
 * @param {Array} income every deposit that repeats; paydays() says which of them is pay
 */
export function buildRunway(accounts, upcoming, report, income, asOf = today(), bills = [], cards = [], moves = [], advances = [], paidBack = 0) {
  const pay = paydays(income, report);
  const liquid = accounts
    .filter(hasCash)
    .filter((a) => Number.isFinite(a.balance));
  const available = sumMoney(liquid, (a) => a.balance);
  // A balance newer than the rows (typed in today, or the bank's own) has
  // what came and went before it already, whether or not the rows show it.
  const dated = new Map(accounts.map((a) => [a.id, a]));
  const inBalance = ({ accountId }, on) => {
    const a = dated.get(accountId);
    const rowsTo = a && (a.balanceByHand ? a.lastActivity : a.lastSeen);
    return on < asOf && !!a?.balanceDate && a.balanceDate >= on && !!rowsTo && rowsTo < on;
  };

  // Pay due today and not in yet is counted, and the question becomes the
  // payday after it: "left by payday, today" was only today's balance, with
  // tomorrow's rent left out.
  const dueToday = pay.filter((r) => r.nextExpected === asOf);
  const incomeToday = sumMoney(dueToday, (r) => r.typicalAmount || 0);
  // So is pay due since the last download: the bills due since then come off.
  let incomeSince = 0;
  const ahead = pay
    .map((r) => {
      let on = r.nextExpected;
      while (on && (on === asOf || (r.notIn && on < asOf))) {
        if (on < asOf && !inBalance(r, on)) incomeSince = addMoney(incomeSince, r.typicalAmount || 0);
        on = nextOnCadence(r, on);
      }
      return { on, amount: r.typicalAmount ?? 0, into: r.accountId };
    })
    .filter((p) => p.on && p.on > asOf)
    .sort((a, b) => (a.on < b.on ? -1 : 1));
  const nextIncome = ahead[0]?.on || null;

  const daysToIncome = nextIncome ? diffDays(nextIncome, asOf) : null;
  const expectedIncome = ahead[0]?.amount ?? 0;

  // Day-to-day spending: a usual month, less the bills counted by date below.
  // It was the non-essentials alone, which left out groceries and gas and
  // counted every subscription twice. Yearly charges aren't in a usual month.
  const monthly = bills.filter((b) => b.cadenceDays <= 35);
  const dailyVariable = round2(Math.max(0, (report.baseline.spend || 0) + paidBack - sumMoney(monthly, (b) => b.monthlyCost)) / 30);
  // A shop you go back to is everyday spending, not a bill with a date.
  const billed = new Set(bills.map((b) => b.merchant));

  const horizonDays = daysToIncome ?? 30;
  const billsBefore = sumMoney(
    upcoming.items.filter((i) => i.inDays <= horizonDays && billed.has(i.merchant) && !inBalance(i, i.date)),
    (i) => i.amount,
  );
  const variableBefore = round2(dailyVariable * horizonDays);
  const cardsBefore = sumMoney(cards.filter((c) => c.inDays <= horizonDays), (c) => c.amount);
  const movesBefore = sumMoney(moves.filter((m) => m.inDays <= horizonDays && !inBalance(m, m.date)), (m) => m.amount);
  const owedBefore = sumMoney(advances.filter((a) => a.inDays <= horizonDays), (a) => a.amount);
  const projected = round2(available + incomeToday + incomeSince - billsBefore - cardsBefore - movesBefore - owedBefore - variableBefore);

  // A card's balance is spent already, and usually paid out of the same money.
  // One whose next payment is known is said by that payment instead.
  const forecast = new Set(cards.map((c) => c.accountId));
  const others = accounts.filter((a) => /credit/i.test(String(a.kind || a.type || '')) && !forecast.has(a.id));
  const owedOnCards = sumMoney(others.filter((a) => Number.isFinite(a.balance) && a.balance < 0), (a) => -a.balance);

  // Pay lands in an account whose balance isn't known: what's in the others
  // can't answer for it. A closed Chase's $0 said "$3,415 short" to someone
  // with $28,000 at Citi.
  const paidInto = ahead[0] && dated.get(ahead[0].into);
  const needs = paidInto && hasCash(paidInto) && !Number.isFinite(paidInto.balance) ? paidInto.name : null;

  return {
    available,
    accountsCounted: liquid.length,
    owedOnCards,
    cardsUnknown: others.some((a) => !Number.isFinite(a.balance)),
    nextIncome,
    daysToIncome,
    incomeToday,
    incomeSince,
    expectedIncome: round2(expectedIncome),
    billsBefore,
    cardsBefore,
    movesBefore,
    owedBefore,
    paidBack,
    variableBefore,
    dailyVariable,
    projected,
    shortfall: projected < 0 ? round2(-projected) : 0,
    tight: projected >= 0 && projected < variableBefore * 0.5,
    // No balance means no runway — say so rather than implying zero.
    known: liquid.length > 0 && !needs,
    needs,
  };
}

/**
 * The first day of the last n months. In 180 days, six months lost up to four
 * of theirs: from Dec 29, rent paid on Jul 1 was left out, and five rents
 * over six months read as $1,542 a month for $1,850.
 */
const monthsBack = (asOf, n) => addDays(addMonthsKeepDay(asOf, -n), 1);

/**
 * Which days of the week cost the most, in day-to-day spending: the kind a
 * habit can change. Rent, bills and subscriptions are left out (they land
 * on whatever weekday the 1st falls, so two Tuesday rent days made "Tuesday"
 * the expensive day). Groceries, gas and the like stay: you choose the day
 * you shop, and leaving them out made a week of spending look like $57 when
 * the weekly shop alone was $100. So is any single purchase big enough to be flagged
 * as large, which would crown the day a laptop was bought. A day is named
 * only when it stands clear of a typical day; otherwise the week is even.
 *
 * @param {object} opts  largeAt: the large-purchase threshold, 0 for none
 */
// Spending whose day a due date sets, not you.
const DUE_ON_A_DATE = new Set(['Housing', 'Utilities', 'Insurance', 'Debt', 'Card bills', 'Childcare', 'Taxes', 'Fees', 'Subscriptions']);

export function buildWeekdayPattern(txns, months = 6, asOf = today(), { largeAt = 0 } = {}) {
  const since = monthsBack(asOf, months);
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const days = names.map((name) => ({ name, total: 0, count: 0 }));
  const leftOut = { bills: 0, large: 0, largeCount: 0 };
  let first = null;

  for (const t of txns) {
    if (t.hidden || t.date < since || t.date > asOf) continue;
    if (!first || t.date < first) first = t.date;
    // A purchase given back in full was never spent on any day of the week.
    if (!isSpend(t) || t.returnedOn) continue;
    const amt = Math.abs(t.amount);
    if (DUE_ON_A_DATE.has(t.category)) { leftOut.bills = addMoney(leftOut.bills, amt); continue; }
    if (largeAt > 0 && amt >= largeAt) {
      leftOut.large = addMoney(leftOut.large, amt);
      leftOut.largeCount++;
      continue;
    }
    // dayNumber is days since a Thursday epoch, so shift to a Sunday base.
    const dow = (((dayNumber(t.date) + 4) % 7) + 7) % 7;
    days[dow].total = addMoney(days[dow].total, amt);
    days[dow].count++;
  }

  // Weeks actually covered: six months of window over two months of data is
  // two months, or every figure reads a third of what it is.
  const spanDays = first ? dayNumber(asOf) - dayNumber(first) + 1 : 0;
  const weeks = Math.max(1, Math.round(spanDays / 7));
  for (const d of days) {
    d.perWeek = round2(d.total / weeks);
    d.average = d.count ? round2(d.total / d.count) : 0;
  }
  const top = days.reduce((a, b) => (b.total > a.total ? b : a), days[0]);
  const sorted = days.map((d) => d.perWeek).sort((a, b) => a - b);
  const typical = sorted[3];
  // A quarter above a typical day is a pattern; a few dollars is noise.
  const peak = top.total > 0 && top.perWeek >= typical * 1.25 ? top : null;
  return {
    days,
    peak,
    typicalPerWeek: typical,
    perWeek: round2(sumMoney(days, (d) => d.total) / weeks),
    weeks,
    months,
    leftOut,
  };
}

/**
 * Merchants ranked by what they cost over a longer window than one month.
 * Totals count as the months do (spendOf, spendDate): a TV taken back to Best
 * Buy ranked it third at $900, and Amazon kept the $45.20 it refunded, while
 * the year in review beside it had both netted out. Visits and the typical
 * amount are the purchases that stayed bought.
 */
export function buildMerchantTrends(txns, months = 6, asOf = today()) {
  const since = monthsBack(asOf, months);
  const byMerchant = new Map();

  for (const t of txns) {
    const amt = spendOf(t);
    if (!amt || spendDate(t) < since || spendDate(t) > asOf) continue;
    const m = byMerchant.get(t.merchant) || {
      merchant: t.merchant, category: t.category, total: 0, count: 0, first: null, last: null, amounts: [],
    };
    m.total = addMoney(m.total, amt);
    if (isSpend(t) && !t.returnedOn) {
      m.count++;
      m.amounts.push(Math.abs(t.amount));
      if (!m.first || t.date < m.first) m.first = t.date;
      if (!m.last || t.date > m.last) m.last = t.date;
      m.category = t.category;
    }
    byMerchant.set(t.merchant, m);
  }

  return [...byMerchant.values()]
    .filter((m) => m.total > 0 && m.count > 0)
    .map((m) => ({
      merchant: m.merchant,
      category: m.category,
      total: m.total,
      count: m.count,
      // What a visit usually costs: the purchases, before any refund.
      average: round2(sumMoney(m.amounts, (a) => a) / m.count),
      median: round2(median(m.amounts)),
      perMonth: round2(m.total / months),
      first: m.first,
      last: m.last,
    }))
    .sort((a, b) => b.total - a.total);
}

/** The year, summarised the way people want to read it in December. */
/**
 * Which year the review opens on. The year running, except in January: on
 * New Year's Day it read "No spending recorded in 2027" and hid the year just
 * finished, which is the one worth looking back on then. Also any time the
 * running year has nothing in it yet but the one before does.
 */
export function defaultReviewYear(txns, asOf = today()) {
  const year = Number(String(asOf).slice(0, 4));
  const spentIn = (y) => txns.some((t) => isSpend(t) && t.date.startsWith(String(y)));
  const january = String(asOf).slice(5, 7) === '01';
  if ((january || !spentIn(year)) && spentIn(year - 1)) return year - 1;
  return year;
}

export function buildYearReview(txns, year, asOf = today()) {
  // Every year there is spending in, newest first, so earlier years can be
  // looked back on rather than only the current one.
  const years = [...new Set(txns.filter(isSpend).map((t) => Number(t.date.slice(0, 4))))].sort((a, b) => b - a);
  const inYear = (d) => d.startsWith(String(year));
  const rows = txns.filter((t) => inYear(t.date));
  // Purchases, for counting and for the biggest one; one given back in full
  // (matchReturns) was never bought.
  const spend = rows.filter((t) => isSpend(t) && !t.returnedOn);
  if (!spend.length) return { year, years, available: false };
  // Totals count as the months do (spendOf, spendDate): refunds come off what
  // they came back to, and a return counts in its purchase's month. They used
  // to add purchases only, so the year said $45.20 more than the cash-flow
  // chart over the same months.
  const counted = txns.filter((t) => spendOf(t) && inYear(spendDate(t)));

  const byCategory = new Map();
  const byMerchant = new Map();
  const byMonth = new Map();
  for (const t of counted) {
    const amt = spendOf(t);
    byCategory.set(t.category, addMoney(byCategory.get(t.category) || 0, amt));
    byMerchant.set(t.merchant, addMoney(byMerchant.get(t.merchant) || 0, amt));
    const m = monthKey(spendDate(t));
    byMonth.set(m, addMoney(byMonth.get(m) || 0, amt));
  }
  for (const map of [byCategory, byMerchant, byMonth]) for (const [k, v] of map) if (v <= 0) map.delete(k);

  const total = Math.max(0, sumMoney(counted, spendOf));
  // What went into savings and investments: part of what was kept, and worth
  // saying, since "kept $21,404" otherwise reads as money still in checking.
  const intoSavings = sumMoney(rows.filter(isMovedToSavings), (t) => -t.amount);
  const income = sumMoney(rows.filter(isEarning), (t) => t.amount);
  const months = [...byMonth.entries()].sort((a, b) => b[1] - a[1]);
  const from = comparableFrom(txns);
  const cut = !!from && inYear(from) && [...byMonth.keys()].some((k) => k < from);
  const since = (k) => !cut || k >= from;
  // Rent is the biggest single charge in most people's year, every month, and
  // naming it says nothing. The purchase worth recalling is the biggest
  // one-off: from a merchant charged in fewer than three months of the year.
  // Counted over the whole history, not the year: in a year the history
  // starts in November, rent has only been paid twice and would pass for a
  // one-off. Bills and subscriptions are never one-offs, however rarely they
  // fall (an annual plan is charged once a year by design).
  const monthsByMerchant = new Map();
  for (const t of txns) {
    if (!isSpend(t)) continue;
    if (!monthsByMerchant.has(t.merchant)) monthsByMerchant.set(t.merchant, new Set());
    monthsByMerchant.get(t.merchant).add(monthKey(t.date));
  }
  const largest = (list) => list.reduce((a, b) => (Math.abs(b.amount) > Math.abs(a.amount) ? b : a));
  const oneOffs = spend.filter((t) => monthsByMerchant.get(t.merchant).size < 3
    && !isEssential(t.category) && t.category !== 'Subscriptions');
  const biggest = largest(oneOffs.length ? oneOffs : spend);

  // Which months the year's figures come from. A year the history starts
  // partway through, or the one still running, is not a whole year, and its
  // totals are not comparable with one that is.
  const covered = [...new Set(rows.map((t) => monthKey(t.date)))].sort();
  const current = Number(String(asOf).slice(0, 4)) === Number(year);
  const coverage = {
    from: covered[0],
    to: covered.at(-1),
    months: covered.length,
    whole: !current && covered.length === 12,
    current,
  };
  // The month still running is a part-month: twenty days of December pulled
  // the monthly figure toward whatever happened to fall in them. Left out of
  // the average once there is a whole month to average instead.
  const running = monthKey(asOf);
  const whole = current && covered.length > 1 && covered.includes(running)
    ? covered.filter((k) => k !== running) : covered;
  const wholeTotal = Math.max(0, sumMoney(counted.filter((t) => whole.includes(monthKey(spendDate(t)))), spendOf));

  return {
    year,
    years,
    available: true,
    coverage,
    total,
    income,
    saved: cut
      ? round2(sumMoney(rows.filter((t) => isEarning(t) && since(monthKey(t.date))), (t) => t.amount)
        - sumMoney(counted.filter((t) => since(monthKey(spendDate(t)))), spendOf))
      : round2(income - total),
    savedFrom: cut ? monthLabel(from) : null,
    intoSavings,
    perMonth: round2(wholeTotal / Math.max(1, whole.length)),
    perMonthMonths: whole.length,
    transactions: spend.length,
    perDay: round2(total / Math.max(1, new Set(spend.map((t) => t.date)).size)),
    topCategories: [...byCategory.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([category, amount]) => ({ category, amount, share: Math.round((amount / total) * 100) })),
    topMerchants: [...byMerchant.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([merchant, amount]) => ({ merchant, amount })),
    busiestMonth: months[0] ? { month: months[0][0], label: monthLabel(months[0][0]), amount: months[0][1] } : null,
    quietestMonth: months.at(-1) ? { month: months.at(-1)[0], label: monthLabel(months.at(-1)[0]), amount: months.at(-1)[1] } : null,
    biggestPurchase: {
      description: biggest.merchant || biggest.description,
      amount: round2(Math.abs(biggest.amount)),
      date: biggest.date,
      oneOff: oneOffs.length > 0,
    },
    asOf,
  };
}

export { isTransfer };
