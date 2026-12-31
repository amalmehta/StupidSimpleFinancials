// "You're spending too much on X lately" — and what to actually do about it.
//
// Two jobs, both answering the same complaint about the old behaviour: a flag
// that says `category_spike · Dining up 74%` is a measurement, and nobody has
// ever changed their habits because of a measurement.
//
//   1. A rolling-window detector. Everything else here compares months, which
//      means a run that starts on the 20th is invisible until the 1st. A bad
//      fortnight is a thing people can still do something about; a bad month
//      is a thing they can only regret. So: last 14 days against the same
//      holding's own recent norm.
//
//   2. Coaching attached to every flag that implies an action. Not advice in
//      general terms — "cook more", "cancel things" — but the arithmetic the
//      person would have to do themselves: how much over, concentrated where,
//      what per day is left, and what the single biggest lever is worth in
//      dollars a month.
//
// Every number here comes from the user's own transactions. Nothing is a rule
// of thumb, a benchmark against other people, or a target somebody else set.

import { isEssential, say } from './categorize.js';
import { isRefund, isSpend, spendDate } from './report.js';
import { nextOnCadence } from './recurring.js';
import { aDay, aboutMoney, addDays, dateText, diffDays, fmtMoney, hashId, round2, timesUsual, today } from '../util.js';

const money = fmtMoney; // a charge you could look up
const about = aboutMoney; // everything else

const WINDOW_DAYS = 14;       // "recently" — short enough to still act on
const LOOKBACK_WINDOWS = 3;   // how many prior windows set the norm
const MIN_DELTA = 75;         // dollars over norm before it is worth saying
const SPIKE_RATIO = 1.5;      // how much above its own norm counts as a run
const MIN_CHARGES = 2;        // one charge is a purchase, not a pattern

/**
 * Spending runs over the last fortnight, by category and by merchant.
 *
 * @param {Array} txns
 * @param {object} report
 * @param {object} opts
 * @param {Set<string>} opts.skipCategories  categories already flagged this
 *   month by the monthly spike rule — saying the same thing twice in two
 *   dialects is how a flag list becomes wallpaper.
 * @param {Array} opts.recurring  detected recurring series, whose charges are
 *   excluded. This matters more than it sounds: rent is one charge a month,
 *   so in any fortnight it is either the whole $2,150 or nothing, and against
 *   an average it reads as "up 200% on housing lately" every single month.
 *   The app already refuses to make that mistake on the monthly view; a
 *   rolling window must not reintroduce it. What is left after bills and
 *   subscriptions come out is variable spending — which is the only kind a
 *   person can do anything about this week anyway.
 * @param {Set<string>} opts.excludeTransactions  ids of purchases already
 *   flagged on their own (large_purchase), kept out of the window.
 */
export function findSpendingRuns(txns, report, settings = {}, asOf = today(), opts = {}) {
  const skip = opts.skipCategories || new Set();
  const committed = new Set((opts.recurring || []).map((r) => r.merchant));
  const excluded = opts.excludeTransactions || new Set();
  const windowStart = addDays(asOf, -(WINDOW_DAYS - 1));
  const normStart = addDays(asOf, -(WINDOW_DAYS * (LOOKBACK_WINDOWS + 1)));

  const spend = txns.filter((t) =>
    isSpend(t) && t.date >= normStart && t.date <= asOf && !committed.has(t.merchant) && !excluded.has(t.id));
  // Without a norm there is nothing to be above. Say nothing rather than
  // calling a first fortnight of data a spike.
  const history = txns.filter((t) => isSpend(t));
  const haveDays = history.length ? diffDays(asOf, history[0].date) : 0;
  if (haveDays < WINDOW_DAYS * 2) return [];

  const recent = spend.filter((t) => t.date >= windowStart);
  const prior = spend.filter((t) => t.date < windowStart);
  // A short history gets however many whole windows it has, so the norm is an
  // average over real elapsed time rather than a number divided by three.
  const priorWindows = Math.max(1, Math.min(LOOKBACK_WINDOWS, Math.floor((haveDays - WINDOW_DAYS) / WINDOW_DAYS)));

  const runs = [];
  const aff = report.affordability;

  for (const [category, recentTotal] of totalsBy(recent, (t) => t.category)) {
    if (skip.has(category)) continue;
    const norm = round2((sumFor(prior, (t) => t.category === category) / priorWindows) || 0);
    const delta = round2(recentTotal - norm);
    if (norm <= 0 || delta < MIN_DELTA || recentTotal < norm * SPIKE_RATIO) continue;
    // One charge is not a run. A single big hit is already the
    // large_purchase flag's job, and calling it a habit would be wrong.
    const count = recent.filter((t) => t.category === category).length;
    if (count < MIN_CHARGES) continue;

    const essential = isEssential(category);
    const merchants = topMerchants(recent.filter((t) => t.category === category), 3);
    const priorMerchants = new Map(topMerchants(prior.filter((t) => t.category === category), 50).map((m) => [m.merchant, m]));

    runs.push({
      kind: 'category',
      category,
      essential,
      recent: recentTotal,
      norm,
      delta,
      pct: Math.round(((recentTotal / norm) - 1) * 100),
      windowDays: WINDOW_DAYS,
      from: windowStart,
      to: asOf,
      merchants: merchants.map((m) => ({
        ...m,
        // Per window, so "up from" compares like with like.
        priorPerWindow: round2((priorMerchants.get(m.merchant)?.total || 0) / priorWindows),
      })),
      // What this run costs against the thing it competes with.
      shareOfAllowance: !essential && aff.allowance > 0 ? round2((delta / aff.allowance) * 100) : null,
    });
  }

  runs.sort((a, b) => b.delta - a.delta);
  return runs;
}

