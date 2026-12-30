// Recurring-charge detection: the "what am I actually signed up for?" engine.
//
// A merchant qualifies when it's been charged 3+ times on a recognizable
// cadence with amounts that hold a level. Amounts are allowed to step once —
// that's exactly how price rises and converted free trials look — and a
// separate `variable` class covers bills like electricity that recur reliably
// at an amount that moves every month.

import { isTransfer, isEssential, serviceGroup, inParts, isInterest } from './categorize.js';
import { homeNow } from './home.js';
import { addDays, addMonthsKeepDay, diffDays, median, round2, today } from '../util.js';

const CADENCES = [
  { name: 'weekly',    days: 7,    tolerance: 2,  perMonth: 52 / 12 },
  { name: 'biweekly',  days: 14,   tolerance: 3,  perMonth: 26 / 12 },
  { name: 'monthly',   days: 30.4, tolerance: 6,  perMonth: 1,      months: 1 },
  { name: 'quarterly', days: 91,   tolerance: 12, perMonth: 1 / 3,  months: 3 },
  { name: 'twice-yearly', days: 182, tolerance: 14, perMonth: 1 / 6, months: 6 },
  { name: 'annual',    days: 365,  tolerance: 35, perMonth: 1 / 12, months: 12 },
];
const MONTHS_PER = Object.fromEntries(CADENCES.filter((c) => c.months).map((c) => [c.name, c.months]));
// Paid on the 1st and the 15th: about 15 days apart, close enough to two
// weeks that it matched "biweekly", and the next paycheck after December
// 15th was expected on the 29th instead of January 1st. Never matched on its
// own: only a biweekly match that keeps to two days of the month becomes this.
const TWICE_MONTHLY = { name: 'twice-monthly', days: 15.2, tolerance: 3, perMonth: 2 };

// Estimated tax: four times a year, two to four months apart, so no even
// spacing finds it, and a freelancer's biggest bill was never seen coming.
const TAX_QUARTERS = { name: 'tax-quarters', days: 91, tolerance: 40, perMonth: 1 / 3 };
const TAX_DAYS = ['01-15', '04-15', '06-15', '09-15'];
/** Every one of them from `date`'s year, `back` years before it, to `on` years after. */
const taxDays = (date, back, on) => Array.from({ length: back + on + 1 }, (_, i) => +date.slice(0, 4) - back + i)
  .flatMap((y) => TAX_DAYS.map((d) => `${y}-${d}`));

/** The next of the four dates, on the Monday when it falls on a weekend. */
function nextTaxDay(date) {
  // Paid up to three weeks early, it still counts for its own date.
  const day = taxDays(date, 0, 1).find((d) => diffDays(d, date) > 21);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, weekday === 6 ? 2 : weekday === 0 ? 1 : 0);
}

/** Were these payments, one after another, for those dates? */
function onTaxDays(series) {
  if (series[0].category !== 'Taxes') return false;
  const all = taxDays(series.at(-1).date, +series.at(-1).date.slice(0, 4) - +series[0].date.slice(0, 4), 1);
  const which = series.map((t) => all.findIndex((d) => diffDays(d, t.date) <= 21 && diffDays(d, t.date) >= -7));
  return which.every((n, i) => n >= 0 && (!i || n - which[i - 1] === 1 || n === which[i - 1]));
}

// Property tax in two halves that aren't half a year apart: California's are
// due in December and April. Each half comes back on its date next year.
const TWO_HALVES = { name: 'two-halves', days: 182, tolerance: 70, perMonth: 1 / 6 };
const PROPERTY_TAX = /PROP(ERTY)? ?TAX|\bTAX COLL|\bCOUNTY\b|\bCNTY\b|TREASURER/i;

/** The two days of the year ("12-08", "04-08") these payments keep to, or null. */
function halfDates(series) {
  if (series[0].category !== 'Taxes' || !PROPERTY_TAX.test(series[0].description || '')) return null;
  const days = [];
  for (const t of [...series].reverse()) {
    if (!days.some((d) => Math.min(...[-1, 0, 1].map((n) => Math.abs(diffDays(`${+t.date.slice(0, 4) + n}-${d}`, t.date)))) <= 21)) days.push(t.date.slice(5).replace('02-29', '02-28'));
  }
  return days.length === 2 ? days : null;
}

