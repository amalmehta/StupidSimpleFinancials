// The product engines: envelopes, goals, net worth, debt payoff, cash flow,
// forecasting and transfer pairing.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { detectIncomeRecurring } from '../server/analysis/alerts.js';
import { advancesOwed, cardPayments, regularMoves } from '../server/analysis/card-payments.js';
import { buildBudget, buildGoals, runEnvelopes, suggestBudgets, budgetFor } from '../server/analysis/budget.js';
import { buildNetWorth, buildDebtPayoff, estimatePast, makeSnapshot, normalizeAccount } from '../server/analysis/networth.js';
import {
  buildCashFlow, buildComparison, buildMerchantTrends, reportsThrough,
  buildRunway, buildUpcoming, buildWeekdayPattern, buildYearReview, defaultReviewYear,
} from '../server/analysis/insights.js';
import { findTransferPairs, movesToAsk, transferPartners } from '../server/analysis/transfers.js';
import { buildReport, DEFAULT_SETTINGS } from '../server/analysis/report.js';
import { categorize } from '../server/analysis/categorize.js';
import { addDays, addMonthsKeepDay } from '../server/util.js';

import { detectRecurring, nextOnCadence } from '../server/analysis/recurring.js';

const ASOF = '2026-10-21';
const MONTH = '2026-10';

function txn(date, description, amount, over = {}) {
  const { category, merchant } = categorize(description, amount);
  return { id: `${date}-${description}-${amount}`, accountId: 'chk', date, description, amount, category, merchant, ...over };
}

/** Six steady months ending in October. */
function history() {
  const rows = [];
  for (const m of ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']) {
    rows.push(txn(`${m}-02`, 'ACH CREDIT NORTHWIND PAYROLL', 6000));
    rows.push(txn(`${m}-03`, 'RENT OAKWOOD PROPERTY MGMT', -2000));
    rows.push(txn(`${m}-10`, 'WHOLE FOODS MKT', -400));
    rows.push(txn(`${m}-15`, 'CHIPOTLE 2281', -300));
  }
  return rows;
}

// ------------------------------------------------------------------ budget
test('an envelope tracks what is planned, spent and left', () => {
  const report = buildReport(history(), DEFAULT_SETTINGS, ASOF);
  const budget = buildBudget(report, [
    { category: 'Dining', amount: 400, rollover: true, from: MONTH },
    { category: 'Groceries', amount: 450, rollover: false, from: MONTH },
  ], ASOF);

  const dining = budget.envelopes.find((e) => e.category === 'Dining');
  assert.equal(dining.budgeted, 400);
  assert.equal(dining.spent, 300);
  assert.equal(dining.remaining, 100);
  assert.equal(dining.overspent, false);
  assert.equal(budget.totals.overspentCategories, 0);
});

test('overspending shows as a negative, not a floor at zero', () => {
  const report = buildReport(history(), DEFAULT_SETTINGS, ASOF);
  const budget = buildBudget(report, [{ category: 'Dining', amount: 200, rollover: true, from: MONTH }], ASOF);
  const dining = budget.envelopes.find((e) => e.category === 'Dining');
  assert.equal(dining.remaining, -100);
  assert.equal(dining.status, 'over');
});

test('rollover carries leftover forward, and overspend forward too', () => {
  const byCategory = new Map([
    ['2026-08', { Dining: 250 }],   // 150 under
    ['2026-09', { Dining: 500 }],   // 100 over, after the 150 carried in
    ['2026-10', { Dining: 0 }],
  ]);
  const budgets = [{ category: 'Dining', amount: 400, rollover: true, from: '2026-08' }];

  const sept = runEnvelopes(budgets, byCategory, '2026-09')[0];
  assert.equal(sept.broughtForward, 150, 'August underspend arrives in September');
  assert.equal(sept.available, 550);
  assert.equal(sept.remaining, 50);

  const oct = runEnvelopes(budgets, byCategory, '2026-10')[0];
  assert.equal(oct.broughtForward, 50);
});

test('a hole carried forward stays a hole', () => {
  const byCategory = new Map([['2026-09', { Dining: 700 }], ['2026-10', { Dining: 0 }]]);
  const budgets = [{ category: 'Dining', amount: 400, rollover: true, from: '2026-09' }];
  const oct = runEnvelopes(budgets, byCategory, '2026-10')[0];
  assert.equal(oct.broughtForward, -300, 'overspend is not quietly forgiven');
  assert.equal(oct.available, 100);
});

test('rollover off means each month starts clean', () => {
  const byCategory = new Map([['2026-09', { Dining: 100 }], ['2026-10', { Dining: 0 }]]);
  const budgets = [{ category: 'Dining', amount: 400, rollover: false, from: '2026-09' }];
  assert.equal(runEnvelopes(budgets, byCategory, '2026-10')[0].broughtForward, 0);
});

test('a new budget does not inherit a year of imaginary underspend', () => {
  const byCategory = new Map(
    ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06',
     '2026-07', '2026-08', '2026-09'].map((m) => [m, { Dining: 0 }]),
  );
  byCategory.set('2026-10', { Dining: 0 });
  const budgets = [{ category: 'Dining', amount: 400, rollover: true, from: '2026-10' }];
  assert.equal(runEnvelopes(budgets, byCategory, '2026-10')[0].broughtForward, 0);
});

test('a bill paid in a lump is not called "ahead of pace"', () => {
  // Rent leaves on the 3rd. Prorating would read it as 300% ahead all month.
  const report = buildReport(history(), DEFAULT_SETTINGS, ASOF);
  const budget = buildBudget(report, [{ category: 'Housing', amount: 2000, rollover: false, from: MONTH }], ASOF);
  const housing = budget.envelopes.find((e) => e.category === 'Housing');
  assert.equal(housing.spent, 2000);
  assert.equal(housing.status, 'ok');
  assert.equal(housing.pacedFromHistory, true);
});

test('spending outside the budget is surfaced, not hidden', () => {
  const report = buildReport(history(), DEFAULT_SETTINGS, ASOF);
  const budget = buildBudget(report, [{ category: 'Dining', amount: 400, rollover: false, from: MONTH }], ASOF);
  assert.ok(budget.unbudgeted.some((u) => u.category === 'Housing'));
  assert.equal(budget.unbudgetedTotal, 2400, 'rent plus groceries are outside the plan');
});

test('a suggested budget comes from what you actually spend', () => {
  const report = buildReport(history(), DEFAULT_SETTINGS, ASOF);
  const suggested = suggestBudgets(report);
  const housing = suggested.find((s) => s.category === 'Housing');
  assert.equal(housing.amount, 2000);
  assert.equal(housing.rollover, false, 'essentials do not roll');
  assert.equal(housing.from, MONTH, 'effective now, so the envelope starts empty');
  const dining = suggested.find((s) => s.category === 'Dining');
  assert.equal(dining.rollover, true, 'discretionary categories do');
});

test('the budget in force is the most recent one on or before the month', () => {
  const budgets = [
    { category: 'Dining', amount: 300, from: '2026-01' },
    { category: 'Dining', amount: 500, from: '2026-09' },
  ];
  assert.equal(budgetFor(budgets, 'Dining', '2026-05').amount, 300);
  assert.equal(budgetFor(budgets, 'Dining', '2026-10').amount, 500);
});

// ------------------------------------------------------------------- goals
test('a goal says what it needs per month and whether that is happening', () => {
  const rows = [...history(), ...['07', '08', '09'].map((m) => txn(`2026-${m}-20`, 'WEALTHFRONT SAVINGS TRANSFER', -500))];
  assert.equal(rows.find((t) => t.description.includes('WEALTHFRONT')).category, 'Savings');
  const [goal] = buildGoals([{ id: 'g1', name: 'Emergency fund', target: 6000, saved: 1500, targetDate: '2027-04' }], rows, ASOF);

  assert.equal(goal.remaining, 4500);
  assert.equal(goal.pct, 25);
  assert.equal(goal.monthsNeeded, 6);
  assert.equal(goal.requiredMonthly, 750);
  assert.equal(goal.observedMonthly, 500, 'savings moves are read from the rows, not from spending, which leaves them out');
  assert.equal(goal.onTrack, false, 'saving 500 a month will not reach 750 a month');
  assert.equal(goal.projectedMonths, 9);
});

test('a goal\'s pace counts only months there is data for', () => {
  const rows = [txn('2026-09-20', 'WEALTHFRONT SAVINGS TRANSFER', -600), txn('2026-10-02', 'ACH CREDIT NORTHWIND PAYROLL', 6000)];
  const [goal] = buildGoals([{ id: 'g', name: 'Car', target: 5000, saved: 0 }], rows, ASOF);
  assert.equal(goal.observedMonthly, 600, 'one month of data is one month, not a third of three');
});

test('what already goes to savings is held back from the allowance, a median so one big month does not set it', () => {
  const rows = [
    ...history(),
    txn('2026-07-06', 'WEALTHFRONT SAVINGS TRANSFER', -500),
    txn('2026-08-06', 'WEALTHFRONT SAVINGS TRANSFER', -500),
    txn('2026-09-06', 'WEALTHFRONT SAVINGS TRANSFER', -2500),
  ];
  const a = buildReport(rows, DEFAULT_SETTINGS, ASOF).affordability;
  assert.equal(a.observedSavings, 500);
  assert.equal(a.savingsTarget, 500, 'the $500 that leaves every month is not spendable');
  assert.equal(a.savingsTargetInferred, true);
  const none = buildReport(history(), DEFAULT_SETTINGS, ASOF).affordability;
  assert.equal(none.savingsTarget, 0, 'nothing saved, nothing held back');
  assert.equal(a.allowance, none.allowance - 500);
  const chosen = buildReport(rows, { ...DEFAULT_SETTINGS, savingsTarget: 300 }, ASOF).affordability;
  assert.equal(chosen.savingsTarget, 300, 'a target you set wins');
  assert.equal(chosen.savingsTargetInferred, false);
  assert.equal(chosen.allowance, a.allowance + 200);
});

test('a completed goal reads as complete', () => {
  const [goal] = buildGoals([{ id: 'g', name: 'Laptop', target: 2000, saved: 2000 }], history(), ASOF);
  assert.equal(goal.complete, true);
  assert.equal(goal.remaining, 0);
});

test('a goal tied to an account follows its balance instead of a number typed once', () => {
  const rows = [
    ...history(),
    ...['07', '08', '09'].map((m) => txn(`2026-${m}-06`, 'TRANSFER FROM CHECKING', 400, { accountId: 'sav', category: 'Transfer' })),
  ];
  const accounts = [
    { id: 'sav', name: 'Emergency Savings', signed: 4500, liability: false },
    { id: 'card', name: 'Card', signed: -900, liability: true },
  ];
  const [linked, card, gone] = buildGoals([
    { id: 'g1', name: 'Emergency fund', target: 6000, saved: 0, accountId: 'sav' },
    { id: 'g2', name: 'Odd', target: 1000, saved: 0, accountId: 'card' },
    { id: 'g3', name: 'Trip', target: 3000, saved: 800, accountId: 'closed' },
  ], rows, ASOF, accounts);

  assert.equal(linked.saved, 4500);
  assert.equal(linked.observedMonthly, 400, 'pace is what the account itself took in');
  assert.equal(linked.pct, 75);
  assert.deepEqual(linked.account, { id: 'sav', name: 'Emergency Savings' });
  assert.equal(card.saved, 0, 'a debt is never counted as money saved');
  assert.equal(gone.saved, 800, 'a closed account falls back to what was last entered');
  assert.equal(gone.accountMissing, true);
  assert.deepEqual(linked.sharesWith, []);
});

