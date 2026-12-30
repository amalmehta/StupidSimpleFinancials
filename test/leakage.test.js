// Spending leaks: habits, delivery, the watch list, the one total, and a
// person's own answer about a subscription no bank statement can judge.
//
// The thing being guarded against is a total that overstates — the same $6
// coffee counted as a habit, as delivery and as watch-list spending — and a
// feature that decides for someone what counts as a vice.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-leak-'));
process.env.SSF_DATA_DIR = TMP;
process.env.SSF_MODE = 'live';
process.env.SSF_NO_LISTEN = '1';
process.env.SSF_QUIET = '1';

const { categorize } = await import('../server/analysis/categorize.js');
const { detectRecurring } = await import('../server/analysis/recurring.js');
const { findBloat, judgementId } = await import('../server/analysis/bloat.js');
const { buildReport, DEFAULT_SETTINGS } = await import('../server/analysis/report.js');
const {
  findHabits, findDeliveryLeak, findAvoidSpend, findLeakage, timesAMonth,
} = await import('../server/analysis/leakage.js');
const { addDays, today } = await import('../server/util.js');

const ASOF = '2026-11-10';
const back = (n, from = ASOF) => addDays(from, -n);
let seq = 0;
function txn(date, description, amount) {
  const { category, merchant } = categorize(description, amount);
  seq += 1;
  return { id: `t${seq}`, accountId: 'test', date, description, amount, category, merchant };
}
const NONE = new Set();
const sorted = (rows) => rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

/** Salary and rent, so the rest has something ordinary around it. */
function life(days = 120, from = ASOF) {
  const rows = [];
  for (let d = days; d >= 0; d -= 1) {
    const date = back(d, from);
    if (d % 14 === 0) rows.push(txn(date, 'ACH CREDIT NORTHWIND PAYROLL', 2600));
    if (date.endsWith('-01')) rows.push(txn(date, 'RENT OAKWOOD PROPERTY MGMT', -1900));
  }
  return rows;
}

// ------------------------------------------------------------------ habits
test('a coffee habit is sized to a year with a third as the saving', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 3) rows.push(txn(back(d), 'STARBUCKS STORE 8871', -6));
  const txns = sorted(rows);
  const habits = findHabits(txns, NONE, ASOF);
  const coffee = habits.find((h) => h.key === 'coffee');
  assert.ok(coffee, 'coffee habit found');
  assert.equal(coffee.count, 30);
  assert.equal(coffee.perMonth, 10);
  assert.equal(coffee.annualCost, 730);
  assert.equal(coffee.saving, 243.33);
  assert.match(coffee.suggestion, /fewer a month/);
  assert.match(coffee.title, /^Coffee.*: about 10 times a month, \$730 a year$/);
});

test('how often a habit happens is said as a whole number of times', () => {
  assert.equal(timesAMonth(3.7), 'about 4 times a month', 'nobody goes somewhere 3.7 times');
  assert.equal(timesAMonth(2.2), 'about twice a month');
  assert.equal(timesAMonth(0.6), 'about once a month');
  assert.equal(timesAMonth(1), 'about once a month');
  assert.equal(timesAMonth(5.4, 'order'), 'about 5 orders a month');
  assert.equal(timesAMonth(1.2, 'order'), 'about 1 order a month');
});

test('a handful of purchases is not a habit', () => {
  const rows = life();
  for (const d of [5, 30, 60]) rows.push(txn(back(d), 'STARBUCKS STORE 8871', -6));
  const txns = sorted(rows);
  assert.deepEqual(findHabits(txns, NONE, ASOF), []);
});

test('a short ride is a habit and an airport run is not', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 6) rows.push(txn(back(d), 'UBER TRIP', -12));
  for (let d = 1; d < 90; d += 6) rows.push(txn(back(d), 'UBER TRIP', -65));
  const txns = sorted(rows);
  const rides = findHabits(txns, NONE, ASOF).find((h) => h.key === 'short_rides');
  assert.ok(rides);
  assert.equal(rides.count, 15);
  assert.equal(rides.average, 12);
});

test('one merchant visited this often is a habit whatever it sells', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 7) rows.push(txn(back(d), 'TAQUERIA CANCUN', -24));
  const txns = sorted(rows);
  const h = findHabits(txns, NONE, ASOF);
  assert.equal(h.length, 1);
  assert.equal(h[0].key, 'merchant:TAQUERIA CANCUN');
});