/** Social Security comes on the second, third or fourth Wednesday: { weekday, nth } when a series keeps to one. */
function nthWeekday(series) {
  const last = series.slice(-6);
  if (last.length < 4) return null;
  const of = (d) => ({ weekday: new Date(`${d}T00:00:00Z`).getUTCDay(), nth: Math.ceil(+d.slice(8, 10) / 7) });
  const all = last.map((t) => of(t.date));
  // One may be early for a holiday.
  const usual = all.find((x) => all.filter((y) => y.weekday === x.weekday && y.nth === x.nth).length >= last.length - 1);
  return usual && usual.nth <= 4 ? usual : null;
}

function onNthWeekday({ weekday, nth }, date, months) {
  const first = `${addMonthsKeepDay(date, months, 1).slice(0, 8)}01`;
  return addDays(first, ((weekday - new Date(`${first}T00:00:00Z`).getUTCDay() + 7) % 7) + 7 * (nth - 1));
}

/**
 * "Pay in 4" is four payments two weeks apart, then nothing. Each purchase is
 * its own plan: read as one bill, a second purchase was "Afterpay raised its
 * price 31%", and the payments were expected for good.
 */
function plansApart(rows) {
  const plans = [];
  for (const t of [...rows].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    // The last payment can differ by the odd cent.
    const plan = plans.find((p) => p.length < 4 && Math.abs(p[0].amount - t.amount) <= 0.05 && Math.abs(diffDays(t.date, p.at(-1).date) - 14) <= 3);
    if (plan) plan.push(t); else plans.push([t]);
  }
  // Longer plans are by the month, and read like any other bill.
  const fours = plans.filter((p) => p.length > 1);
  const rest = rows.filter((t) => !fours.some((p) => p.includes(t)));
  return [...fours.filter((p) => p.length < 4), ...(rest.length ? [rest] : [])];
}

/**
 * A couple's two Social Security payments arrive under one name, and together
 * look like pay every two weeks that is never the same. Told apart when the
 * amounts fall into two sizes and each keeps to its own week of the month.
 */
function payApart(rows) {
  if (rows[0].category !== 'Income' || rows.length < 8) return [rows];
  const sizes = rows.map((t) => Math.abs(t.amount)).sort((a, b) => a - b);
  let at = 0;
  for (let i = 1; i < sizes.length; i++) if (sizes[i] / sizes[i - 1] > (at ? sizes[at] / sizes[at - 1] : 1.15)) at = i;
  if (!at) return [rows];
  const two = [rows.filter((t) => Math.abs(t.amount) >= sizes[at]), rows.filter((t) => Math.abs(t.amount) < sizes[at])];
  return two.every((half) => nthWeekday([...half].sort((a, b) => (a.date < b.date ? -1 : 1)))) ? two : [rows];
}

/** Days from `date` to the nearest date that falls on `day` of a month. */
function daysFromDay(date, day) {
  let best = Infinity;
  for (const n of [-1, 0, 1]) best = Math.min(best, Math.abs(diffDays(addMonthsKeepDay(date, n, day), date)));
  return best;
}

/**
 * The two days of the month a series keeps to, or null when "every 14 days"
 * fits it at least as well. Every two weeks drifts through the month (the 5th,
 * the 3rd, the 31st...); twice a month comes back to the same two days, give
 * or take a weekend. Each pattern is scored by how far the dates sit from it.
 */
function twiceMonthlyDays(series) {
  if (series.length < 5) return null;
  const dates = series.map((t) => t.date);
  const drift = dates.map((d, i) => diffDays(d, dates[0]) - 14 * i);
  const mid = median(drift);
  const offFortnightly = drift.reduce((s, x) => s + Math.abs(x - mid), 0);
  const days = [];
  let offMonthly = 0;
  for (const start of [0, 1]) {
    const group = dates.filter((_, i) => i % 2 === start);
    let best = null;
    let bestOff = Infinity;
    for (const d of group) {
      const day = +d.slice(8, 10);
      const off = group.reduce((s, x) => s + daysFromDay(x, day), 0);
      if (off < bestOff) { best = day; bestOff = off; }
    }
    days.push(best);
    offMonthly += bestOff;
  }
  if (offMonthly >= offFortnightly) return null;
  days.sort((a, b) => a - b);
  const apart = days[1] - days[0];
  return apart >= 10 && apart <= 20 ? days : null;
}

/**
 * The charge after `date` on this pattern. Calendar cadences land on the
 * bill's own day of the month, not 30.4 days on: rent paid on the 1st is due
 * on the 1st, and adding 30 days to December 1st says December 31st — a
 * second rent "still to come" this month that never arrives.
 */