/** Those runs as alerts, with the coaching already attached. */
export function buildRunAlerts(runs, report, settings = {}, asOf = today()) {
  return runs.map((run) => {
    const lead = run.merchants[0];
    const concentrated = lead && lead.total > run.recent / 2;

    return {
      id: hashId('spending_streak', `${run.category}:${asOf.slice(0, 7)}`, asOf),
      type: 'spending_streak',
      key: `${run.category}:${asOf.slice(0, 7)}`,
      date: asOf,
      severity: run.essential ? 'info' : 'warn',
      notify: !run.essential,
      title: `You're spending more on ${run.category} lately: ${about(run.recent)} in ${run.windowDays} days`,
      body: [
        `You usually spend about ${about(run.norm)} in ${run.windowDays} days, so that's ${about(run.delta)} more${timesUsual(run.pct) ? `, or ${timesUsual(run.pct)} usual` : ''}.`,
        concentrated
          ? `Most of it is one place: ${say(lead.merchant)}, ${about(lead.total)} over ${lead.count} ${lead.count === 1 ? 'charge' : 'charges'}${lead.priorPerWindow > 0 ? ` (usually ${about(lead.priorPerWindow)})` : ''}.`
          : run.merchants.length > 1
            ? `Spread across ${run.merchants.map((m) => `${say(m.merchant)} ${about(m.total)}`).join(', ')}.`
            : '',
        run.shareOfAllowance
          ? `The extra alone is ${Math.round(run.shareOfAllowance)}% of what a month has for extras.`
          : run.essential
            ? `It's an essential, so this is only for you to know.`
            : '',
      ].filter(Boolean).join(' '),
      amount: -run.delta,
      category: run.category,
      coach: coachRun(run, report),
      evidence: {
        window: { from: run.from, to: run.to },
        recent: run.recent,
        norm: run.norm,
        merchants: run.merchants,
      },
    };
  });
}

/**
 * The arithmetic for calming a run down.
 *
 * The shape that works: name the lever, price the lever, give a number per
 * day or per week that is small enough to be real. "Spend less on dining" is
 * useless; "three DoorDash orders a week instead of six is $96 a month" is a
 * decision someone can make on the spot.
 */
function coachRun(run, report) {
  const steps = [];
  const normPerDay = round2(run.norm / run.windowDays);

  steps.push(`Going back to your usual ${about(normPerDay)} a day is enough. No need to go below it.`);

  const lead = run.merchants[0];
  if (lead && lead.count >= 2) {
    const avg = round2(lead.total / lead.count);
    const perWeek = (lead.count / run.windowDays) * 7;
    const halved = round2(avg * (perWeek / 2) * 4.33);
    steps.push(`The most went to ${say(lead.merchant)}: ${lead.count} times, about ${about(avg)} each. Going half as often saves about ${about(halved)} a month.`);
  }

  const tactic = TACTICS[run.category];
  if (tactic) steps.push(tactic);

  // The two weeks can end in January and still be mostly presents.
  const presents = [run.from, run.to].some((d) => String(d).slice(5, 7) === '12');
  steps.push(`Was it ${presents ? 'presents, a trip or a repair' : 'a trip, a repair or a birthday'}? Dismiss this, and it won't come up again this month.`);
  return steps;
}

