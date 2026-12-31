// The report: monthly buckets, trends, and the affordability math that makes
// "can I actually afford this?" answerable with one number.

import { isEssential, isIncome, isPay, isTransfer } from './categorize.js';
import { asIfHome, homeChange, homeNow, rentStep } from './home.js';
import { aDay, daysInMonth, diffDays, lastMonths, median, monthKey, monthLabel, monthLabelShort, round2, stepIn, sum, today } from '../util.js';
import { addMoney, sumMoney } from '../money.js';
import { normalizeAccount } from './networth.js';
import { activeRecurring, detectRecurring } from './recurring.js';

export const DEFAULT_SETTINGS = {
  monthlyIncome: 0,            // 0 = infer from observed income
  fixedExpensesOverride: null, // null = infer from observed essential spend
  savingsTarget: 0,            // $/month you want to keep untouched; 0 = what you already move to savings
  largePurchaseThreshold: 0,   // 0 = auto (see below)
  categorySpikePct: 60,        // % above baseline before a category is "spiking"
  notifyCooldownDays: 3,       // don't re-nag about the same thing sooner
  lowBufferDays: 10,           // warn when the discretionary runway is this short
  alertsEnabled: true,
  // Nudges that work with the page closed. A browser can only notify while a
  // tab is open, which is the opposite of when you need telling, so the
  // scheduler can deliver out of band. 'off' | 'desktop': see server/notify.js.
  notifyChannel: 'off',
  notifyQuietFrom: 22,         // defer notifications from this hour…
  notifyQuietTo: 7,            // …until this one. Equal values = no quiet hours.
  autoQueueBloat: true,        // automatically queue confident waste for cancellation
  // Things the person asked to see less of (see analysis/leakage.js). Empty
  // by default: the app does not decide for anyone what counts as a vice.
  avoidGroups: [],
  currency: 'USD',
  locale: null,                // null = en-US; set for other number formats
  autoSync: false,             // background syncing, off until asked for
  watchDownloads: false,       // offer bank files found in the Downloads folder
};

/** Money-out rows only (transfers and savings moves aren't spending). */
export function isSpend(t) {
  return t.amount < 0 && !isTransfer(t.category);
}
/**
 * Money put aside: a Savings row on the side it left an everyday account.
 * A fund bought, a dividend reinvested or a trade inside a brokerage is not
 * money saved again. Counted, $500 sent to Fidelity and then used to buy a
 * fund read as $994.50 "saved" a month.
 */
export function isMovedToSavings(t) {
  return t.category === 'Savings' && t.amount < 0 && !t.hidden
    && !t.trade && !t.investment && t.source !== 'fidelity';
}
export function isEarning(t) {
  return t.amount > 0 && isIncome(t.category);
}
/** Money back on a purchase: a credit in a spending category. */
export function isRefund(t) {
  return t.amount > 0 && !isIncome(t.category) && !isTransfer(t.category);
}
/**
 * What a row adds to spending: a purchase adds its amount, a refund takes its
 * amount away, anything else (pay, transfers, savings) nothing.
 */
export function spendOf(t) {
  if (isSpend(t)) return Math.abs(t.amount);
  if (isRefund(t)) return -t.amount;
  return 0;
}
/**
 * The month a row's spending belongs to. A return matched to its purchase
 * (see matchReturns) counts in the purchase's month, so a TV bought in
 * November and taken back in December leaves both months as they were lived:
 * November without the TV, December with what you actually spent.
 */
export function spendDate(t) {
  return t.returnOf?.date || t.paidFor || t.date;
}

export const RETURN_WINDOW_DAYS = 90;

/**
 * Pair each card credit with the purchase it gives back, where that is
 * certain: same account, same merchant, the same amount to the cent, up to
 * 90 days before. The nearest earlier purchase wins, and each is returned
 * once. A partial refund ($45.20 back on a $110 order) can't be tied to one
 * purchase for sure, so it stays in the month it arrived.
 *
 * Returns new rows: the credit gains `returnOf: {id, date}`, the purchase
 * `returnedOn`. Nothing stored is changed.
 */
