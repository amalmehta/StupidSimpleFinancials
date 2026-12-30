// The coaching layer: a run of spending detected while it can still be
// changed, and the arithmetic for changing it.
//
// The thing being guarded against here is a flag that measures without
// helping — `Dining up 74%` tells someone a fact they already suspected and
// gives them nothing to do with it.

import test from 'node:test';
import assert from 'node:assert/strict';

import { categorize } from '../server/analysis/categorize.js';
import { buildReport } from '../server/analysis/report.js';
import { buildAlerts } from '../server/analysis/alerts.js';
import {
  findSpendingRuns, buildRunAlerts, coachFor, attachCoaching,
} from '../server/analysis/coach.js';
import { aboutMoney, addDays, fmtMoney } from '../server/util.js';

const ASOF = '2026-11-10';
const back = (n) => addDays(ASOF, -n);

function txn(date, description, amount, id = `${date}-${description}-${amount}-${Math.random()}`) {
  const { category, merchant } = categorize(description, amount);
  return { id, accountId: 'test', date, description, amount, category, merchant };
}

/**
 * A year of ordinary life: a salary, rent, and a steady dining habit — then
 * whatever the test wants to add on top.
 */
function baseline({ diningPerWeek = 2, diningAmount = 30, days = 120 } = {}) {
  const txns = [];
  for (let d = days; d >= 0; d -= 1) {
    const date = back(d);
    if (d % 14 === 0) txns.push(txn(date, 'ACH CREDIT NORTHWIND PAYROLL', 2600));
    if (date.endsWith('-01')) txns.push(txn(date, 'RENT OAKWOOD PROPERTY MGMT', -1900));
    if (d % Math.round(7 / diningPerWeek) === 0) txns.push(txn(date, 'CHIPOTLE 2140', -diningAmount));
    if (d % 7 === 0) txns.push(txn(date, 'WHOLE FOODS MKT', -95));
  }
  return txns;
}

const settings = { monthlyIncome: 5200, fixedExpensesOverride: 2400, savingsTarget: 0 };
const reportFor = (txns) => buildReport(txns, settings, ASOF);

// ------------------------------------------------------------ run detection

test('a fortnight of heavy delivery spending is caught while the month is still live', () => {
  const txns = baseline();
  // Six DoorDash orders a week for a fortnight, on top of the usual habit.
  for (let d = 13; d >= 0; d -= 1) {
    if (d % 7 < 6) txns.push(txn(back(d), 'DOORDASH ORDER', -34));
  }
  const runs = findSpendingRuns(txns, reportFor(txns), settings, ASOF);
  const dining = runs.find((r) => r.category === 'Dining');

  assert.ok(dining, 'the run was detected');
  assert.ok(dining.recent > dining.norm * 1.5);
  assert.match(dining.merchants[0].merchant, /doordash/i);
  assert.ok(dining.merchants[0].count >= 10);
  assert.equal(dining.windowDays, 14);
});

test('a steady habit is not a run, however large', () => {
  // $60 a week of dining, every week, for four months. Nothing has changed,
  // so there is nothing to say.
  const txns = baseline({ diningPerWeek: 2, diningAmount: 30 });
  const runs = findSpendingRuns(txns, reportFor(txns), settings, ASOF);
  assert.equal(runs.find((r) => r.category === 'Dining'), undefined);
});

test('rent landing inside the window is not "spending more on housing lately"', () => {
  // The trap: one $1,900 charge a month means any fortnight holds either all
  // of it or none, so against an average it reads as a 200% spike every
  // month forever. The monthly view already refuses to make this mistake.
  const txns = baseline();
  const recurring = [{ merchant: categorize('RENT OAKWOOD PROPERTY MGMT', -1900).merchant }];
  const runs = findSpendingRuns(txns, reportFor(txns), settings, ASOF, { recurring });
  assert.equal(runs.find((r) => r.category === 'Housing'), undefined);
});

