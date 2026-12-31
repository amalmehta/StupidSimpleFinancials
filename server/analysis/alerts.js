// The flag engine. Every rule answers one question a person would actually
// ask, and every alert carries the evidence that produced it — no black boxes.

import { detectRecurring, findOverlaps, activeRecurring, subscriptionsOnly, committedBills } from './recurring.js';
import { isEssential, say, isInterest, isForeignFee, feeList } from './categorize.js';
import { isSpend } from './report.js';
import { aboutMoney, addDays, dateText, diffDays, fmtMoney, hashId, howOften, monthKey, round2, today } from '../util.js';
import { sumMoney } from '../money.js';

const SEVERITY_RANK = { critical: 0, warn: 1, info: 2 };

/**
 * Paychecks are recurring too. The detector works on spending, so income is
 * flipped negative to run through the same cadence logic.
 */
export function detectIncomeRecurring(txns, asOf = today(), seen = new Map()) {
  const income = txns.filter((t) => t.amount > 0 && t.category === 'Income');
  return detectRecurring(income.map((t) => ({ ...t, amount: -t.amount })), asOf, seen);
}

/** "Pay from Halvorsen Group Payroll" says pay twice. */
const payerName = (name) => name.replace(/ (Payroll|Salary|Paycheck|Dir(ect)?( Dep(osit)?)?)$/i, '');

/** "Citi Card Online Payment" is what the bank calls paying your Citi Card. */
const cardName = (merchant) => say(merchant).replace(/(?:\s+(?:online|web|auto|e|ach|payment|pmts?|pay|autopay|epay(?:ment)?|bill|thank|you|ppd|id))+$/i, '');

/** A card you pay that isn't here: what was bought with it is counted nowhere. */
export function buildCardAlerts(cards, asOf = today()) {
  return cards.map((c) => alert({
    // One id for the card, not one a month.
    id: hashId('card_missing', c.merchant),
    type: 'card_missing',
    date: c.date,
    severity: 'warn',
    notify: false,
    title: "You pay a card that isn't here",
    body: `${money(c.amount)} went to ${cardName(c.merchant)} on ${dateText(c.date, asOf)}. What you bought with that card isn't counted, so you've spent more than this says.`,
    amount: -c.amount,
    evidence: { merchant: c.merchant, card: c.key },
  }));
}

/** What isn't here changes every other figure, so it comes before flags as serious. */
const NOT_HERE = new Set(['card_missing', 'missing_rows']);