test('two goals on one account are told they share its balance', () => {
  const accounts = [{ id: 'chk', name: 'Checking', signed: 20874, liability: false }];
  const [fund, house, trip] = buildGoals([
    { id: 'a', name: 'Emergency fund', target: 30000, saved: 0, accountId: 'chk' },
    { id: 'b', name: 'Down payment', target: 60000, saved: 0, accountId: 'chk' },
    { id: 'c', name: 'Trip', target: 3000, saved: 500 },
  ], history(), ASOF, accounts);
  assert.equal(fund.saved, 20874);
  assert.equal(house.saved, 20874, 'each still follows the balance');
  assert.deepEqual(fund.sharesWith, ['Down payment']);
  assert.deepEqual(house.sharesWith, ['Emergency fund']);
  assert.deepEqual(trip.sharesWith, [], 'a typed-in amount shares with nothing');
});

test('a hand-kept balance says how old it is once it is past three months', () => {
  const nw = buildNetWorth([
    { id: 'house', name: 'Flat', kind: 'property', balance: 420000, manual: true, updatedAt: '2026-03-01' },
    { id: 'car', name: 'Car', kind: 'vehicle', balance: 9000, manual: true, updatedAt: '2026-10-01' },
    { id: 'chk', name: 'Checking', kind: 'checking', balance: 5000, balanceDate: '2025-01-01' },
  ], [], '2026-10-21');
  const all = nw.groups.flatMap((g) => g.accounts);
  assert.equal(all.find((a) => a.id === 'house').stale, true);
  assert.equal(all.find((a) => a.id === 'car').stale, false, 'twenty days is current');
  assert.equal(all.find((a) => a.id === 'chk').stale, undefined, 'a synced balance has its own staleness, on the account');
  assert.deepEqual(nw.staleManual.map((a) => [a.name, a.ageDays]), [['Flat', 234]]);
  assert.equal(all.find((a) => a.id === 'house').kindLabel, 'Property', 'a label, not the id');
  assert.equal(nw.net, 434000, 'still counted: an old figure beats none');
});

// --------------------------------------------------------------- net worth
const ACCOUNTS = [
  { id: 'chk', name: 'Checking', kind: 'checking', balance: 5000 },
  { id: 'house', name: 'Flat', kind: 'property', balance: 420000, manual: true },
  { id: 'pension', name: 'Pension', kind: 'retirement', balance: 88000, manual: true },
  { id: 'mortgage', name: 'Mortgage', kind: 'mortgage', balance: 268000, manual: true },
  { id: 'card', name: 'Rewards Card', kind: 'credit', balance: 1800, manual: true },
];

test('net worth is assets minus debts, grouped', () => {
  const nw = buildNetWorth(ACCOUNTS, [], ASOF);
  assert.equal(nw.assets, 513000);
  assert.equal(nw.debts, 269800);
  assert.equal(nw.net, 243200);
  assert.deepEqual(nw.groups.map((g) => g.group).sort(), ['Cash', 'Debt', 'Investments', 'Property']);
});

test('a debt counts against you however the source signed it', () => {
  assert.equal(normalizeAccount({ id: 'a', kind: 'credit', balance: 1800 }).signed, -1800);
  assert.equal(normalizeAccount({ id: 'b', kind: 'credit', balance: -1800 }).signed, -1800);
});

test('an account with no balance is listed, not counted as zero', () => {
  const nw = buildNetWorth([...ACCOUNTS, { id: 'x', name: 'Old ISA', kind: 'investment', balance: null }], [], ASOF);
  assert.equal(nw.net, 243200, 'the unknown account does not drag the total down');
  assert.equal(nw.unknown.length, 1);
  assert.equal(nw.unknown[0].name, 'Old ISA');
});

test('an excluded account stays out entirely', () => {
  const nw = buildNetWorth([...ACCOUNTS, { id: 'y', name: 'Work float', kind: 'checking', balance: 9999, excludeFromNetWorth: true }], [], ASOF);
  assert.equal(nw.net, 243200);
});

test('net worth history comes from snapshots and ends with today', () => {
  const snapshots = [
    { date: '2026-08-31', net: 230000, balances: {} },
    { date: '2026-09-30', net: 238000, balances: {} },
  ];
  const nw = buildNetWorth(ACCOUNTS, snapshots, ASOF);
  assert.equal(nw.history.length, 3);
  assert.equal(nw.history.at(-1).net, 243200);
  assert.equal(nw.change.amount, 5200);
  assert.equal(nw.change.since, 'Sep');
});

test('before any snapshots, past months are estimated from what came in and went out', () => {
  const txns = [
    { id: 1, accountId: 'chk', date: '2026-08-01', amount: 4000, category: 'Income' },
    { id: 2, accountId: 'chk', date: '2026-08-03', amount: -1500, category: 'Housing' },
    { id: 3, accountId: 'chk', date: '2026-09-01', amount: 4000, category: 'Income' },
    { id: 4, accountId: 'chk', date: '2026-09-03', amount: -1500, category: 'Housing' },
    // Money changing place, not amount: ignored.
    { id: 5, accountId: 'chk', date: '2026-09-10', amount: -1000, category: 'Savings' },
    { id: 6, accountId: 'chk', date: '2026-09-12', amount: -300, category: 'Transfer' },
    { id: 7, accountId: 'chk', date: '2026-10-01', amount: 4000, category: 'Income' },
    { id: 8, accountId: 'chk', date: '2026-10-05', amount: -200, category: 'Dining' },
  ];
  const nw = buildNetWorth(ACCOUNTS, [], ASOF, 12, {}, txns);
  const by = Object.fromEntries(nw.history.map((h) => [h.month, h]));
  // Today 243,200. Since the end of September: +4000 − 200.
  assert.equal(by['2026-09'].net, 243200 - 3800);
  assert.equal(by['2026-09'].estimated, true);
  // Since the end of August: also September's +4000 − 1500.
  assert.equal(by['2026-08'].net, 243200 - 3800 - 2500);
  assert.equal(by['2026-07'], undefined, 'a month-end before the data starts is not guessed at');
  assert.equal(by[ASOF.slice(0, 7)].estimated, undefined, 'this month is the real figure');
  assert.equal(nw.change.estimated, true);
  assert.equal(nw.estimatedThrough, '2026-09');
});

test('a snapshot replaces the estimate for its month', () => {
  const txns = [
    { id: 1, accountId: 'chk', date: '2026-08-01', amount: 4000, category: 'Income' },
    { id: 2, accountId: 'chk', date: '2026-10-01', amount: 4000, category: 'Income' },
  ];
  const nw = buildNetWorth(ACCOUNTS, [{ date: '2026-09-30', net: 200000, balances: {} }], ASOF, 12, {}, txns);
  const sep = nw.history.find((h) => h.month === '2026-09');
  assert.equal(sep.net, 200000);
  assert.equal(sep.estimated, undefined);
  assert.equal(nw.history.find((h) => h.month === '2026-08').estimated, true);
});

test('an estimate only reaches back as far as every account has data', () => {
  const est = estimatePast([
    { accountId: 'chk', date: '2026-03-01', amount: 100, category: 'Income' },
    { accountId: 'card', date: '2026-08-15', amount: -50, category: 'Dining' },
  ], 1000, ASOF, 12, [{ id: 'chk', group: 'Cash' }, { id: 'card', group: 'Debt', kind: 'credit' }]);
  assert.deepEqual([...est.keys()].sort()[0], '2026-08', 'the card only starts in August');
});

test('a past month is what the bank held, and money sent to an account that is not here had left it', () => {
  const month = (m) => [txn(`2026-${m}-01`, 'ACME PAYROLL', 2650), txn(`2026-${m}-05`, 'TRADER JOE S #12', -400),
    txn(`2026-${m}-08`, 'ONLINE TRANSFER TO SAV ...9876', -300), txn(`2026-${m}-10`, 'FID BKG SVC LLC MONEYLINE', -1000)];
  const rows = ['07', '08', '09', '10'].flatMap(month);
  const chase = { id: 'chk', name: 'Chase', type: 'checking', balance: 5000 };
  const past = (accounts, extra = []) => {
    const nw = buildNetWorth(accounts, [], ASOF, 12, {}, [...rows, ...extra]);
    return nw.history.filter((h) => h.estimated).map((h) => nw.net - h.net);
  };
  // Checking gained $950 a month. It read $2,250, and put July $3,900 below what the bank had.
  assert.deepEqual(past([chase]), [2850, 1900, 950]);
  // Savings and Fidelity here with a balance and no rows: the money only changed place.
  const quiet = [{ id: 'sav', name: 'Savings', type: 'savings', balance: 900 }, { id: 'fid', name: 'Fidelity', type: 'investment', balance: 9000 }];
  assert.deepEqual(past([chase, ...quiet]), [6750, 4500, 2250]);
  assert.deepEqual(past([chase, quiet[1]]), [5850, 3900, 1950], 'what went to savings did not go to Fidelity');
  // With rows of its own the other side says so itself, a contribution too; what it bought doesn't count.
  const fid = ['07', '08', '09', '10'].flatMap((m) => [
    { accountId: 'fid', date: `2026-${m}-11`, description: 'CONTRIBUTIONS', amount: 1000, category: 'Savings', trade: true },
    { accountId: 'fid', date: `2026-${m}-12`, description: 'YOU BOUGHT FXAIX', amount: -1000, category: 'Savings', trade: true }]);
  assert.deepEqual(past([chase, quiet[1]], fid), [5850, 3900, 1950], '$300 a month still goes to savings that is not here');
});

test('a past month is right when Fidelity gives 90 days and the bank a year', () => {
  const rows = ['07', '08', '09', '10'].flatMap((m) => [txn(`2026-${m}-01`, 'ACME PAYROLL', 2650),
    txn(`2026-${m}-05`, 'Online Transfer to SAV ...5678', -400), txn(`2026-${m}-05`, 'Online Transfer from CHK ...1234', 400, { accountId: 'sav' }),
    txn(`2026-${m}-06`, 'VENMO PAYMENT 1032391827', -40), txn(`2026-${m}-08`, 'FID BKG SVC LLC MONEYLINE', -500),
    ...(m >= '09' ? [{ id: `f${m}`, accountId: 'fid', date: `2026-${m}-09`, description: 'ELECTRONIC FUNDS TRANSFER RECEIVED', amount: 500, category: 'Transfer' }] : [])]);
  const nw = buildNetWorth([{ id: 'chk', name: 'Chase', type: 'checking', balance: 9000 }, { id: 'sav', name: 'Savings', type: 'savings', balance: 4000 },
    { id: 'fid', name: 'Fidelity', type: 'investment', balance: 20000 }], [], ASOF, 12, {}, rows);
  // $2,650 in and $40 to a friend: $2,610 more each month. The $400 was counted twice before Fidelity's file began.
  assert.deepEqual(nw.history.filter((h) => h.estimated).map((h) => nw.net - h.net), [7830, 5220, 2610]);
});