test('essential spending is never called a habit', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 4) rows.push(txn(back(d), 'WHOLE FOODS MKT', -60));
  const txns = sorted(rows);
  assert.deepEqual(findHabits(txns, NONE, ASOF), []);
});

test('a habit that picked up lately is marked as rising', () => {
  const rows = life();
  for (let d = 30; d < 90; d += 6) rows.push(txn(back(d), 'STARBUCKS STORE', -6));
  for (let d = 0; d < 30; d += 2) rows.push(txn(back(d), 'STARBUCKS STORE', -6));
  const txns = sorted(rows);
  const coffee = findHabits(txns, NONE, ASOF)[0];
  assert.equal(coffee.trend.direction, 'up');
});

// ---------------------------------------------------------------- delivery
test('delivery is priced against this person\'s own eat-out tickets', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 9) rows.push(txn(back(d), 'DOORDASH*ORDER', -40));
  for (let d = 2; d < 90; d += 15) rows.push(txn(back(d), 'TAQUERIA CANCUN', -25));
  const txns = sorted(rows);
  const del = findDeliveryLeak(txns, NONE, ASOF);
  assert.ok(del);
  assert.equal(del.orders, 10);
  assert.equal(del.averageDineIn, 25);
  assert.equal(del.premiumPerOrder, 15);
  assert.equal(del.estimate, true);
  assert.match(del.reason, /^Orders averaging \$40 against \$25 when/, 'the line is a sentence, capital and all');
  // Premium per order × orders per year, halved for "pick up half".
  assert.equal(del.saving, round(15 * 10 * 365 / 90 / 2));
});

test('explicit delivery fee and tip rows are counted as fact', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 9) {
    rows.push(txn(back(d), 'DOORDASH*ORDER', -30));
    rows.push(txn(back(d), 'DOORDASH SERVICE FEE', -8));
  }
  const txns = sorted(rows);
  const del = findDeliveryLeak(txns, NONE, ASOF);
  assert.equal(del.feeCount, 10);
  assert.equal(del.feesAnnual, round(80 * 365 / 90));
  assert.equal(del.estimate, false);
});

test('a delivery membership fee belongs to Cleanup, not to delivery', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 30) rows.push(txn(back(d), 'DOORDASH DASHPASS', -9.99));
  const txns = sorted(rows);
  assert.equal(findDeliveryLeak(txns, NONE, ASOF), null);
});

// -------------------------------------------------------------- watch list
test('the watch list is empty until the person fills it', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 5) rows.push(txn(back(d), 'TOTAL WINE & MORE', -35));
  const txns = sorted(rows);
  assert.deepEqual(findAvoidSpend(txns, NONE, [], ASOF), []);
  assert.deepEqual(findLeakage(txns, [], null, DEFAULT_SETTINGS, ASOF).avoid, []);
});

test('a chosen group reports its last month against its own norm', () => {
  const rows = life();
  for (let d = 30; d < 90; d += 10) rows.push(txn(back(d), 'TOTAL WINE & MORE', -30));
  for (let d = 0; d < 30; d += 5) rows.push(txn(back(d), 'TOTAL WINE & MORE', -30));
  const txns = sorted(rows);
  const [alcohol] = findAvoidSpend(txns, NONE, ['alcohol'], ASOF);
  assert.equal(alcohol.trend.recent, 180);
  assert.equal(alcohol.trend.norm, 90);
  assert.match(alcohol.line, /100% above your usual/);
  // Six $30 visits in the last month and six in the two before: $360 in 90 days.
  assert.match(alcohol.line, /About \$1,460 a year, going by the last 90 days/, 'the year figure says which days it comes from');
  assert.doesNotMatch(alcohol.line, /unhealthy|bad|should/i);
});

test('a category name works as a watch-list entry', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 10) rows.push(txn(back(d), 'TICKETMASTER EVENT', -50));
  const txns = sorted(rows);
  const [ent] = findAvoidSpend(txns, NONE, ['Entertainment'], ASOF);
  assert.equal(ent.kind, 'category');
  assert.equal(ent.count, 9);
});

test('a one-off big purchase on the watch list is not counted as leakage', () => {
  const rows = life();
  rows.push(txn(back(4), 'AMAZON.COM*BIG TV', -900));
  const txns = sorted(rows);
  const [shop] = findAvoidSpend(txns, NONE, ['shopping'], ASOF);
  assert.equal(shop.saving, 0);
  assert.ok(shop.annualCost > 0, 'still shown, just not counted');
});

