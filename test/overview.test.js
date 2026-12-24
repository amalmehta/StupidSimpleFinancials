// The Overview says each thing once.
//
// One purchase used to be reported as itself and again as a category spike;
// a price rise as a flag and again as a Cleanup card; "drop one of your three
// gyms" counted a gym already cancelled. These guard the rules that stop it.

import test from 'node:test';
import assert from 'node:assert/strict';

import { categorize } from '../server/analysis/categorize.js';
import { buildReport } from '../server/analysis/report.js';
import { buildAlerts } from '../server/analysis/alerts.js';
import { cleanupCovering, settledMerchants } from '../server/analysis/bloat.js';
import { addDays } from '../server/util.js';

const ASOF = '2026-08-20';
const back = (n) => addDays(ASOF, -n);
let seq = 0;
function txn(date, description, amount) {
  const { category, merchant } = categorize(description, amount);
  seq += 1;
  return { id: `t${seq}`, accountId: 'test', date, description, amount, category, merchant };
}

/** Five months of salary, rent and weekly shopping: an ordinary baseline. */
function baseline({ shoppingThisMonth = true } = {}) {
  const rows = [];
  for (let m = 0; m < 5; m++) {
    const first = `2026-0${4 + m}-01`; // April to August
    rows.push(txn(first, 'ACH CREDIT NORTHWIND PAYROLL', 6000));
    rows.push(txn(first, 'RENT OAKWOOD PROPERTY', -2000));
  }
  for (let d = 150; d >= 0; d -= 7) {
    const date = back(d);
    if (!shoppingThisMonth && date >= '2026-08-01') continue;
    rows.push(txn(date, 'TARGET 00021384', -70));
  }
  return rows.sort((a, b) => (a.date < b.date ? -1 : 1));
}

const SETTINGS = { categorySpikePct: 60, lowBufferDays: 10 };
function alertsFor(rows, precomputed = {}) {
  const report = buildReport(rows, SETTINGS, ASOF);
  return { ...buildAlerts(rows, report, SETTINGS, ASOF, precomputed), report };
}

// ------------------------------------------------- one purchase, one flag
test('a purchase flagged on its own does not also make its category spike', () => {
  const rows = [...baseline(), txn(back(3), 'BEST BUY 1129 ELECTRONICS', -1500)];
  const { alerts } = alertsFor(rows);
  assert.ok(alerts.some((a) => a.type === 'large_purchase'), 'the purchase is flagged');
  assert.ok(!alerts.some((a) => a.type === 'category_spike' && a.category === 'Shopping'),
    'Shopping is ordinary once the flagged purchase is set aside');
});

test('a category that spikes anyway says what it left out, and the smaller figure', () => {
  const rows = [
    ...baseline(),
    txn(back(3), 'BEST BUY 1129 ELECTRONICS', -1500),
    txn(back(5), 'AMAZON.COM*M12KD', -260),
    txn(back(9), 'AMAZON.COM*M12KD', -240),
    txn(back(12), 'AMAZON.COM*M12KD', -220),
  ];
  const { alerts } = alertsFor(rows);
  const spike = alerts.find((a) => a.type === 'category_spike' && a.category === 'Shopping');
  assert.ok(spike, 'still a spike without the big purchase');
  assert.match(spike.body, /Not counting the \$1,500\.00 at BEST BUY/);
  assert.equal(spike.evidence.excluded.length, 1);
  assert.ok(spike.evidence.now < 1500, `the figure excludes the purchase (got ${spike.evidence.now})`);
});

test('one month of history is not a norm: no spike until there are two', () => {
  // A first import: November whole, December so far.
  const rows = [];
  for (const m of ['07', '08']) rows.push(txn(`2026-${m}-01`, 'ACH CREDIT NORTHWIND PAYROLL', 6000));
  rows.push(txn('2026-07-03', 'TARGET 00021384', -80));
  for (const d of [2, 5, 9, 12]) rows.push(txn(back(d), 'TARGET 00021384', -95));
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  const { alerts, report } = alertsFor(rows);
  assert.equal(report.baseline.monthsUsed, 1);
  assert.ok(!alerts.some((a) => a.type === 'category_spike'), 'one July is not what Shopping "usually" is');

  // With two months behind it, the same spending is a spike, said as a 2-month norm.
  const more = [txn('2026-06-01', 'ACH CREDIT NORTHWIND PAYROLL', 6000), txn('2026-06-04', 'TARGET 00021384', -80), ...rows]
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const two = alertsFor(more);
  const spike = two.alerts.find((a) => a.type === 'category_spike' && a.category === 'Shopping');
  assert.ok(spike);
  assert.match(spike.body, /going by your last 2 months/);
});