test('payday is pay, not the savings interest that lands before it', () => {
  const months = ['06', '07', '08', '09', '10'];
  const at = (deposits, baseline = {}) => buildRunway([{ id: 'c', kind: 'checking', balance: 5000 }],
    buildUpcoming([{ merchant: 'RENT', cadence: 'monthly', cadenceDays: 30, nextExpected: '2026-11-01', typicalAmount: 2150 }], '2026-10-20', 30),
    { baseline: { spend: 0, ...baseline } }, detectIncomeRecurring(deposits, '2026-10-20'), '2026-10-20', [{ merchant: 'RENT', cadenceDays: 30, monthlyCost: 0 }]);
  const pay = months.map((m) => txn(`2026-${m}-15`, 'ACME PAYROLL', 5300));
  const interest = ['05', ...months.slice(0, 4)].map((m) => txn(`2026-${m}-28`, 'INTEREST PAYMENT', 11.2, { accountId: 'sav' }));
  const both = at([...pay, ...interest]);
  assert.deepEqual([both.nextIncome, both.expectedIncome, both.billsBefore, both.projected], ['2026-11-15', 5300, 2150, 2850], 'it said $5,000 left by payday, Oct 28');
  // Pay that comes at no set time: still not the interest.
  assert.equal(at(interest, { income: 4000 }).nextIncome, null);
  assert.equal(at(interest).nextIncome, '2026-10-28', 'all there is');
});

test('only a transfer to an account that is not here at all is said to be left out', () => {
  const rows = monthlyMove('FID BKG SVC LLC MONEYLINE', -1000);
  const away = (accounts, more = []) => regularMoves([...rows, ...more].sort((a, b) => (a.date < b.date ? -1 : 1)), accounts, '2027-01-01').map((m) => m.away);
  assert.deepEqual(away(BANKS_HERE.slice(0, 1)), [true]);
  assert.deepEqual(away(BANKS_HERE), [false], 'savings and Fidelity here have no rows, so it may have gone there');
  assert.deepEqual(away([BANKS_HERE[0], BANKS_HERE[2]], monthlyMove('ELECTRONIC FUNDS TRANSFER RECEIVED', 1000, { accountId: 'fid', category: 'Transfer' })), [false]);
});

test('a snapshot records every balance once', () => {
  const s = makeSnapshot(ACCOUNTS, ASOF);
  assert.equal(s.date, ASOF);
  assert.equal(s.net, 243200);
  assert.equal(s.balances.mortgage, -268000);
});

test('debt payoff is projected from repayment actually observed', () => {
  const snapshots = [
    { date: '2026-04-21', net: 0, balances: { mortgage: -280000 } },
    { date: ASOF, net: 0, balances: { mortgage: -268000 } },
  ];
  const [debt] = buildDebtPayoff(ACCOUNTS, snapshots, ASOF).filter((d) => d.id === 'mortgage');
  assert.equal(debt.monthlyPayoff, 2000, '12,000 over six months');
  assert.equal(debt.monthsToClear, 134);
  assert.ok(debt.payoffDate > '2037-01');
});

test('a debt with no observed repayment gets no invented date', () => {
  const [card] = buildDebtPayoff(ACCOUNTS, [], ASOF).filter((d) => d.id === 'card');
  assert.equal(card.monthsToClear, null);
  assert.equal(card.payoffDate, null);
  assert.equal(card.shrinking, false);
});

test('a card paid off every month is not a debt to clear; one paid ahead shrinks by the gap', () => {
  const onCard = (date, description, amount) => txn(date, description, amount, { accountId: 'card' });
  const rows = [];
  for (const [m, spent] of [['07', 600], ['08', 610], ['09', 620]]) {
    rows.push(onCard(`2026-${m}-12`, 'SAFEWAY #1711', -spent));
  }
  for (const [m, paid] of [['08', 600], ['09', 610], ['10', 620]]) rows.push(onCard(`2026-${m}-15`, 'ONLINE PAYMENT, THANK YOU', paid));
  const [full] = buildDebtPayoff(ACCOUNTS, [], ASOF, rows).filter((d) => d.id === 'card');
  assert.equal(full.paidInFull, true, 'payments match the month before');
  assert.equal(full.payoffDate, null, 'and no clear-by date is invented for it');

  const ahead = rows.map((t) => (t.amount > 0 ? { ...t, amount: t.amount + 300 } : t));
  const [paying] = buildDebtPayoff(ACCOUNTS, [], ASOF, ahead).filter((d) => d.id === 'card');
  assert.equal(paying.paidInFull, false);
  assert.equal(paying.monthlyPayoff, 300, '$300 a month more than it is charged');
  assert.equal(paying.monthsToClear, 6, '$1,800 at $300 a month');
});

// -------------------------------------------------------------- cash flow
test('cash flow reports income, spending and the savings rate', () => {
  const cf = buildCashFlow(history(), 6, ASOF);
  const oct = cf.series.find((m) => m.month === MONTH);
  assert.equal(oct.income, 6000);
  assert.equal(oct.spend, 2700);
  assert.equal(oct.net, 3300);
  assert.equal(oct.savingsRate, 55);
  assert.equal(cf.totals.netRate, 55);
});

test('cash flow starts where the history does, and judges whole months', () => {
  const t = (date, description, amount) => txn(date, description, amount);
  const rows = [];
  for (const m of ['08', '09']) {
    rows.push(t(`2026-${m}-01`, 'ACH CREDIT NORTHWIND PAYROLL', 6000), t(`2026-${m}-03`, 'RENT OAKWOOD PROPERTY MGMT', -2400));
  }
  // October so far: the paycheck in, little spent yet. A flattering month.
  rows.push(t('2026-10-01', 'ACH CREDIT NORTHWIND PAYROLL', 6000), t('2026-10-02', 'WHOLE FOODS MKT', -100));
  const cf = buildCashFlow(rows, 12, ASOF);
  assert.deepEqual(cf.series.map((m) => m.month), ['2026-08', '2026-09', '2026-10'], 'no empty months before the first row');
  assert.equal(cf.months, 3);
  assert.equal(cf.totals.netRate, 73, 'of the same months the amount kept is from');
  assert.notEqual(cf.totals.bestMonth.month, MONTH, 'nor is it the best month');
  assert.deepEqual(buildCashFlow([], 12, ASOF).series, [], 'nothing imported, nothing drawn');
});

test('comparing with last year needs last year, and says so when absent', () => {
  assert.equal(buildComparison(history(), MONTH, ASOF).available, false);
});

test('comparing with last year compares the same part of the month', () => {
  const rows = [
    ...history(),
    txn('2025-10-03', 'RENT OAKWOOD PROPERTY MGMT', -1800),
    txn('2025-10-15', 'CHIPOTLE 2281', -200),
    txn('2025-10-28', 'BEST BUY 1129', -900), // after day 21: must not count
  ];
  const cmp = buildComparison(rows, MONTH, ASOF);
  assert.equal(cmp.available, true);
  assert.equal(cmp.throughDay, 21);
  assert.equal(cmp.then.spend, 2000, 'the late purchase is outside the compared window');
  assert.equal(cmp.now.spend, 2700);
  assert.equal(cmp.pct, 35);
});

test('last year\'s month is called missing only when it is', () => {
  const rent = (d) => txn(d, 'RENT OAKWOOD PROPERTY MGMT', -1800);
  const all = ['2025-11-03', '2025-12-03', '2026-01-03', '2026-02-03', '2026-12-03'].map(rent);
  // Nothing was bought on January 1 last year: that isn't a gap in the history.
  const first = buildComparison(all, '2027-01', '2027-01-01');
  assert.deepEqual([first.available, first.reached], [false, true]);
  // History that starts halfway through last December can't be compared with all of this one.
  const late = [txn('2025-12-20', 'CHIPOTLE 2281', -20), rent('2026-12-03')];
  const part = buildComparison(late, '2026-12', '2027-01-02');
  assert.deepEqual([part.available, part.reached], [false, false]);
  // A month that is over is compared whole.
  const dec = buildComparison([...all, txn('2025-12-30', 'BEST BUY 1129', -900)], '2026-12', '2027-01-02');
  assert.deepEqual([dec.available, dec.now.spend, dec.then.spend], [true, 1800, 2700]);
});

// ---------------------------------------------------------------- forecast
const RECURRING = [
  { merchant: 'RENT', category: 'Housing', typicalAmount: 2000, cadence: 'monthly', cadenceDays: 30,
    nextExpected: addDays(ASOF, 5), essential: true, variable: false, confidence: 'high', flags: [] },
  { merchant: 'NETFLIX', category: 'Subscriptions', typicalAmount: 17.99, cadence: 'monthly', cadenceDays: 30,
    nextExpected: addDays(ASOF, 12), essential: false, variable: false, confidence: 'high', flags: [] },
  { merchant: 'GONE', category: 'Subscriptions', typicalAmount: 9, cadence: 'monthly', cadenceDays: 30,
    nextExpected: addDays(ASOF, 3), essential: false, variable: false, confidence: 'high', flags: [{ type: 'lapsed' }] },
];

test('upcoming bills are projected forward, skipping ones that stopped', () => {
  const up = buildUpcoming(RECURRING, ASOF, 30);
  assert.ok(up.items.some((i) => i.merchant === 'RENT'));
  assert.ok(!up.items.some((i) => i.merchant === 'GONE'), 'a lapsed charge is not forecast');
  assert.equal(up.nextSevenDays, 2000);
  assert.ok(up.total >= 2017.99);
});

test('the payday forecast takes off the bills due by then and a usual few days of everything else, once each', () => {
  const report = { baseline: { spend: 3200, discretionary: 500 } };
  const bill = (merchant, amount, inDays, over = {}) => ({ merchant, category: 'Bills', typicalAmount: amount, monthlyCost: amount, cadence: 'monthly', cadenceDays: 30,
    nextExpected: addDays(ASOF, inDays), essential: true, variable: false, confidence: 'high', flags: [], ...over });
  const rent = bill('RENT', 2000, 5);
  const netflix = bill('NETFLIX', 20, 12, { essential: false });
  const insurance = bill('INSURANCE', 600, 8, { cadenceDays: 365, cadence: 'annual', monthlyCost: 50 });
  const cafe = bill('CAFE', 40, 3, { cadenceDays: 7, monthlyCost: 170, kind: 'regular' });
  const up = buildUpcoming([rent, netflix, insurance, cafe], ASOF, 30);
  const income = [{ merchant: 'PAYROLL', typicalAmount: 6000, nextExpected: addDays(ASOF, 10) }];
  const at = (accounts) => buildRunway(accounts, up, report, income, ASOF, [rent, netflix, insurance]);

  const r = at([{ id: 'chk', kind: 'checking', balance: 3500 }, { id: 'visa', kind: 'credit', balance: -812.5 }]);
  assert.equal(r.available, 3500, 'a card is not money you have');
  assert.equal(r.owedOnCards, 812.5, 'and what is owed on it is said apart');
  assert.equal(r.daysToIncome, 10);
  assert.equal(r.billsBefore, 2600, 'the rent and the yearly insurance land before payday; Netflix and the cafe habit are not bills due by then');
  // 3,200 a month less 2,020 of monthly bills: groceries are in it, Netflix is not in it twice.
  assert.equal(r.variableBefore, 393.3);
  assert.equal(r.projected, 506.7);
  assert.equal(r.shortfall, 0);
  assert.equal(at([{ id: 'chk', kind: 'checking', balance: 2500 }]).shortfall, 493.3);
});

