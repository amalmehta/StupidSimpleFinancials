// Leakage: money that leaves a little at a time and is never decided on.
//
// Cleanup (bloat.js) handles the recurring half — subscriptions and fees. This
// is the other half: the habits. A $6 coffee is not a decision anybody makes
// badly; 70 of them in a quarter is a decision nobody made at all. Three jobs:
//
//   1. Habits — frequent small purchases of one kind, sized up to a year, with
//      what trimming a third of them is worth. A third, because "stop" is
//      advice nobody follows and "a bit less" is not a number.
//   2. Delivery — what having it brought costs over fetching it, from this
//      person's own receipts: explicit fee and tip rows where the bank shows
//      them, and the gap between their delivery and their eat-out tickets.
//   3. A watch list the person chooses — things they want less of. Opt-in and
//      off by default: the app does not decide what is unhealthy, it only
//      keeps count of what it was asked to.
//
// And one figure across all of it, plus Cleanup, where every transaction is
// counted at most once.
//
// Every number is worked from the user's own transactions. No benchmarks
// against other people, no scores, no rules of thumb dressed up as facts.

import { isEssential, say } from './categorize.js';
import { isSpend } from './report.js';
import { subscriptionsOnly } from './recurring.js';
import { aboutMoney as about, addDays, fmtMoney as money, round2, today } from '../util.js';
import { sumMoney } from '../money.js';

const WINDOW = 90;              // days of history a habit is judged on
const RECENT = 30;              // "lately", for the trend
const MIN_COUNT = 6;            // about twice a month before it is a habit
const MIN_ANNUAL = 120;         // below this it is not worth a line
const FREQUENT_COUNT = 8;       // one merchant, any kind, this often = a habit
const TRIM = 1 / 3;             // the trimmed share used for every saving
const ONE_OFF = 100;            // a purchase this size is a decision, not a leak

const DELIVERY = /DOORDASH|UBER EATS|UBEREATS|GRUBHUB|SEAMLESS|POSTMATES|CAVIAR|GOPUFF/;
const DELIVERY_FEE = /\bFEE\b|\bTIP\b|SERVICE CH|DELIVERY CH/;
// Membership fees ride on the same merchants; they belong to Cleanup.
const MEMBERSHIP = /DASHPASS|UBER ONE|UBER PASS|GRUBHUB\+|GOPUFF FAM|MEMBERSHIP/;
const COFFEE = /STARBUCKS|BLUE BOTTLE|PEET|DUNKIN|COFFEE|PHILZ|DUTCH BROS|TIM HORTONS|\bCAFE\b/;

/**
 * Kinds of habit, checked in order; a transaction belongs to the first that
 * matches. `max` caps the amount, because a $9 Uber is a short ride and a $60
 * one is an airport run, which is a different decision.
 */
export const HABITS = [
  { key: 'coffee',      label: 'Coffee runs',            match: COFFEE,
    lever: 'Making a third of these at home is the change least likely to be missed.' },
  { key: 'fast_food',   label: 'Fast food',              match: /MCDONALD|BURGER KING|WENDY'?S|TACO BELL|\bKFC\b|POPEYES|CHICK-FIL|JACK IN THE BOX|SONIC DRIVE|ARBY|FIVE GUYS|IN-N-OUT|DOMINO|PIZZA HUT|PAPA JOHN/,
    lever: 'Most of these are meals that weren\'t planned; one more planned meal a week covers a third.' },
  { key: 'convenience', label: 'Convenience-store top-ups', match: /7-ELEVEN|7 ELEVEN|CIRCLE K|WAWA|SHEETZ|QUIKTRIP|AMPM|CONVENIENCE|VENDING|CANTEEN|NAYAX/, max: 20,
    lever: 'Small top-ups add up because each one is too small to notice; one bigger shop replaces several.' },
  { key: 'short_rides', label: 'Short rides',            match: /LYFT|UBER(?! ?EATS| ONE| PASS)/, max: 20,
    lever: 'Short trips are where walking, transit or a bike cost least to switch to.' },
  { key: 'app_purchases', label: 'App and game purchases', match: /APPLE\.COM\/BILL|APL\*|GOOGLE \*|STEAM|PLAYSTATION|XBOX|NINTENDO|ROBLOX|TWITCH/,
    lever: 'Removing the saved card from the store, or turning on purchase approval, puts a pause before each one.' },
  { key: 'small_orders', label: 'Small online orders',   match: /AMAZON|AMZN|SHEIN|TEMU|ALIEXPRESS|WISH COM/, max: 40,
    lever: 'Batching small orders into one a week lets the wait cancel some of them.' },
];