export function nextOnCadence(rec, date) {
  // After a plan's last payment there is no next one.
  if (rec.endsOn && date >= rec.endsOn) return '9999-12-31';
  if (rec.cadence === TAX_QUARTERS.name) return nextTaxDay(date);
  if (rec.yearDates?.length) {
    // At least three weeks on, so one paid early still counts for its own date.
    return [0, 1].flatMap((n) => rec.yearDates.map((d) => `${+date.slice(0, 4) + n}-${d}`)).filter((d) => diffDays(d, date) > 21).sort()[0];
  }
  if (rec.nthWeekday) {
    const next = onNthWeekday(rec.nthWeekday, date, 1);
    return diffDays(next, date) >= 20 ? next : onNthWeekday(rec.nthWeekday, date, 2);
  }
  // Twice a month: the next of its two days at least a week on, so a
  // paycheck posted early (Dec 31 for Jan 1) still counts for its own date.
  if (rec.daysOfMonth?.length) {
    for (const n of [0, 1, 2]) {
      for (const day of rec.daysOfMonth) {
        const next = addMonthsKeepDay(date, n, day);
        if (diffDays(next, date) >= 8) return next;
      }
    }
  }
  const months = MONTHS_PER[rec.cadence];
  if (!months) return addDays(date, rec.cadenceDays);
  let next = addMonthsKeepDay(date, months, rec.dayOfMonth || +date.slice(8, 10));
  // A charge that posted a few days early (Dec 30 for Jan 1) still belongs to
  // the next period; never predict a monthly bill less than ~3 weeks out.
  if (diffDays(next, date) < rec.cadenceDays * 0.65) {
    next = addMonthsKeepDay(date, months * 2, rec.dayOfMonth || +date.slice(8, 10));
  }
  return next;
}

/** The day of the month a bill usually lands on: median of its last three. */
function usualDayOfMonth(series) {
  return Math.round(median(series.slice(-3).map((t) => +t.date.slice(8, 10))));
}

const RECENT_WINDOW = 6;   // how many charges define "the current price"
const LEVEL_TOLERANCE = 0.12;

function matchCadence(gapMedian) {
  return CADENCES.find((c) => Math.abs(gapMedian - c.days) <= c.tolerance) || null;
}

/** Fraction of values sitting on a single price level. */
function levelFit(vals) {
  if (!vals.length) return 0;
  const med = median(vals);
  if (med <= 0) return 0;
  const tol = Math.max(0.75, med * LEVEL_TOLERANCE);
  return vals.filter((v) => Math.abs(v - med) <= tol).length / vals.length;
}

function coefficientOfVariation(vals) {
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  if (mean <= 0) return Infinity;
  const varr = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
  return Math.sqrt(varr) / mean;
}

/**
 * Does this series hold one price level, or two levels either side of a single
 * change point? Returns the change point (index of the first charge at the new
 * price), 0 for "one steady level", or null if it holds no level at all.
 *
 * The step search runs first: a real price rise can be small enough to hide
 * inside the tolerance of a single level, so asking "is this one level?" first
 * would swallow it.
 */
function findPriceLevel(vals) {
  let best = null;
  let bestSeparation = 0;
  for (let k = 2; k <= vals.length - 2; k++) {
    const before = vals.slice(0, k);
    const after = vals.slice(k);
    if (levelFit(before) < 0.9 || levelFit(after) < 0.9) continue;
    const a = median(before);
    const b = median(after);
    if (Math.abs(b - a) <= Math.max(0.75, a * 0.05)) continue;
    // The two levels must be cleanly separated, not interleaved noise.
    const clean = Math.max(...before) < Math.min(...after) || Math.min(...before) > Math.max(...after);
    if (!clean) continue;
    const separation = Math.abs(b - a);
    if (separation > bestSeparation) { best = k; bestSeparation = separation; }
  }
  if (best !== null) return best;
  // The same to the cent three times or more, then once at another price: the
  // price changed. Netflix at $17.99 five times and then $22.99 was read as an
  // amount that varies, so the rise went unsaid and it left your subscriptions.
  const cents = vals.map((v) => Math.round(v * 100));
  const was = cents[0], now = cents.at(-1);
  if (vals.length >= 4 && cents.slice(0, -1).every((c) => c === was) && now !== was && now >= was * 0.5 && now <= was * 1.6) return vals.length - 1;
  return levelFit(vals) >= 0.85 ? 0 : null;
}