test('on payday the question is the next one, with today\'s pay counted', () => {
  const report = { baseline: { spend: 1000, discretionary: 500 } };
  const rent = { merchant: 'RENT', category: 'Bills', typicalAmount: 1850, monthlyCost: 1850, cadence: 'monthly', cadenceDays: 30, nextExpected: '2027-01-02', essential: true, flags: [] };
  const up = buildUpcoming([rent], '2027-01-01', 30);
  const pay = (over) => ({ merchant: 'PAYROLL', typicalAmount: 2650, cadence: 'biweekly', cadenceDays: 15, daysOfMonth: [1, 15], nextExpected: '2027-01-01', ...over });
  const at = (income) => buildRunway([{ id: 'chk', kind: 'checking', balance: 1000 }], up, report, income, '2027-01-01', [rent]);
  const r = at([pay()]);
  assert.equal(r.nextIncome, '2027-01-15', 'not "payday, today"');
  assert.equal(r.incomeToday, 2650);
  assert.equal(r.projected, 1800, 'the rent due tomorrow is taken off, and the pay due today is in');
  // Once it has landed it is in the balance, and is not counted again.
  assert.equal(at([pay({ nextExpected: '2027-01-15' })]).incomeToday, 0);
});

// ------------------------------------------------------- the next card payment
/** Six months of a card bought on through the month and paid from checking on the 14th. */
function cardMonths({ closes = 31, pays = (sum) => sum, upTo = '2027-01-05', here = true } = {}) {
  const row = (accountId, date, description, amount, category) => ({ id: `${accountId}-${date}-${description}-${amount}`, accountId, date, description, merchant: description, amount, category });
  const rows = [];
  const spent = { '2026-07': 900, '2026-08': 1300, '2026-09': 1000, '2026-10': 1250, '2026-11': 1100, '2026-12': 2100 };
  const bought = [];
  for (const [m, sum] of Object.entries(spent)) {
    bought.push({ date: `${m}-05`, amount: sum * 0.5 }, { date: `${m}-15`, amount: sum * 0.2 }, { date: `${m}-27`, amount: sum * 0.3 });
  }
  bought.push({ date: '2027-01-03', amount: 80 });
  for (const b of bought) if (b.date <= upTo && here) rows.push(row('card', b.date, 'SHOP', -b.amount, 'Shopping'));
  const months = [['2026-07', '2026-08'], ['2026-08', '2026-09'], ['2026-09', '2026-10'], ['2026-10', '2026-11'], ['2026-11', '2026-12']];
  for (const [was, now] of months) {
    const day = (m) => `${m}-${String(Math.min(closes, 30)).padStart(2, '0')}`;
    const before = addMonthsKeepDay(day(was), -1, closes);
    const sum = pays(bought.filter((b) => b.date > before && b.date <= addMonthsKeepDay(day(was), 0, closes)).reduce((n, b) => n + b.amount, 0));
    if (`${now}-14` > upTo) continue;
    rows.push(row('chk', `${now}-14`, 'CITI AUTOPAY PAYMENT', -sum, 'Transfer'));
    if (here) rows.push(row('card', `${now}-14`, 'ONLINE PAYMENT, THANK YOU', sum, 'Transfer'));
  }
  return rows.sort((a, b) => (a.date < b.date ? -1 : 1));
}
const CARD_AND_BANK = [{ id: 'chk', kind: 'checking', balance: 5000 }, { id: 'card', kind: 'credit' }];

test('the next card payment is on its usual day, for what was bought up to the day its statement closes', () => {
  assert.deepEqual(cardPayments(cardMonths(), CARD_AND_BANK, '2027-01-05'),
    [{ accountId: 'card', merchant: 'CITI AUTOPAY PAYMENT', date: '2027-01-14', inDays: 9, amount: 2100, from: 'bought' }], "December's $2,100, not the usual $1,100");
  // Closing on the 20th: November 27 to December 15 is on it, December 27 waits.
  assert.equal(cardPayments(cardMonths({ closes: 20 }), CARD_AND_BANK, '2027-01-05')[0].amount, 330 + 1050 + 420);
  // Still open: the usual, or what is already on it when that is more.
  const early = cardPayments(cardMonths({ upTo: '2026-12-16' }), CARD_AND_BANK, '2026-12-16')[0];
  assert.deepEqual([early.amount, early.from], [1470, 'bought'], '$1,470 bought already is more than a usual bill');
  const start = cardPayments(cardMonths({ upTo: '2026-12-15' }).filter((t) => t.date < '2026-12-15' || t.accountId !== 'card'), CARD_AND_BANK, '2026-12-15')[0];
  assert.deepEqual([start.amount, start.from], [1100, 'usual']);
});

test('a card paid a little at a time, or not here, is expected at its usual payment, and an irregular one not at all', () => {
  const part = cardPayments(cardMonths({ pays: () => 150 }), CARD_AND_BANK, '2027-01-05')[0];
  assert.deepEqual([part.amount, part.from], [150, 'usual'], 'the minimum, not the $2,100 bought');
  const away = cardPayments(cardMonths({ here: false }), [CARD_AND_BANK[0]], '2027-01-05')[0];
  assert.deepEqual([away.accountId, away.amount, away.from], [null, 1100, 'usual']);
  const rows = cardMonths();
  const extra = [...rows, { ...rows.find((t) => t.accountId === 'chk'), id: 'x', date: '2026-12-22', amount: -200 }].sort((a, b) => (a.date < b.date ? -1 : 1));
  assert.deepEqual(cardPayments(extra, CARD_AND_BANK, '2027-01-05'), [], 'no rhythm, so no guess');
  assert.deepEqual(cardPayments(cardMonths({ upTo: '2026-10-20' }), CARD_AND_BANK, '2026-10-20').length, 1, 'three times is a rhythm');
  assert.deepEqual(cardPayments(cardMonths({ upTo: '2026-09-20' }), CARD_AND_BANK, '2026-09-20'), [], 'two are not');
  // A few days past its day it is still to come out of the balance; much later it isn't expected.
  assert.equal(cardPayments(cardMonths({ upTo: '2027-01-13' }), CARD_AND_BANK, '2027-01-17')[0].inDays, 0);
  assert.deepEqual(cardPayments(cardMonths({ upTo: '2027-01-13' }), CARD_AND_BANK, '2027-01-25'), []);
});

test('a card payment due before payday comes off what is left by it, and one after does not', () => {
  const pay = (on) => [{ merchant: 'PAYROLL', typicalAmount: 2650, cadence: 'monthly', cadenceDays: 30, nextExpected: on }];
  const none = buildUpcoming([], '2027-01-05', 30);
  const cards = cardPayments(cardMonths(), CARD_AND_BANK, '2027-01-05');
  const at = (on, given = cards) => buildRunway([{ id: 'chk', kind: 'checking', balance: 5000 }, { id: 'card', kind: 'credit', balance: -2180 }], none, { baseline: { spend: 0 } }, pay(on), '2027-01-05', [], given);
  assert.deepEqual([at('2027-01-15').cardsBefore, at('2027-01-15').projected], [2100, 2900], 'it read $5,000 left the day after $2,100 goes to Citi');
  assert.deepEqual([at('2027-01-10').cardsBefore, at('2027-01-10').projected], [0, 5000]);
  assert.equal(at('2027-01-15').owedOnCards, 0, 'said by its payment, not a second time as owed');
  assert.equal(at('2027-01-15', []).owedOnCards, 2180);
});

test('a bill just past its day, or due since the last download, still comes off; pay due since then goes on', () => {
  const each = (merchant, day, amount, category) => [9, 10, 11].map((m) => ({ id: `${merchant}${m}`, accountId: 'c', date: `2026-${String(m).padStart(2, '0')}-${day}`, description: merchant, merchant, amount, category }));
  const rent = each('RENT', '28', -1850, 'Housing');
  const pay = each('PAYROLL', '27', 2650, 'Income');
  const at = (asOf, through, rows = rent, account = {}) => {
    const seen = new Map([['c', through]]);
    const bills = detectRecurring(rent, asOf, seen);
    return buildRunway([{ id: 'c', kind: 'checking', balance: 5000, balanceDate: through, lastActivity: through, lastSeen: through, ...account }], buildUpcoming(bills, asOf, 30), { baseline: { spend: 1850 } },
      rows === rent ? [] : detectIncomeRecurring(pay, asOf, seen), asOf, bills);
  };
  // No payday known, so 30 days: December's rent and January's.
  assert.equal(at('2026-12-27', '2026-12-26').billsBefore, 1850);
  assert.equal(at('2026-12-29', '2026-12-26').billsBefore, 3700, "December's dropped out on the 29th");
  assert.equal(at('2026-12-30', '2026-12-30').billsBefore, 3700, 'the 28th fell on a weekend: up to date, and still to come');
  assert.equal(at('2027-01-06', '2027-01-06').billsBefore, 1850, 'nine days on, up to date and never seen: not expected');
  const r = at('2026-12-29', '2026-12-26', pay);
  assert.deepEqual([r.incomeSince, r.nextIncome, r.billsBefore, r.projected], [2650, '2027-01-27', 1850, 5800]);
  assert.equal(at('2026-12-29', '2026-12-29', pay).incomeSince, 0, 'up to date, it is late, and not to be counted on');
  // A balance typed in today has the rent and the pay in it already.
  const typed = at('2026-12-29', '2026-12-26', pay, { balanceDate: '2026-12-29', balanceByHand: true });
  assert.deepEqual([typed.incomeSince, typed.billsBefore, typed.nextIncome, typed.projected], [0, 0, '2027-01-27', 5000]);
});

// --------------------------------------------------------- regular transfers out
const BANKS_HERE = [{ id: 'chk', name: 'Chase ··1234', kind: 'checking', balance: 5000 }, { id: 'sav', name: 'Chase savings ··5678', kind: 'savings', balance: 900 }, { id: 'fid', name: 'Fidelity', kind: 'investment' }];
const monthlyMove = (description, amount, { day = '03', months = [9, 10, 11, 12], accountId = 'chk', category = 'Savings' } = {}) => months.map((m) => {
  const date = `2026-${String(m).padStart(2, '0')}-${day}`;
  return { id: `${accountId}-${date}-${description}-${amount}`, accountId, date, description, merchant: description.replace(/ ·.*/, ''), amount, category };
});
const movesAt = (rows, asOf = '2027-01-01') => regularMoves(rows.flat().sort((a, b) => (a.date < b.date ? -1 : 1)), BANKS_HERE, asOf).map((m) => [m.merchant, m.amount, m.date, m.inDays]);

test('money you move out regularly is expected again, and moves between your own checking and savings are not', () => {
  const fidelity = monthlyMove('FID BKG SVC LLC MONEYLINE', -1000);
  assert.deepEqual(movesAt([fidelity]), [['FID BKG SVC LLC MONEYLINE', 1000, '2027-01-03', 2]]);
  // Its other side on a brokerage here: still gone from the bank.
  assert.equal(movesAt([fidelity, monthlyMove('CASH CONTRIBUTION', 1000, { accountId: 'fid' })]).length, 1);
  // Two amounts in one wording are two transfers, each on its own day.
  const to = (last4, amount, more) => monthlyMove(`ONLINE TRANSFER TO · SAV ...${last4}`, amount, more);
  assert.deepEqual(movesAt([to('9999', -300), to('8888', -75, { day: '20' })]).map((m) => m[1]), [300, 75]);
  // Between accounts here: by the other side, or by its number while savings isn't up to date.
  assert.deepEqual(movesAt([to('0000', -300), monthlyMove('TRANSFER FROM CHK', 300, { accountId: 'sav', months: [9, 10] })]), []);
  assert.deepEqual(movesAt([to('5678', -300)]), []);
  // A card payment has its own line, twice isn't a rhythm, and one that stopped is over.
  assert.deepEqual(movesAt([monthlyMove('CITI AUTOPAY PAYMENT', -640, { category: 'Transfer' })]), []);
  assert.deepEqual(movesAt([monthlyMove('WIRE OUT', -300, { months: [11, 12] })]), []);
  assert.deepEqual(movesAt([monthlyMove('WIRE OUT', -300, { months: [5, 6, 7, 8] })]), []);
});