/**
 * Things a person can ask to see less of. Nothing here is on by default and
 * nothing here is labelled for them; these are only ways to find the rows.
 * Any category name is accepted as well.
 */
export const AVOID_GROUPS = [
  { key: 'alcohol',   label: 'Alcohol and bars',  match: /LIQUOR|WINE|SPIRITS|BEVMO|TOTAL WINE|BREWING|BREWERY|TAVERN|\bPUB\b|\bBAR\b|SALOON|TAPROOM/ },
  { key: 'gambling',  label: 'Betting and lottery', match: /DRAFTKINGS|FANDUEL|BETMGM|CAESARS SPORT|POINTSBET|BETRIVERS|LOTTERY|LOTTO|CASINO|SPORTSBOOK|BOVADA|PRIZEPICKS/ },
  { key: 'tobacco',   label: 'Tobacco and vaping', match: /SMOKE SHOP|TOBACCO|VAPE|JUUL|CIGAR/ },
  { key: 'fast_food', label: 'Fast food',          match: HABITS[1].match },
  { key: 'delivery',  label: 'Food delivery',      match: DELIVERY },
  { key: 'gaming',    label: 'Games and in-app purchases', match: HABITS[4].match },
  { key: 'shopping',  label: 'Online shopping',    match: /AMAZON|AMZN|SHEIN|TEMU|ALIEXPRESS|ETSY|EBAY|WISH COM/ },
];

const perYear = (amount, days) => round2((amount * 365) / days);
const sentenceCase = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function trendOf(rows, asOf) {
  const cut = addDays(asOf, -RECENT);
  const recent = sumMoney(rows.filter((t) => t.date > cut), (t) => -t.amount);
  const prior = sumMoney(rows.filter((t) => t.date <= cut), (t) => -t.amount);
  // The prior 60 days, scaled to 30, is this person's own norm.
  const norm = round2(prior / ((WINDOW - RECENT) / RECENT));
  let direction = 'steady';
  if (norm > 0 && recent >= norm * 1.25) direction = 'up';
  else if (recent <= norm * 0.8) direction = 'down';
  return { recent, norm, direction };
}

function topMerchants(rows, n = 3) {
  const by = new Map();
  for (const t of rows) by.set(t.merchant, (by.get(t.merchant) || 0) + 1);
  return [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([m, count]) => ({ merchant: m, count }));
}

/**
 * "about 4 times a month" for 3.7: nobody goes somewhere 3.7 times, and the
 * decimal read like a statistic. The exact figure stays in `perMonth`.
 */
export function timesAMonth(n, noun = '') {
  const r = Math.max(1, Math.round(n));
  if (noun) return `about ${r} ${noun}${r === 1 ? '' : 's'} a month`;
  return r === 1 ? 'about once a month' : r === 2 ? 'about twice a month' : `about ${r} times a month`;
}

function summarise(rows, asOf) {
  const total = sumMoney(rows, (t) => -t.amount);
  const annualCost = perYear(total, WINDOW);
  return {
    count: rows.length,
    perMonth: Math.round((rows.length * 300) / WINDOW) / 10,
    average: round2(total / rows.length),
    monthlyCost: round2(annualCost / 12),
    annualCost,
    trend: trendOf(rows, asOf),
    merchants: topMerchants(rows),
    transactions: rows.slice(-10).map((t) => t.id),
  };
}

/**
 * The rows leakage is allowed to look at: spending in the window from
 * merchants Cleanup doesn't already list, and no membership fees. `exclude`
 * is that set of merchants — Cleanup's, so a dollar is never in both.
 */
function candidates(txns, exclude, asOf) {
  const start = addDays(asOf, -WINDOW);
  return txns.filter((t) =>
    isSpend(t)
    && t.date > start && t.date <= asOf
    && !exclude.has(t.merchant)
    && !MEMBERSHIP.test(String(t.description).toUpperCase()));
}

/** The merchants Cleanup has already counted or listed. */
export function cleanupMerchants(bloat, recurring = []) {
  if (!bloat) return new Set(subscriptionsOnly(recurring).filter((r) => r.category === 'Subscriptions').map((r) => r.merchant));
  return new Set([
    ...(bloat.items || []).flatMap((i) => i.watch?.merchants || [i.merchant]),
    ...(bloat.review || []).map((r) => r.merchant),
  ].filter(Boolean));
}