/**
 * One concrete tactic per category, kept deliberately mechanical. These are
 * the few places where the specific *kind* of spending suggests a specific
 * move, and none of them is a lecture about choices.
 */
const TACTICS = {
  Dining: 'Pick your eating-out days at the start of the week. At 7pm the answer is always yes.',
  Groceries: 'One shop a week with a list costs less than three quick trips.',
  Shopping: 'Leave anything that can wait in the basket for two days, and see if you still want it.',
  Entertainment: 'Look under Ways to save first: some of this may be a subscription, which you only have to cancel once.',
  Transport: 'With this many rides, check whether a transit pass, or driving and parking, would cost less.',
  Travel: 'If this is for a trip you already planned, there may be nothing to change.',
  Health: 'Check which of these your insurance will pay back.',
  Subscriptions: 'Ways to save lists them by cost, with how to cancel each one.',
};

/**
 * Coaching for the flags that already existed.
 *
 * Each case answers "and what do I do?" using the person's own figures. Flags
 * that are purely informational, or that already carry their own instructions
 * (the cleanup findings carry cancellation routes), get nothing — an advice
 * block on every single row is noise, and noise is what this is fixing.
 */
export function coachFor(alert, ctx) {
  const { report, transactions = [], recurring = [], asOf = today() } = ctx;
  const aff = report.affordability;
  const { daysLeft } = report; // counting today

  switch (alert.type) {
    case 'over_budget': {
      const steps = [
        `Holding off on extras ${daysLeft === 1 ? 'today, the last day,' : `for the ${daysLeft} days left`} keeps it from growing.`,
      ];
      const cuts = biggestDiscretionary(transactions, report, asOf);
      if (cuts.length) {
        steps.push(`Most of it went on ${cuts.map((c) => `${c.category} (${about(c.total)})`).join(', ')}.`);
      }
      const due = upcomingCommitments(recurring, asOf, report.daysRemaining);
      if (due.total > 0) {
        steps.push(`Still to come this month: ${about(due.total)} of regular charges${due.items.length ? ` (${due.items.slice(0, 3).map((i) => `${say(i.merchant)} ${money(i.amount)}${i.count > 1 ? ` over ${i.count} charges` : ''}`).join(', ')})` : ''}.`);
      }
      steps.push(`You can take it from savings, spend very little until the month ends, or leave yourself less for next month.`);
      return steps;
    }

    case 'overspend_pace': {
      const steps = [
        `You have ${about(Math.max(0, aff.remaining))} for ${daysLeft === 1 ? 'today, the last day of the month' : `${daysLeft} days, counting today: ${about(aff.safeToSpendPerDay)} a day`}. You've been spending about ${about(aff.spentPerDay)} a day.`,
      ];
      const cuts = biggestDiscretionary(transactions, report, asOf);
      if (cuts.length) {
        const quarter = round2(cuts[0].total * 0.25);
        steps.push(`The most went on ${cuts[0].category}, ${about(cuts[0].total)}. A quarter less there is ${about(quarter)}, and easier than cutting a little everywhere.`);
      }
      steps.push(`A quiet week and this goes away by itself.`);
      return steps;
    }

    case 'low_runway': {
      return [
        aff.safeToSpendPerDay > 0 ? `To make it last, keep to ${about(aff.safeToSpendPerDay)} a day, today included.`
          : 'Holding off on extras until the month ends is what makes it last.',
        `If rent or another bill falls in those days, take it off first.`,
      ];
    }

    case 'category_spike': {
      const cat = alert.category;
      const inCat = transactions.filter((t) => isSpend(t) && t.category === cat && t.date.slice(0, 7) === report.currentMonth);
      const merchants = topMerchants(inCat, 3);
      const steps = [];
      if (merchants.length) {
        // The list adds up to the figure in the alert: refunds this month
        // come off it, as they come off the month. "Nordstrom $240.00 (1×),
        // Macy's $180.00 (1×), Amazon $60.71 (1×)" made $480.71 of a $435.51
        // month, with the $45.20 Amazon gave back nowhere.
        const back = topMerchants(transactions.filter((t) => isRefund(t) && t.category === cat && spendDate(t).slice(0, 7) === report.currentMonth), 3);
        const named = merchants.map((m) => `${say(m.merchant)} ${about(m.total)}${m.count > 1 ? ` (${m.count} times)` : ''}`);
        const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}` : named[0];
        const less = back.length ? `, less ${back.map((b) => `${about(b.total)} ${say(b.merchant)} gave back`).join(' and ')}` : '';
        steps.push(`Where it went: ${list}${less}.`);
        const lead = merchants[0];
        if (lead.count >= 3) {
          steps.push(`${say(lead.merchant)} was about ${about(lead.total / lead.count)} each time. Going a little less often will do more than spending less each time.`);
        }
      }
      const ev = alert.evidence || {};
      if (ev.baseline) {
        const left = round2(ev.baseline - (ev.now || 0));
        const each = aDay(left, daysLeft);
        steps.push(left > 0
          ? `To finish the month at your usual ${about(ev.baseline)}, keep ${cat.toLowerCase()} to ${each > 0 && daysLeft > 1 ? `about ${about(each)} a day` : about(left)} from here.`
          // Saying "$0.00 a day" here would read as a broken number rather
          // than as the fact that the month's normal spend is already gone.
          : `You've already spent ${about(Math.abs(left))} more than a usual month's ${cat.toLowerCase()}. Anything else this month adds to that.`);
      }
      if (TACTICS[cat]) steps.push(TACTICS[cat]);
      return steps;
    }

    case 'large_purchase': {
      const steps = [
        `If you meant to buy it, there's nothing to do. Dismiss this.`,
        `If not, act soon: most shops take returns for 14 to 30 days, and most cards let you dispute a charge for 60 days after the statement.`,
      ];
      if (aff.allowance > 0 && aff.remaining >= 0) {
        steps.push(`That leaves ${about(aff.remaining)} for extras ${daysLeft === 1 ? 'today, the last day of the month' : `this month: ${about(aff.safeToSpendPerDay)} a day for ${daysLeft} days, counting today`}.`);
      }
      return steps;
    }

    case 'duplicate_charge': {
      return [
        `Call the merchant first. A real double charge is usually refunded over the phone.`,
        `If they won't, ask your card company for a chargeback: two charges, same amount, same date.`,
        `Don't leave it: the time you have to dispute it runs from the statement date.`,
      ];
    }

    case 'subscription_load': {
      return [
        `Ways to save lists them by cost, with how to cancel each one, including those billed through Apple or Google.`,
        `For each, ask: would I sign up again today, at this price?`,
      ];
    }

    case 'overlapping_subscriptions': {
      return [
        `Pick the one you use most and drop the rest.`,
        `Most keep working until the end of the time you've paid for, so you lose nothing by cancelling today.`,
        `Say so under Ways to save, and you'll be told if one keeps charging.`,
      ];
    }

    // What it adds a year is in the alert itself, worked out from how often it
    // charges. A second sum here took every charge for a monthly one.
    case 'income_changed': {
      return alert.amount >= 0 ? null : [
        ...(alert.evidence?.count < 2 ? [`A first paycheck is often for part of the time. Once the next one is in, this is worked out again.`] : []),
        `If less is coming in for good, look at Bills first: what comes every month is what adds up.`,
      ];
    }
    case 'price_increase': {
      if (alert.category === 'Housing') return [
        `If you rent, check it matches the notice you were given. Some landlords will take less for a longer lease.`,
        `If it's a mortgage, the part for property tax and insurance is worked out again each year. Your lender's escrow letter says what changed.`,
      ];
      return [
        `A price rise is a good moment to leave, or to ask for the old price.`,
        `Start to cancel and many will offer you the old price.`,
      ];
    }

    case 'trial_converted': {
      return [
        `Don't want it? Cancel now. You usually keep it until the time you've paid for is up.`,
        `Want it? Ask for the trial price again. Many will say yes when you start to cancel.`,
      ];
    }

    case 'annual_renewal': {
      return [
        `Once it charges, you've paid for another year.`,
        `Not sure? Cancel now. You keep it until the year you've paid for is up.`,
      ];
    }

    case 'fees_charged': {
      return [
        `Ask once, by phone or chat: "I'd like this fee refunded." The first time, they usually say yes.`,
        `Then find out why. It's usually a balance under the minimum, a small overdraft, or a monthly fee a different account wouldn't have.`,
      ];
    }

    case 'interest_charged': {
      return [
        `Pay more than the minimum when you can. Whatever you add comes straight off what you owe, and the interest with it.`,
        `Ask the card's bank for a lower rate. It's one call, it's free, and they often agree.`,
        `Until it's paid off, buy with your bank card instead: on this one, new purchases usually start costing interest right away.`,
      ];
    }

    case 'card_missing': {
      return [
        `Best: download that card's transactions from its bank and add the file here. Each purchase shows, and the payment isn't counted twice.`,
        `Or count its bill: each payment to it becomes spending, as one amount. Add the card later and its purchases take over.`,
      ];
    }

    case 'missing_rows': {
      const { from, to } = alert.evidence;
      return [
        `Download ${dateText(from, asOf)} to ${dateText(to, asOf)} again from your bank, and add the file here. What's already here isn't counted twice.`,
        `This goes away by itself once it adds up.`,
      ];
    }

    case 'income_missing': {
      return [
        `Check with whoever pays you. It's usually only late, because of a holiday or a slow bank day.`,
        `Until it arrives, this month's figures count on money you don't have yet.`,
      ];
    }

    case 'income_stopped': {
      return [
        `Only late, or paid into another account now? Once it's here, or that account is added, the figures go back by themselves.`,
        `If the job has ended, apply for unemployment pay soon. In most states it starts from when you apply, not from your last day.`,
        `Look at Bills and Ways to save for what you could pause. Pausing one a few days before it's due saves a whole month of it.`,
      ];
    }

    case 'new_merchant': {
      return [
        `Don't know the name? Search for it online. Many companies charge under a name you'd never guess.`,
        `If it isn't yours, call your card company today. There may be more to come.`,
      ];
    }

    default:
      return null;
  }
}