test('a regular transfer due before payday comes off what is left by it', () => {
  const pay = [{ merchant: 'PAYROLL', typicalAmount: 2650, cadence: 'monthly', cadenceDays: 30, nextExpected: '2027-01-15' }];
  const moves = regularMoves([...monthlyMove('FID BKG SVC LLC MONEYLINE', -1000), ...monthlyMove('WIRE OUT', -200, { day: '20' })].sort((a, b) => (a.date < b.date ? -1 : 1)), BANKS_HERE, '2027-01-01');
  const r = buildRunway(BANKS_HERE.slice(0, 1), buildUpcoming([], '2027-01-01', 30), { baseline: { spend: 0 } }, pay, '2027-01-01', [], [], moves);
  assert.deepEqual([r.movesBefore, r.projected], [1000, 4000], 'it read $5,000 left, with $1,000 of it leaving on the 3rd');
});

test('runway says it does not know rather than implying zero', () => {
  const report = buildReport(history(), DEFAULT_SETTINGS, ASOF);
  const runway = buildRunway([], buildUpcoming(RECURRING, ASOF, 30), report, [], ASOF);
  assert.equal(runway.known, false);
  assert.equal(runway.accountsCounted, 0);
});

// ---------------------------------------------------------------- patterns
test('weekday spending is attributed to the right day', () => {
  // 2026-10-19 is a Monday.
  const rows = [txn('2026-10-19', 'CHIPOTLE 2281', -50), txn('2026-10-19', 'STARBUCKS STORE 8871', -10)];
  const wd = buildWeekdayPattern(rows, 6, ASOF);
  const monday = wd.days.find((d) => d.name === 'Monday');
  assert.equal(monday.total, 60);
  assert.equal(monday.count, 2);
  assert.equal(wd.peak.name, 'Monday');
});

test('the weekly shop and gas count on the day you go; rent, bills and subscriptions do not', () => {
  const rows = [];
  for (const d of ['2026-09-05', '2026-09-12', '2026-09-19', '2026-09-26']) rows.push(txn(d, "TRADER JOE'S #123", -100)); // Saturdays
  rows.push(txn('2026-09-15', 'SHELL OIL 57444', -50)); // a Tuesday
  rows.push(txn('2026-09-08', 'NETFLIX.COM', -17.99), txn('2026-09-09', 'PGANDE WEB ONLINE', -120), txn('2026-09-01', 'RENT OAKWOOD PROPERTY MGMT', -2000));
  const wd = buildWeekdayPattern(rows, 6, '2026-09-30');
  assert.equal(wd.days.find((d) => d.name === 'Saturday').total, 400, 'groceries are chosen-day spending');
  assert.equal(wd.days.find((d) => d.name === 'Tuesday').total, 50, 'so is gas, and rent on the 1st is not');
  assert.equal(wd.leftOut.bills, 2137.99);
  assert.equal(wd.peak.name, 'Saturday');
});

test('rent and a one-off purchase do not decide which day costs the most', () => {
  // Fridays: a habit. Tuesdays (2026-09-01, 2026-12-01 style): rent and a laptop.
  const rows = [];
  for (const d of ['2026-09-04', '2026-09-11', '2026-09-18', '2026-09-25', '2026-10-02', '2026-10-09', '2026-10-16']) {
    rows.push(txn(d, 'CHIPOTLE 2281', -40));
  }
  for (const d of ['2026-09-08', '2026-09-22', '2026-10-06']) rows.push(txn(d, 'STARBUCKS STORE 8871', -10));
  rows.push(txn('2026-09-01', 'RENT OAKWOOD PROPERTY MGMT', -2000));
  rows.push(txn('2026-10-13', 'BEST BUY 00412', -1300));
  const wd = buildWeekdayPattern(rows, 6, ASOF, { largeAt: 300 });

  assert.equal(wd.peak.name, 'Friday');
  assert.equal(wd.days.find((d) => d.name === 'Tuesday').total, 30, 'only the coffee counts on Tuesdays');
  assert.equal(wd.leftOut.bills, 2000);
  assert.equal(wd.leftOut.largeCount, 1);
  // 2026-09-01 to 2026-10-21 is 51 days, about 7 weeks: not the 26 of a six-month window.
  assert.equal(wd.weeks, 7);
  assert.equal(wd.days.find((d) => d.name === 'Friday').perWeek, 40);
});

test('an even week names no day', () => {
  const rows = ['2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17']
    .map((d, i) => txn(d, 'CHIPOTLE 2281', -(30 + i)));
  const wd = buildWeekdayPattern(rows, 6, ASOF);
  assert.equal(wd.peak, null, '$36 against a typical $33 is not a pattern');
});

test("in a month's first week, Reports is worked out to the end of the month before", () => {
  const rows = [];
  for (const m of Array.from({ length: 13 }, (_, i) => `${2026 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`)) {
    rows.push(txn(`${m}-01`, 'RENT OAKWOOD PROPERTY MGMT', -2400));
    if (m < '2027') rows.push(txn(`${m}-09`, 'ACH CREDIT NORTHWIND PAYROLL', 6000));
  }
  assert.deepEqual(['2026-12-31', '2027-01-01', '2027-01-07', '2027-01-08'].map((d) => reportsThrough(rows, d)), ['2026-12-31', '2026-12-31', '2026-12-31', '2027-01-08']);
  assert.equal(reportsThrough(rows.filter((t) => t.date > '2026-11'), '2027-01-02'), '2027-01-02', 'two months of history: every day counts');
  assert.equal(reportsThrough([], '2027-01-02'), '2027-01-02');
  // The same twelve months as the year in review beside it.
  const cf = buildCashFlow(rows, 12, reportsThrough(rows, '2027-01-02')), year = buildYearReview(rows, 2026, '2027-01-02');
  assert.deepEqual([cf.series[0].month, cf.series.at(-1).month, cf.wholeMonths], ['2026-01', '2026-12', 12]);
  assert.deepEqual([cf.totals.spend, cf.totals.income], [year.total, year.income]);
  const [rent] = buildMerchantTrends(rows, 6, reportsThrough(rows, '2027-01-02'));
  assert.deepEqual([rent.count, rent.last], [6, '2026-12-01']);
});