// ------------------------------------------------------------------ total
test('a transaction is counted once across habits, delivery and the watch list', () => {
  const rows = life();
  for (let d = 0; d < 90; d += 3) rows.push(txn(back(d), 'MCDONALDS 1123', -10));
  for (let d = 0; d < 90; d += 9) rows.push(txn(back(d), 'DOORDASH*ORDER', -40));
  for (let d = 2; d < 90; d += 15) rows.push(txn(back(d), 'TAQUERIA CANCUN', -25));
  const txns = sorted(rows);
  const recurring = detectRecurring(txns, ASOF);
  const lk = findLeakage(txns, recurring, null, { avoidGroups: ['fast_food', 'delivery'] }, ASOF);
  // Fast food and delivery are already priced; the watch list adds nothing.
  assert.ok(lk.totals.habits > 0);
  assert.ok(lk.totals.delivery > 0);
  assert.equal(lk.totals.watchlist, 0);
  assert.equal(lk.totals.annual, round(lk.totals.habits + lk.totals.delivery));
});

test('the total takes Cleanup\'s figure as it is', () => {
  const lk = findLeakage([], [], { totals: { identifiedAnnual: 420 } }, DEFAULT_SETTINGS, ASOF);
  assert.equal(lk.totals.subscriptions, 420);
  assert.equal(lk.totals.annual, 420);
  assert.equal(lk.totals.monthly, 35);
});

test('subscription charges are left to Cleanup', () => {
  const rows = life(200);
  for (let m = 0; m < 6; m += 1) rows.push(txn(back(m * 30), 'SPOTIFY USA', -11.99));
  const txns = sorted(rows);
  const recurring = detectRecurring(txns, ASOF);
  const bloat = findBloat(txns, recurring, buildReport(txns, DEFAULT_SETTINGS, ASOF), DEFAULT_SETTINGS, {}, ASOF);
  const lk = findLeakage(txns, recurring, bloat, { avoidGroups: ['Subscriptions'] }, ASOF);
  assert.deepEqual(lk.habits, []);
  assert.equal(lk.avoid[0].count, 0);
});

// ----------------------------------------------- "I don't use this" answers
function withSpotify() {
  const rows = life(200);
  for (let m = 0; m < 6; m += 1) rows.push(txn(back(m * 30), 'SPOTIFY USA', -11.99));
  return sorted(rows);
}

test('a subscription nobody can judge waits in review until answered', () => {
  const txns = withSpotify();
  const recurring = detectRecurring(txns, ASOF);
  const bloat = findBloat(txns, recurring, buildReport(txns, DEFAULT_SETTINGS, ASOF), DEFAULT_SETTINGS, {}, ASOF);
  const spotify = bloat.review.find((r) => r.merchant === 'SPOTIFY USA');
  assert.ok(spotify);
  assert.equal(spotify.judged, null);
  assert.ok(!bloat.items.some((i) => i.merchant === 'SPOTIFY USA'));
});

test('"I don\'t use it" turns it into a counted Cleanup item', () => {
  const txns = withSpotify();
  const recurring = detectRecurring(txns, ASOF);
  const cleanup = { [judgementId('SPOTIFY USA')]: { status: 'judged', verdict: 'unused', merchant: 'SPOTIFY USA' } };
  const bloat = findBloat(txns, recurring, buildReport(txns, DEFAULT_SETTINGS, ASOF), DEFAULT_SETTINGS, cleanup, ASOF);
  const item = bloat.items.find((i) => i.merchant === 'SPOTIFY USA');
  assert.equal(item.kind, 'self_reported_unused');
  assert.equal(item.status, 'open');
  assert.ok(bloat.totals.identifiedAnnual >= item.annualSaving);
  assert.ok(!bloat.review.some((r) => r.merchant === 'SPOTIFY USA'));
});

test('"I use it" settles it and stops counting it as undecided', () => {
  const txns = withSpotify();
  const recurring = detectRecurring(txns, ASOF);
  const cleanup = { [judgementId('SPOTIFY USA')]: { status: 'judged', verdict: 'used', merchant: 'SPOTIFY USA' } };
  const bloat = findBloat(txns, recurring, buildReport(txns, DEFAULT_SETTINGS, ASOF), DEFAULT_SETTINGS, cleanup, ASOF);
  const spotify = bloat.review.find((r) => r.merchant === 'SPOTIFY USA');
  assert.equal(spotify.judged, 'used');
  assert.equal(bloat.totals.reviewAnnual, 0);
});