/**
 * @param {Array} txns  transactions; spend rows have negative amounts
 * @param {string} asOf ISO date used for "upcoming" and "lapsed" judgements
 * @param {Map} seen  account id -> the last day its rows or balance reach. A
 *   charge due after that hasn't been missed: the download it's in isn't here.
 */
export function detectRecurring(txns, asOf = today(), seen = new Map()) {
  const byMerchant = new Map();
  for (const t of txns) {
    if (t.amount >= 0) continue;
    if (isTransfer(t.category)) continue;  // moving your own money isn't a bill
    if (!byMerchant.has(t.merchant)) byMerchant.set(t.merchant, []);
    byMerchant.get(t.merchant).push(t);
  }

  // A new home's rent is a bill from its first whole payment.
  const home = homeNow(txns, asOf);
  const found = [];
  for (const [merchant, all] of [...byMerchant].flatMap(([name, rows]) => (inParts(name) ? plansApart(rows) : payApart(rows)).map((part) => [name, part]))) {
    const moved = merchant === home?.to;
    const list = moved ? home.rows : [...all].sort((a, b) => (a.date < b.date ? -1 : 1));
    if (list.length < 2 && !moved) continue;

    // Collapse same-day repeats — a double-bill is its own alert, not a cadence.
    const series = [];
    for (const t of list) {
      if (series.length && series[series.length - 1].date === t.date) continue;
      series.push(t);
    }
    if (series.length < 2 && !moved) continue;

    const gaps = [];
    for (let i = 1; i < series.length; i++) gaps.push(diffDays(series[i].date, series[i - 1].date));
    const taxed = onTaxDays(series);
    const yearDates = taxed ? null : halfDates(series);
    let cadence = moved ? CADENCES.find((c) => c.name === 'monthly') : taxed ? TAX_QUARTERS : yearDates ? TWO_HALVES : matchCadence(median(gaps));
    if (!cadence) continue;
    const daysOfMonth = cadence.name === 'biweekly' ? twiceMonthlyDays(series) : null;
    if (daysOfMonth) cadence = TWICE_MONTHLY;

    const onCadence = gaps.filter((g) => Math.abs(g - cadence.days) <= cadence.tolerance).length / gaps.length;
    if (onCadence < 0.7 && !moved) continue;

    // Three charges is the normal bar. Annual plans are the exception: demanding
    // three would mean three years of history, so two matching charges a year
    // apart count — flagged as lower confidence. So do two six months apart to
    // an insurer or the like; at a shop that is two visits.
    const amountsRaw = series.map((t) => Math.abs(t.amount));
    const paymentsLeft = inParts(merchant) && cadence.name === 'biweekly' ? 4 - series.length : null;
    if (series.length < 3 && !taxed && !yearDates && !paymentsLeft && !moved) {
      const billed = cadence.name === 'twice-yearly' && BILL_CATEGORIES.has(series[1].category);
      if (cadence.name !== 'annual' && !billed) continue;
      const [a, b] = amountsRaw;
      if (Math.abs(a - b) > Math.max(0.75, a * 0.12)) continue;
    }
    const confidence = series.length >= 3 ? 'high' : 'low';

    const amounts = amountsRaw;
    const recent = amounts.slice(-RECENT_WINDOW);
    const changePoint = recent.length >= 4 ? findPriceLevel(recent) : (levelFit(recent) >= 0.85 ? 0 : null);

    let variable = false;
    if (changePoint === null) {
      // No stable level. Still a real bill if it recurs dependably and the
      // amount only wobbles — utilities, phone bills with usage, and the like.
      if (!taxed && !yearDates && (series.length < 4 || onCadence < 0.75 || coefficientOfVariation(amounts) > 0.5)) continue;
      variable = true;
    }

    const last = series[series.length - 1];
    // A purchase has no price to rise: the weekly shop went from "$82" to
    // "$105" because one week was bigger, and was flagged as a 28% price
    // rise, then queued for cancellation. Its usual is the recent median.
    // A subscription charges the same amount to the cent, again and again.
    // A lunch spot almost never charges the same twice: Sweetgreen at
    // $15.38, $16.63, $17.33 settled into "levels" and was told it had raised
    // its price 8%, four times over the summer.
    const cents = recent.map((a) => Math.round(a * 100));
    const repeated = cents.filter((c) => cents.indexOf(c) !== cents.lastIndexOf(c)).length;
    const amountsDiffer = recent.length >= 3 && repeated / recent.length < 0.5;
    const kind = recurringKind({ category: last.category, essential: isEssential(last.category), variable, amountsDiffer, monthlyCost: median(recent) * cadence.perMonth });
    const purchase = kind === 'regular';

    // Current price = the level in force now, not the all-time average.
    const currentLevel = purchase ? recent
      : variable
        ? amounts.slice(-3)
        : recent.slice(changePoint > 0 ? changePoint : Math.max(0, recent.length - 3));
    const typical = round2(median(currentLevel));
    if (typical <= 0) continue;

    const dayOfMonth = cadence.months ? usualDayOfMonth(series) : null;
    const weekday = cadence.name === 'monthly' ? nthWeekday(series) : null;
    const nextExpected = nextOnCadence({ cadence: cadence.name, cadenceDays: Math.round(cadence.days), dayOfMonth, daysOfMonth, yearDates, nthWeekday: weekday }, last.date);
    const monthlyCost = round2(typical * (paymentsLeft ? Math.min(paymentsLeft, 2) : cadence.perMonth));
    const group = serviceGroup(last.description, merchant);

    const rec = {
      merchant,
      accountId: last.accountId,
      displayName: last.description,
      category: last.category,
      serviceGroup: group,
      confidence,
      essential: isEssential(last.category),
      variable,
      amountsDiffer,
      kind,
      cadence: cadence.name,
      cadenceDays: Math.round(cadence.days),
      dayOfMonth,
      daysOfMonth,
      yearDates,
      nthWeekday: weekday,
      typicalAmount: typical,
      monthlyCost,
      annualCost: round2(paymentsLeft ? typical * paymentsLeft : monthlyCost * 12),
      paymentsLeft,
      endsOn: paymentsLeft ? addDays(last.date, 14 * paymentsLeft) : null,
      count: series.length,
      firstCharge: series[0].date,
      lastCharge: last.date,
      // A habit is not due: for regular spending the page says when you
      // last went, where a bill says when it is next expected.
      daysSinceLast: Math.max(0, diffDays(asOf, last.date)),
      lastAmount: round2(Math.abs(last.amount)),
      nextExpected,
      daysUntilNext: diffDays(nextExpected, asOf),
      history: series.map((t) => ({ date: t.date, amount: round2(Math.abs(t.amount)) })),
      flags: [],
    };

    // --- A price step inside the recent window.
    // Interest follows what is owed: it has no price to go up or down.
    if (!variable && !purchase && changePoint > 0 && !isInterest(last)) {
      const from = round2(median(recent.slice(0, changePoint)));
      const to = typical;
      const changedOn = series[series.length - recent.length + changePoint].date;
      const trial = from < to * 0.6 && amounts[0] <= from + 0.01;
      if (trial) {
        rec.flags.push({ type: 'trial_converted', from, to, date: changedOn });
      } else if (to > from) {
        rec.flags.push({
          type: 'price_increase',
          from,
          to,
          pct: Math.round(((to - from) / from) * 100),
          date: changedOn,
          annualImpact: round2((to - from) * cadence.perMonth * 12),
        });
      } else {
        rec.flags.push({ type: 'price_decrease', from, to, date: changedOn });
      }
    }

    // --- Brand new commitment.
    if (diffDays(asOf, series[0].date) <= 45 && !paymentsLeft && !moved) rec.flags.push({ type: 'new', since: series[0].date });

    // --- Not in yet: due after the account's latest download ends.
    const through = seen.get(last.accountId);
    const away = !!through && through < asOf && diffDays(asOf, through) <= 100;
    if (away && nextExpected < asOf && nextExpected > through) rec.notIn = true;

    // --- Stopped charging, or about to renew for a year.
    // A subscription charges on its day or it has ended: two months of waiting
    // told someone who had cancelled Hulu to drop Netflix, since they had
    // both. A bill gets the longer wait: a late one is still owed.
    const ended = kind === 'subscription' && cadence.months && through && diffDays(through, nextExpected) > (cadence.months > 1 ? 20 : 10);
    if (merchant === home?.from || ended || diffDays(away ? through : asOf, last.date) > cadence.days * 2 + cadence.tolerance) {
      rec.flags.push({ type: 'lapsed', lastCharge: last.date });
    } else if (cadence.name === 'annual' && rec.daysUntilNext >= 0 && rec.daysUntilNext <= 21) {
      rec.flags.push({ type: 'annual_renewal_soon', on: nextExpected, amount: typical });
    }

    found.push(rec);
  }

  found.sort((a, b) => b.monthlyCost - a.monthlyCost);
  return found;
}