export function matchReturns(txns) {
  const credits = txns.filter((t) => isRefund(t) && !t.splitOf);
  if (!credits.length) return txns;
  const byKey = new Map();
  for (const t of txns) {
    if (!isSpend(t) || t.splitOf) continue;
    const key = `${t.accountId}|${t.merchant}|${Math.round(Math.abs(t.amount) * 100)}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(t);
  }
  const returnOf = new Map();
  const returnedOn = new Map();
  for (const c of [...credits].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const list = byKey.get(`${c.accountId}|${c.merchant}|${Math.round(c.amount * 100)}`);
    if (!list) continue;
    let best = null;
    for (const p of list) {
      if (returnedOn.has(p.id) || p.date > c.date) continue;
      if ((Date.parse(c.date) - Date.parse(p.date)) / 86400000 > RETURN_WINDOW_DAYS) continue;
      if (!best || p.date > best.date) best = p;
    }
    if (!best) continue;
    returnOf.set(c.id, { id: best.id, date: best.date });
    returnedOn.set(best.id, c.date);
  }
  if (!returnOf.size) return txns;
  return txns.map((t) => (returnOf.has(t.id) ? { ...t, returnOf: returnOf.get(t.id) }
    : returnedOn.has(t.id) ? { ...t, returnedOn: returnedOn.get(t.id) } : t));
}

const TRIP_PAID_WITHIN_DAYS = 75;

/**
 * Travel money paid back counts in the month of the trip: the last travel
 * bought before it came. May's trip, repaid on June 1st, made June $566 of
 * spending with the rent in it, and May dearer than it was. A refund from the
 * airline itself is matchReturns' business.
 */
export function matchTrips(txns) {
  const back = txns.filter((t) => isRefund(t) && t.category === 'Travel' && !t.returnOf && !t.splitOf);
  if (!back.length) return txns;
  const trips = txns.filter((t) => isSpend(t) && t.category === 'Travel' && !t.returnedOn).sort((a, b) => (a.date < b.date ? -1 : 1));
  const sellers = new Set(trips.map((t) => t.merchant));
  const paidFor = new Map();
  for (const b of back) {
    if (sellers.has(b.merchant)) continue;
    const last = trips.findLast((t) => t.date <= b.date);
    if (last && (Date.parse(b.date) - Date.parse(last.date)) / 86400000 <= TRIP_PAID_WITHIN_DAYS) paidFor.set(b.id, last.date);
  }
  return paidFor.size ? txns.map((t) => (paidFor.has(t.id) ? { ...t, paidFor: paidFor.get(t.id) } : t)) : txns;
}

/** A total that refunds pushed below zero is a month with nothing spent. */
const floor0 = (n) => (n < 0 ? 0 : n);

function emptyMonth(key) {
  return {
    key,
    label: monthLabelShort(key),
    labelLong: monthLabel(key),
    income: 0,
    spend: 0,
    essential: 0,
    discretionary: 0,
    net: 0,
    count: 0,
    byCategory: {},
    back: {}, // more came back than was spent: a work trip repaid the month after
  };
}

/**
 * @param {number} maxDay only count transactions on or before this day of the
 *   month. Comparing "August through the 22nd" against "July through the 22nd"
 *   is the only fair way to judge a month in progress: prorating a baseline
 *   instead would make rent paid on the 1st look like a 41% overspend.
 */
export function buildMonthly(txns, months, maxDay = 31) {
  const map = new Map(months.map((k) => [k, emptyMonth(k)]));
  for (const t of txns) {
    const when = spendDate(t);
    const m = map.get(monthKey(when));
    if (!m) continue;
    if (Number(when.slice(8, 10)) > maxDay) continue;
    if (isEarning(t)) {
      m.income = addMoney(m.income, t.amount);
      continue;
    }
    // Purchases add, refunds net against the category they came back to.
    const amt = spendOf(t);
    if (!amt) continue;
    m.spend = addMoney(m.spend, amt);
    if (amt > 0) m.count++;
    if (isEssential(t.category)) m.essential = addMoney(m.essential, amt);
    else m.discretionary = addMoney(m.discretionary, amt);
    m.byCategory[t.category] = addMoney(m.byCategory[t.category] || 0, amt);
  }
  for (const m of map.values()) {
    m.spend = floor0(m.spend);
    m.essential = floor0(m.essential);
    m.discretionary = floor0(m.discretionary);
    for (const [cat, amt] of Object.entries(m.byCategory)) {
      if (amt < 0) m.back[cat] = -amt;
      if (amt <= 0) delete m.byCategory[cat];
    }
    m.net = round2(m.income - m.spend);
  }
  return months.map((k) => map.get(k));
}

/**
 * @param {Array} txns
 * @param {object} settings
 * @param {string} asOf ISO date treated as "now"
 */
/**
 * A usual month of regular pay. Paid on the 15th and the last day, November's
 * second paycheck lands on December 1st when the 30th is a holiday, and a
 * $5,300 month was read as $2,650. Counted from how often it comes, never
 * more than the paydays every month has: twice for every other week.
 */
export function steadyPay(txns, asOf = today()) {
  const pay = txns.filter(isEarning).map((t) => ({ ...t, amount: -t.amount }));
  return sumMoney(activeRecurring(detectRecurring(pay, asOf)).filter((r) => r.count >= 3),
    (r) => round2(r.typicalAmount * Math.round(30.4 / r.cadenceDays)));
}

// "EDD DIR DEP" is a direct deposit and not a job.
const BENEFIT = /UNEMPLOY|\bEDD\b|EMPLOYMENT DEVEL|\bUI (BEN|PAY|PMT|DD)|WORKFORCE|DEPT? OF LABOR|\bTWC\b/i;
const flip = (t) => ({ ...t, amount: -t.amount });

/**
 * Regular pay that isn't coming any more. Two months after the last paycheck
 * the page still said "about $4,972 comes in each month" and "$85 a day" was
 * safe, with $900 every other week of benefits and $3,041 of essentials.
 *
 * It has stopped once it is well past its day, in the rows that are here for
 * the account it lands in, and no other paycheck has taken its place. It counts
 * again by itself when it comes. A small sum on the side stopping changes little.
 *
 * Pay that changed is counted at what it is now: a new job for $1,250 a month
 * less was counted at the old pay for two months, "$560 a day" safe with $247
 * there. Less is believed from the first paycheck, more from the second.
 * @returns {{stopped: Array<{merchant, last, typical, cadence}>, replaced: string[], changed: Array<object>, income: number|null}}
 *   `income` is what a month brings now; null when nothing has stopped or changed
 */
export function payNow(txns, months, usual, asOf = today()) {
  const rows = txns.filter(isEarning);
  const lastRow = new Map();
  for (const t of txns) if (t.date <= asOf && !(lastRow.get(t.accountId) >= t.date)) lastRow.set(t.accountId, t.date);
  const stopped = [];
  const replaced = [];
  const changed = [];
  const byDate = (a, b) => (a.date < b.date ? -1 : 1);
  const times = (days) => Math.max(1, Math.round(30.4 / days));
  // A usual month has the old pay in it only while the old pay was in one of them.
  const counts = (date) => months.length && monthKey(date) >= [...months].sort()[0];
  for (const r of detectRecurring(rows.map(flip), asOf)) {
    if (r.count < 3 || r.typicalAmount < 200 || r.cadenceDays > 35 || r.typicalAmount * (30.4 / r.cadenceDays) < usual / 4) continue;
    const mine = rows.filter((t) => t.merchant === r.merchant).sort(byDate);
    const last = mine.at(-1);
    const same = { days: r.cadenceDays, cadence: r.cadence, into: last.accountId };
    const overdue = diffDays(lastRow.get(last.accountId), r.nextExpected);
    const next = overdue <= 5 ? null : rows.filter((t) => t.date > last.date && t.merchant !== r.merchant && isPay(t.description, t.amount)
      && !BENEFIT.test(t.description) && t.amount >= r.typicalAmount / 2
      && !rows.some((x) => x.merchant === t.merchant && x.date <= last.date)).sort(byDate)[0];
    if (next) {
      replaced.push(r.merchant);
      if (!counts(last.date)) continue;
      const list = rows.filter((t) => t.merchant === next.merchant).sort(byDate);
      const days = list.length > 1 ? Math.max(7, diffDays(list.at(-1).date, list[0].date) / (list.length - 1)) : r.cadenceDays;
      // The first is often for part of the time, or has something extra in it.
      const each = list.length < 3 ? list.at(-1).amount : median(list.slice(-3).map((t) => t.amount));
      const was = round2(r.typicalAmount * times(r.cadenceDays)), now = round2(each * times(days));
      if (list.length < 2 && now > was) continue;
      changed.push({ ...same, from: r.merchant, merchant: next.merchant, was, now, each, count: list.length, since: list[0].date, last: list.at(-1).date, days, into: list.at(-1).accountId });
      continue;
    }
    if (overdue <= (r.cadenceDays <= 16 ? 10 : 15)) {
      // The same employer, more or less than before, twice running.
      const step = stepIn(mine.slice(-10), 2, 0.03);
      if (step && counts(step.left)) changed.push({ ...same, from: r.merchant, merchant: r.merchant, was: round2(step.was * times(r.cadenceDays)), now: round2(step.now * times(r.cadenceDays)), each: step.now, count: step.rows.length, since: step.rows[0].date, last: last.date });
      continue;
    }
    if (months.includes(monthKey(last.date))) stopped.push({ merchant: r.merchant, last: last.date, typical: r.typicalAmount, cadence: r.cadence });
  }
  if (!stopped.length && !changed.length) return { stopped, replaced, changed, income: null };

  const gone = new Set([...stopped.map((s) => s.merchant), ...changed.flatMap((c) => [c.from, c.merchant])]);
  const still = txns.filter((t) => !(isEarning(t) && gone.has(t.merchant)));
  // What began since, twice or more: unemployment pay, before it has come often enough to be a habit.
  const since = stopped.reduce((d, s) => (s.last < d ? s.last : d), asOf);
  const by = new Map();
  for (const t of still.filter(isEarning)) by.set(t.merchant, [...(by.get(t.merchant) || []), t]);
  let begun = 0;
  for (const list of by.values()) {
    const days = list.map((t) => t.date).sort();
    if (days.length < 2 || days[0] <= since || diffDays(asOf, days.at(-1)) > 45) continue;
    const gap = Math.max(7, diffDays(days.at(-1), days[0]) / (days.length - 1));
    begun = addMoney(begun, (sumMoney(list, (t) => t.amount) / list.length) * Math.max(1, Math.round(30.4 / gap)));
  }
  const income = Math.max(median(buildMonthly(still, months).map((m) => m.income)), steadyPay(still, asOf), begun);
  return { stopped, replaced, changed, income: round2(Math.min(income, usual) + sumMoney(changed, (c) => c.now)) };
}

/**
 * What to put by each month for essential bills that don't come every month:
 * tax four times a year, car insurance twice. A usual month has none of them,
 * so "$149 a day looks safe" was said with $719 a month of them on the way.
 * @returns {{bills: Array, merchants: string[], monthly: number}} the biggest first
 */
function putBy(recurring) {
  const bills = activeRecurring(recurring).filter((r) => r.kind === 'bill' && r.essential && r.cadenceDays > 35);
  return { bills, merchants: bills.map((r) => r.merchant), monthly: sumMoney(bills, (r) => r.monthlyCost) };
}

/** @param {Array} recurring  what detectRecurring found, less what you said isn't a bill */
export function buildReport(txns, settings = DEFAULT_SETTINGS, asOf = today(), recurring = []) {
  const cfg = { ...DEFAULT_SETTINGS, ...settings };

  // Every total below adds bare numbers, so a row in another currency would be
  // counted as though a euro were a dollar. Rows that are not in the display
  // currency are held out and reported separately — a smaller, correct total
  // beats a larger wrong one.
  const display = cfg.currency || 'USD';
  const foreign = txns.filter((t) => t.currency && t.currency !== display);
  const foreignCurrencies = [...new Set(foreign.map((t) => t.currency))];
  if (foreign.length) {
    const excluded = new Set(foreign);
    txns = txns.filter((t) => !excluded.has(t));
  }
  const current = monthKey(asOf);
  const months = lastMonths(current, 6);
  const monthly = buildMonthly(txns, months);
  const thisMonth = monthly[monthly.length - 1];
  const priorFull = monthly.slice(0, -1);          // completed months only
  const lastMonth = priorFull[priorFull.length - 1] || emptyMonth(months[months.length - 2]);

  const totalDays = daysInMonth(current);
  const elapsedDays = Math.max(1, Number(asOf.slice(8, 10)));
  const daysRemaining = Math.max(0, totalDays - elapsedDays);
  // Today is still to be spent in. Shared over the days after it, $838 on the
  // 28th read "$279 a day", which kept to for four days comes to $1,116, and on
  // the 30th all of it was safe that day and again the next.
  const daysLeft = daysRemaining + 1;

  // A first download often starts late in a month: a card's last 30 days begin
  // on November 27th. Those four days are not a usual November, but they were
  // read as one: groceries "$207 more than usual", everything else "new this
  // month", and a suggested budget of $165. History that starts in the first
  // week is close enough to the whole month.
  const since = txns.reduce((min, t) => (!min || t.date < min ? t.date : min), null);
  const partMonth = since && Number(since.slice(8, 10)) > 7 ? monthKey(since) : null;
  const usable = (m) => m.count > 0 && m.key !== partMonth;

  // --- Baselines from the trailing completed months (median = spike-resistant).
  // After a move, those months as they would be at the new place.
  const home = homeNow(txns, asOf) || rentStep(txns, asOf);
  const lately = asIfHome(txns, home, asOf);
  const asUsual = lately === txns ? monthly : buildMonthly(lately, months);
  const baselineWindow = asUsual.slice(0, -1).slice(-3).filter(usable);
  const baseline = {
    income: round2(median(baselineWindow.map((m) => m.income))),
    spend: round2(median(baselineWindow.map((m) => m.spend))),
    essential: round2(median(baselineWindow.map((m) => m.essential))),
    discretionary: round2(median(baselineWindow.map((m) => m.discretionary))),
    byCategory: {},
    monthsUsed: baselineWindow.length,
  };
  if (baseline.monthsUsed) baseline.income = Math.max(baseline.income, steadyPay(txns, asOf));
  const pay = baseline.monthsUsed && baseline.income > 0 ? payNow(txns, baselineWindow.map((m) => m.key), baseline.income, asOf) : { stopped: [], replaced: [], changed: [], income: null };
  const allCats = new Set(monthly.flatMap((m) => Object.keys(m.byCategory)));
  for (const cat of allCats) {
    baseline.byCategory[cat] = round2(median(baselineWindow.map((m) => m.byCategory[cat] || 0)));
  }

  // The same months, but only counting their first `elapsedDays` days.
  const partial = buildMonthly(lately, months, elapsedDays);
  const partialWindow = partial.slice(0, -1).slice(-3).filter(usable);
  const pacedBaseline = {
    spend: round2(median(partialWindow.map((m) => m.spend))),
    essential: round2(median(partialWindow.map((m) => m.essential))),
    discretionary: round2(median(partialWindow.map((m) => m.discretionary))),
    byCategory: {},
    monthsUsed: partialWindow.length,
  };
  for (const cat of allCats) {
    pacedBaseline.byCategory[cat] = round2(median(partialWindow.map((m) => m.byCategory[cat] || 0)));
  }

  // --- Affordability. Income and the essentials floor are inferred unless set.
  // With no completed month behind us there's nothing to average, so fall back
  // to what this month shows. That's enough for a useful picture but not enough
  // to judge someone's spending against, so it's marked provisional and the
  // budget alerts stand down until there's history or the user sets the numbers.
  const incomeSet = cfg.monthlyIncome > 0;
  const fixedSet = cfg.fixedExpensesOverride != null;
  // Estimates, so in whole dollars, as they are shown: what is left after them
  // then comes to the same however it is said.
  const income = incomeSet ? cfg.monthlyIncome : Math.round(pay.income ?? (baseline.income > 0 ? baseline.income : thisMonth.income));
  // Months with one of those bills in them are counted without it, or it would
  // be held back twice.
  const occasional = putBy(recurring);
  const setAside = fixedSet || !baseline.monthsUsed ? 0 : Math.round(occasional.monthly);
  const monthlyOnly = occasional.merchants.length ? lately.filter((t) => !occasional.merchants.includes(t.merchant)) : null;
  const usual = (all, window, days) => {
    if (!monthlyOnly) return round2(median(window.map((m) => m.essential)));
    const without = buildMonthly(monthlyOnly, months, days);
    return round2(median(window.map((m) => without[all.indexOf(m)].essential)));
  };
  const usualEssential = usual(asUsual, baselineWindow);
  const usualByNow = usual(partial, partialWindow, elapsedDays);
  const fixedExpenses = fixedSet ? cfg.fixedExpensesOverride : Math.round(usualEssential > 0 ? usualEssential : thisMonth.essential) + setAside;
  const provisional = (!incomeSet && baseline.income <= 0) || (!fixedSet && baseline.essential <= 0);
  // What has actually been moving into savings lately (Savings rows, from the
  // side the money left), a median like income so one bonus month doesn't
  // set it.
  const savedByMonth = new Map(baselineWindow.map((m) => [m.key, 0]));
  for (const t of txns) {
    if (!isMovedToSavings(t)) continue;
    const k = monthKey(t.date);
    if (savedByMonth.has(k)) savedByMonth.set(k, addMoney(savedByMonth.get(k), -t.amount));
  }
  const observedSavings = round2(median([...savedByMonth.values()]));
  // With no target set, what you already move to savings is held back, to
  // the nearest $10. It used to count as spendable unless you set a target:
  // "$259 a day safe to spend" included the $500 that leaves for Fidelity on
  // the 18th whatever you spend, and nothing on the page said so.
  const savingsTargetSet = cfg.savingsTarget > 0;
  const savingsTarget = savingsTargetSet ? cfg.savingsTarget : Math.round(Math.max(0, observedSavings) / 10) * 10;
  const allowance = round2(Math.max(0, income - fixedExpenses - savingsTarget));

  const essentialMTD = thisMonth.essential;
  const discretionaryMTD = thisMonth.discretionary;
  const remaining = round2(allowance - discretionaryMTD);
  const perDay = allowance > 0 ? allowance / totalDays : 0;
  // What these first N days normally cost you, falling back to a flat rate
  // when there isn't enough history to know.
  const expectedByNow = pacedBaseline.monthsUsed >= 2 && pacedBaseline.discretionary > 0
    ? pacedBaseline.discretionary
    : round2(perDay * elapsedDays);
  const safeToSpendPerDay = aDay(remaining, daysLeft);
  const runwayDays = perDay > 0 ? Math.floor(Math.max(0, remaining) / perDay) : Infinity;

  const pace = expectedByNow > 0 ? round2(discretionaryMTD / expectedByNow) : 0;
  // Project by adding a *normal* remainder rather than extrapolating the month
  // so far — otherwise one big one-off purchase multiplies itself.
  //
  // "Normal remainder" means what normally lands in *these* remaining days:
  // a full normal month minus a normal month's first N days. A flat daily rate
  // misses timing — bills that land late in the month, or a month whose
  // spending is front-loaded.
  const timed = pacedBaseline.monthsUsed >= 2;
  const rest = (full, soFar) => Math.max(0, full - soFar);
  const normalDailyDiscretionary = baseline.discretionary > 0 ? baseline.discretionary / totalDays : discretionaryMTD / elapsedDays;
  const projectedDiscretionary = round2(discretionaryMTD + (timed
    ? rest(baseline.discretionary, pacedBaseline.discretionary)
    : normalDailyDiscretionary * daysRemaining));
  // Essentials arrive as lumpy fixed bills — rent doesn't triple because it was
  // paid on the 1st — so add only what normally follows this point in the
  // month (groceries, the utilities that bill late). Never below a normal
  // month: a rent that is late this time is still coming.
  // A bill that isn't monthly counts in the month it is paid or due, on top.
  const occasionalMTD = sumMoney(txns.filter((t) => monthlyOnly && monthKey(spendDate(t)) === current && isSpend(t) && occasional.merchants.includes(t.merchant)), (t) => -t.amount);
  const occasionalDue = sumMoney(occasional.bills.filter((r) => r.nextExpected > asOf && monthKey(r.nextExpected) === current), (r) => r.typicalAmount);
  const monthlyMTD = essentialMTD - occasionalMTD;
  const projectedEssential = round2(occasionalMTD + occasionalDue + Math.max(
    timed ? monthlyMTD + rest(usualEssential, usualByNow) : monthlyMTD,
    usualEssential,
  ));
  const projectedSpend = round2(projectedEssential + projectedDiscretionary);

  // --- Category movement vs baseline, biggest mover first.
  const movers = [];
  for (const cat of allCats) {
    const now = thisMonth.byCategory[cat] || 0;
    const base = baseline.byCategory[cat] || 0;
    const expected = pacedBaseline.monthsUsed >= 2
      ? (pacedBaseline.byCategory[cat] || 0)
      : round2(base * (elapsedDays / totalDays));
    const delta = round2(now - expected);
    const pct = expected > 0 ? Math.round((delta / expected) * 100) : now > 0 ? 100 : 0;
    // Nothing in the last three months at all: not "+100%", just new. (A
    // category with history but none by this day — fuel bought late in the
    // month — has no fair percentage either; the UI says what a month costs.)
    const isNew = baselineWindow.length > 0 && base <= 0 && now > 0;
    movers.push({ category: cat, now, baseline: base, expectedByNow: expected, delta, pct, isNew, essential: isEssential(cat) });
  }
  movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  // --- Where the money went this month.
  const merchantTotals = new Map();
  for (const t of txns) {
    if (monthKey(t.date) !== current || !isSpend(t)) continue;
    const cur = merchantTotals.get(t.merchant) || { merchant: t.merchant, total: 0, count: 0, category: t.category };
    cur.total = addMoney(cur.total, Math.abs(t.amount));
    cur.count++;
    merchantTotals.set(t.merchant, cur);
  }
  const topMerchants = [...merchantTotals.values()].sort((a, b) => b.total - a.total).slice(0, 8);

  const categories = Object.entries(thisMonth.byCategory)
    .map(([category, amount]) => ({
      category,
      amount,
      essential: isEssential(category),
      // Given back this month: an old deposit made $2,150 of rent read "$675".
      back: sumMoney(txns.filter((t) => t.category === category && monthKey(spendDate(t)) === current && spendOf(t) < 0), (t) => -spendOf(t)),
      baseline: baseline.byCategory[category] || 0,
      share: thisMonth.spend > 0 ? Math.round((amount / thisMonth.spend) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  // Auto threshold for "that's a big one": 5% of monthly income, floor $150.
  const largePurchaseThreshold = cfg.largePurchaseThreshold > 0
    ? cfg.largePurchaseThreshold
    : Math.max(150, round2(income * 0.05));

  return {
    asOf,
    currency: display,
    excludedForeign: foreign.length
      ? { count: foreign.length, currencies: foreignCurrencies }
      : null,
    currentMonth: current,
    monthLabel: monthLabel(current),
    elapsedDays,
    totalDays,
    daysRemaining,
    daysLeft,
    since,
    monthly,
    thisMonth,
    lastMonth,
    baseline,
    pacedBaseline,
    categories,
    movers,
    topMerchants,
    largePurchaseThreshold,
    affordability: {
      income,
      provisional,
      historyMonths: baselineWindow.length,
      incomeInferred: !incomeSet,
      payStopped: pay.stopped,
      payReplaced: pay.replaced,
      payChange: incomeSet ? null : pay.changed[0] || null,
      fixedExpenses,
      fixedExpensesInferred: !fixedSet,
      homeChange: fixedSet ? null : homeChange(home, asOf),
      setAside, // of fixedExpenses: bills that don't come every month
      setAsideFor: setAside ? occasional.merchants : [],
      savingsTarget,
      savingsTargetInferred: !savingsTargetSet && savingsTarget > 0,
      observedSavings,
      allowance,
      essentialMTD,
      discretionaryMTD,
      remaining,
      expectedByNow,
      pace,
      perDay: round2(perDay),
      spentPerDay: round2(discretionaryMTD / elapsedDays),
      safeToSpendPerDay,
      runwayDays: Number.isFinite(runwayDays) ? runwayDays : null,
      projectedDiscretionary,
      projectedEssential,
      projectedSpend,
      overBudget: remaining < 0,
    },
    totals: {
      spendMTD: thisMonth.spend,
      incomeMTD: thisMonth.income,
      netMTD: thisMonth.net,
      // Not known, rather than small, when history starts partway through it.
      spendLastMonth: usable(lastMonth) ? lastMonth.spend : 0,
      spendChangePct: usable(lastMonth) && lastMonth.spend > 0
        ? Math.round(((projectedSpend - lastMonth.spend) / lastMonth.spend) * 100)
        : 0,
    },
  };
}

const latest = (a, b) => (!a ? b || null : !b ? a : a > b ? a : b);

/**
 * How far an account's own figures go: its last row, or a newer balance. Some
 * banks put today's balance in a Quicken file of last month, so that one counts
 * only as far as its rows reach. A connection's is as good as it says.
 */
const seenTo = (a) => latest(a.lastActivity, a.ofx?.length && !a.organization ? a.balances?.at(-1)?.to : a.balanceDate);

/** Rolling account balances, from a starting balance plus transaction flow. */
export function accountSummary(accounts, txns, asOf = today()) {
  const byAccount = new Map(accounts.map((a) => [a.id, { ...a, flow: 0, count: 0, lastActivity: null, since: 0, sinceCount: 0 }]));
  for (const t of txns) {
    const a = byAccount.get(t.accountId);
    if (!a) continue;
    a.flow = addMoney(a.flow, t.amount);
    a.count++;
    if (!a.lastActivity || t.date > a.lastActivity) a.lastActivity = t.date;
    if (a.balanceByHand && a.balanceDate && t.date > a.balanceDate) {
      a.since = addMoney(a.since, t.amount);
      a.sinceCount++;
    }
  }
  // A balance you typed is carried forward through the rows dated after it:
  // what Citi said you owed on the 20th, plus what you've spent since, less
  // what you've paid. It used to stay as typed, so a month of purchases later
  // net worth still counted the old figure, and only its age said otherwise.
  for (const a of byAccount.values()) {
    if (!a.sinceCount || a.balance == null || !Number.isFinite(Number(a.balance))) continue;
    const owed = normalizeAccount(a).liability;
    a.typedBalance = { amount: round2(a.balance), on: a.balanceDate, rows: a.sinceCount };
    a.balance = owed ? round2(Math.abs(a.balance) - a.since) : addMoney(a.balance, a.since);
    a.balanceDate = a.lastActivity;
  }
  // Chase's savings file looks like its checking one. The other account's rows
  // say which it is: "Online Transfer to SAV ...5678".
  const saving = new Set(txns.map((t) => /\bSAV \.{3}(\d{4})\b/i.exec(t.description || '')?.[1]).filter(Boolean));
  return [...byAccount.values()].map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type === 'checking' && a.id.startsWith('chase-') && saving.has(a.id.slice(-4)) ? 'savings' : a.type,
    // A type you chose beats the one guessed from the bank's wording; without
    // it here, net worth would go back to guessing.
    kind: a.kind ?? null,
    originalName: a.userSet?.name ? a.originalName ?? null : null,
    // An imported statement has no opening balance, so all we honestly know is
    // the net flow across the rows we were given. Don't dress that up as a balance.
    balance: a.balance != null ? round2(a.balance) : null,
    netFlow: round2(a.flow),
    count: a.count,
    lastActivity: a.lastActivity,
    // Fresh is whichever is newer: the last transaction or the balance the
    // provider last reported. A savings account that moves twice a year, or a
    // brokerage reporting positions, is current if its balance is; calling it
    // stale for having no recent transactions cried wolf on every sync.
    lastSeen: seenTo(a),
    stale: seenTo(a) ? diffDays(asOf, seenTo(a)) > 7 : a.balance == null,
    // Synced accounts know their own balance date; brokerages may carry
    // holdings. Both are absent for an imported statement.
    balanceDate: a.balanceDate ?? null,
    // A balance you typed because the export had none.
    ...(a.balanceByHand ? { balanceByHand: true } : {}),
    ...(a.typedBalance ? { typedBalance: a.typedBalance } : {}),
    organization: a.organization ?? null,
    holdings: a.holdings ?? [],
    holdingsValue: a.holdingsValue ?? null,
  }));
}

/**
 * Accounts whose latest download ends before the others, or before today:
 * [{id, name, through}], furthest behind first. Judged by the account's own
 * habits, so savings that move once a month aren't behind after two weeks, and
 * one untouched for four months is taken as finished with.
 */
export function accountsBehind(summary, txns, asOf = today()) {
  const days = new Map();
  for (const t of txns) {
    if (!days.has(t.accountId)) days.set(t.accountId, new Set());
    days.get(t.accountId).add(t.date);
  }
  const behind = [];
  for (const a of summary) {
    const on = [...(days.get(a.id) || [])].sort().slice(-30);
    const through = a.balanceByHand ? a.lastActivity : a.lastSeen;
    if (on.length < 4 || !through || a.holdings?.length) continue;
    // Emptied to the cent and quiet since: closed, not behind.
    if (a.balance === 0 && !a.balanceByHand && !/credit/i.test(String(a.kind || a.type || ''))) continue;
    const quiet = Math.max(...on.slice(1).map((d, i) => diffDays(d, on[i])));
    const lag = diffDays(asOf, through);
    if (lag >= 7 && lag > quiet * 1.5 && lag <= 120) behind.push({ id: a.id, name: a.name, through });
  }
  return behind.sort((a, b) => (a.through < b.through ? -1 : 1));
}

export { sum };