test('a subscription that got dearer is a price rise, not a spending habit', () => {
  // Isolates the recurring exclusion specifically: a weekly meal kit charges
  // often enough to clear every other guard, so only the exclusion can stop
  // it. Its price going up is the price_increase flag's job to report.
  const txns = baseline();
  for (let d = 120; d >= 0; d -= 7) {
    txns.push(txn(back(d), 'HELLOFRESH MEAL KIT', d <= 13 ? -140 : -60));
  }
  const kit = categorize('HELLOFRESH MEAL KIT', -60).merchant;

  const unfiltered = findSpendingRuns(txns, reportFor(txns), settings, ASOF);
  assert.ok(unfiltered.some((r) => r.category === 'Dining'), 'it would otherwise be called a run');

  const filtered = findSpendingRuns(txns, reportFor(txns), settings, ASOF, { recurring: [{ merchant: kit }] });
  assert.equal(filtered.find((r) => r.category === 'Dining'), undefined);
});

test('a single large charge is a purchase, not a pattern', () => {
  const txns = baseline();
  txns.push(txn(back(2), 'APPLE STORE', -900)); // one hit, one charge
  const runs = findSpendingRuns(txns, reportFor(txns), settings, ASOF);
  assert.equal(runs.find((r) => r.merchants?.length === 1 && r.merchants[0].count === 1), undefined);
});

test('a small overshoot is beneath mentioning', () => {
  const txns = baseline();
  txns.push(txn(back(3), 'CHIPOTLE 2140', -40)); // one extra lunch
  const runs = findSpendingRuns(txns, reportFor(txns), settings, ASOF);
  assert.equal(runs.find((r) => r.category === 'Dining'), undefined);
});

test('with too little history, nothing is called a spike', () => {
  const txns = [];
  for (let d = 10; d >= 0; d -= 1) txns.push(txn(back(d), 'DOORDASH ORDER', -45));
  assert.deepEqual(findSpendingRuns(txns, reportFor(txns), settings, ASOF), []);
});

test('a category the monthly rule already flagged is not flagged twice', () => {
  const txns = baseline();
  for (let d = 13; d >= 0; d -= 1) {
    if (d % 7 < 6) txns.push(txn(back(d), 'DOORDASH ORDER', -34));
  }
  const report = reportFor(txns);
  const withSkip = findSpendingRuns(txns, report, settings, ASOF, { skipCategories: new Set(['Dining']) });
  assert.equal(withSkip.find((r) => r.category === 'Dining'), undefined);
});