/** Attach coaching to a list of alerts without rebuilding them. */
export function attachCoaching(alerts, ctx) {
  return alerts.map((a) => {
    if (a.coach || a.review) return a; // already carries its own guidance
    const coach = coachFor(a, ctx);
    return coach && coach.length ? { ...a, coach } : a;
  });
}

// ------------------------------------------------------------------ helpers

function totalsBy(txns, keyOf) {
  const m = new Map();
  for (const t of txns) {
    const k = keyOf(t);
    if (!k) continue;
    m.set(k, round2((m.get(k) || 0) + Math.abs(t.amount)));
  }
  return [...m.entries()];
}

function sumFor(txns, pred) {
  return round2(txns.filter(pred).reduce((s, t) => s + Math.abs(t.amount), 0));
}

function topMerchants(txns, n) {
  const m = new Map();
  for (const t of txns) {
    const key = t.merchant || t.description || 'Unknown';
    const cur = m.get(key) || { merchant: key, total: 0, count: 0 };
    cur.total = round2(cur.total + Math.abs(t.amount));
    cur.count += 1;
    m.set(key, cur);
  }
  return [...m.values()].sort((a, b) => b.total - a.total).slice(0, n);
}

function biggestDiscretionary(txns, report, asOf) {
  const month = report.currentMonth;
  const rows = totalsBy(
    txns.filter((t) => isSpend(t) && t.date.slice(0, 7) === month && !isEssential(t.category)),
    (t) => t.category,
  ).map(([category, total]) => ({ category, total }));
  return rows.sort((a, b) => b.total - a.total).slice(0, 3);
}

/**
 * Recurring charges still due in the days after today, one line per
 * merchant. A weekly charge can land twice in what is left of a month, and
 * counting only its next date understated what is already spoken for.
 */
function upcomingCommitments(recurring, asOf, daysAfter) {
  const until = addDays(asOf, daysAfter);
  const items = [];
  for (const r of recurring || []) {
    if (!r.nextExpected || r.flags?.some((f) => f.type === 'lapsed')) continue;
    let count = 0;
    let first = null;
    for (let on = r.nextExpected, guard = 0; on <= until && guard < 40; on = nextOnCadence(r, on), guard++) {
      if (on > asOf) { count++; first ??= on; }
    }
    if (count) items.push({ merchant: r.merchant, amount: round2(r.typicalAmount * count), count, on: first });
  }
  items.sort((a, b) => b.amount - a.amount);
  return { items, total: round2(items.reduce((s, i) => s + i.amount, 0)) };
}