/** 1. Habits. `claimed` collects transaction ids so nothing is counted twice. */
export function findHabits(txns, exclude = new Set(), asOf = today(), claimed = new Set()) {
  const rows = candidates(txns, exclude, asOf).filter((t) => !claimed.has(t.id));
  const groups = new Map(HABITS.map((h) => [h.key, []]));
  const rest = [];
  for (const t of rows) {
    const hay = String(t.description).toUpperCase();
    // Delivery has its own section, where the saving is the premium, not a third.
    if (DELIVERY.test(hay)) continue;
    const habit = HABITS.find((h) => h.match.test(hay) && (!h.max || -t.amount <= h.max));
    if (habit) groups.get(habit.key).push(t);
    else rest.push(t);
  }

  const found = [];
  const push = (base, list) => {
    if (list.length < MIN_COUNT) return;
    const s = summarise(list, asOf);
    if (s.annualCost < MIN_ANNUAL) return;
    for (const t of list) claimed.add(t.id);
    const fewer = Math.max(1, Math.round(s.perMonth * TRIM));
    found.push({
      ...base,
      ...s,
      saving: round2(s.annualCost * TRIM),
      title: `${base.label}: ${timesAMonth(s.perMonth)}, ${money(s.annualCost, false)} a year`,
      reason: `${s.count} in the last ${WINDOW} days, ${about(s.average)} each on average`
        // "— mostly Sweetgreen" on the Sweetgreen card said its own name again.
        + (s.merchants.length && !String(base.key).startsWith('merchant:') ? `, mostly ${s.merchants.map((m) => say(m.merchant)).join(', ')}.` : '.'),
      suggestion: `About ${fewer} fewer a month keeps ${money(s.annualCost * TRIM, false)} a year. ${base.lever}`,
    });
  };

  for (const h of HABITS) push({ key: h.key, label: h.label, lever: h.lever }, groups.get(h.key));

  // Anything discretionary bought this often is a habit, whatever it is.
  const byMerchant = new Map();
  for (const t of rest) {
    if (isEssential(t.category) || t.category === 'Gifts') continue; // giving isn't a habit to cut
    // Rows with no readable merchant are many different things that happen to
    // share a blank. Grouped, they made "UNKNOWN: 23 a month" a habit.
    if (!t.merchant || t.merchant === 'UNKNOWN') continue;
    if (!byMerchant.has(t.merchant)) byMerchant.set(t.merchant, []);
    byMerchant.get(t.merchant).push(t);
  }
  for (const [merchant, list] of byMerchant) {
    if (list.length < FREQUENT_COUNT) continue;
    push({
      key: `merchant:${merchant}`,
      label: say(merchant),
      category: list[0].category,
      lever: 'Going this often is a habit more than a choice; skipping every third visit is all it takes.',
    }, list);
  }

  return found.sort((a, b) => b.annualCost - a.annualCost);
}

/** 2. What delivery costs over fetching it yourself. */
export function findDeliveryLeak(txns, exclude = new Set(), asOf = today(), claimed = new Set()) {
  const rows = candidates(txns, exclude, asOf).filter((t) => !claimed.has(t.id));
  const delivery = rows.filter((t) => DELIVERY.test(String(t.description).toUpperCase()));
  if (delivery.length < 4) return null;

  const isFee = (t) => DELIVERY_FEE.test(String(t.description).toUpperCase());
  const fees = delivery.filter(isFee);
  const orders = delivery.filter((t) => !isFee(t));

  // The comparison: what this person spends on a meal they go out for.
  // Coffee would drag the average down and flatter delivery, so it's left out.
  const dineIn = rows.filter((t) =>
    t.category === 'Dining'
    && !DELIVERY.test(String(t.description).toUpperCase())
    && !COFFEE.test(String(t.description).toUpperCase()));

  const orderTotal = sumMoney(orders, (t) => -t.amount);
  const avgOrder = orders.length ? round2(orderTotal / orders.length) : 0;
  const avgDineIn = dineIn.length >= 3 ? round2(sumMoney(dineIn, (t) => -t.amount) / dineIn.length) : null;
  const premiumPerOrder = avgDineIn === null ? 0 : round2(Math.max(0, avgOrder - avgDineIn));

  const feesAnnual = perYear(sumMoney(fees, (t) => -t.amount), WINDOW);
  const premiumAnnual = perYear(premiumPerOrder * orders.length, WINDOW);
  const spendAnnual = perYear(orderTotal + sumMoney(fees, (t) => -t.amount), WINDOW);
  // The change worth pricing is picking up half the orders, not none of them.
  const saving = round2((feesAnnual + premiumAnnual) / 2);
  if (saving < MIN_ANNUAL / 2) return null;

  for (const t of delivery) claimed.add(t.id);
  const ordersPerMonth = Math.round((orders.length * 300) / WINDOW) / 10;

  const parts = [];
  if (fees.length) parts.push(`${fees.length} separate fee or tip charge${fees.length === 1 ? '' : 's'} (${money(feesAnnual, false)} a year)`);
  if (premiumPerOrder > 0) parts.push(`orders averaging ${about(avgOrder)} against ${about(avgDineIn)} when you eat out, ${about(premiumPerOrder)} more each time`);

  return {
    key: 'delivery',
    orders: orders.length,
    ordersPerMonth,
    averageOrder: avgOrder,
    averageDineIn: avgDineIn,
    premiumPerOrder,
    feeCount: fees.length,
    feesAnnual,
    premiumAnnual,
    spendAnnual,
    saving,
    trend: trendOf(delivery, asOf),
    merchants: topMerchants(delivery),
    transactions: delivery.slice(-10).map((t) => t.id),
    estimate: premiumPerOrder > 0,
    title: `Delivery: ${timesAMonth(ordersPerMonth, 'order')}, ${money(spendAnnual, false)} a year`,
    reason: parts.length ? `${sentenceCase(parts.join('; '))}.` : `${orders.length} orders in the last ${WINDOW} days.`,
    suggestion: `Picking up half of these instead keeps about ${money(saving, false)} a year.`
      + (premiumPerOrder > 0 ? ' The gap partly reflects bigger orders, so treat it as an estimate.' : ''),
  };
}