export function activeRecurring(recurring) {
  return recurring.filter((r) => !r.flags.some((f) => f.type === 'lapsed'));
}

// What a bill is by its category, whatever the amount does: the power bill
// varies and is still a bill.
const BILL_CATEGORIES = new Set(['Housing', 'Utilities', 'Insurance', 'Debt', 'Card bills', 'Childcare', 'Taxes', 'Fees']);
const BILL_SIZED = 100; // a month
// Essential, but bought rather than billed: a steady $60 of gas is still a fill-up.
const PURCHASE_CATEGORIES = new Set(['Groceries', 'Fuel']);

/**
 * A recurring merchant is one of three things:
 *  - a bill: housing, utilities, insurance, debt, childcare, taxes, fees, or any
 *    essential at a steady price (a transit pass, a prescription), or a
 *    large steady charge nothing here recognises;
 *  - a subscription: a steady charge for something you chose (Netflix, a gym);
 *  - regular spending: a routine purchase whose amount moves (the weekly
 *    shop, a lunch spot, gas). Recurring, but not committed: calling the
 *    weekly Safeway a "fixed bill" made $37,224 a year of bills out of
 *    groceries and salads.
 */
export function recurringKind(r) {
  if (BILL_CATEGORIES.has(r.category)) return 'bill';
  // Nobody pays for Netflix by check.
  if (/^Check for /.test(r.merchant)) return 'bill';
  if (PURCHASE_CATEGORIES.has(r.category)) return 'regular';
  // A church or a charity, the same each time: promised, not subscribed to.
  if (r.category === 'Gifts' && !r.variable && !r.amountsDiffer) return 'bill';
  if (r.amountsDiffer) return 'regular';
  if (r.essential && !r.variable) return 'bill';
  // Nobody has heard of it, and it takes $100 a month or more: a local daycare or
  // a lease sooner than something to cancel.
  if (r.category === 'Other' && !r.variable && r.monthlyCost >= BILL_SIZED) return 'bill';
  if (!r.essential && !r.variable) return 'subscription';
  return 'regular';
}