// --------------------------------------------------------------------- API
const { server } = await import('../server/index.js');
let base;
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(TMP, { recursive: true, force: true });
});
const post = async (p, body) => {
  const res = await fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
};

test('the watch list accepts known groups and categories only', async () => {
  let r = await post('/api/settings', { avoidGroups: ['alcohol', 'Dining', 'alcohol'] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.settings.avoidGroups, ['alcohol', 'Dining']);
  r = await post('/api/settings', { avoidGroups: ['crack'] });
  assert.equal(r.status, 400);
  r = await post('/api/settings', { avoidGroups: 'alcohol' });
  assert.equal(r.status, 400);
  r = await post('/api/settings', { avoidGroups: [] });
  assert.deepEqual(r.body.settings.avoidGroups, []);
});

test('the dashboard carries the leakage section', async () => {
  const res = await fetch(`${base}/api/dashboard`);
  const body = await res.json();
  assert.ok(body.leakage);
  assert.ok(Array.isArray(body.leakage.avoidOptions) && body.leakage.avoidOptions.length > 0);
  assert.equal(typeof body.leakage.totals.annual, 'number');
});

test('a judgement round-trips through the API and can be taken back', async () => {
  const now = today();
  const lines = ['Date,Description,Amount'];
  for (let m = 5; m >= 0; m -= 1) lines.push(`${addDays(now, -m * 30)},SPOTIFY USA,-11.99`);
  const imp = await post('/api/import', { filename: 'card.csv', content: lines.join('\n') });
  assert.equal(imp.status, 200);
  assert.ok(imp.body.dashboard.bloat.review.some((r) => r.merchant === 'SPOTIFY USA'));

  let r = await post('/api/cleanup/judge', { merchant: 'NOT A REAL ONE', verdict: 'unused' });
  assert.equal(r.status, 400);
  r = await post('/api/cleanup/judge', { merchant: 'SPOTIFY USA', verdict: 'maybe' });
  assert.equal(r.status, 400);

  r = await post('/api/cleanup/judge', { merchant: 'SPOTIFY USA', verdict: 'unused' });
  assert.equal(r.status, 200);
  const item = r.body.dashboard.bloat.items.find((i) => i.merchant === 'SPOTIFY USA');
  assert.equal(item.kind, 'self_reported_unused');
  assert.ok(r.body.dashboard.leakage.totals.subscriptions >= item.annualSaving);

  r = await post('/api/cleanup/judge', { merchant: 'SPOTIFY USA', verdict: null });
  assert.equal(r.status, 200);
  assert.ok(!r.body.dashboard.bloat.items.some((i) => i.merchant === 'SPOTIFY USA'));
  assert.ok(r.body.dashboard.bloat.review.some((r2) => r2.merchant === 'SPOTIFY USA'));
});

function round(n) { return Math.round(n * 100) / 100; }

test('rows with no readable merchant are never grouped into a habit', () => {
  const rows = life();
  // What a file read with the wrong description column looks like: every
  // purchase "DEBIT", merchant unknown.
  for (let d = 0; d < 90; d += 2) rows.push(txn(back(d), 'DEBIT', -40));
  const habits = findHabits(sorted(rows), NONE, ASOF);
  assert.ok(!habits.some((h) => /UNKNOWN/.test(h.label) || h.key === 'merchant:UNKNOWN'), JSON.stringify(habits.map((h) => h.label)));
});

test('giving is never a habit to cut, or a subscription to cancel', () => {
  const rows = Array.from({ length: 13 }, (_, i) => {
    const description = 'TITHE.LY* ST PAULS CHURCH';
    return { id: `g${i}`, accountId: 'chk', date: addDays(ASOF, -7 * i - 1), description, amount: -40, ...categorize(description, -40) };
  });
  assert.equal(rows[0].category, 'Gifts');
  assert.deepEqual(findHabits(rows, new Set(), ASOF), []);
  assert.equal(detectRecurring(rows, ASOF)[0].kind, 'bill');
  for (const d of ["CHURCH'S CHICKEN 221", 'PARKING 14 CHURCH ST']) assert.notEqual(categorize(d, -9).category, 'Gifts', d);
});