test('the big utilities are utilities as their bank lines read', () => {
  for (const d of ['PGANDE WEB ONLINE', 'DUKE ENERGY PAYMENT', 'SO CAL EDISON CO', 'SDGE WEB PAYMENT', 'NATIONAL GRID US']) {
    assert.equal(categorize(d, -90).category, 'Utilities', d);
  }
});

// ------------------------------------------- a new commitment, sized right
test('a new recurring charge bigger a year than a large purchase is worth checking', () => {
  const rows = [...baseline()];
  for (let d = 35; d >= 0; d -= 7) rows.push(txn(back(d), 'HELLOFRESH MEAL KIT', -71.94));
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  const { alerts, report } = alertsFor(rows);
  const a = alerts.find((x) => x.type === 'new_recurring' && /HELLOFRESH/.test(x.title));
  assert.ok(a, 'new recurring raised');
  assert.equal(a.severity, 'warn');
  assert.equal(a.notify, true);
  assert.ok(report.largePurchaseThreshold < 3000);
  assert.match(a.body, /more than a single purchase it takes to be flagged as large/);
});

test('a small new subscription stays for information', () => {
  const rows = [...baseline()];
  // $3.50 a week is $182 a year: under the $300 line a $6,000 income sets.
  for (let d = 35; d >= 0; d -= 7) rows.push(txn(back(d), 'NYTIMES DIGITAL SUBSCRIPTION', -3.5));
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  const { alerts } = alertsFor(rows);
  const a = alerts.find((x) => x.type === 'new_recurring' && /NYTIMES/.test(x.title));
  assert.ok(a, 'new recurring raised');
  assert.equal(a.severity, 'info');
});

// ---------------------------------------------- overlaps you already fixed
function gyms() {
  const rows = [...baseline()];
  for (let d = 150; d >= 0; d -= 30) {
    rows.push(txn(back(d), 'PELOTON MEMBERSHIP', -44));
    rows.push(txn(back(d + 1), 'PLANET FITNESS MEMBERSHIP', -24.99));
    rows.push(txn(back(d + 2), 'ZENFLOW YOGA ONLINE', -29));
  }
  return rows.sort((a, b) => (a.date < b.date ? -1 : 1));
}

test('a membership marked cancelled leaves the overlap count', () => {
  const before = alertsFor(gyms()).alerts.find((a) => a.type === 'overlapping_subscriptions');
  assert.match(before.title, /^3 /);

  const settled = settledMerchants({ x: { status: 'still_billing', watch: { merchants: ['ZENFLOW YOGA ONLINE'] } } });
  const after = alertsFor(gyms(), { settledMerchants: settled }).alerts.find((a) => a.type === 'overlapping_subscriptions');
  assert.match(after.title, /^2 /);
  assert.ok(!after.body.includes('ZENFLOW'));
});

test('cancelling down to one membership ends the overlap flag', () => {
  const settled = settledMerchants({
    a: { status: 'cancelled', watch: { merchants: ['ZENFLOW YOGA ONLINE'] } },
    b: { status: 'verified', merchant: 'PLANET FITNESS MEMBERSHIP' },
    c: { status: 'kept', watch: { merchants: ['PELOTON MEMBERSHIP'] } },
  });
  assert.deepEqual([...settled].sort(), ['PLANET FITNESS MEMBERSHIP', 'ZENFLOW YOGA ONLINE']);
  const { alerts } = alertsFor(gyms(), { settledMerchants: settled });
  assert.ok(!alerts.some((a) => a.type === 'overlapping_subscriptions'));
});

// ------------------------------------------------ flags Cleanup already says
const item = (kind, extra) => ({ id: `${kind}-id`, kind, status: 'open', ...extra });