/** Discretionary, fixed-price recurring charges — what people mean by "my subscriptions". */
export function subscriptionsOnly(recurring) {
  return activeRecurring(recurring).filter((r) => recurringKind(r) === 'subscription');
}

/** Bills: the committed floor each month. Not the weekly shop. */
export function committedBills(recurring) {
  return activeRecurring(recurring).filter((r) => recurringKind(r) === 'bill');
}

/** Routine purchases that recur but are not committed: groceries, a lunch spot, gas. */
export function regularSpending(recurring) {
  return activeRecurring(recurring).filter((r) => recurringKind(r) === 'regular');
}

/**
 * Genuinely redundant services: two of the same *kind* of thing, not merely two
 * charges that both happen to be tagged Subscriptions.
 */
export function findOverlaps(recurring) {
  const REDUNDANT_GROUPS = {
    streaming_video: 'streaming video services',
    music: 'music services',
    audiobooks: 'audiobook services',
    cloud_storage: 'cloud storage plans',
    ai_assistant: 'AI assistants',
    news: 'news subscriptions',
    fitness: 'gym or fitness memberships',
    security: 'VPN / password managers',
    food_delivery: 'food-delivery memberships',
  };

  const groups = new Map();
  for (const r of activeRecurring(recurring)) {
    if (!r.serviceGroup || !REDUNDANT_GROUPS[r.serviceGroup]) continue;
    if (!groups.has(r.serviceGroup)) groups.set(r.serviceGroup, []);
    groups.get(r.serviceGroup).push(r);
  }

  const out = [];
  for (const [group, list] of groups) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => b.monthlyCost - a.monthlyCost);
    out.push({
      group,
      label: REDUNDANT_GROUPS[group],
      members: sorted.map((r) => ({ merchant: r.merchant, monthlyCost: r.monthlyCost, lastCharge: r.lastCharge })),
      monthlyTotal: round2(sorted.reduce((t, r) => t + r.monthlyCost, 0)),
      cheapest: sorted[sorted.length - 1],
    });
  }
  out.sort((a, b) => b.monthlyTotal - a.monthlyTotal);
  return out;
}