/** 3. The person's own watch list. Quiet: a count and a trend, no verdict. */
export function findAvoidSpend(txns, exclude = new Set(), groups = [], asOf = today(), claimed = new Set()) {
  if (!Array.isArray(groups) || !groups.length) return [];
  const rows = candidates(txns, exclude, asOf);
  const out = [];
  for (const key of groups) {
    const group = AVOID_GROUPS.find((g) => g.key === key);
    const label = group ? group.label : key;
    const list = rows.filter((t) => (group
      ? group.match.test(String(t.description).toUpperCase())
      : t.category === key));
    const base = { key, label, kind: group ? 'group' : 'category' };
    if (!list.length) {
      out.push({ ...base, count: 0, annualCost: 0, saving: 0, trend: { recent: 0, norm: 0, direction: 'steady' }, merchants: [],
        line: `Nothing in the last ${WINDOW} days.` });
      continue;
    }
    const s = summarise(list, asOf);
    // Only rows no habit already counted go into the total, and not one-off
    // big purchases: a television in "Shopping" is a decision, not a leak.
    const fresh = list.filter((t) => !claimed.has(t.id) && -t.amount <= ONE_OFF);
    for (const t of fresh) claimed.add(t.id);
    const saving = round2(perYear(sumMoney(fresh, (t) => -t.amount), WINDOW) * TRIM);
    const { recent, norm, direction } = s.trend;
    const change = norm > 0 ? Math.round(((recent - norm) / norm) * 100) : null;
    const versus = change === null ? 'nothing in the two months before'
      : change === 0 ? 'the same as your usual month'
      : `${Math.abs(change)}% ${change > 0 ? 'above' : 'below'} your usual ${money(norm, false)}`;
    out.push({
      ...base,
      ...s,
      saving,
      // The year figure comes from the whole 90 days, not the 30 just named:
      // "$61 in the last 30 days … $873 a year at this rate" did not add up.
      line: `${money(recent, false)} in the last ${RECENT} days, ${versus}. About ${money(s.annualCost, false)} a year, going by the last ${WINDOW} days.`,
    });
  }
  return out;
}

/**
 * Everything, and the one number. Cleanup's figure comes in as it is: it is
 * recurring charges and fees, which none of the sections above look at.
 */
export function findLeakage(txns, recurring, bloat, settings = {}, asOf = today()) {
  const claimed = new Set();
  const exclude = cleanupMerchants(bloat, recurring);
  const delivery = findDeliveryLeak(txns, exclude, asOf, claimed);
  const habits = findHabits(txns, exclude, asOf, claimed);
  const avoid = findAvoidSpend(txns, exclude, settings.avoidGroups || [], asOf, claimed);

  const totals = {
    subscriptions: round2(bloat?.totals?.identifiedAnnual || 0),
    // In whole dollars, as each is shown, so the rows add up to the total.
    habits: sumMoney(habits, (h) => Math.round(h.saving)),
    delivery: delivery ? Math.round(delivery.saving) : 0,
    watchlist: sumMoney(avoid, (a) => Math.round(a.saving)),
  };
  totals.annual = round2(totals.subscriptions + totals.habits + totals.delivery + totals.watchlist);
  totals.monthly = round2(totals.annual / 12);

  return {
    window: WINDOW,
    habits,
    delivery,
    avoid,
    avoidOptions: AVOID_GROUPS.map(({ key, label }) => ({ key, label })),
    totals,
  };
}