test('an essentials run is reported but not treated as overspending', () => {
  const txns = baseline();
  // A fortnight of unusual pharmacy and doctor bills.
  for (let d = 12; d >= 0; d -= 2) txns.push(txn(back(d), 'CVS PHARMACY', -120));
  const runs = findSpendingRuns(txns, reportFor(txns), settings, ASOF);
  const health = runs.find((r) => r.essential);
  if (health) {
    const [alert] = buildRunAlerts([health], reportFor(txns), settings, ASOF);
    assert.equal(alert.severity, 'info');
    assert.equal(alert.notify, false);
    assert.match(alert.body, /It's an essential, so this is only for you to know/);
  }
});

// ------------------------------------------------------------------ wording

test('the alert says what, how much, and where it went', () => {
  const txns = baseline();
  for (let d = 13; d >= 0; d -= 1) {
    if (d % 7 < 6) txns.push(txn(back(d), 'DOORDASH ORDER', -34));
  }
  const report = reportFor(txns);
  const runs = findSpendingRuns(txns, report, settings, ASOF);
  const [alert] = buildRunAlerts(runs.filter((r) => r.category === 'Dining'), report, settings, ASOF);

  assert.equal(alert.type, 'spending_streak');
  assert.match(alert.title, /spending more on Dining lately/);
  assert.match(alert.title, /in 14 days/);
  assert.match(alert.body, /in 14 days, so that's \$/);
  assert.match(alert.body, /You usually spend about \$/);
  assert.match(alert.body, /doordash/i);
  assert.equal(alert.severity, 'warn');
  assert.ok(alert.notify, 'a discretionary run is worth interrupting for');
});

test('the coaching is arithmetic, not exhortation', () => {
  const txns = baseline();
  for (let d = 13; d >= 0; d -= 1) {
    if (d % 7 < 6) txns.push(txn(back(d), 'DOORDASH ORDER', -34));
  }
  const report = reportFor(txns);
  const runs = findSpendingRuns(txns, report, settings, ASOF);
  const [alert] = buildRunAlerts(runs.filter((r) => r.category === 'Dining'), report, settings, ASOF);
  const coach = alert.coach.join(' ');

  assert.match(coach, /your usual \$[\d.]+ a day/);   // compared to its own history
  assert.match(coach, /The most went to /);     // where to push
  assert.match(coach, /Going half as often saves about \$/);   // priced in dollars a month
  assert.match(coach, /Dismiss this/);        // and the way out if deliberate
  // It must not moralise or invent a benchmark from outside the data.
  assert.ok(!/should not|too much on|people like you|average household/i.test(coach));
});

test('two weeks with December in them are asked about as presents first', () => {
  for (const [to, asks] of [['2026-12-28', /Was it presents, a trip or a repair\?/], ['2027-01-04', /Was it presents/], ['2027-01-20', /Was it a trip, a repair or a birthday\?/]]) {
    const txns = [];
    for (let d = 120; d >= 0; d -= 1) {
      const date = addDays(to, -d);
      if (d % 14 === 0) txns.push(txn(date, 'ACH CREDIT NORTHWIND PAYROLL', 2600));
      if (d % 4 === 0) txns.push(txn(date, 'CHIPOTLE 2140', -30));
      if (d < 14 && d % 7 < 6) txns.push(txn(date, 'DOORDASH ORDER', -34));
    }
    const report = buildReport(txns, settings, to);
    const [alert] = buildRunAlerts(findSpendingRuns(txns, report, settings, to), report, settings, to);
    assert.match(alert.coach.join(' '), asks, to);
  }
});

test('the target is the person’s own normal, not zero', () => {
  const txns = baseline();
  for (let d = 13; d >= 0; d -= 1) {
    if (d % 7 < 6) txns.push(txn(back(d), 'DOORDASH ORDER', -34));
  }
  const report = reportFor(txns);
  const runs = findSpendingRuns(txns, report, settings, ASOF);
  const [alert] = buildRunAlerts(runs.filter((r) => r.category === 'Dining'), report, settings, ASOF);
  assert.match(alert.coach.join(' '), /No need to go below it/);
});

test('"most of it" is said only of more than half', () => {
  const run = (lead) => ({ kind: 'category', category: 'Shopping', recent: 400, norm: 200, delta: 200, pct: 100, windowDays: 14, from: back(13), to: ASOF, merchants: [{ merchant: 'TARGET', total: lead, count: 3, priorPerWindow: 0 }, { merchant: 'UNIQLO', total: 400 - lead, count: 2, priorPerWindow: 0 }] });
  const said = (lead) => { const [a] = buildRunAlerts([run(lead)], reportFor(baseline()), settings, ASOF); return [a.body, ...a.coach].join(' '); };
  assert.doesNotMatch(said(190), /most of it/i, '$190 of $400 is not most of it');
  assert.match(said(190), /The most went to /);
  assert.match(said(260), /Most of it is one place/);
});

test('a charge keeps its cents, and a figure nobody looks up loses them', () => {
  assert.equal(fmtMoney(1284.99), '$1,284.99');
  assert.equal(aboutMoney(6883.08), '$6,883');
  assert.equal(aboutMoney(7.86), '$7.86', 'too small to round without changing it');
});

// -------------------------------------------------- coaching existing flags

function ctxFor(txns) {
  return { report: reportFor(txns), transactions: txns, recurring: [], settings, asOf: ASOF };
}

test('a pace warning comes with the daily number that fixes it', () => {
  const txns = baseline();
  // A spending spree this month, enough to run ahead of the allowance.
  for (let d = 9; d >= 0; d -= 1) txns.push(txn(back(d), 'AMAZON MARKETPLACE', -180));
  const report = reportFor(txns);
  const { alerts } = buildAlerts(txns, report, { ...settings, categorySpikePct: 60, lowBufferDays: 10 }, ASOF);
  const pace = alerts.find((a) => a.type === 'overspend_pace' || a.type === 'over_budget');
  assert.ok(pace, 'the budget rule fired');

  const coach = coachFor(pace, ctxFor(txns));
  assert.ok(coach && coach.length);
  const text = coach.join(' ');
  assert.match(text, /\$/);
  assert.match(text, /a day|day/);
});

test('fast against your usual is not a budget warning while most of the allowance is unspent', () => {
  const txns = baseline();
  // One $260 jacket on day 9 of a $2,800 allowance: well past the usual
  // dining pace, nowhere near the budget.
  txns.push(txn(back(1), 'NORDSTROM #0412', -260));
  const report = reportFor(txns);
  assert.ok(report.affordability.pace >= 1.15, `ahead of the usual pace (${report.affordability.pace})`);
  const { alerts } = buildAlerts(txns, report, { ...settings, categorySpikePct: 60, lowBufferDays: 10 }, ASOF);
  assert.ok(!alerts.some((a) => a.type === 'overspend_pace'), 'not said as a budget problem');
});

test('a possible double-bill explains the dispute route', () => {
  const coach = coachFor({ type: 'duplicate_charge' }, ctxFor(baseline()));
  const text = coach.join(' ');
  assert.match(text, /chargeback/);
  assert.match(text, /merchant first/i);
  assert.match(text, /statement date/);
});

test('a price rise names the moment to leave, and leaves the yearly sum to the alert', () => {
  const coach = coachFor(
    { type: 'price_increase', evidence: { from: 15.49, to: 17.99 } },
    ctxFor(baseline()),
  );
  const text = coach.join(' ');
  assert.match(text, /good moment to leave/);
  // The alert knows how often it charges. A second sum here took every charge
  // for a monthly one: a yearly plan up $10 was "about $120 a year".
  assert.doesNotMatch(text, /\$/);
  assert.match(text, /offer you the old price/);
});

test('a bank fee gets the sentence to say and the cause to fix', () => {
  const text = coachFor({ type: 'fees_charged' }, ctxFor(baseline())).join(' ');
  assert.match(text, /refunded/);
  assert.match(text, /minimum|overdraft|maintenance/);
});

test('flags that only measure something get no advice block', () => {
  assert.equal(coachFor({ type: 'new_recurring' }, ctxFor(baseline())), null);
});

test('attaching coaching never overwrites guidance an alert already carries', () => {
  const txns = baseline();
  const ctx = ctxFor(txns);
  const [out] = attachCoaching([{ type: 'bloat', review: ['already here'] }], ctx);
  assert.deepEqual(out.review, ['already here']);
  assert.equal(out.coach, undefined);
});

test('attaching coaching leaves alerts otherwise untouched', () => {
  const txns = baseline();
  const original = { type: 'duplicate_charge', id: 'x', title: 'T', body: 'B', severity: 'warn' };
  const [out] = attachCoaching([original], ctxFor(txns));
  assert.equal(out.id, 'x');
  assert.equal(out.title, 'T');
  assert.equal(out.severity, 'warn');
  assert.ok(out.coach.length);
});

test('a category already past its norm is told that, not offered $0.00 a day', () => {
  const ctx = ctxFor(baseline());
  const over = coachFor(
    { type: 'category_spike', category: 'Dining', evidence: { baseline: 511.63, now: 721.42 } },
    ctx,
  ).join(' ');
  assert.ok(!over.includes('$0.00 a day'));
  assert.match(over, /already spent/);

  const under = coachFor(
    { type: 'category_spike', category: 'Dining', evidence: { baseline: 511.63, now: 300 } },
    ctx,
  ).join(' ');
  assert.match(under, /keep dining to about \$[\d.,]+ a day from here/);
});

test('a category running high is said in plain words, and its list adds up to the alert', () => {
  const txns = baseline();
  // Amazon early each month: a usual month's shopping is all spent by the 10th.
  for (const d of ['2026-08-02', '2026-09-02', '2026-10-02']) txns.push(txn(d, 'AMAZON.COM*M12KD AMZN.COM/BILL WA', -87.51));
  txns.push(
    txn(back(5), 'NORDSTROM #0412 SAN FRANCISCO CA', -240),
    txn(back(3), 'MACY S #12 SAN FRANCISCO CA', -180),
    txn(back(2), 'AMAZON.COM*M12KD AMZN.COM/BILL WA', -60.71),
    txn(back(1), 'AMAZON.COM*R83HD AMZN.COM/BILL WA', 45.2),
  );
  txns.sort((a, b) => (a.date < b.date ? -1 : 1));
  const report = reportFor(txns);
  const s = { ...settings, categorySpikePct: 60 };
  const spike = buildAlerts(txns, report, s, ASOF).alerts.find((a) => a.type === 'category_spike' && a.category === 'Shopping');
  assert.equal(spike.title, "You've spent $348 more than usual on shopping this month");
  assert.equal(spike.body, '$436 so far this month. A usual month is about $88 all told (going by your last 3 months).',
    'the usual figure once, not "$87.51 by this point ... norm is $87.51"');
  const steps = coachFor(spike, ctxFor(txns));
  assert.match(steps[0], /^Where it went: \S.* \$240, \S.* \$180 and \S.* \$61, less \$45 \S.* gave back\.$/,
    '240 + 180 + 60.71 − 45.20 is the $435.51 above');
  assert.ok(!steps.join(' ').includes('×)'), 'no "(1×)" counts');
  assert.match(steps.join(' '), /You've already spent \$348 more than a usual month's shopping/);
});

test('what is still to come counts a weekly charge every time it lands, and only bills due this month', () => {
  const report = reportFor(baseline());
  report.affordability = { ...report.affordability, remaining: -200 };
  const recurring = [
    { merchant: 'MEAL KIT', typicalAmount: 70, cadence: 'weekly', cadenceDays: 7, nextExpected: '2026-11-12', flags: [] },
    { merchant: 'RENT', typicalAmount: 1900, cadence: 'monthly', cadenceDays: 30, dayOfMonth: 1, nextExpected: '2026-12-01', flags: [] },
    { merchant: 'GYM', typicalAmount: 40, cadence: 'monthly', cadenceDays: 30, dayOfMonth: 20, nextExpected: '2026-11-20', flags: [] },
    { merchant: 'GONE', typicalAmount: 15, cadence: 'monthly', cadenceDays: 30, nextExpected: '2026-11-15', flags: [{ type: 'lapsed' }] },
  ];
  const steps = coachFor({ type: 'over_budget' }, { report, transactions: [], recurring, asOf: ASOF });
  const due = steps.find((s) => s.startsWith('Still to come'));
  assert.ok(due, steps.join('\n'));
  assert.match(due, /\$250 of regular charges/, 'three weekly kits (12th, 19th, 26th) and the gym; rent is December\'s');
  assert.match(due, /MEAL KIT \$210\.00 over 3 charges/);
  assert.doesNotMatch(due, /RENT|GONE/);

  // On the last day nothing more is due this month, least of all December's rent.
  const last = { ...report, asOf: '2026-11-30', daysRemaining: 0, daysLeft: 1 };
  const end = coachFor({ type: 'over_budget' }, { report: last, transactions: [], recurring, asOf: '2026-11-30' });
  assert.ok(!end.some((s) => s.startsWith('Still to come')), end.join('\n'));
  assert.match(end[0], /today, the last day,/);
});

test('what you have been spending a day is what went out, not what you were allowed', () => {
  const report = reportFor(baseline());
  const a = { ...report.affordability, provisional: false, allowance: 3000, perDay: 100, discretionaryMTD: 2700, spentPerDay: 270, remaining: 300, runwayDays: 3, pace: 1, safeToSpendPerDay: 14 };
  const now = { ...report, elapsedDays: 10, daysRemaining: 20, daysLeft: 21, affordability: a };
  const low = buildAlerts([], now, { ...settings, categorySpikePct: 60, lowBufferDays: 10 }, ASOF).alerts.find((x) => x.type === 'low_runway');
  assert.equal(low.title, 'At this pace what you have for extras lasts about 1 more day');
  assert.equal(low.body, "$300 is left for 21 days, counting today, and you've been spending about $270 a day.");
  assert.match(coachFor(low, { report: now, asOf: ASOF })[0], /keep to \$14 a day, today included/);
});