test('a flag Cleanup already lists folds into it', () => {
  const bloat = {
    open: [item('price_creep', { merchant: 'NETFLIX COM', watch: { merchants: ['NETFLIX COM'] } })],
    queued: [item('fee_waste', { status: 'queued', watch: { category: 'Fees' } })],
  };
  const flag = (type, evidence = {}) => ({ type, severity: 'warn', evidence });
  assert.equal(cleanupCovering(flag('price_increase', { merchant: 'NETFLIX COM' }), bloat), 'price_creep-id');
  assert.equal(cleanupCovering(flag('fees_charged'), bloat), 'fee_waste-id');
  assert.equal(cleanupCovering(flag('bloat_found'), bloat), 'cleanup');
  assert.equal(cleanupCovering(flag('price_increase', { merchant: 'HULU' }), bloat), null, 'a different merchant');
  assert.equal(cleanupCovering(flag('large_purchase'), bloat), null, 'nothing in Cleanup says this');
});

test('urgent flags and kept items never fold', () => {
  const bloat = { open: [], queued: [], kept: [item('price_creep', { status: 'kept', merchant: 'NETFLIX COM' })] };
  assert.equal(cleanupCovering({ type: 'price_increase', severity: 'warn', evidence: { merchant: 'NETFLIX COM' } }, bloat), null);
  const zombie = { type: 'bloat_found', severity: 'critical', evidence: {} };
  assert.equal(cleanupCovering(zombie, { open: [item('overlap', {})], queued: [] }), null);
});

test('an overlap Cleanup settles another way folds; one it only half settles does not', () => {
  const overlap = (merchants) => ({
    type: 'overlapping_subscriptions',
    severity: 'info',
    evidence: { group: 'food_delivery', members: merchants.map((merchant) => ({ merchant })) },
  });
  const unusedUber = { open: [item('unused_membership', { merchant: 'UBER ONE', watch: { merchants: ['UBER ONE'] } })], queued: [] };
  assert.equal(cleanupCovering(overlap(['UBER ONE', 'DOORDASH DASHPASS']), unusedUber), 'unused_membership-id',
    'cancelling the unused one ends a two-way overlap');
  assert.equal(cleanupCovering(overlap(['UBER ONE', 'DOORDASH DASHPASS', 'GRUBHUB+']), unusedUber), null,
    'two left still overlap, so the flag still has something to say');
});

test('a rise past tripling reads as a multiple, not a percentage', async () => {
  const { timesUsual } = await import('../server/util.js');
  assert.equal(timesUsual(74), null, 'a percentage reads fine below tripling');
  assert.equal(timesUsual(199), null);
  assert.equal(timesUsual(200), '3×');
  assert.equal(timesUsual(499), '6×');
  assert.equal(timesUsual(765), '8.7×');
  assert.equal(timesUsual(2496), '26×');
  assert.equal(timesUsual(NaN), null);
});

test('a category with no history is new, not +100%', async () => {
  const { buildReport } = await import('../server/analysis/report.js');
  const rows = [];
  for (const m of ['2026-09', '2026-10', '2026-11']) {
    rows.push({ id: `g${m}`, accountId: 'a', date: `${m}-05`, description: 'SAFEWAY', merchant: 'SAFEWAY', amount: -300, category: 'Groceries' });
    rows.push({ id: `f${m}`, accountId: 'a', date: `${m}-25`, description: 'CHEVRON', merchant: 'CHEVRON', amount: -60, category: 'Fuel' });
  }
  rows.push({ id: 'g', accountId: 'a', date: '2026-12-05', description: 'SAFEWAY', merchant: 'SAFEWAY', amount: -300, category: 'Groceries' });
  rows.push({ id: 'f', accountId: 'a', date: '2026-12-06', description: 'CHEVRON', merchant: 'CHEVRON', amount: -60, category: 'Fuel' });
  rows.push({ id: 'p', accountId: 'a', date: '2026-12-07', description: 'PETCO', merchant: 'PETCO', amount: -45, category: 'Pets' });
  const movers = Object.fromEntries(buildReport(rows, {}, '2026-12-10').movers.map((m) => [m.category, m]));
  assert.equal(movers.Pets.isNew, true, 'never seen before');
  assert.equal(movers.Fuel.isNew, false, 'fuel has a normal month, it just usually comes later');
  assert.equal(movers.Fuel.expectedByNow, 0);
  assert.equal(movers.Fuel.baseline, 60);
  assert.equal(movers.Groceries.isNew, false);
});