test('the last six months hold six of anything paid monthly, whatever day it is', () => {
  const rent = Array.from({ length: 30 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`)
    .map((date, i) => ({ id: `r${i}`, date, amount: -1850, category: 'Housing', merchant: 'OAKWOOD', description: 'OAKWOOD' }));
  for (let d = '2026-01-01'; d <= '2026-12-31'; d = addDays(d, 1)) {
    const [m] = buildMerchantTrends(rent.filter((t) => t.date <= d), 6, d);
    assert.deepEqual([d, m.count, m.perMonth], [d, 6, 1850]);
  }
});

test('merchant trends rank by what they actually cost', () => {
  const trends = buildMerchantTrends(history(), 6, ASOF);
  assert.equal(trends[0].merchant, 'RENT OAKWOOD PROPERTY');
  assert.equal(trends[0].total, 12000);
  assert.equal(trends[0].count, 6);
  assert.equal(trends[0].average, 2000);
});

test('the year in review summarises what happened', () => {
  const yr = buildYearReview(history(), 2026, ASOF);
  assert.equal(yr.available, true);
  assert.equal(yr.total, 16200);
  assert.equal(yr.income, 36000);
  assert.equal(yr.saved, 19800);
  assert.equal(yr.biggestPurchase.amount, 2000);
  assert.equal(yr.topCategories[0].category, 'Housing');
});

test('the year in review names the biggest one-off, not the rent it paid every month', () => {
  const rows = [...history(), txn('2026-08-20', 'BEST BUY 1129 ELECTRONICS', -1300)];
  const yr = buildYearReview(rows, 2026, ASOF);
  assert.equal(yr.biggestPurchase.description, 'BEST BUY ELECTRONICS');
  assert.equal(yr.biggestPurchase.amount, 1300);
  assert.equal(yr.biggestPurchase.oneOff, true);
});

test('a year the history starts late in does not call the rent a one-off, nor an annual plan', () => {
  const months = ['2024-11', '2024-12', '2025-01', '2025-02', '2025-03'];
  const rows = [
    ...months.map((m) => ({ date: `${m}-01`, amount: -2150, description: 'RENT OAKWOOD', merchant: 'RENT OAKWOOD', category: 'Housing' })),
    { date: '2024-12-10', amount: -60, description: 'PASSWORD APP ANNUAL', merchant: 'PASSWORD APP ANNUAL', category: 'Subscriptions' },
    { date: '2024-12-12', amount: -45, description: 'BOOKSHOP', merchant: 'BOOKSHOP', category: 'Shopping' },
  ];
  const yr = buildYearReview(rows, 2024, '2025-03-20');
  assert.equal(yr.biggestPurchase.description, 'BOOKSHOP', 'rent recurs across the history, even if 2024 holds two of it');
  assert.equal(yr.biggestPurchase.oneOff, true);
});

test('months are added on the calendar, clamped to short months', () => {
  assert.equal(addMonthsKeepDay('2026-12-01', 1), '2027-01-01');
  assert.equal(addMonthsKeepDay('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonthsKeepDay('2028-01-31', 1), '2028-02-29', 'leap year');
  assert.equal(addMonthsKeepDay('2027-02-28', 1, 31), '2027-03-31', 'back to the 31st after February');
  assert.equal(addMonthsKeepDay('2026-11-15', 3), '2027-02-15');
});

test('a monthly bill is expected on its own day of the month, not 30 days on', () => {
  const rows = [];
  for (const m of ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']) {
    rows.push(txn(`${m}-01`, 'RENT OAKWOOD PROPERTY MGMT', -2000));
  }
  const [rent] = detectRecurring(rows, '2026-12-19');
  assert.equal(rent.cadence, 'monthly');
  assert.equal(rent.nextExpected, '2027-01-01', 'December 1 + 30 days would say December 31: a second rent that never comes');

  // Walking forward keeps landing on the 1st, so a 60-day look-ahead holds two rents, both on the 1st.
  const up = buildUpcoming([rent], '2026-12-19', 60);
  assert.deepEqual(up.items.map((i) => i.date), ['2027-01-01', '2027-02-01']);
});

test('a bill that posts a few days early still belongs to the next period', () => {
  const rec = { cadence: 'monthly', cadenceDays: 30, dayOfMonth: 1 };
  assert.equal(nextOnCadence(rec, '2026-12-30'), '2027-02-01', 'the January rent posted on December 30');
  assert.equal(nextOnCadence({ cadence: 'weekly', cadenceDays: 7 }, '2026-12-30'), '2027-01-06');
  assert.equal(nextOnCadence({ cadence: 'annual', cadenceDays: 365, dayOfMonth: 31 }, '2026-12-31'), '2027-12-31');
});

test('a year with nothing in it says so', () => {
  assert.equal(buildYearReview(history(), 2019, ASOF).available, false);
});

test('a year review lists the years to look back on and says which months it covers', () => {
  const row = (date, amount, description = 'CORNER SHOP') => ({ date, amount, description, merchant: description, category: amount > 0 ? 'Income' : 'Groceries' });
  const rows = [
    row('2024-11-03', -100), row('2024-12-03', -300),
    ...Array.from({ length: 12 }, (_, i) => row(`2025-${String(i + 1).padStart(2, '0')}-05`, -200)),
    row('2026-01-05', -50), row('2026-02-05', -70),
  ];
  const partial = buildYearReview(rows, 2024, '2026-02-20');
  assert.deepEqual(partial.years, [2026, 2025, 2024]);
  assert.deepEqual(partial.coverage, { from: '2024-11', to: '2024-12', months: 2, whole: false, current: false });
  assert.equal(partial.perMonth, 200, 'over the months it covers, not twelve');

  const whole = buildYearReview(rows, 2025, '2026-02-20');
  assert.equal(whole.coverage.whole, true);
  assert.equal(whole.perMonth, 200);

  const now = buildYearReview(rows, 2026, '2026-02-20');
  assert.equal(now.coverage.current, true);
  assert.equal(now.coverage.whole, false, 'a year still running is never whole');
  assert.equal(now.perMonth, 50, 'February is still running: January alone is the monthly figure');
  assert.equal(now.perMonthMonths, 1);
  assert.equal(now.total, 120, 'though the year total counts both');

  const none = buildYearReview(rows, 2019, '2026-02-20');
  assert.deepEqual(none.years, [2026, 2025, 2024], 'a year with nothing still offers the others');
});

// --------------------------------------------------------------- transfers
test('money moved between your own accounts is paired, not counted twice', () => {
  const rows = [
    { id: 'o', accountId: 'chk', date: '2026-10-05', description: 'ONLINE BANKING', amount: -500, category: 'Other' },
    { id: 'i', accountId: 'sav', date: '2026-10-05', description: 'DEPOSIT', amount: 500, category: 'Income' },
  ];
  assert.equal(findTransferPairs(rows).pairs.length, 1);
  assert.equal(movesToAsk(rows).length, 1, 'neither side was tagged, so both totals are wrong until you say');
});

test('an already-tagged transfer is recognised and left alone', () => {
  const rows = [
    { id: 'o', accountId: 'chk', date: '2026-10-05', description: 'WEALTHFRONT SAVINGS TRANSFER', amount: -1000, category: 'Savings' },
    { id: 'i', accountId: 'inv', date: '2026-10-06', description: 'TRANSFER IN', amount: 1000, category: 'Transfer' },
  ];
  assert.equal(findTransferPairs(rows).pairs[0].alreadyTagged, true);
  assert.equal(movesToAsk(rows).length, 0);
});

test('only a pair that says nothing about itself is asked about', () => {
  const pair = (out, inn) => movesToAsk([
    { id: 'o', accountId: 'chk', date: '2026-10-05', amount: -25, merchant: out[0], description: out[0], category: out[1] },
    { id: 'i', accountId: 'sav', date: '2026-10-06', amount: 25, merchant: inn[0], description: inn[0], category: inn[1] },
  ]).length;
  assert.equal(pair(['ONLINE BANKING', 'Other'], ['DEPOSIT', 'Income']), 1);
  assert.equal(pair(['BILL PAY 0032', 'Other'], ['ONLINE PAYMENT, THANK YOU', 'Transfer']), 1, 'one half is enough to miscount');
  assert.equal(pair(['WITHDRAWAL', 'Cash'], ['DEPOSIT', 'Income']), 1);
  assert.equal(pair(['ATM WITHDRAWAL 5TH AVE', 'Cash'], ['DEPOSIT', 'Income']), 0, 'cash from a machine');
  assert.equal(pair(['SWEETGREEN', 'Dining'], ['DEPOSIT', 'Income']), 0, 'lunch, and a friend paying you back');
  assert.equal(pair(['ONLINE BANKING', 'Other'], ['ACME PAYROLL', 'Income']), 0, 'pay');
  assert.equal(pair(['ONLINE BANKING', 'Other'], ['AMAZON', 'Shopping']), 0, 'a refund');
});

test('dinner for the same amount does not stand in for the real other half', () => {
  const rows = [
    { id: 'dinner', accountId: 'citi', date: '2026-10-05', merchant: 'SWEETGREEN', description: 'SWEETGREEN', amount: -60, category: 'Dining' },
    { id: 'o', accountId: 'chk', date: '2026-10-04', merchant: 'ONLINE BANKING', description: 'ONLINE BANKING', amount: -60, category: 'Other' },
    { id: 'i', accountId: 'sav', date: '2026-10-05', merchant: 'DEPOSIT', description: 'DEPOSIT', amount: 60, category: 'Income' },
  ];
  assert.deepEqual(movesToAsk(rows)[0]?.ids, ['o', 'i']);
});

test('a card payment keeps its other half when a purchase happens to match it', () => {
  const rows = [
    { id: 'shop', accountId: 'debit', date: '2026-10-05', description: 'ODDSHOP', amount: -120, category: 'Other' },
    { id: 'pay', accountId: 'chk', date: '2026-10-04', description: 'CITI AUTOPAY', amount: -120, category: 'Transfer' },
    { id: 'got', accountId: 'citi', date: '2026-10-05', description: 'ONLINE PAYMENT, THANK YOU', amount: 120, category: 'Transfer' },
  ];
  assert.equal(transferPartners(rows).get('got')?.id, 'pay');
  assert.equal(movesToAsk(rows).length, 0);
});

test('two unrelated charges of the same size are not paired', () => {
  const rows = [
    { id: 'a', accountId: 'chk', date: '2026-10-01', description: 'COFFEE', amount: -500, category: 'Dining' },
    { id: 'b', accountId: 'chk', date: '2026-10-02', description: 'LUNCH', amount: -500, category: 'Dining' },
  ];
  assert.equal(findTransferPairs(rows).pairs.length, 0, 'both are outgoing; neither is the other side');
});

test('a pairing within one account is rejected', () => {
  const rows = [
    { id: 'a', accountId: 'chk', date: '2026-10-01', description: 'FEE', amount: -40, category: 'Fees' },
    { id: 'b', accountId: 'chk', date: '2026-10-02', description: 'FEE REVERSAL', amount: 40, category: 'Income' },
  ];
  assert.equal(findTransferPairs(rows).pairs.length, 0, 'a refund is not a transfer');
});

test('a far-apart match is not treated as a transfer', () => {
  const rows = [
    { id: 'a', accountId: 'chk', date: '2026-10-01', description: 'OUT', amount: -500, category: 'Other' },
    { id: 'b', accountId: 'sav', date: '2026-10-20', description: 'IN', amount: 500, category: 'Income' },
  ];
  assert.equal(findTransferPairs(rows).pairs.length, 0);
});

// -------------------------------------------------------------- scheduler
import { Scheduler } from '../server/scheduler.js';

test('the scheduler only runs when syncing is configured and wanted', async () => {
  let runs = 0;
  let enabled = false;
  let clock = 0;
  const s = new Scheduler({ run: async () => { runs++; return { added: 1 }; }, enabled: () => enabled, intervalMinutes: 60, now: () => clock });

  await s.tick();
  assert.equal(runs, 0, 'nothing happens while syncing is off');

  enabled = true;
  await s.tick();
  assert.equal(runs, 1);

  // Too soon to be worth asking the aggregator again.
  clock += 30 * 60_000;
  await s.tick();
  assert.equal(runs, 1);

  clock += 31 * 60_000;
  await s.tick();
  assert.equal(runs, 2);
});

test('a failed sync is recorded and does not stop the next one', async () => {
  let attempt = 0;
  let clock = 0;
  const s = new Scheduler({
    run: async () => { attempt++; if (attempt === 1) throw new Error('bridge unreachable'); return { added: 3 }; },
    enabled: () => true, intervalMinutes: 60, now: () => clock,
  });

  await s.tick();
  assert.equal(s.lastResult.ok, false);
  assert.match(s.lastResult.error, /unreachable/);

  clock += 61 * 60_000;
  await s.tick();
  assert.equal(s.lastResult.ok, true);
  assert.equal(s.lastResult.added, 3);
});

test('follow-on work runs after a sync and is reported with it', async () => {
  let swept = 0;
  const s = new Scheduler({
    run: async () => ({ added: 2 }),
    after: async () => { swept += 1; return { ok: true, swept: 5 }; },
    enabled: () => true, intervalMinutes: 60, now: () => 0,
  });
  await s.tick();
  assert.equal(swept, 1);
  assert.equal(s.lastResult.added, 2);
  assert.deepEqual(s.lastResult.after, { ok: true, swept: 5 });
});

test('follow-on work failing never turns a good sync into a failed one', async () => {
  // The transactions did arrive. A market sweep that could not reach its
  // feed must not make the sync look broken, or suppress the next attempt.
  const s = new Scheduler({
    run: async () => ({ added: 7 }),
    after: async () => { throw new Error('feed unreachable'); },
    enabled: () => true, intervalMinutes: 60, now: () => 0,
  });
  await s.tick();
  assert.equal(s.lastResult.ok, true);
  assert.equal(s.lastResult.added, 7);
  assert.equal(s.lastResult.after.ok, false);
  assert.match(s.lastResult.after.error, /unreachable/);
});

test('syncing more often than hourly is refused, however it is configured', () => {
  const s = new Scheduler({ run: async () => ({}), enabled: () => true, intervalMinutes: 1 });
  assert.equal(s.intervalMinutes, 60, 'aggregators refresh on their own schedule');
});

// ---------------------------------------------------------------- logging
import { log } from '../server/logger.js';

test('log output never carries a credential', () => {
  const lines = [];
  const original = console.error;
  console.error = (line) => lines.push(line);
  try {
    log.error('sync failed', { url: 'https://alice:s3cret@bridge.simplefin.org/x', token: 'access-production-abc-123' });
  } finally {
    console.error = original;
  }
  const all = lines.join(' ');
  assert.ok(!all.includes('s3cret'), 'the password is scrubbed');
  assert.ok(!all.includes('production-abc'), 'the token is scrubbed');
  assert.match(all, /\*\*\*/);
});

test('the year review opens on the year just finished in January, and on the running year after', () => {
  const rows = [txn('2026-06-03', "TRADER JOE'S #123", -90), txn('2026-12-17', "TRADER JOE'S #123", -110)];
  assert.equal(defaultReviewYear(rows, '2026-12-20'), 2026);
  assert.equal(defaultReviewYear(rows, '2027-01-01'), 2026, 'New Year\'s Day looks back on 2026, not an empty 2027');
  rows.push(txn('2027-01-02', "TRADER JOE'S #123", -95));
  assert.equal(defaultReviewYear(rows, '2027-01-20'), 2026, 'two days of 2027 are not a year to review');
  assert.equal(defaultReviewYear(rows, '2027-02-01'), 2027);
  assert.equal(defaultReviewYear([txn('2027-01-02', "TRADER JOE'S #123", -95)], '2027-01-05'), 2027, 'with no 2026 there is nothing else to show');
});

test('a #link opens the tab it reads like', async () => {
  const { viewFromHash, hashFor, VIEWS } = await import('../public/views.js');
  assert.equal(viewFromHash('#overview'), 'dashboard', '#overview was ignored and left you on the last tab');
  assert.equal(viewFromHash('#dashboard'), 'dashboard', 'old links still work');
  assert.equal(viewFromHash('#Net-Worth'), 'networth');
  assert.equal(viewFromHash('#net%20worth'), 'networth');
  assert.equal(viewFromHash('#budget'), 'budget');
  assert.equal(viewFromHash('#cleanup'), null, 'an in-page anchor is not a tab');
  assert.equal(viewFromHash('#main-content'), null);
  assert.equal(viewFromHash(''), null);
  assert.equal(hashFor('dashboard'), 'overview');
  assert.equal(hashFor('networth'), 'net-worth');
  for (const v of VIEWS) assert.equal(viewFromHash(`#${hashFor(v)}`), v, `${v} round-trips`);
});

test('the Mac app wraps the same page, listens on this Mac only, and opens bank files from Finder', async () => {
  // The Mac app isn't run by these tests, so what its three files must say is checked here.
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const f of ['inter-latin.woff2', 'newsreader-latin.woff2', 'OFL-Inter.txt', 'OFL-Newsreader.txt']) {
    assert.ok(fs.existsSync(new URL(`../public/fonts/${f}`, import.meta.url)), `${f}: a font ships with its licence`);
  }
  assert.match(read('mac/build-app.sh'), /cp -R \.\.\/server \.\.\/public \.\.\/package\.json/, 'the same server and page');
  const plist = read('mac/Info.plist');
  assert.match(plist, /NSAllowsLocalNetworking/, 'the window may reach its own server on 127.0.0.1');
  assert.match(plist, /<key>LSHandlerRank<\/key><string>Alternate<\/string>/, 'never the default app for CSV files');
  assert.match(plist, /<key>NSDownloadsFolderUsageDescription<\/key><string>[^<]{40,}/, 'macOS can say why it is asking about Downloads');
  for (const type of ['public.comma-separated-values-text', 'org.ofx.ofx', 'com.intuit.qfx']) assert.ok(plist.includes(`<string>${type}</string>`), type);
  const swift = read('mac/Sources/StupidSimpleFinancials/main.swift');
  assert.match(swift, /env\["SSF_HOST"\] = "127\.0\.0\.1"/, 'listens on this Mac only');
  assert.match(swift, /window\.ssfOpenFiles && window\.ssfOpenFiles\(/, "Finder's Open With and the Dock icon hand files to the page");
  assert.match(swift, /NSApp\.dockTile\.badgeLabel = count > 0 \? String\(count\) : nil/);

  // Its View menu is the sidebar: every screen, in the same order.
  const { VIEWS, hashFor } = await import('../public/views.js');
  const menu = swift.slice(swift.indexOf('let views: [(String, String)]'), swift.indexOf('var viewItems'));
  assert.deepEqual([...menu.matchAll(/\("[^"]+", "([^"]+)"\)/g)].map((m) => m[1]), VIEWS.map(hashFor));

  // What it says before the page is there is for the person, not for a programmer.
  assert.ok(read('server/index.js').includes('Already running') && swift.includes('contains("Already running")'), 'the refusal it knows is the one the server gives');
  const said = swift.slice(swift.indexOf('func showOpening()'), swift.indexOf('// MARK: navigation'));
  const words = [...said.matchAll(/(?:title|body): "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(words.length, 14);
  for (const w of words) assert.doesNotMatch(w, /server|\bnode\b|\bcode\b|error|something went wrong|\.log/i, w);
});

test('dates and schedules are said in everyday words, the same on the page and in the alerts', async () => {
  const views = await import('../public/views.js');
  const util = await import('../server/util.js');
  const { dateText, howOften } = views;
  assert.equal(dateText('2026-12-18', '2026-12-20'), 'Dec 18', 'this year: no year');
  assert.equal(dateText('2026-06-08', '2026-12-20'), 'Jun 8', 'no leading zero');
  assert.equal(dateText('2027-01-04', '2026-12-20'), 'Jan 4', 'a fortnight into next year: only one Jan 4 it can be');
  assert.equal(dateText('2025-11-28', '2026-01-02'), 'Nov 28', 'five weeks back over New Year');
  assert.equal(dateText('2027-07-04', '2026-12-20'), 'Jul 4, 2027', 'far into another year says which');
  assert.equal(dateText('2025-06-08', '2026-01-02'), 'Jun 8, 2025');
  assert.equal(dateText('2025-12-20', '2026-12-20'), 'Dec 20, 2025', 'a year back is not this year');
  assert.equal(dateText('2026-12-18T10:00:00Z', '2026-12-20'), 'Dec 18', 'a timestamp reads as its day');
  assert.equal(dateText('', '2026-12-20'), '');
  assert.equal(dateText('soon', '2026-12-20'), 'soon', 'not a date: left alone');
  assert.equal(howOften('biweekly'), 'every 2 weeks');
  assert.equal(howOften('twice-monthly'), 'twice a month');
  assert.equal(howOften('annual'), 'every year');
  assert.equal(util.dateText, dateText, 'the server says them with the same words');
  assert.equal(util.howOften, howOften);
});

test('a return counts against the month of the purchase it gives back', async () => {
  const { matchReturns } = await import('../server/analysis/report.js');
  const card = { accountId: 'citi' };
  const rows = matchReturns([
    ...history(),
    txn('2026-09-28', 'BEST BUY 1129 SAN JOSE CA', -899.99, card),
    txn('2026-10-06', 'BEST BUY 1129 SAN JOSE CA', 899.99, card),     // the TV, back
    txn('2026-10-05', 'NORDSTROM #0412 SAN FRANCISCO CA', -240, card),
    txn('2026-09-14', 'AMAZON.COM*M12KD AMZN.COM/BILL WA', -110, card),
    txn('2026-10-09', 'AMAZON.COM*R83HD AMZN.COM/BILL WA', 45.2, card), // part of an order
  ]);
  const back = rows.find((t) => t.amount === 899.99);
  assert.equal(back.returnOf.date, '2026-09-28');
  assert.equal(rows.find((t) => t.amount === -899.99).returnedOn, '2026-10-06');
  assert.equal(rows.find((t) => t.amount === 45.2).returnOf, undefined, 'a partial refund stays where it landed');

  const r = buildReport(rows, DEFAULT_SETTINGS, ASOF);
  const oct = r.monthly.find((m) => m.key === MONTH);
  const sep = r.monthly.find((m) => m.key === '2026-09');
  // October: Chipotle 300 + Nordstrom 240 − the $45.20 back from Amazon.
  assert.equal(oct.discretionary, 494.8, 'the TV coming back does not wipe out what October spent');
  assert.equal(sep.byCategory.Shopping, 110, 'September without the TV');
  assert.equal(buildCashFlow(rows, 12, ASOF).series.find((m) => m.month === '2026-09').spend, sep.spend);
  const year = buildYearReview(rows, 2026, ASOF);
  assert.ok(year.topMerchants.some((m) => /NORDSTROM/.test(m.merchant)), 'the list is what it seems');
  assert.ok(!year.topMerchants.some((m) => /BEST BUY/.test(m.merchant)), 'a purchase given back is not a year\'s spending');
  // "Where it goes" agrees: the TV is not a place the money went, and
  // Amazon's refund comes off Amazon. Its visit and typical are the order.
  const trends = buildMerchantTrends(rows, 6, ASOF);
  assert.ok(!trends.some((m) => /BEST BUY/.test(m.merchant)), 'Best Buy, $900, ranked third before');
  const amazon = trends.find((m) => /AMAZON/.test(m.merchant));
  assert.equal(amazon.total, 64.8);
  assert.equal(amazon.count, 1);
  assert.equal(amazon.median, 110);
  assert.equal(amazon.average, 110, 'a visit costs what the order did');
  const wd = buildWeekdayPattern(rows, 6, ASOF, { largeAt: 500 });
  assert.equal(wd.leftOut.largeCount, 0, 'the TV is not a large purchase left out of the week: it went back');

  // Too long ago, another card, or another amount: not a return of it.
  const far = matchReturns([txn('2026-05-01', 'BEST BUY 1129', -899.99, card), txn('2026-10-06', 'BEST BUY 1129', 899.99, card)]);
  assert.equal(far[1].returnOf, undefined, 'over 90 days');
  const other = matchReturns([txn('2026-09-28', 'BEST BUY 1129', -899.99, card), txn('2026-10-06', 'BEST BUY 1129', 899.99, { accountId: 'amex' })]);
  assert.equal(other[1].returnOf, undefined, 'another card');
  const twice = matchReturns([txn('2026-09-01', 'BEST BUY 1129', -50, card), txn('2026-09-20', 'BEST BUY 1129', -50, { ...card, id: 'b2' }),
    txn('2026-10-01', 'BEST BUY 1129', 50, card), txn('2026-10-02', 'BEST BUY 1129', 50, { ...card, id: 'c2' })]);
  assert.deepEqual(twice.filter((t) => t.amount > 0).map((t) => t.returnOf.date), ['2026-09-20', '2026-09-01'], 'nearest first, each once');
});

test('a card balance you typed is carried forward through what you spend and pay after it', async () => {
  const { accountSummary } = await import('../server/analysis/report.js');
  const citi = { id: 'citi', name: 'Citi Custom Cash', type: 'credit', balance: 1200, balanceDate: '2026-12-20', balanceByHand: true };
  const chase = { id: 'chk', name: 'Chase', type: 'checking', balance: 4000, balanceDate: '2026-12-20', balanceByHand: true };
  const rows = [
    txn('2026-12-19', 'TRADER JOE S #123', -90, { accountId: 'citi' }),       // in the figure already
    txn('2026-12-20', 'SWEETGREEN', -15, { accountId: 'citi' }),              // the day it was typed: in it too
    txn('2026-12-22', 'TRADER JOE S #123', -110.5, { accountId: 'citi' }),
    txn('2027-01-04', 'AMAZON.COM*M12KD', -60, { accountId: 'citi' }),
    txn('2027-01-15', 'ONLINE PAYMENT, THANK YOU', 1200, { accountId: 'citi' }),
    txn('2027-01-02', 'ACH CREDIT NORTHWIND PAYROLL', 3200, { accountId: 'chk' }),
  ];
  const [card, bank] = accountSummary([citi, chase], rows, '2027-01-20');
  assert.equal(card.balance, 170.5, '$1,200 owed, +$110.50 +$60 spent, −$1,200 paid');
  assert.deepEqual(card.typedBalance, { amount: 1200, on: '2026-12-20', rows: 3 });
  assert.equal(card.balanceDate, '2027-01-15', 'as current as the last row carried onto it');
  assert.equal(bank.balance, 7200, 'an account you own rises with money in');

  const nw = buildNetWorth([card, bank], [], '2027-01-20');
  const c = nw.groups.flatMap((g) => g.accounts).find((a) => a.id === 'citi');
  assert.equal(c.signed, -170.5);
  assert.equal(c.stale, false, 'five days since the last row, not 31 since it was typed');
  assert.equal(c.typed.amount, 1200);

  const untouched = accountSummary([citi], rows.slice(0, 2), '2026-12-21')[0];
  assert.equal(untouched.balance, 1200, 'nothing after it: the figure as typed');
  assert.equal(untouched.typedBalance, undefined);
});

test('a Chase savings file is savings, by what its transfers are called', async () => {
  const { accountSummary } = await import('../server/analysis/report.js');
  const accounts = ['1234', '5678'].map((n) => ({ id: `chase-${n}`, name: `Chase ··${n}`, type: 'checking', balance: 10 }));
  const rows = [txn('2026-12-05', 'Online Transfer to SAV ...5678 transaction#: 1', -400, { accountId: 'chase-1234' })];
  assert.deepEqual(accountSummary(accounts, rows, '2026-12-20').map((a) => a.type), ['checking', 'savings']);
});

test('a card a return has left in credit counts as owed to you, not as debt', async () => {
  const { accountSummary } = await import('../server/analysis/report.js');
  const citi = { id: 'citi', name: 'Citi Custom Cash', type: 'credit', balance: 100, balanceDate: '2026-12-10', balanceByHand: true };
  const chase = { id: 'chk', name: 'Chase', type: 'checking', balance: 4000 };
  const rows = [txn('2026-12-12', 'BEST BUY 1129', 250, { accountId: 'citi' })];
  const summary = accountSummary([citi, chase], rows, '2026-12-20');
  assert.equal(summary[0].balance, -150, '$100 owed, then $250 back');
  const nw = buildNetWorth(summary, [], '2026-12-20');
  const card = nw.groups.flatMap((g) => g.accounts).find((a) => a.id === 'citi');
  assert.equal(card.signed, 150);
  assert.equal(card.inCredit, true);
  assert.equal(nw.debts, 0, 'was $150 of debt');
  assert.equal(nw.assets, 4150);
  assert.equal(nw.net, 4150, 'was $3,850: the credit taken off instead of added');
  assert.equal(makeSnapshot(summary, '2026-12-20').net, 4150);
  assert.deepEqual(buildDebtPayoff(summary, [], '2026-12-20', rows), [], 'nothing to pay off');

  // A synced card's sign still doesn't matter: owed is owed.
  const synced = buildNetWorth([{ id: 's', name: 'Card', type: 'credit', balance: -320 }, chase], [], '2026-12-20');
  assert.equal(synced.debts, 320);
});

test('search finds a row by the name it is shown under, its amount, or its note', async () => {
  const { matchesSearch } = await import('../server/analysis/categorize.js');
  const tj = txn('2026-12-10', 'TRADER JOE S #123 SAN MATEO CA', -105.9);
  const fund = txn('2026-12-19', 'YOU BOUGHT FIDELITY ZERO TOTAL MARKET INDEX FUND (FZROX)', -500, { source: 'fidelity', trade: true });
  const tv = txn('2026-11-28', 'BEST BUY 1129 SAN JOSE CA', -899.99, { note: 'TV for the den', tags: ['gift'] });
  const aliased = { ...txn('2026-12-01', 'OAKWOOD PROPERTY MGMT RENT', -2400), merchant: 'Rent', aliasOf: 'OAKWOOD PROPERTY MGMT' };

  assert.ok(matchesSearch(tj, "trader joe's"), 'the name shown');
  assert.ok(matchesSearch(tj, 'trader joes'), 'without the apostrophe');
  assert.ok(matchesSearch(fund, 'bought fzrox'), 'a Fidelity row by its short name');
  assert.ok(matchesSearch(tv, 'den'), 'a note');
  assert.ok(matchesSearch(tv, 'gift'), 'a tag');
  assert.ok(matchesSearch(aliased, 'rent') && matchesSearch(aliased, 'oakwood'), 'your name for it, and the bank\'s');
  assert.ok(matchesSearch(tv, '899.99') && matchesSearch(tv, '$899') && matchesSearch(tv, '899'), 'an amount');
  assert.ok(!matchesSearch(tv, '899.98'));
  assert.ok(matchesSearch(tj, 'groceries'), 'its category');
  assert.ok(!matchesSearch(tj, 'costco'));
  assert.ok(matchesSearch(tj, '123'), 'a store number still finds by text');
  assert.ok(matchesSearch(tj, '  '), 'nothing typed, nothing filtered');
});

test('the year review spends what the cash-flow chart spends, and says what went to savings', async () => {
  const { matchReturns } = await import('../server/analysis/report.js');
  const card = { accountId: 'citi' };
  const rows = matchReturns([
    ...history(),
    txn('2026-09-14', 'AMAZON.COM*M12KD AMZN.COM/BILL WA', -110, card),
    txn('2026-10-09', 'AMAZON.COM*R83HD AMZN.COM/BILL WA', 45.2, card),      // part of it back
    txn('2026-09-28', 'BEST BUY 1129 SAN JOSE CA', -899.99, card),
    txn('2026-10-06', 'BEST BUY 1129 SAN JOSE CA', 899.99, card),           // all of it back
    ...['05', '06', '07', '08', '09', '10'].map((m) => txn(`2026-${m}-18`, 'FID BKG SVC LLC MONEYLINE PPD ID: 1035141383', -500)),
  ]);
  const year = buildYearReview(rows, 2026, ASOF);
  const flow = buildCashFlow(rows, 12, ASOF).series;
  const chart = flow.reduce((s, m) => s + m.spend, 0);
  assert.equal(year.total, Math.round(chart * 100) / 100, 'one figure for the same months');
  assert.equal(year.total, 6 * 2700 + 110 - 45.2, 'refunds off, the TV not at all');
  assert.equal(year.intoSavings, 3000);
  assert.ok(!year.topMerchants.some((m) => /BEST BUY/.test(m.merchant)));
  assert.equal(year.topMerchants.find((m) => /AMAZON/.test(m.merchant)).amount, 64.8);
  assert.equal(year.transactions, 6 * 3 + 1, 'purchases counted, the returned one not');
});

test('every category has its own small picture', async () => {
  const { CATEGORIES } = await import('../server/analysis/categorize.js');
  const { ICON_CATEGORIES, catIcon } = await import('../public/js/icons.js');
  const names = Array.isArray(CATEGORIES) ? CATEGORIES : Object.keys(CATEGORIES);
  assert.deepEqual(names.filter((c) => !ICON_CATEGORIES.includes(c)), []);
  assert.equal(new Set(names.map(catIcon)).size, names.length, 'no two alike');
  assert.match(catIcon('Dining'), /aria-hidden="true"/, 'the name beside it already says it');
  assert.equal(catIcon('Something new'), catIcon('Other'));
});

test('the two rows of a card payment point at each other, and a guessed match is left as two rows', () => {
  const rows = [
    { id: 'out', accountId: 'chk', date: '2026-12-15', description: 'CITI AUTOPAY', amount: -1483.92, category: 'Transfer' },
    { id: 'in', accountId: 'card', date: '2026-12-15', description: 'ONLINE PAYMENT, THANK YOU', amount: 1483.92, category: 'Transfer' },
    // Equal and opposite, a day apart, but filed as a purchase and a refund: not joined on a guess.
    { id: 'buy', accountId: 'card', date: '2026-12-03', description: 'BEST BUY', amount: -899.99, category: 'Shopping' },
    { id: 'refund', accountId: 'chk', date: '2026-12-04', description: 'ZELLE FROM SAM', amount: 899.99, category: 'Income' },
  ];
  const p = transferPartners(rows);
  assert.deepEqual(p.get('out'), { id: 'in', accountId: 'card' });
  assert.deepEqual(p.get('in'), { id: 'out', accountId: 'chk' });
  assert.equal(p.has('buy'), false);
  assert.equal(p.has('refund'), false);
});

test('a day in the transactions list is headed Today, Yesterday or its weekday and date', async () => {
  const { dayText } = await import('../public/views.js');
  assert.equal(dayText('2026-12-22', '2026-12-22'), 'Today');
  assert.equal(dayText('2026-12-21', '2026-12-22'), 'Yesterday');
  assert.equal(dayText('2026-12-18', '2026-12-22'), 'Friday, Dec 18');
  assert.equal(dayText('2025-06-08', '2026-12-22'), 'Sunday, Jun 8, 2025');
  assert.equal(dayText('2027-01-01', '2026-12-31T23:00:00Z'), 'Friday, Jan 1', 'the next day needs no year');
});

test('every small word can be read: the palette clears 4.5:1 on every surface, by day and by night', () => {
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  const blocks = {
    day: css.match(/^:root \{([^}]*)\}/m)[1],
    'night, from the system': css.match(/prefers-color-scheme: dark\)\s*\{\s*:root[^{]*\{([^}]*)\}/)[1],
    'night, from the button': css.match(/:root:where\(\[data-theme="dark"\]\)\s*\{([^}]*)\}/)[1],
  };
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const [when, block] of Object.entries(blocks)) {
    const colour = (name) => block.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))?.[1] ?? assert.fail(`${when} has no --${name}`);
    const ratio = (a, b) => { const [x, y] = [lum(colour(a)), lum(colour(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const pairs = [
      ...['text', 'muted', 'faint', 'accent', 'ok', 'warn', 'crit'].flatMap((ink) => ['bg', 'surface', 'surface-2'].map((on) => [ink, on])),
      ...['text', 'muted', 'faint'].map((ink) => [ink, 'side']),
      ['text', 'pill'], ['accent', 'accent-soft'], ['accent', 'info-bg'], ['warn', 'warn-bg'], ['crit', 'crit-bg'], ['muted', 'accent-soft'],
    ];
    for (const [ink, on] of pairs) assert.ok(ratio(ink, on) >= 4.5, `${when}: ${ink} on ${on} is ${ratio(ink, on).toFixed(2)}:1`);
  }
  // Labels are said in words, not stamped in capitals.
  assert.equal((css.match(/text-transform: uppercase/g) || []).length, 1, 'only the first letter of a screen\'s line');
});

test('an advance until payday is neither pay nor spending, and what is owed comes off by its day', () => {
  const lent = [
    txn('2026-10-01', 'DAVE INC         EXTRACASH  PPD ID: 88213', 75), txn('2026-10-10', 'DAVE INC         EXTRACASH  PPD ID: 88213', -80),
    txn('2026-10-14', 'EARNIN           TRANSFER   PPD ID: 1462883', 100), txn('2026-10-16', 'EARNIN           REPAYMENT  PPD ID: 1462883', -100),
  ];
  assert.deepEqual(lent.map((t) => t.category), ['Transfer', 'Transfer', 'Transfer', 'Transfer']);
  assert.deepEqual(advancesOwed(lent, '2026-10-20'), [], 'all paid back');
  const owed = advancesOwed([...lent, txn('2026-10-15', 'DAVE INC         EXTRACASH  PPD ID: 88213', 75)], '2026-10-20');
  assert.deepEqual(owed.map((o) => [o.name, o.amount, o.date]), [['Dave', 80, '2026-10-24']]);
  // The first one has nothing to go by.
  assert.deepEqual(advancesOwed([txn('2026-10-19', 'BRIGIT.COM NY', 100)], '2026-10-20'), []);
  const bank = [{ id: 'chk', name: 'Checking', kind: 'cash', balance: 500 }];
  const left = (a) => buildRunway(bank, buildUpcoming([], ASOF), { baseline: { spend: 0 } }, [], ASOF, [], [], [], a);
  assert.equal(left([]).projected - left(owed).projected, 80);
  assert.equal(left(owed).owedBefore, 80);
  // Owed, not a transfer you chose to make.
  const monthly = ['07', '08', '09', '10'].map((m) => txn(`2026-${m}-10`, 'DAVE INC         EXTRACASH  PPD ID: 88213', -80));
  assert.deepEqual(regularMoves(monthly, bank, '2026-10-20'), []);
});

test('names close to a lender or a shop are left alone', () => {
  const cat = (d, a = -20) => categorize(d, a).category;
  assert.equal(cat('DAVE.COM SUBSCRIPTION', -1) === 'Transfer', false, 'what the app itself charges is spending');
  assert.equal(cat('DAVE & BUSTERS 77') === 'Transfer', false);
  assert.equal(cat('NORTH MART 22') === 'Groceries', false);
  assert.equal(cat('ZELLE PAYMENT TO WENDY 123') === 'Dining', false);
  assert.deepEqual(['FOOD LION #1153', 'WENDY S 1123', 'DOLLAR GENERAL #4021'].map((d) => cat(d)), ['Groceries', 'Dining', 'Shopping']);
});