/** Most serious first, then what's missing, then most recent. */
export function sortAlerts(list) {
  return list.sort((a, b) =>
    (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    || (NOT_HERE.has(b.type) - NOT_HERE.has(a.type))
    || (a.date < b.date ? 1 : -1));
}

const money = fmtMoney;
const about = aboutMoney;

function alert(o) {
  return {
    id: hashId(o.type, o.key ?? '', o.date ?? ''),
    severity: 'info',
    notify: o.severity === 'critical' || o.severity === 'warn',
    ...o,
  };
}

/**
 * @param {Array} txns
 * @param {object} report  output of buildReport
 * @param {object} settings
 * @param {string} asOf
 * @returns {{alerts: Array, recurring: Array, overlaps: Array}}
 */
/**
 * @param {object} precomputed  recurring series already detected by the
 *   pipeline. Detection is the expensive part of a dashboard build and three
 *   callers used to each redo it; now it happens once per revision.
 */
export function buildAlerts(txns, report, settings, asOf = today(), precomputed = {}) {
  const out = [];
  const aff = report.affordability;
  const recurring = precomputed.recurring || detectRecurring(txns, asOf);
  // "Drop one of your three gyms" is wrong advice when you already cancelled
  // one of them: services the person marked cancelled leave the overlap count.
  const settled = precomputed.settledMerchants || new Set();
  const overlaps = findOverlaps(recurring.filter((r) => !settled.has(r.merchant)));
  const active = activeRecurring(recurring);
  const subs = subscriptionsOnly(recurring);
  const bills = committedBills(recurring);
  const month = report.currentMonth;

  // ---------------------------------------------------------------- budget
  // A provisional budget is a guess from a single partial month — not something
  // to raise alarms against. Numbers still show; the nagging waits for history.
  if (aff.allowance > 0 && !aff.provisional) {
    if (aff.remaining < 0) {
      out.push(alert({
        type: 'over_budget',
        key: month,
        date: asOf,
        severity: 'critical',
        // Plain words throughout: "extras" for what you choose to buy, "spending
        // money" for what there is for them. Not "discretionary", not "allowance".
        title: `You've gone ${about(Math.abs(aff.remaining))} over what you had for extras`,
        body: `${about(aff.discretionaryMTD)} on extras this month, with ${about(aff.allowance)} to spend on them and ${report.daysLeft === 1 ? 'today the last day' : `${report.daysLeft} days left, counting today`}. Anything more comes out of savings or the money for your bills.`,
        amount: aff.remaining,
        evidence: { allowance: aff.allowance, spent: aff.discretionaryMTD, daysRemaining: report.daysRemaining },
      }));
    // Fast against your usual is not a budget problem when the allowance is
    // nowhere near used: "3.2x your normal pace" with $544 of a $3,392
    // allowance spent on day 20 only repeated the Shopping spike. It warns
    // once you are through the allowance faster than through the month, or
    // the month is heading for most of it.
    } else if (aff.pace >= 1.15 && aff.discretionaryMTD > 50 && (
      aff.discretionaryMTD > aff.allowance * (report.elapsedDays / report.totalDays)
      || aff.projectedDiscretionary > aff.allowance * 0.8)) {
      const over = round2(aff.discretionaryMTD - aff.expectedByNow);
      out.push(alert({
        type: 'overspend_pace',
        key: month,
        date: asOf,
        severity: 'warn',
        title: `You've spent ${about(over)} more than usual on extras this month`,
        body: `${about(aff.discretionaryMTD)} so far. By this point in a usual month it's about ${about(aff.expectedByNow)}. At this rate the month ends near ${about(aff.projectedDiscretionary)}, and you have ${about(aff.allowance)} for extras.`,
        amount: over,
        evidence: { pace: aff.pace, expected: aff.expectedByNow, actual: aff.discretionaryMTD, projected: aff.projectedDiscretionary },
      }));
    }

    if (aff.remaining >= 0 && aff.runwayDays != null && aff.runwayDays < settings.lowBufferDays && report.daysRemaining > aff.runwayDays) {
      // At what has really gone out a day. The allowance's own daily share was
      // called "you've been spending", which was never what anyone had spent.
      const lasts = Math.floor(aff.remaining / aff.spentPerDay);
      out.push(alert({
        type: 'low_runway',
        key: month,
        date: asOf,
        severity: 'warn',
        title: lasts < 1 ? 'What you have for extras is nearly gone'
          : `At this pace what you have for extras lasts about ${lasts} more day${lasts === 1 ? '' : 's'}`,
        body: `${about(aff.remaining)} is left for ${report.daysLeft} days, counting today, and you've been spending about ${about(aff.spentPerDay)} a day.`,
        amount: aff.remaining,
        evidence: { remaining: aff.remaining, daysRemaining: report.daysRemaining, safePerDay: aff.safeToSpendPerDay },
      }));
    }
  }

  // ------------------------------------------------- individual large hits
  const flaggedLarge = [];
  for (const t of txns) {
    if (!isSpend(t) || t.returnedOn) continue; // taken back: nothing to confirm
    const amt = Math.abs(t.amount);
    const age = diffDays(asOf, t.date);
    if (age < 0 || age > 14) continue;
    if (amt < report.largePurchaseThreshold) continue;
    if (isEssential(t.category)) continue;

    const eatsBudget = aff.allowance > 0 && amt > aff.allowance * 0.35;
    flaggedLarge.push(t);
    out.push(alert({
      type: 'large_purchase',
      key: t.id,
      date: t.date,
      severity: eatsBudget ? 'critical' : 'warn',
      title: `${money(amt)} at ${say(t.merchant)}`,
      body: eatsBudget
        ? `That one purchase is ${Math.round((amt / aff.allowance) * 100)}% of what a whole month has for extras (${about(aff.allowance)}). ${aff.remaining >= 0 ? `${about(aff.remaining)} of it is left.` : `You're ${about(Math.abs(aff.remaining))} over for the month.`}`
        : `Any one purchase over ${about(report.largePurchaseThreshold)} is pointed out, in case it wasn't meant. This one was in ${t.category}.`,
      amount: -amt,
      category: t.category,
      evidence: { transaction: t.id, description: t.description, allowance: aff.allowance },
    }));
  }
  // ------------------------------------------------------- category spikes
  // A purchase already flagged on its own is left out of its category's
  // spike. Otherwise one $1,285 television is reported twice: once as itself
  // and again as "Shopping is up 2496%" — the same dollars, the larger number.
  // One full month is not a norm: a single November of groceries flagged
  // December as "up 132%" on someone's first import. Spikes wait for two.
  const normMonths = report.baseline?.monthsUsed ?? 3;
  for (const m of normMonths >= 2 ? report.movers : []) {
    if (m.expectedByNow <= 0) continue;
    const excluded = flaggedLarge.filter((t) => t.category === m.category && monthKey(t.date) === month);
    const excludedTotal = sumMoney(excluded, (t) => Math.abs(t.amount));
    const now = round2(m.now - excludedTotal);
    const delta = round2(now - m.expectedByNow);
    const pct = Math.round((delta / m.expectedByNow) * 100);
    if (delta < 60) continue;
    if (pct < settings.categorySpikePct) continue;
    const without = excluded.length === 1
      ? ` Not counting the ${money(Math.abs(excluded[0].amount))} at ${say(excluded[0].merchant)}, flagged on its own.`
      : excluded.length > 1
        ? ` Not counting ${excluded.length} large purchases (${about(excludedTotal)}), flagged on their own.`
        : '';
    out.push(alert({
      type: 'category_spike',
      key: `${month}:${m.category}`,
      date: asOf,
      severity: m.essential ? 'info' : 'warn',
      // Said the way a person would say it. "$435.51 so far versus $87.51 by
      // this point in a normal month (your 3-month norm is $87.51 a month)"
      // gave the same number twice and called it a norm.
      // In dollars, as "Where it went" says it: "134% more" is a sum to do.
      title: `You've spent ${about(delta)} more than usual on ${m.category.toLowerCase()} this month`,
      body: `${about(now)} so far this month. ${m.expectedByNow >= m.baseline * 0.95
        ? `A usual month is about ${about(m.baseline)} all told`
        : `By this point in a usual month it's about ${about(m.expectedByNow)}`} (going by your last ${normMonths >= 3 ? 3 : normMonths} months).${without}`,
      amount: -delta,
      category: m.category,
      evidence: { now, expected: m.expectedByNow, baseline: m.baseline, excluded: excluded.map((t) => t.id) },
    }));
  }

  // ------------------------------------------------------------- moved home
  const home = aff.homeChange;
  if (home && !home.same && diffDays(asOf, home.since) <= 45) {
    const more = round2(home.amount - home.was);
    out.push(alert({
      type: 'new_recurring',
      key: home.name,
      date: home.since,
      severity: 'info',
      title: `Your home now costs ${about(home.amount)} a month`,
      body: `You pay ${say(home.name)} now, ${about(Math.abs(more))} a month ${more > 0 ? 'more' : 'less'} than before, or ${about(Math.abs(more) * 12)} a year. What's safe to spend counts the new amount.`,
      amount: -home.amount,
      category: 'Housing',
      evidence: { merchant: home.name, from: home.was, to: home.amount },
    }));
  }

  // -------------------------------------------------------- subscriptions
  for (const r of active) {
    for (const f of r.flags) {
      if (f.type === 'price_increase') {
        out.push(alert({
          type: 'price_increase',
          key: `${r.merchant}:${f.date}`,
          date: f.date,
          severity: 'warn',
          // Rent isn't a price to shop around for, and what matters is that it's counted.
          title: r.category === 'Housing' ? `Your home costs ${f.pct}% more now` : `${say(r.merchant)} raised its price ${f.pct}%`,
          body: r.category === 'Housing'
            ? `${say(r.merchant)} went from ${money(f.from)} to ${money(f.to)} on ${dateText(f.date, asOf)}, ${about(f.annualImpact)} more a year.${home?.name === r.merchant ? ` What's safe to spend counts the new amount.` : ''}`
            : `From ${money(f.from)} to ${money(f.to)} on ${dateText(f.date, asOf)}. Charged ${howOften(r.cadence)}, that's ${about(f.annualImpact)} more a year.`,
          amount: -(f.to - f.from),
          category: r.category,
          evidence: { merchant: r.merchant, from: f.from, to: f.to, cadence: r.cadence },
        }));
      }
      if (f.type === 'trial_converted') {
        out.push(alert({
          type: 'trial_converted',
          key: r.merchant,
          date: f.date,
          severity: 'warn',
          title: `${say(r.merchant)}'s trial ended: now ${money(f.to)} ${howOften(r.cadence)}`,
          body: `It was ${money(f.from)} to begin with. Kept, it comes to ${about(r.annualCost)} a year.`,
          amount: -f.to,
          category: r.category,
          evidence: { merchant: r.merchant, from: f.from, to: f.to },
        }));
      }
      // A new habit is not a commitment to decide on: the weekly shop was
      // "New recurring charge: Trader Joe's … worth deciding on now".
      if (f.type === 'new' && r.kind !== 'regular') {
        // A new commitment that costs more a year than a single purchase big
        // enough to flag is a large purchase paid in instalments — worth
        // checking, not filing under "for information".
        const big = report.largePurchaseThreshold > 0 && r.annualCost >= report.largePurchaseThreshold;
        out.push(alert({
          type: 'new_recurring',
          key: r.merchant,
          date: f.since,
          // Nobody decides whether they want the electricity.
          severity: big && !r.essential ? 'warn' : 'info',
          title: `New recurring charge: ${say(r.merchant)}`,
          body: `${money(r.typicalAmount)} ${howOften(r.cadence)}, first seen ${dateText(f.since, asOf)}. That's ${about(r.monthlyCost)} a month, ${about(r.annualCost)} a year.${big && !r.essential ? ' Decide now, while it is new, whether you want it.' : ''}`,
          amount: -r.typicalAmount,
          category: r.category,
          evidence: { merchant: r.merchant, cadence: r.cadence, monthlyCost: r.monthlyCost },
        }));
      }
      if (f.type === 'annual_renewal_soon') {
        out.push(alert({
          type: 'annual_renewal',
          key: `${r.merchant}:${f.on}`,
          date: asOf,
          severity: 'warn',
          title: `${say(r.merchant)} renews for ${money(f.amount)} in ${r.daysUntilNext} days`,
          body: `The yearly charge is due ${dateText(f.on, asOf)}. Cancel before then if you don't want another year.`,
          amount: -f.amount,
          category: r.category,
          evidence: { merchant: r.merchant, on: f.on, amount: f.amount },
        }));
      }
    }
  }

  for (const o of overlaps) {
    const saving = round2(o.cheapest.monthlyCost * 12);
    out.push(alert({
      type: 'overlapping_subscriptions',
      key: o.group,
      date: asOf,
      severity: 'info',
      title: `${o.members.length} ${o.label}: ${about(o.monthlyTotal)} a month`,
      body: `${o.members.map((m) => `${say(m.merchant)} ${money(m.monthlyCost)}`).join(' · ')}. Dropping just ${say(o.cheapest.merchant)} would save ${about(saving)} a year.`,
      amount: -o.monthlyTotal,
      evidence: { group: o.group, members: o.members },
    }));
  }

  const recurringMonthly = sumMoney(active, (r) => r.monthlyCost);
  const subsMonthly = sumMoney(subs, (r) => r.monthlyCost);
  const billsMonthly = sumMoney(bills, (r) => r.monthlyCost);

  if (aff.allowance > 0 && !aff.provisional && subsMonthly > aff.allowance * 0.25 && subsMonthly > 40) {
    out.push(alert({
      type: 'subscription_load',
      key: month,
      date: asOf,
      severity: 'warn',
      title: `Subscriptions take ${Math.round((subsMonthly / aff.allowance) * 100)}% of what you have for extras`,
      body: `${subs.length} subscriptions come to ${about(subsMonthly)} a month, ${about(subsMonthly * 12)} a year, out of ${about(aff.allowance)} a month for extras.`,
      amount: -subsMonthly,
      evidence: { count: subs.length, monthly: subsMonthly, allowance: aff.allowance, members: subs.map((r) => r.merchant) },
    }));
  }

  // ------------------------------------------- possible double-billing
  const byDayMerchant = new Map();
  for (const t of txns) {
    if (!isSpend(t)) continue;
    if (diffDays(asOf, t.date) > 30) continue;
    const k = `${t.date}|${t.merchant}|${Math.abs(t.amount).toFixed(2)}`;
    if (!byDayMerchant.has(k)) byDayMerchant.set(k, []);
    byDayMerchant.get(k).push(t);
  }
  for (const [k, list] of byDayMerchant) {
    if (list.length < 2) continue;
    const amt = Math.abs(list[0].amount);
    if (amt < 5) continue; // coffee twice in a day is not a billing error
    out.push(alert({
      type: 'duplicate_charge',
      key: k,
      date: list[0].date,
      severity: 'warn',
      title: `${list.length} identical charges of ${money(amt)} at ${say(list[0].merchant)}`,
      body: `${list.length === 2 ? 'Both' : 'All'} on ${dateText(list[0].date, asOf)}. The same amount twice in one day at the same place is often a mistake.`,
      amount: -round2(amt * (list.length - 1)),
      category: list[0].category,
      evidence: { transactions: list.map((t) => t.id) },
    }));
  }

  // ------------------------------------------- first-time merchant, big hit
  const firstSeen = new Map();
  for (const t of txns) {
    if (!isSpend(t)) continue;
    const prev = firstSeen.get(t.merchant);
    if (!prev || t.date < prev) firstSeen.set(t.merchant, t.date);
  }
  for (const t of txns) {
    if (!isSpend(t)) continue;
    const amt = Math.abs(t.amount);
    const age = diffDays(asOf, t.date);
    if (age < 0 || age > 7) continue;
    if (firstSeen.get(t.merchant) !== t.date) continue;
    if (amt < report.largePurchaseThreshold * 0.6) continue;
    if (amt >= report.largePurchaseThreshold) continue; // already flagged as large
    out.push(alert({
      type: 'new_merchant',
      key: t.id,
      date: t.date,
      severity: 'info',
      title: `First charge at ${say(t.merchant)}: ${money(amt)}`,
      body: `You haven't paid them before, as far as your files go back. If you don't know the name, check it now.`,
      amount: -amt,
      category: t.category,
      evidence: { transaction: t.id, description: t.description },
    }));
  }

  // ------------------------------------------------------------- fees
  const fees = txns.filter((t) => t.category === 'Fees' && monthKey(t.date) === month && t.amount < 0 && !isInterest(t) && !isForeignFee(t));
  if (fees.length) {
    const total = round2(fees.reduce((s, t) => s + Math.abs(t.amount), 0));
    out.push(alert({
      type: 'fees_charged',
      key: month,
      date: fees[fees.length - 1].date,
      severity: 'warn',
      title: `${money(total)} in bank fees this month`,
      body: `${fees.length} fee${fees.length === 1 ? '' : 's'}: ${feeList(fees)}. These are usually refundable if you ask once.`,
      amount: -total,
      category: 'Fees',
      evidence: { transactions: fees.map((t) => t.id) },
    }));
  }

  // --------------------------------------------------------- interest
  // Once a card's balance is carried over, everything bought on it costs more
  // than it says. The bill shows one month of it; the year is what it costs.
  const interest = txns.filter((t) => isInterest(t) && t.date > addDays(asOf, -365) && t.date <= asOf);
  const lately = interest.filter((t) => diffDays(asOf, t.date) <= 35);
  if (lately.length) {
    const year = sumMoney(interest, (t) => -t.amount);
    const now = sumMoney(lately, (t) => -t.amount);
    out.push(alert({
      type: 'interest_charged',
      key: lately.at(-1).date.slice(0, 7),
      date: lately.at(-1).date,
      severity: 'warn',
      title: interest.length > lately.length ? `Interest has cost you ${about(year)} in the last year` : `You were charged ${money(now)} in interest`,
      body: `${interest.length > lately.length ? `${money(now)} of it was charged on ${dateText(lately.at(-1).date, asOf)}. ` : ''}It's charged when a card isn't paid in full, on everything bought with it. It stops once the whole balance is paid.`,
      amount: -now,
      category: 'Fees',
      evidence: { transactions: lately.map((t) => t.id), year },
    }));
  }

  // --------------------------------------------------------- pay that changed
  const pay = aff.payChange;
  if (pay && diffDays(asOf, pay.since) <= 45 && Math.abs(pay.now - pay.was) >= pay.was * 0.03) {
    const less = pay.now < pay.was, by = about(Math.abs(pay.now - pay.was));
    const who = payerName(say(pay.merchant));
    out.push(alert({
      type: 'income_changed',
      key: `${pay.merchant}:${pay.since}`,
      date: pay.since,
      severity: less ? 'warn' : 'info',
      title: `Your pay is now about ${about(pay.now)} a month`,
      body: `${who} pays ${about(pay.each)} each time${pay.from === pay.merchant ? `, ${by} a month ${less ? 'less' : 'more'} than before` : `, ${by} a month ${less ? 'less' : 'more'} than ${payerName(say(pay.from))} did`}. What's safe to spend goes by the new pay.${pay.count < 2 ? ` That's from one paycheck, taking it to come as often as the old pay did.` : ''}`,
      amount: round2(pay.now - pay.was),
      evidence: { merchant: pay.merchant, from: pay.from, was: pay.was, now: pay.now, count: pay.count },
    }));
  }

  // ------------------------------------------------------ income didn't land
  // Late is judged against the rows you have. Opening the app on January 5th
  // with an import that stops on December 19th said the paycheck was 7 days
  // late: it had not been downloaded yet. The deposit is late only when the
  // account it lands in has rows from after the day it was due.
  const lastRow = new Map();
  for (const t of txns) if (!(lastRow.get(t.accountId) >= t.date)) lastRow.set(t.accountId, t.date);
  for (const r of (precomputed.incomeRecurring || detectIncomeRecurring(txns, asOf))) {
    if (r.typicalAmount < 200) continue;
    let through = '';
    for (const t of txns) {
      if (t.merchant !== r.merchant || t.amount <= 0 || t.category !== 'Income') continue;
      const last = lastRow.get(t.accountId) || '';
      if (last > through) through = last;
    }
    // Another job pays now, or it has been too long to call it late.
    if (report.affordability.payReplaced?.includes(r.merchant)) continue;
    const gone = report.affordability.payStopped?.find((s) => s.merchant === r.merchant);
    if (gone) {
      out.push(alert({
        type: 'income_stopped',
        key: `${r.merchant}:${gone.last}`,
        date: asOf,
        severity: 'warn',
        title: `Pay from ${payerName(say(r.merchant))} seems to have stopped`,
        body: `The last came on ${dateText(gone.last, asOf)}, and it used to come ${howOften(r.cadence)}.${report.affordability.incomeInferred ? ` What's safe to spend now goes by what still comes in: ${report.affordability.income > 0 ? `about ${about(report.affordability.income)} a month` : 'nothing regular'}.` : ''}`,
        amount: r.typicalAmount,
        evidence: { merchant: r.merchant, last: gone.last, typical: r.typicalAmount },
      }));
      continue;
    }
    const seenTo = through && through < asOf ? through : asOf;
    const overdue = diffDays(seenTo, r.nextExpected);
    if (overdue > 5 && overdue < 45) {
      out.push(alert({
        type: 'income_missing',
        key: `${r.merchant}:${r.nextExpected}`,
        date: asOf,
        severity: 'warn',
        title: `${say(r.merchant)} deposit is ${overdue} days late`,
        body: `About ${about(r.typicalAmount)} was due around ${dateText(r.nextExpected, asOf)} (it comes ${howOften(r.cadence)}), and nothing has arrived${seenTo < asOf ? ` in what you've imported, up to ${dateText(seenTo, asOf)}` : ''}. This month's figures may be off until it does.`,
        amount: r.typicalAmount,
        evidence: { merchant: r.merchant, expected: r.nextExpected, typical: r.typicalAmount },
      }));
    }
  }

  sortAlerts(out);
  return { alerts: out, recurring, overlaps, recurringMonthly, subsMonthly, billsMonthly };
}
