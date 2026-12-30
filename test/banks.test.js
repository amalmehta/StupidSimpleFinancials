// Fidelity and Citi exports, read the way they actually arrive.
//
// The column layouts are from published import guides and reported files,
// not from Fidelity or Citi documentation (neither publishes one), so the
// fixtures below carry the quirks those reports describe: blank lines above
// the header, a prose footer, "No Description" in Description, an "All
// accounts" layout, Citi's signed Credit column and its Pending rows.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-banks-'));
process.env.SSF_DATA_DIR = TMP;
process.env.SSF_MODE = 'live';
process.env.SSF_NO_LISTEN = '1';
process.env.SSF_QUIET = '1';

const { parseBankExport } = await import('../server/ingest/banks.js');
const { parseCSV, sniffInstitution } = await import('../server/ingest/csv.js');
const { parseMigration } = await import('../server/ingest/migrate.js');
const { categorize } = await import('../server/analysis/categorize.js');
const { accountsBehind, isSpend } = await import('../server/analysis/report.js');
const { buildRunway } = await import('../server/analysis/insights.js');
const { server } = await import('../server/index.js');

const FOOTER = `


"The data and information in this spreadsheet is provided to you solely for your use and is not for distribution."

"Date downloaded 12/19/2026 1:23 pm"
`;

const FIDELITY_HISTORY = `

Run Date,Action,Symbol,Description,Type,Quantity,Price ($),Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date
12/17/2026,"DIVIDEND RECEIVED VANGUARD TOTAL STOCK MARKET ETF (VTI) (Cash)",VTI,"VANGUARD TOTAL STOCK MARKET ETF",Cash,0.000,,,,,182.44,5420.11,
12/16/2026,"YOU BOUGHT APPLE INC (AAPL) (Cash)",AAPL,"APPLE INC",Cash,10.000,251.300,,,,-2513.00,5237.67,12/17/2026
12/15/2026,"DIRECT DEPOSIT NORTHWIND PAYROLLPPD (Cash)", ,"No Description",Cash,0.000,,,,,2665.40,7750.67,
12/12/2026,"DEBIT CARD PURCHASE STARBUCKS STORE 8871 SAN FRANCISCO CA (Cash)", ,"No Description",Cash,0.000,,,,,-6.45,5085.27,
12/10/2026,"REINVESTMENT FIDELITY GOVERNMENT MONEY MARKET (SPAXX) (Cash)",SPAXX,"FIDELITY GOVERNMENT MONEY MARKET",Cash,3.210,1.000,,,,-3.21,5091.72,
12/05/2026,"BILL PAYMENT PG&E ELECTRIC (Cash)", ,"No Description",Cash,0.000,,,,,-82.04,5091.72,
12/03/2026,"YOU SOLD MICROSOFT CORP (MSFT) (Cash)",MSFT,"MICROSOFT CORP",Cash,-5.000,430.100,,0.02,,2150.48,5173.76,12/04/2026
12/01/2026,"Electronic Funds Transfer Received (Cash)", ,"No Description",Cash,0.000,,,,,1000.00,3023.28,
${FOOTER}`;

const FIDELITY_ALL_ACCOUNTS = `

Run Date,Account,Account Number,Action,Symbol,Description,Type,Quantity,Price ($),Commission ($),Fees ($),Accrued Interest ($),Amount ($),Settlement Date
12/17/2026,"Individual","Z12345678","DIVIDEND RECEIVED VANGUARD TOTAL STOCK MARKET ETF (VTI) (Cash)",VTI,"VANGUARD TOTAL STOCK MARKET ETF",Cash,0.000,,,,,182.44,
12/16/2026,"Cash Management (Individual)","Z87654321","DEBIT CARD PURCHASE WHOLE FOODS MKT 10382 (Cash)", ,"No Description",Cash,0.000,,,,,-113.22,
12/15/2026,"ROTH IRA","234567890","YOU BOUGHT FIDELITY 500 INDEX FUND (FXAIX) (Cash)",FXAIX,"FIDELITY 500 INDEX FUND",Cash,2.500,210.000,,,,-525.00,12/16/2026
12/14/2026,"ROTH IRA","234567890","CONTRIBUTION (Cash)", ,"No Description",Cash,0.000,,,,,525.00,
${FOOTER}`;

const FIDELITY_POSITIONS = `Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Today's Gain/Loss Dollar,Today's Gain/Loss Percent,Total Gain/Loss Dollar,Total Gain/Loss Percent,Percent Of Account,Cost Basis Total,Average Cost Basis,Type
Z12345678,Individual,SPAXX**,HELD IN MONEY MARKET,,,,$5420.11,,,,,8.12%,,,Cash,
Z12345678,Individual,VTI,VANGUARD TOTAL STOCK MARKET ETF,150,$301.22,+$1.10,$45183.00,+$165.00,+0.37%,+$12183.00,+36.92%,67.70%,$33000.00,$220.00,Cash,
Z12345678,Individual,AAPL,APPLE INC,64,$251.30,-$0.80,$16083.20,-$51.20,-0.32%,+$4083.20,+34.03%,24.10%,$12000.00,$187.50,Cash,
Z12345678,Individual,Pending Activity,,,,,-$120.00,,,,,,,,,
234567890,ROTH IRA,FXAIX,FIDELITY 500 INDEX FUND,120.5,$210.00,+$0.55,$25305.00,+$66.28,+0.26%,+$5305.00,+26.53%,100%,$20000.00,$165.98,Cash,
${FOOTER}`;

const CITI_CARD = `Status,Date,Description,Debit,Credit,Member Name
Cleared,12/16/2026,"TRADER JOE'S #221 SAN FRANCISCO CA",67.05,,A MEMBER
Cleared,12/15/2026,"ONLINE PAYMENT, THANK YOU",,-1250.00,A MEMBER
Cleared,12/14/2026,"BEST BUY 1129 SAN JOSE CA","1,284.99",,A MEMBER
Cleared,12/10/2026,"NETFLIX.COM LOS GATOS CA",17.99,,A MEMBER
Pending,12/18/2026,"STARBUCKS STORE 8871 SAN FRANCISCO CA",6.45,,A MEMBER
`;

const FIDELITY_VISA = `"Date","Transaction","Name","Memo","Amount"
"2026-12-16","DEBIT","DOORDASH*ORDER 4471","24692166351100106362838; 05814; ; ; ;","-48.72"
"2026-12-14","CREDIT","INTERNET PAYMENT THANK YOU","74400006348000136900008; ; ; ; ;","500.00"
"2026-12-12","DEBIT","COSTCO WHSE #0423","24431066346000611234567; 05300; ; ; ;","-212.38"
`;

const byDesc = (rows, re) => rows.find((t) => re.test(t.description));

// ----------------------------------------------------- Fidelity activity
test('Fidelity activity is named from Action, not "No Description"', () => {
  const r = parseBankExport(FIDELITY_HISTORY, { accountId: 'fid' });
  assert.equal(r.summary.format, 'fidelity');
  assert.equal(r.transactions.length, 8);
  assert.ok(!r.transactions.some((t) => /NO DESCRIPTION/i.test(t.description)));
  const coffee = byDesc(r.transactions, /STARBUCKS/);
  assert.equal(coffee.description, 'STARBUCKS STORE 8871 SAN FRANCISCO CA', 'prefix and (Cash) are stripped');
  assert.equal(coffee.amount, -6.45);
  assert.equal(coffee.category, 'Dining');
  assert.equal(byDesc(r.transactions, /PG&E/).category, 'Utilities');
  assert.equal(byDesc(r.transactions, /PAYROLL/).category, 'Income');
});

test('buying, selling and dividends are neither spending nor income', () => {
  const r = parseBankExport(FIDELITY_HISTORY, { accountId: 'fid' });
  for (const re of [/YOU BOUGHT/, /YOU SOLD/, /DIVIDEND/, /REINVESTMENT/]) {
    const t = byDesc(r.transactions, re);
    assert.equal(t.category, 'Savings', `${t.description} stays invested`);
    assert.equal(isSpend(t), false);
  }
  assert.match(r.meta.signNote, /^4 trades/);
});

test('the disclaimer footer is ignored, not reported as skipped rows', () => {
  const r = parseBankExport(FIDELITY_HISTORY, { accountId: 'fid' });
  assert.equal(r.meta.skipped, 0);
});

test('an "All accounts" download is split back into its accounts', () => {
  const r = parseBankExport(FIDELITY_ALL_ACCOUNTS, { accountId: 'fid' });
  assert.deepEqual(r.summary.accounts.map((a) => a.name).sort(), [
    'Fidelity · Cash Management (Individual) ····4321',
    'Fidelity · Individual ····5678',
    'Fidelity · ROTH IRA ····7890',
  ]);
  const groceries = byDesc(r.transactions, /WHOLE FOODS/);
  assert.equal(groceries.accountId, 'fidelity-4321', 'keyed by account number, not file name');
  assert.equal(groceries.category, 'Groceries');
  assert.equal(byDesc(r.transactions, /CONTRIBUTION/).category, 'Savings', 'a contribution is not income');
});

// ---------------------------------------------------- Fidelity positions
test('a positions file becomes holdings per account, not transactions', () => {
  const r = parseBankExport(FIDELITY_POSITIONS, { accountId: 'fid', asOf: '2026-12-01' });
  assert.equal(r.holdings, true);
  assert.equal(r.accounts.length, 2);
  const individual = r.accounts.find((a) => a.id === 'fidelity-5678');
  assert.equal(individual.type, 'investment');
  assert.equal(individual.balanceDate, '2026-12-19', 'dated by the download, not the import');
  assert.equal(individual.balance, 66566.31, 'pending activity counts toward the balance');
  assert.deepEqual(individual.holdings.map((h) => h.symbol), ['SPAXX', 'VTI', 'AAPL']);
  const vti = individual.holdings.find((h) => h.symbol === 'VTI');
  assert.deepEqual([vti.shares, vti.marketValue, vti.costBasis], [150, 45183, 33000]);
  const cash = individual.holdings.find((h) => h.symbol === 'SPAXX');
  assert.equal(cash.costBasis, null, 'cash reports no return rather than a fake one');
});

// ------------------------------------------------------------------ Citi
test('a Citi card export: payments are transfers, pending rows wait', () => {
  const r = parseCSV(CITI_CARD, { accountId: 'citi' });
  assert.equal(r.meta.pending, 1);
  assert.equal(r.transactions.length, 4);
  assert.ok(!byDesc(r.transactions, /STARBUCKS/), 'pending charge left for the next export');
  const payment = byDesc(r.transactions, /THANK YOU/);
  assert.equal(payment.amount, 1250);
  assert.equal(payment.category, 'Transfer', 'a card payoff is not income');
  const tv = byDesc(r.transactions, /BEST BUY/);
  assert.equal(tv.amount, -1284.99);
  assert.equal(tv.category, 'Shopping');
});

test('card payments in the wording other issuers use are transfers too', () => {
  for (const d of ['AUTOPAY 000000000012345RAUTOPAY AUTO-PMT', 'PAYMENT THANK YOU', 'MOBILE PAYMENT - THANK YOU', 'INTERNET PAYMENT THANK YOU']) {
    assert.equal(categorize(d, 300).category, 'Transfer', d);
  }
  assert.equal(categorize('ACH CREDIT NORTHWIND PAYROLL', 2665.4).category, 'Income', 'pay is still pay');
});

// ------------------------------------------------- Fidelity Visa (Elan)
test("Fidelity's Visa export is not mistaken for a Copilot migration", () => {
  assert.equal(parseMigration(FIDELITY_VISA, { accountId: 'visa' }), null);
  assert.equal(parseBankExport(FIDELITY_VISA, { accountId: 'visa' }), null);
  const r = parseCSV(FIDELITY_VISA, { accountId: 'visa' });
  assert.equal(byDesc(r.transactions, /DOORDASH/).amount, -48.72);
  const payment = byDesc(r.transactions, /THANK YOU/);
  assert.equal(payment.amount, 500, 'a payment is money in, not $500 of spending');
  assert.equal(payment.category, 'Transfer');
});

// ------------------------------------------------------------- end to end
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
  const res = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

test('importing a Fidelity "All accounts" file creates one account each', async () => {
  const { status, body } = await post('/api/import', { filename: 'Accounts_History.csv', content: FIDELITY_ALL_ACCOUNTS });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.added, 4);
  assert.equal(body.migration.formatName, 'Fidelity activity');
  const ids = body.dashboard.accounts.map((a) => a.id);
  for (const id of ['fidelity-5678', 'fidelity-4321', 'fidelity-7890']) assert.ok(ids.includes(id), id);
});

test('importing positions puts the holdings in Investments and Net worth, and a newer file replaces them', async () => {
  const first = await post('/api/import', { filename: 'Portfolio_Positions.csv', content: FIDELITY_POSITIONS });
  assert.equal(first.status, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.holdings.accounts.length, 2);
  assert.equal(first.body.holdings.asOf, '2026-12-19');

  const portfolio = await (await fetch(`${base}/api/portfolio`)).json();
  const symbols = JSON.stringify(portfolio);
  for (const s of ['VTI', 'AAPL', 'FXAIX']) assert.ok(symbols.includes(s), `${s} in the portfolio`);

  const roth = first.body.dashboard.accounts.find((a) => a.id === 'fidelity-7890');
  assert.equal(roth.balance, 25305);

  const newer = FIDELITY_POSITIONS.replace('$25305.00', '$26000.00');
  const second = await post('/api/import', { filename: 'Portfolio_Positions.csv', content: newer });
  assert.equal(second.body.holdings.accountsCreated, 0, 'the same accounts, refreshed');
  // The activity file imported above created these accounts; positions landed
  // on them instead of making look-alikes.
  const fidelity = second.body.dashboard.accounts.filter((a) => a.id.startsWith('fidelity-'));
  assert.deepEqual(fidelity.map((a) => a.id).sort(), ['fidelity-4321', 'fidelity-5678', 'fidelity-7890']);
  const individual = fidelity.find((a) => a.id === 'fidelity-5678');
  assert.ok(individual.count >= 1 && individual.holdings.length === 3, 'activity and holdings on one account');
  assert.equal(second.body.dashboard.accounts.find((a) => a.id === 'fidelity-7890').balance, 26000);
});

test("a single account's activity is joined to its positions by the number in Fidelity's filename", async () => {
  const history = FIDELITY_HISTORY.replace(/VTI/g, 'VXUS').replace('182.44', '91.20');
  const { status, body } = await post('/api/import', { filename: 'History_for_Account_Y55554444.csv', content: history });
  assert.equal(status, 200);
  const account = body.dashboard.accounts.find((a) => a.id === 'fidelity-4444');
  assert.ok(account, 'named for the account in the filename, not "for-account-y"');
  assert.equal(account.name, 'Fidelity ····4444');
  assert.equal(account.type, 'investment', 'a brokerage, not "Imported"');
  assert.ok(!body.dashboard.accounts.some((a) => /for-account/i.test(a.id + a.name)));
  const logged = body.dashboard.imports.find((i) => i.at === body.importId);
  assert.ok(logged, 'listed under Recent imports, so it can be undone there');
  assert.equal(logged.accountId, 'fidelity-4444');
  const missing = body.dashboard.netWorth.unknown.find((u) => u.id === 'fidelity-4444');
  assert.equal(missing.fromPositions, true, 'its Positions download is named as the way to fill it in');
  assert.ok(body.dashboard.netWorth.uncountedAssets.includes('Fidelity ····4444'), 'and the headline says it is left out');

  const positions = `Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Today's Gain/Loss Dollar,Today's Gain/Loss Percent,Total Gain/Loss Dollar,Total Gain/Loss Percent,Percent Of Account,Cost Basis Total,Average Cost Basis,Type
Y55554444,Brokerage,VXUS,VANGUARD TOTAL INTL STOCK ETF,40,$66.10,+$0.10,$2644.00,+$4.00,+0.15%,+$244.00,+10.17%,100%,$2400.00,$60.00,Cash,
${FOOTER}`;
  const after = await post('/api/import', { filename: 'Portfolio_Positions_Dec-19-2026.csv', content: positions });
  assert.equal(after.body.holdings.accountsCreated, 0, 'the positions land on the account the activity made');
  const joined = after.body.dashboard.accounts.find((a) => a.id === 'fidelity-4444');
  assert.equal(joined.balance, 2644);
  assert.ok(joined.count >= 1, 'with its activity');
  assert.ok(!after.body.dashboard.netWorth.unknown.some((u) => u.id === 'fidelity-4444'), 'and nothing is left out of net worth');
  assert.ok(!after.body.dashboard.netWorth.uncountedAssets.includes('Fidelity ····4444'));
});

test('with only Fidelity in: a Roth is an investment, cash asks nothing', async () => {
  const { buildNetWorth } = await import('../server/analysis/networth.js');
  const { buildPortfolio, holdingName } = await import('../server/analysis/portfolio.js');
  const { accounts } = parseBankExport(FIDELITY_POSITIONS, { accountId: 'fid', asOf: '2026-12-20' });
  const nw = buildNetWorth(accounts, [], '2026-12-20');
  assert.deepEqual(nw.groups.map((g) => g.group), ['Investments'], 'a Roth IRA was under "Other"');

  const p = buildPortfolio(accounts, [], '2026-12-20');
  const cash = p.holdings.find((h) => h.symbol === 'SPAXX');
  assert.equal(cash.name, 'Cash');
  assert.equal(cash.cash, true, 'so it is not asked what was paid for it');
  assert.equal(p.valueWithoutCostBasis, 0, 'nor counted as a cost that is missing');
  assert.equal(p.holdings.find((h) => h.symbol === 'VTI').name, 'Vanguard Total Stock Market ETF');
  assert.equal(holdingName({ symbol: 'X', description: 'Vanguard S&P 500 ETF' }), 'Vanguard S&P 500 ETF', 'already readable: left alone');
  assert.equal(holdingName({ symbol: 'X' }), 'X');
});

test('one card number is one account, whatever else the file is called', async () => {
  const { sameNumber } = await import('../server/ingest/which.js');
  const citi = { institution: 'Citi', accountType: 'credit' };
  const accounts = [{ id: 'a', name: 'My Citi', originalName: 'Citi Card ··4821 old', type: 'credit' }, { id: 'b', name: 'Citi Double Cash ··2026', type: 'credit' }, { id: 'c', name: 'Chase ··4821', type: 'checking' }];
  assert.equal(sameNumber('Citi Card ··4821 new', citi, accounts)?.id, 'a', 'renamed, and still found');
  assert.equal(sameNumber('Citi Custom Cash ··2026', citi, accounts), null, 'a year is not a card number');
  assert.equal(sameNumber('Citi Card ··9999', citi, accounts), null);

  const file = (...rows) => `Status,Date,Description,Debit,Credit,Member Name\n${rows.map(([d, what, amt]) => `Cleared,${d},"${what}",${amt},,A MEMBER`).join('\n')}\n`;
  const first = await post('/api/import', { filename: 'Citi 7391 old.csv', content: file(['10/02/2026', 'SAMENUM ONE', 11], ['10/09/2026', 'SAMENUM TWO', 12]) });
  const next = await post('/api/import', { filename: 'Citi 7391 new.csv', content: file(['10/09/2026', 'SAMENUM TWO', 12], ['11/09/2026', 'SAMENUM THREE', 13]) });
  assert.equal(next.body.account.id, first.body.account.id);
  assert.equal(next.body.added, 1);
  assert.equal(next.body.duplicates, 1, 'the one in both files is not held back or counted twice');
  await post('/api/accounts/remove', { accountId: first.body.account.id });
  (await import('../server/session.js')).limiter.windows.clear(); // this file adds more than 30 in a minute
});

test('one card that became two accounts can be made one, with what you said about it, and back', async () => {
  const { store } = await import('../server/index.js');
  (await import('../server/session.js')).limiter.windows.clear();
  const row = ([d, what, amt]) => `Cleared,${d},"${what}",${amt},,A MEMBER`;
  const file = (...rows) => `Status,Date,Description,Debit,Credit,Member Name\n${rows.map(row).join('\n')}\n`;
  const imp = (filename, content, more = {}) => post('/api/import', { filename, content, ...more });
  const old = [['08/02/2026', 'JOINED ONE', 11], ['08/09/2026', 'JOINED TWO', 12]];
  const next = [['08/09/2026', 'JOINED TWO', 12], ['09/09/2026', 'JOINED THREE', 13], ['09/09/2026', 'JOINED THREE', 13]];
  const a = (await imp('Citi Joinme.csv', file(...old))).body.account.id;
  const b = (await imp('Citi Other Name.csv', file(...next), { allowDuplicates: true })).body.account.id;
  assert.notEqual(a, b);
  const rows = (id) => store.transactions.filter((t) => t.accountId === id);
  const three = rows(b).find((t) => /THREE/.test(t.description));
  assert.equal((await post('/api/transactions/meta', { id: three.id, note: 'a present' })).status, 200);
  const before = JSON.stringify({ t: store.state.transactions, a: store.state.accounts, i: store.state.imports, m: store.state.txnMeta });

  assert.equal((await post('/api/accounts/join', { accountId: b, into: 'nope' })).status, 400);
  const done = await post('/api/accounts/join', { accountId: b, into: a });
  assert.equal(done.status, 200, JSON.stringify(done.body).slice(0, 200));
  assert.deepEqual([done.body.moved, done.body.twice], [2, 1], 'the row in both is counted once, two alike on a day stay two');
  assert.equal(rows(a).length, 4);
  assert.ok(!store.state.accounts.some((x) => x.id === b));
  assert.ok(rows(a).some((t) => t.note === 'a present'), 'your note came along');

  // Either file again, under either name, adds nothing and makes no account.
  for (const [name, content] of [['Citi Joinme.csv', file(...old)], ['Citi Other Name.csv', file(...next)]]) {
    const again = await imp(name, content);
    assert.deepEqual([again.body.account.id, again.body.added], [a, 0], name);
  }

  assert.equal((await post('/api/undo', { token: done.body.undo })).status, 200);
  const was = JSON.parse(before);
  assert.deepEqual(rows(b).map((t) => t.id).sort(), was.t.filter((t) => t.accountId === b).map((t) => t.id).sort());
  assert.equal(rows(a).length, 2);
  assert.deepEqual(store.state.txnMeta, was.m);
  assert.deepEqual(store.state.accounts, was.a);
  for (const accountId of [a, b]) await post('/api/accounts/remove', { accountId });
  (await import('../server/session.js')).limiter.windows.clear();
});

test('only accounts that could be one are offered', async () => {
  const { couldJoin, joinable } = await import('../server/analysis/join.js');
  const accounts = [
    { id: 'a', name: 'Citi Card ··4821 old', type: 'credit' }, { id: 'b', name: 'Citi Card ··4821 new', type: 'credit' },
    { id: 'chk', name: 'Chase ··4821', type: 'checking' }, { id: 'sync', name: 'Citi Card', type: 'credit' },
    { id: 'fidelity-1234', name: 'Fidelity ····1234', type: 'checking' }, { id: 'ira', name: 'IRA', type: 'retirement', holdings: [{}] },
  ];
  const rows = [{ accountId: 'sync', source: 'simplefin' }];
  const offered = (id) => couldJoin(accounts, rows, id).map((x) => x.id);
  assert.deepEqual(offered('a'), ['b', 'sync'], 'a card with a card; into a connected one is fine');
  assert.deepEqual(offered('sync'), [], 'the next sync would make it again');
  assert.deepEqual(offered('fidelity-1234'), []);
  assert.deepEqual(offered('chk'), ['fidelity-1234']);
  assert.equal(joinable(accounts, rows, { id: 'b' }).sameAs, 'a', 'the same number says so');
  assert.equal(joinable(accounts, rows, { id: 'chk' }).sameAs, undefined, 'another bank with those digits');
});

test('money sent to Fidelity is saved once, not again when it buys a fund', async () => {
  const { buildCashFlow } = await import('../server/analysis/insights.js');
  const fromBank = { id: 'b', accountId: 'chk', date: '2026-11-18', description: 'FIDELITY INVESTMENTS MONEYLINE', amount: -500, ...categorize('FIDELITY INVESTMENTS MONEYLINE', -500) };
  const [buy] = parseBankExport(FIDELITY_HISTORY, { accountId: 'fid' }).transactions.filter((t) => /YOU BOUGHT/.test(t.description));
  assert.equal(buy.trade, true);
  assert.equal(buy.category, 'Savings');
  const cf = buildCashFlow([fromBank, { ...buy, date: '2026-11-20' }], 2, '2026-12-01');
  const nov = cf.series.find((m) => m.month === '2026-11');
  assert.equal(nov.saved, 500);
  assert.equal(cf.totals.saved, 500, 'the report says how much of what was kept went on to be invested');
});

// ------------------------------------------------------------------ Chase
// Chase checking: Details (DEBIT/CREDIT) sits two columns before Description,
// a trailing comma on every row, newest first, a running balance.
const CHASE_CHECKING = `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,12/18/2026,STARBUCKS STORE 05544 SAN MATEO CA,-8.30,DEBIT_CARD,5200.00,,
CREDIT,12/15/2026,NORTHWIND INC PAYROLL PPD ID: 9876,3150.00,ACH_CREDIT,5208.30,,
DEBIT,12/03/2026,ZELLE PAYMENT TO OAKWOOD MGMT JPM99,-1950.00,QUICKPAY_DEBIT,2058.30,,
DEBIT,11/21/2026,PLANET FITNESS CLUB FEES,-24.99,ACH_DEBIT,4008.30,,
`;

test('a Chase checking export reads its Description, not its Details column', () => {
  const r = parseCSV(CHASE_CHECKING, { accountId: 'chase' });
  assert.equal(r.meta.mapped.description, 'Description', 'Details holds DEBIT or CREDIT');
  assert.equal(r.transactions.length, 4);
  const coffee = byDesc(r.transactions, /STARBUCKS/);
  assert.equal(coffee.category, 'Dining');
  assert.equal(coffee.merchant, 'STARBUCKS STORE');
  assert.equal(byDesc(r.transactions, /ZELLE/).category, 'Housing', 'rent paid by Zelle to a property manager');
  assert.deepEqual(r.meta.balance, { amount: 5200, asOf: '2026-12-18' }, 'the newest row holds the balance');
  assert.equal(r.meta.accountType, 'checking');
});

test('a running balance is read from the newest row whichever way the file is sorted', () => {
  const [head, ...rows] = CHASE_CHECKING.trim().split('\n');
  const r = parseCSV([head, ...rows.reverse()].join('\n'), { accountId: 'chase' });
  assert.deepEqual(r.meta.balance, { amount: 5200, asOf: '2026-12-18' });
});

test("an account is named for the account, not the download's date", async () => {
  const { accountNameFromFile } = await import('../server/ingest/csv.js');
  assert.equal(accountNameFromFile('Chase1234_Activity_20261219.CSV'), 'Chase ··1234');
  assert.equal(accountNameFromFile('transactions_2026-11-01_to_2026-12-01.csv'), 'Imported', 'the export\'s own word is not a name');
  assert.equal(accountNameFromFile('Checking (1).csv'), 'Checking');
  assert.equal(accountNameFromFile('20261219.csv'), 'Imported');

  // This month's and next month's exports land on one account, with its balance.
  const dec = await post('/api/import', { filename: 'Chase1234_Activity_20261219.CSV', content: CHASE_CHECKING });
  assert.equal(dec.body.ok, true);
  const jan = CHASE_CHECKING.replace('DEBIT,12/18/2026,STARBUCKS', 'DEBIT,01/05/2027,TRADER JOE S #552 SAN MATEO CA,-64.10,DEBIT_CARD,5135.90,,\nDEBIT,12/18/2026,STARBUCKS');
  const next = await post('/api/import', { filename: 'Chase1234_Activity_20270119.CSV', content: jan });
  assert.equal(next.body.added, 1, 'only the new row');
  const chase = next.body.dashboard.accounts.filter((a) => a.name.startsWith('Chase'));
  assert.equal(chase.length, 1, 'one account, not one per download');
  assert.equal(chase[0].type, 'checking');
  assert.equal(chase[0].balance, 5135.9);
  assert.equal(chase[0].balanceDate, '2027-01-05');

  // An older statement imported afterwards does not wind the balance back.
  const old = await post('/api/import', { filename: 'Chase1234_Activity_20261101.CSV', content: 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,10/30/2026,SHELL OIL 574122,-40.00,DEBIT_CARD,3990.00,,\n' });
  assert.equal(old.body.dashboard.accounts.find((a) => a.name.startsWith('Chase')).balance, 5135.9);
});

// --------------------------------------------- the other big US exports
// Layouts as these banks are widely reported to export them; none publishes
// a specification. Each case is the thing that went wrong before.
const amounts = (r) => Object.fromEntries(r.transactions.map((t) => [t.merchant, [t.amount, t.category]]));

test('an Amex month with a payment and a refund is still read as a card: charges are spending', () => {
  const r = parseCSV(`Date,Description,Amount
12/17/2026,STARBUCKS STORE 05544 SAN MATEO CA,6.10
12/12/2026,AUTOPAY PAYMENT - THANK YOU,-800.00
12/05/2026,UNITED AIRLINES HOUSTON TX,412.30
12/02/2026,DELTA AIR LINES REFUND,-120.00
`, { accountId: 'amex' });
  // Half the rows are positive, which the old 70% rule read as a bank
  // account: $418 of purchases as income and the payment as spending.
  assert.equal(r.meta.signMode, 'spend_positive');
  const a = amounts(r);
  assert.deepEqual(a['STARBUCKS STORE'], [-6.1, 'Dining']);
  assert.deepEqual(a['UNITED AIRLINES'], [-412.3, 'Travel']);
  assert.deepEqual(a['AUTOPAY THANK YOU'], [800, 'Transfer']);
  assert.deepEqual(a['DELTA AIR LINES'], [120, 'Travel'], 'a refund nets against Travel');
});

test("a checking account's own payment to its card does not flip the file", () => {
  const r = parseCSV(`Date,Description,Amount
12/15/2026,ACH CREDIT NORTHWIND PAYROLL,3150.00
12/12/2026,CHASE CREDIT CRD AUTOPAY PPD ID: 4760039224,-800.00
12/10/2026,PAYMENT TO CHASE CARD ENDING IN 1234,-200.00
12/05/2026,SAFEWAY STORE 1234,-60.00
`, { accountId: 'chk' });
  assert.equal(r.meta.signMode, 'spend_negative');
  assert.equal(byDesc(r.transactions, /SAFEWAY/).amount, -60);
  assert.equal(byDesc(r.transactions, /PAYROLL/).amount, 3150);
});

test('Discover: "Trans. Date" is the purchase date, and the payment is not an internet bill', () => {
  const r = parseCSV(`Trans. Date,Post Date,Description,Amount,Category
12/17/2026,12/18/2026,STARBUCKS STORE 05544 SAN MATEO CA,6.10,Restaurants
12/12/2026,12/12/2026,INTERNET PAYMENT - THANK YOU,-800.00,Payments and Credits
12/05/2026,12/06/2026,SHELL OIL 574122 SAN MATEO CA,48.20,Gasoline
`, { accountId: 'discover' });
  assert.equal(r.meta.mapped.date, 'Trans. Date');
  assert.equal(byDesc(r.transactions, /STARBUCKS/).date, '2026-12-17');
  const pay = byDesc(r.transactions, /THANK YOU/);
  assert.deepEqual([pay.amount, pay.category], [800, 'Transfer']);
});

test("Capital One's own payment line is a transfer, not $500 of pay", () => {
  const r = parseCSV(`Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit
2026-12-17,2026-12-18,1234,STARBUCKS STORE 05544,Dining,6.10,
2026-12-10,2026-12-11,1234,CAPITAL ONE MOBILE PYMT,Payment/Credit,,500.00
2026-12-02,2026-12-03,1234,AMAZON.COM REFUND,Merchandise,,15.00
`, { accountId: 'capone' });
  assert.deepEqual([byDesc(r.transactions, /PYMT/).amount, byDesc(r.transactions, /PYMT/).category], [500, 'Transfer']);
  assert.equal(byDesc(r.transactions, /REFUND/).category, 'Shopping', 'a refund is still a refund');
});

test('Apple Card: the Type column gives the sign, and its "Other" is not an answer', () => {
  const r = parseCSV(`Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By
12/17/2026,12/18/2026,"STARBUCKS STORE 05544 SAN MATEO CA 94401 USA",Starbucks,Restaurants,Purchase,6.10,Jane Doe
12/12/2026,12/12/2026,"ACH DEPOSIT INTERNET TRANSFER FROM ACCOUNT ENDING IN 1234",Jane Doe,Payment,Payment,-800.00,Jane Doe
12/05/2026,12/06/2026,"AMAZON MKTPL AMZN.COM/BILL WA",Amazon,Other,Purchase,42.99,Jane Doe
12/04/2026,12/05/2026,"DAILY CASH ADJUSTMENT",Apple,Other,Credit,-1.29,Jane Doe
`, { accountId: 'apple' });
  assert.equal(r.meta.signMode, 'type_column');
  const coffee = byDesc(r.transactions, /STARBUCKS/);
  assert.deepEqual([coffee.amount, coffee.merchant], [-6.1, 'STARBUCKS STORE'], 'no town, ZIP or country in the name');
  assert.deepEqual([byDesc(r.transactions, /INTERNET TRANSFER/).amount, byDesc(r.transactions, /INTERNET TRANSFER/).category], [800, 'Transfer']);
  assert.equal(byDesc(r.transactions, /AMAZON/).category, 'Shopping');
  assert.equal(byDesc(r.transactions, /DAILY CASH/).category, 'Income');
});

test('Bank of America: the summary block is skipped, the running balance read, DES: codes dropped', () => {
  const r = parseCSV(`Description,,Summary Amt.
Beginning balance as of 11/20/2026,,"4,120.55"
Ending balance as of 12/18/2026,,"5,230.33"

Date,Description,Amount,Running Bal.
11/20/2026,Beginning balance as of 11/20/2026,,"4,120.55"
11/21/2026,"TRADER JOE'S #552 SAN MATEO CA","-84.12","4,036.43"
12/01/2026,"NORTHWIND INC DES:PAYROLL ID:XXXXX12 INDN:DOE,JANE CO ID:XXXXX PPD","3,150.00","7,186.43"
12/03/2026,"OAKWOOD PROPERTY MGMT DES:WEB PMTS ID:XXXXX","-1,950.00","5,236.43"
12/18/2026,"STARBUCKS STORE 05544 SAN MATEO CA","-6.10","5,230.33"
`, { accountId: 'bofa' });
  assert.equal(r.transactions.length, 4, 'the beginning-balance line is not a transaction');
  assert.deepEqual(r.meta.balance, { amount: 5230.33, asOf: '2026-12-18' });
  const pay = byDesc(r.transactions, /NORTHWIND/);
  assert.deepEqual([pay.merchant, pay.category], ['NORTHWIND INC', 'Income']);
  assert.equal(byDesc(r.transactions, /OAKWOOD/).merchant, 'OAKWOOD PROPERTY MGMT');
});

test('Wells Fargo: a file with no header row is read by what its columns hold', () => {
  const r = parseCSV(`"12/18/2026","-6.10","*","","PURCHASE AUTHORIZED ON 12/17 STARBUCKS STORE 05544 SAN MATEO CA S586351234 CARD 1234"
"12/15/2026","3150.00","*","","NORTHWIND INC PAYROLL 261215 XXXXX1234 DOE JANE"
"12/03/2026","-1950.00","*","","ONLINE TRANSFER REF #IB0ABC TO OAKWOOD MGMT ON 12/03/26"
"11/21/2026","-84.12","*","","PURCHASE AUTHORIZED ON 11/20 TRADER JOE S #552 SAN MATEO CA S386351234 CARD 1234"
`, { accountId: 'wf' });
  assert.deepEqual(r.errors, []);
  assert.equal(r.meta.headerless, true);
  assert.equal(r.transactions.length, 4, 'the first row is data, not a header');
  const coffee = byDesc(r.transactions, /STARBUCKS/);
  assert.deepEqual([coffee.amount, coffee.merchant, coffee.category], [-6.1, 'STARBUCKS STORE', 'Dining']);
  const rent = byDesc(r.transactions, /OAKWOOD/);
  assert.deepEqual([rent.merchant, rent.category], ['OAKWOOD MGMT', 'Housing']);
});

test('US Bank: the bank\'s own wording is not part of the merchant', () => {
  const r = parseCSV(`"Date","Transaction","Name","Memo","Amount"
"2026-12-18","DEBIT","STARBUCKS STORE 05544 SAN MATEO CA","Download from usbank.com. STARBUCKS","-6.1000"
"2026-12-15","CREDIT","ELECTRONIC DEPOSIT NORTHWIND PAYROLL","Download from usbank.com. NORTHWIND","3150.0000"
"2026-12-03","DEBIT","WEB AUTHORIZED PMT OAKWOOD MGMT","Download from usbank.com. OAKWOOD","-1950.0000"
`, { accountId: 'usb' });
  assert.equal(byDesc(r.transactions, /OAKWOOD/).merchant, 'OAKWOOD MGMT');
  assert.equal(byDesc(r.transactions, /NORTHWIND/).merchant, 'NORTHWIND PAYROLL');
});

test('a card bill paid from the bank is a transfer, whoever issued the card; a mortgage is not', () => {
  const sent = [
    'CHASE CREDIT CRD AUTOPAY PPD ID: 4760039224', 'PAYMENT TO CHASE CARD ENDING IN 1234',
    'CAPITAL ONE DES:CRCARDPMT ID:XXXX', 'AMEX EPAYMENT DES:ACH PMT', 'DISCOVER E-PAYMENT 1234',
    'CITI AUTOPAY PAYMENT', 'APPLECARD GSBANK PAYMENT', 'WF CREDIT CARD AUTO PAY',
    'FIDELITY VISA PAYMENT', 'PAYMENT TO FIDELITY REWARDS VISA', 'ELAN FINANCIAL SVC PAYMENT',
    'TARGET CARD SRVC PAYMENT', 'CHASE EPAY',
  ];
  for (const d of sent) assert.equal(categorize(d, -800).category, 'Transfer', d);
  assert.equal(categorize('WELLS FARGO HOME MTG PMT', -1950).category, 'Housing');
  assert.equal(categorize('DISCOVER STUDENT LOAN PMT', -300).category, 'Debt');
  assert.equal(categorize('AMEX TRAVEL NEW YORK', -300).category, 'Other', 'buying from an issuer is not paying it');
  assert.equal(categorize('TARGET 00021384', -40).category, 'Shopping', 'shopping at Target is not paying its card');
});

test('FIDELITY is not a deli: money moved to Fidelity is saved, and DELI or THAI only count as words', () => {
  assert.equal(categorize('FIDELITY INVESTMENTS MONEYLINE', -1000).category, 'Savings');
  assert.equal(categorize('FIDELITY BROKERAGE TRANSFER', -500).category, 'Savings');
  assert.equal(categorize('KATZ DELI NYC', -24).category, 'Dining');
  assert.equal(categorize('THAI BASIL', -30).category, 'Dining');
  assert.equal(categorize('MANDELIS HARDWARE', -30).category, 'Other', 'DELI inside a name');
});

test('a file named only for the export takes the bank from its layout', async () => {
  const { accountNameFromFile, sniffInstitution } = await import('../server/ingest/csv.js');
  const wf = sniffInstitution('"12/18/2026","-6.10","*","","STARBUCKS"\n');
  assert.equal(wf.institution, 'Wells Fargo');
  assert.equal(accountNameFromFile('Checking1.csv', wf), 'Wells Fargo checking 1');
  assert.equal(accountNameFromFile('Checking2.csv', wf), 'Wells Fargo checking 2', "Wells Fargo's numbering keeps two accounts apart");
  assert.equal(accountNameFromFile('CreditCard1.csv', wf), 'Wells Fargo card 1');
  assert.equal(accountNameFromFile('stmt.csv', sniffInstitution('Description,,Summary Amt.\n')), 'Bank of America');
  const discover = sniffInstitution('Trans. Date,Post Date,Description,Amount,Category\n');
  assert.deepEqual(discover, { institution: 'Discover', accountType: 'credit' });
  assert.equal(accountNameFromFile('Discover-Statement-20261218.csv', discover), 'Discover');
  assert.equal(accountNameFromFile('Apple Card Transactions - December 2026.csv',
    sniffInstitution('Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By\n')), 'Apple Card');
  assert.equal(accountNameFromFile('2026-12-18_transaction_download.csv',
    sniffInstitution('Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n')), 'Capital One card');
  assert.equal(accountNameFromFile('currentTransaction_1234.csv'), 'Account ··1234');
  assert.equal(accountNameFromFile('Citi Double Cash.csv', sniffInstitution('Status,Date,Description,Debit,Credit\n')), 'Citi Double Cash',
    'a name you gave the file is kept');
  assert.equal(accountNameFromFile('My Savings.csv'), 'My Savings');
});

test('the period in a file name is not part of the account', async () => {
  const { accountNameFromFile, sniffInstitution } = await import('../server/ingest/csv.js');
  const citi = sniffInstitution('Status,Date,Description,Debit,Credit,Member Name\n');
  for (const f of ['Since Dec 1, 2026.CSV', 'Statement closed Nov 28, 2026.CSV', 'Year to date.CSV', 'From 1_1_2026 To 12_31_2026.CSV', 'September 3 2026.csv']) {
    assert.equal(accountNameFromFile(f, citi), 'Citi card', f);
  }
  // A name you gave the file keeps its words.
  assert.equal(accountNameFromFile('Citi Paid From Test.csv', citi), 'Citi Paid From Test');
  assert.equal(accountNameFromFile('Marcus 10.csv'), 'Marcus 10', 'not a day in March');

  const H = 'Status,Date,Description,Debit,Credit,Member Name\n';
  const nov = await post('/api/import', { filename: 'Statement closed Nov 28, 2026.CSV', content: `${H}Cleared,11/03/2026,"PERIOD SHOP ONE",40.10,,A MEMBER\n` });
  const dec = await post('/api/import', { filename: 'Since Nov 29, 2026.CSV', content: `${H}Cleared,12/03/2026,"PERIOD SHOP TWO",12.30,,A MEMBER\n` });
  assert.equal(dec.body.account.id, nov.body.account.id, 'the second month joins the same card');
  for (const r of [dec, nov]) await post('/api/import/undo', { importId: r.body.importId });
});

test('a second card whose file does not say so is asked about, not mixed into the first', async () => {
  const H = 'Status,Date,Description,Debit,Credit,Member Name\n';
  const row = (d, what, amt) => `Cleared,${d},"${what}",${amt},,A MEMBER`;
  const file = (...rows) => `${H}${rows.join('\n')}\n`;
  const first = file(row('03/02/2026', 'WHICH GROCER', '41.20'), row('03/06/2026', 'WHICH TRANSIT', '2.90'), row('03/11/2026', 'WHICH CAFE', '6.10'), row('03/19/2026', 'WHICH GAS', '38.00'));
  const second = file(row('03/01/2026', 'WHICH SHOES', '88.00'), row('03/06/2026', 'WHICH TRANSIT', '2.90'), row('03/14/2026', 'WHICH BOOKS', '19.99'), row('03/24/2026', 'WHICH LUNCH', '15.40'));
  const add = (filename, content, more = {}) => post('/api/import', { filename, content, ...more }).then((r) => r.body);
  const done = [];
  const keep = (r) => { assert.equal(r.ok, true, JSON.stringify(r.errors)); done.push(r.importId); return r; };

  const a = keep(await add('Since Mar 1, 2026.CSV', first));
  assert.equal(a.account.name, 'Citi card');
  assert.equal(a.elsewhere, null, 'the first from this bank');

  const asked = await add('Since Mar 1, 2026 (1).CSV', second);
  assert.equal(asked.ok, false);
  assert.equal(asked.which.other, true, 'Citi card has purchases on those days that this file lacks');
  assert.deepEqual(asked.which.accounts.map((x) => x.name), ['Citi card']);
  assert.equal(asked.which.suggested, 'Citi card 2');
  assert.equal(asked.which.shops.length, 3, 'with what is in it, since the file name says nothing');

  const taken = await post('/api/import', { filename: 'x.CSV', content: second, newAccount: 'citi CARD' });
  assert.equal(taken.status, 400);
  const b = keep(await add('Since Mar 1, 2026 (1).CSV', second, { newAccount: 'Everyday' }));
  assert.equal(b.account.name, 'Everyday');
  assert.equal(b.added, 4, 'the same fare on both cards is two fares');

  // Later downloads find their own card by the rows they repeat.
  const more = (f, ...rows) => f.trimEnd() + '\n' + rows.join('\n') + '\n';
  const a2 = keep(await add('Since Mar 2, 2026.CSV', more(first, row('03/28/2026', 'WHICH GROCER', '52.00'))));
  assert.deepEqual([a2.account.name, a2.added], ['Citi card', 1]);
  const b2 = keep(await add('Year to date.CSV', more(second, row('03/29/2026', 'WHICH SHOES', '12.00'))));
  assert.deepEqual([b2.account.name, b2.added], ['Everyday', 1], 'whatever it was named');

  // With nothing repeated, two cards can't be told apart: which one is it?
  const april = file(row('04/08/2026', 'WHICH APRIL', '10.00'));
  const which = await add('Statement closed Apr 28, 2026.CSV', april);
  assert.equal(which.which.other, false);
  assert.deepEqual(which.which.accounts.map((x) => x.name).sort(), ['Citi card', 'Everyday']);
  const c = keep(await add('Statement closed Apr 28, 2026.CSV', april, { into: b.account.id }));
  assert.equal(c.account.name, 'Everyday');
  for (const id of done.reverse()) await post('/api/import/undo', { importId: id });
});

test('one card, two months apart, is still one card, with a way to say otherwise', async () => {
  const { fits, whichAccount } = await import('../server/ingest/which.js');
  const t = (date, amount) => ({ date, amount, source: 'csv', accountId: 'citi-card' });
  const nov = [t('2026-11-03', -10), t('2026-11-12', -20), t('2026-11-28', -30)];
  const dec = [t('2026-11-28', -5), t('2026-12-04', -11), t('2026-12-20', -12)];
  assert.equal(fits(nov, dec), 'unknown', 'a day shared at the edge proves nothing');
  assert.equal(fits([...nov, ...dec], [...dec, t('2026-12-24', -9)]), 'same');
  assert.equal(fits([...nov, t('2027-01-05', -8)], dec), 'unknown', 'a month never added is a hole, not another card');
  const sniffed = { institution: 'Citi', accountType: 'credit' };
  const o = { label: 'Citi card', sniffed, transactions: nov, incoming: dec };
  const mine = { id: 'citi-card', name: 'Blue', originalName: 'Citi card', type: 'credit' };
  assert.deepEqual(whichAccount({ ...o, accounts: [mine] }), { account: mine, unsure: true });
  // One you named "Citi Double Cash" might be this card: that is asked, not assumed.
  assert.deepEqual(whichAccount({ ...o, accounts: [{ id: 'citi-card', name: 'Citi Double Cash', type: 'credit' }] }).ask.accounts, [{ id: 'citi-card', name: 'Citi Double Cash' }]);
  assert.deepEqual(whichAccount({ ...o, accounts: [{ id: 'x', name: 'Chase ··1234', type: 'credit' }] }), {});
});

test('a headerless Wells Fargo file imports end to end as a named account', async () => {
  const res = await post('/api/import', { filename: 'Checking1.csv', content: `"11/28/2026","-17.42","*","","PURCHASE AUTHORIZED ON 11/27 BLUE BOTTLE COFFEE OAKLAND CA S586351299 CARD 1234"
"11/27/2026","2875.00","*","","ACME CORP PAYROLL 261127 XXXXX1234 DOE JANE"
` });
  assert.equal(res.body.ok, true, JSON.stringify(res.body.errors));
  assert.equal(res.body.added, 2);
  assert.equal(res.body.account.name, 'Wells Fargo checking 1');
  assert.equal(res.body.meta.headerless, true);
});

test('everyday Chase checking rows are read as what they are', async () => {
  const { categorize, readableName } = await import('../server/analysis/categorize.js');
  const cases = [
    ['FID BKG SVC LLC MONEYLINE PPD ID: 1035141383', -500, 'Savings'],
    ['CVS/PHARMACY #09876 SAN MATEO CA', -14, 'Health'],
    ['TMOBILE*AUTO PAY 800-937-8997 WA', -85, 'Utilities'],
    ['WHOLEFDS SMT 10234', -82, 'Groceries'],
    ['APPLE.COM/BILL 866-712-7753 CA', -2.99, 'Subscriptions'],
    ['GOOGLE *YouTubePremium g.co/helppay#', -13.99, 'Subscriptions'],
    ['ARCO #42117 SAN MATEO CA', -40, 'Fuel'],
    ['76 - SAN MATEO 0042', -51, 'Fuel'],
    ['TOYOTA MOTOR CREDIT PPD ID: 9999', -412, 'Debt'],
    ['Zelle Payment To Jordan 21345678901', -120, 'Transfer'],
    ['ATM WITHDRAWAL 001234 12/0312 EL CAMINO REAL', -100, 'Cash'],
  ];
  for (const [d, amt, want] of cases) assert.equal(categorize(d, amt).category, want, d);
  assert.equal(readableName('TMOBILE*AUTO PAY 800-937-8997 WA'), 'Tmobile Auto Pay', 'no support line in the name');
  assert.equal(readableName('Online Transfer to SAV ...5678 transaction#: 12345678901'), 'Transfer to savings ··5678');
  assert.equal(readableName('Online Transfer to SAV ...9876 transaction#: 20881 12/08'), 'Transfer to savings ··9876');
  assert.equal(readableName('Online Transfer from CHK ...1234 transaction#: 208'), 'Transfer from checking ··1234');
  assert.equal(readableName('FID BKG SVC LLC MONEYLINE PPD ID: 1035141383'), 'Fidelity');
  assert.equal(readableName('Zelle payment to Golden Gate Properties JPM99b123456'), 'Zelle to Golden Gate Properties');
  assert.equal(readableName('PGANDE           WEB ONLINE 2912345678 WEB ID: 9421112014'), 'PG&E');
  assert.deepEqual([readableName('ATT*BILL PAYMENT'), categorize('ATT*BILL PAYMENT', -84).category, categorize('HYATT*GRAND', -84).category === 'Utilities'], ['AT&T', 'Utilities', false]);
});

test('everyday Citi card rows are read as what they are', async () => {
  const { categorize, readableName } = await import('../server/analysis/categorize.js');
  const cases = [
    ['AMZN Mktp US*2K4XY7AB3 Amzn.com/bill WA', -34.99, 'Shopping'],
    ['TST* BURMA SUPERSTAR SAN FRANCISCO CA', -64.2, 'Dining'],
    ['UBER   *EATS PENDING', -32, 'Dining'],
    ['UBER *TRIP', -14.5, 'Transport'],
    ['COSTCO GAS #0123 FOSTER CITY CA', -61, 'Fuel'],
    ['COSTCO WHSE #0123 FOSTER CITY CA', -210, 'Groceries'],
    ['APPLE.COM/US 800-676-2775 CA', -1299, 'Shopping'],
    ['APL*ITUNES.COM/BILL 866-712-7753 CA', -9.99, 'Subscriptions'],
    ['UNITED 0162345678901', -412, 'Travel'],
    ['SOUTHWES 5262345678901', -199, 'Travel'],
    ['KAISER PERMANENTE', -30, 'Health'],
    ['FASTRAK CSC 877-229-8655 CA', -25, 'Transport'],
    ['EVENTBRITE/SOME EVENT', -45, 'Entertainment'],
    ['ROVER.COM', -55, 'Pets'],
    ['ONLINE PAYMENT, THANK YOU', 600, 'Transfer'],
    ['ANNUAL FEE', -95, 'Fees'],
  ];
  for (const [d, amt, want] of cases) assert.equal(categorize(d, amt).category, want, d);
  assert.equal(readableName('NYTimes*NYTimes 800-698-4637 NY'), 'NYTimes', 'a name said twice is said once');
  assert.equal(readableName('HULU 877-8244858 CA'), 'Hulu');
});

test('Fidelity: retirement contributions are not pay, in the newer column layout too', () => {
  const H = 'Run Date,Account,Account Number,Action,Symbol,Description,Type,Exchange Quantity,Exchange Currency,Currency,Price,Quantity,Exchange Rate,Commission,Fees,Accrued Interest,Amount,Cash Balance,Settlement Date';
  const rows = [
    '12/18/2026,"ROTH IRA","234567890","Contributions (Cash)", ,"No Description",Cash,0,,USD,,0,,,,,500.00,500.00,',
    '12/18/2026,"401K","345678901","PARTIC CONTR CURRENT PARTICIPANT", ,"No Description",Cash,0,,USD,,0,,,,,250.00,750.00,',
    '12/18/2026,"Individual","Z12345678","Electronic Funds Transfer Received (Cash)", ,"No Description",Cash,0,,USD,,0,,,,,500.00,500.00,',
    '12/19/2026,"Individual","Z12345678","YOU BOUGHT FIDELITY ZERO TOTAL MARKET INDEX FUND (FZROX) (Cash)",FZROX,"FIDELITY ZERO TOTAL MARKET INDEX FUND",Cash,0,,USD,20.00,25,,,,,-500.00,0,12/20/2026',
  ];
  const r = parseBankExport(`\n\n${H}\n${rows.join('\n')}\n\n"disclaimer"\n`, { filename: 'Accounts_History.csv' });
  const by = Object.fromEntries(r.transactions.map((t) => [t.description, t]));
  assert.equal(r.transactions.length, 4);
  assert.equal(by.CONTRIBUTIONS.category, 'Savings');
  assert.equal(by.CONTRIBUTIONS.trade, true);
  assert.equal(by['PARTIC CONTR CURRENT PARTICIPANT'].category, 'Savings');
  assert.equal(by['ELECTRONIC FUNDS TRANSFER RECEIVED'].category, 'Transfer', 'the $500 from Chase arriving');
  assert.equal(by['YOU BOUGHT FIDELITY ZERO TOTAL MARKET INDEX FUND (FZROX)'].amount, -500);
  assert.deepEqual(r.summary.accounts.map((a) => a.id).sort(), ['fidelity-5678', 'fidelity-7890', 'fidelity-8901']);
});

test('an "All accounts" Fidelity file is listed under Recent imports, and stays when one of its accounts is removed', async () => {
  const { fidelityAccountType } = await import('../server/ingest/banks.js');
  assert.equal(fidelityAccountType('ROTH IRA'), 'retirement');
  assert.equal(fidelityAccountType('401K'), 'retirement');
  assert.equal(fidelityAccountType('Cash Management (Individual)'), 'checking');
  assert.equal(fidelityAccountType('Individual'), 'investment');

  const H = 'Run Date,Account,Account Number,Action,Symbol,Description,Type,Quantity,Price ($),Commission ($),Fees ($),Accrued Interest ($),Amount ($),Settlement Date';
  const csv = `\n\n${H}
11/02/2026,"ROTH IRA","266677788","CONTRIBUTION (Cash)", ,"No Description",Cash,0.000,,,,,700.00,
11/03/2026,"Individual","Z66667777","Electronic Funds Transfer Received (Cash)", ,"No Description",Cash,0.000,,,,,400.00,
\n"disclaimer"\n`;
  const imp = await post('/api/import', { filename: 'Accounts_History.csv', content: csv });
  assert.equal(imp.status, 200);
  const types = Object.fromEntries(imp.body.dashboard.accounts.filter((a) => /^fidelity-(7788|7777)$/.test(a.id)).map((a) => [a.id, a.type]));
  assert.deepEqual(types, { 'fidelity-7788': 'retirement', 'fidelity-7777': 'investment' });
  const logged = imp.body.dashboard.imports.find((i) => i.at === imp.body.importId);
  assert.deepEqual(logged.accountIds.sort(), ['fidelity-7777', 'fidelity-7788']);

  const removed = await post('/api/accounts/remove', { accountId: 'fidelity-7788' });
  assert.equal(removed.status, 200);
  const still = removed.body.dashboard.imports.find((i) => i.at === imp.body.importId);
  assert.ok(still, 'the other account still came from it');
  assert.deepEqual(still.accountIds, ['fidelity-7777']);
  const undo = await post('/api/import/undo', { importId: imp.body.importId });
  assert.equal(undo.status, 200);
  assert.ok(!undo.body.dashboard.accounts.some((a) => a.id === 'fidelity-7777' && a.count > 0));
});

test('a hole between two Fidelity downloads is named, and an overlapping one adds only what is new', async () => {
  const H = 'Run Date,Action,Symbol,Description,Type,Quantity,Price ($),Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date';
  const month = (m, y = 2026) => {
    const d = (day) => `${String(m).padStart(2, '0')}/${day}/${y}`;
    return [
      `${d(28)},"DIVIDEND RECEIVED FIDELITY GOVERNMENT MONEY MARKET (SPAXX) (Cash)",SPAXX,"FIDELITY GOVERNMENT MONEY MARKET",Cash,0,,,,,0.84,,`,
      `${d(20)},"YOU BOUGHT FIDELITY ZERO TOTAL MARKET INDEX FUND (FZROX) (Cash)",FZROX,"FIDELITY ZERO TOTAL MARKET INDEX FUND",Cash,25,20,,,,-500.00,,`,
      `${d(19)},"Electronic Funds Transfer Received (Cash)", ,"No Description",Cash,0,,,,,500.00,,`,
    ];
  };
  const file = (...months) => `\n\n${H}\n${months.flat().join('\n')}\n\n"disclaimer"\n`;
  const name = 'History_for_Account_X31313131.csv';
  const first = await post('/api/import', { filename: name, content: file(month(10), month(9)) });
  assert.equal(first.status, 200);
  assert.equal(first.body.gap, null, 'nothing to be a gap from yet');
  const later = await post('/api/import', { filename: name, content: file(month(1, 2027), month(12)) });
  assert.deepEqual(later.body.gap, { from: '2026-10-28', to: '2026-12-19', days: 51, account: 'Fidelity ····3131' }, 'November is missing');
  const overlap = await post('/api/import', { filename: name, content: file(month(11), month(10)) });
  assert.equal(overlap.body.added, 3, 'November only');
  assert.equal(overlap.body.duplicates, 3, 'October was already here');
  assert.equal(overlap.body.gap, null);
  for (const r of [overlap, later, first]) await post('/api/import/undo', { importId: r.body.importId });
});

test('a positions file keeps your name for the account, and an older one never replaces a newer value', async () => {
  const H = "Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Today's Gain/Loss Dollar,Today's Gain/Loss Percent,Total Gain/Loss Dollar,Total Gain/Loss Percent,Percent Of Account,Cost Basis Total,Average Cost Basis,Type";
  const file = (value, day) => `${H}
Q24242424,Individual,SPAXX**,HELD IN MONEY MARKET,,,,"$1,204.18",,,,,8%,,,Cash,
Q24242424,Individual,FZROX,FIDELITY ZERO TOTAL MARKET INDEX FUND,612.448,$22.31,+$0.12,"${value}",+$73.49,+0.54%,"+$1,413.71",+11.54%,92%,"$12,250.00",$20.00,Cash,
Q24242424,Individual,Pending Activity,,,,,-$500.00,,,,,,,,,
R13131313,ROTH IRA,FXAIX,FIDELITY 500 INDEX FUND,40.123,$210.55,-$0.40,"$8,447.90",-$16.05,-0.19%,+$847.90,+11.16%,100%,"$7,600.00",$189.42,Cash,
R13131313,ROTH IRA,CORE**,FDIC-INSURED DEPOSIT SWEEP,,,,$0.00,,,,,0%,,,Cash,

"The data and information in this spreadsheet is provided to you solely for your use and is not for distribution."

"Date downloaded ${day} 10:41 a.m ET"
`;
  const first = await post('/api/import', { filename: 'Portfolio_Positions_Dec-19-2026.csv', content: file('$13,663.71', 'Dec-19-2026') });
  assert.equal(first.status, 200);
  const acct = (res, id) => res.body.dashboard.accounts.find((a) => a.id === id);
  assert.equal(acct(first, 'fidelity-2424').balance, 14367.89, 'cash, fund and pending together');
  assert.equal(acct(first, 'fidelity-1313').type, 'retirement', 'a Roth IRA is retirement money');
  assert.deepEqual(acct(first, 'fidelity-1313').holdings.map((h) => h.symbol), ['FXAIX'], 'an empty sweep is not a holding');

  await post('/api/accounts/update', { accountId: 'fidelity-2424', name: 'Index fund' });
  const newer = await post('/api/import', { filename: 'Portfolio_Positions_Dec-20-2026.csv', content: file('$14,000.00', 'Dec-20-2026') });
  assert.equal(acct(newer, 'fidelity-2424').name, 'Index fund', 'your name stays');
  assert.equal(acct(newer, 'fidelity-2424').balance, 14704.18, 'the value moves');

  const older = await post('/api/import', { filename: 'Portfolio_Positions_Dec-01-2026.csv', content: file('$9,000.00', 'Dec-01-2026') });
  assert.equal(acct(older, 'fidelity-2424').balance, 14704.18, 'an older download is not today\'s value');
  assert.deepEqual(older.body.holdings.older, ['Index fund', 'Fidelity · ROTH IRA ····1313']);
  for (const id of ['fidelity-2424', 'fidelity-1313']) await post('/api/accounts/remove', { accountId: id });
});

test('Fidelity rows are named by what happened, not the whole action line', async () => {
  const { withName } = await import('../server/analysis/categorize.js');
  const H = 'Run Date,Action,Symbol,Description,Type,Quantity,Price ($),Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date';
  const content = `\n\n${H}
11/28/2026,"DIVIDEND RECEIVED FIDELITY GOVERNMENT MONEY MARKET (SPAXX) (Cash)",SPAXX,"FIDELITY GOVERNMENT MONEY MARKET",Cash,0,,,,,0.84,,
11/20/2026,"YOU BOUGHT FIDELITY ZERO TOTAL MARKET INDEX FUND (FZROX) (Cash)",FZROX,"FIDELITY ZERO TOTAL MARKET INDEX FUND",Cash,25,20,,,,-500.00,,
11/19/2026,"Electronic Funds Transfer Received (Cash)", ,"No Description",Cash,0,,,,,500.00,,
11/12/2026,"DEBIT CARD PURCHASE STARBUCKS 1234 SEATTLE WA (Cash)", ,"No Description",Cash,0,,,,,-6.45,,
${FOOTER}`;
  const { transactions } = parseBankExport(content, { filename: 'History_for_Account_Z55556666.csv' });
  const names = Object.fromEntries(transactions.map(withName).map((t) => [t.date, t.name]));
  assert.equal(names['2026-11-20'], 'Bought FZROX', 'was "You Bought Fidelity Zero Total Market Index Fund (FZROX)"');
  assert.equal(names['2026-11-28'], 'Dividend from SPAXX');
  assert.equal(names['2026-11-19'], 'Deposit');
  assert.equal(names['2026-11-12'], 'Starbucks', 'a card purchase from a cash account reads like any shop');
  assert.match(transactions.find((t) => t.date === '2026-11-20').description, /FIDELITY ZERO TOTAL MARKET/, 'the full line is kept');
  // The same words from a bank that isn't a brokerage are left as they are.
  assert.equal(withName({ source: 'csv', description: 'ELECTRONIC FUNDS TRANSFER RECEIVED' }).name, 'Electronic Funds Transfer Received');
});

test('a second download saved as "copy", "-2" or " 2" joins the account it copies', async () => {
  const { accountNameFromFile, sameAccountAsCopy, sniffInstitution } = await import('../server/ingest/csv.js');
  assert.equal(accountNameFromFile('Citi Custom Cash copy.csv'), 'Citi Custom Cash', 'Finder');
  assert.equal(accountNameFromFile('Citi Custom Cash copy 2.csv'), 'Citi Custom Cash');
  assert.equal(sameAccountAsCopy('Citi Custom Cash 2', ['Citi Custom Cash', 'Chase ··1234']), 'Citi Custom Cash', 'Safari -2, Finder 2');
  assert.equal(sameAccountAsCopy('Citi Custom Cash 2', ['Chase ··1234']), 'Citi Custom Cash 2', 'nothing to be a copy of');
  assert.equal(sameAccountAsCopy('Citi Custom Cash 2', ['Citi Custom Cash', 'Citi Custom Cash 2']), 'Citi Custom Cash 2', 'already its own account');
  const wf = sniffInstitution('"12/01/2026","-4.50","*","","STARBUCKS"\n');
  assert.equal(sameAccountAsCopy(accountNameFromFile('Checking2.csv', wf), ['Wells Fargo checking 1']), 'Wells Fargo checking 2', 'numbered accounts stay apart');

  const citi = (rows) => 'Status,Date,Description,Debit,Credit,Member Name\n' + rows.join('\n') + '\n';
  const imp = (filename, rows) => post('/api/import', { filename, content: citi(rows) });
  await imp('Citi Double Cash.csv', ['Cleared,12/01/2026,"SWEETGREEN",14.20,,A']);
  assert.equal((await post('/api/accounts/update', { accountId: 'citi-double-cash', name: 'My Citi' })).status, 200);
  await imp('Citi Double Cash-2.csv', ['Cleared,12/05/2026,"SHELL OIL 57444",52.00,,A']);
  await imp('Citi Double Cash copy.csv', ['Cleared,12/06/2026,"SPOTIFY USA",11.99,,A']);
  const { store } = await import('../server/index.js');
  assert.equal(store.state.accounts.find((a) => a.id === 'citi-double-cash').name, 'My Citi', 'your name kept');
  assert.deepEqual(store.state.accounts.filter((a) => /double/i.test(a.id)).map((a) => a.id), ['citi-double-cash'], 'one card, not three');
  assert.equal(store.transactions.filter((t) => t.accountId === 'citi-double-cash').length, 3);
});

// ------------------------------------------------------ changing banks
test('Citi checking is checking, though its columns are its cards\'', () => {
  const file = (rows) => 'Status,Date,Description,Debit,Credit\n' + rows.join('\n');
  assert.equal(sniffInstitution(file(['Cleared,12/02/2026,"ACH Electronic Debit PGANDE WEB ONLINE",102.00,'])).accountType, 'checking');
  assert.equal(sniffInstitution(file(['"Cleared","12/02/2026","Mobile Purchase Sign Based 12/01 08:41p #0028","9.10",""'])).accountType, 'checking');
  assert.equal(sniffInstitution(file(['Cleared,12/02/2026,"BEST BUY 1129",80.00,', 'Cleared,12/03/2026,"ONLINE PAYMENT, THANK YOU",,-80.00'])).accountType, 'credit');
});

test('a bill is the same bill at the next bank', () => {
  const same = [['PGANDE           WEB ONLINE 55218   WEB ID: 9425123402', 'ACH Electronic Debit PGANDE WEB ONLINE'], ['SAFEWAY #1540 SAN FRANCISCO CA', 'Debit PIN Purchase SAFEWAY #1540 SAN FRANCISCO CA'], ['CHIPOTLE 2281', 'Mobile Purchase Sign Based 06/06 08:41p #0028 CHIPOTLE 2281'], ['NORTHWIND LABS   PAYROLL    PPD ID: 9333333301', 'ACH Electronic Credit NORTHWIND LABS PAYROLL']];
  for (const [chase, citi] of same) {
    const [a, b] = [chase, citi].map((d) => categorize(d, /PAYROLL/.test(d) ? 2400 : -60));
    assert.deepEqual([b.merchant, b.category], [a.merchant, a.category], citi);
  }
  // Citi sometimes sends its own words alone. Then they are all there is to call it.
  assert.equal(categorize('Mobile Purchase Sign Based 06/06 08:41p #0028', -9).category, 'Other');
  assert.match(categorize('Debit PIN Purchase', -9).merchant, /PIN/);
});

test('money sent to your own account at another bank is neither spent nor earned', () => {
  assert.equal(categorize('CITIBANK NA      EXT TRNSFR PPD ID: 1005010101', -19755.46).category, 'Transfer');
  assert.equal(categorize('ACH Electronic Credit JPMORGAN CHASE EXT TRNSFR', 19755.46).category, 'Transfer');
  assert.notEqual(categorize('NEXT TRAIN DELI', -9).category, 'Transfer');
});

test('an emptied account is not chased, and does not answer for the one pay goes to', () => {
  const rows = []; for (let i = 0; i < 12; i++) rows.push({ accountId: 'old', date: `2026-10-${String(2 + i * 2).padStart(2, '0')}` });
  const old = { id: 'old', name: 'Chase', type: 'checking', balance: 0, lastSeen: '2026-10-24', lastActivity: '2026-10-24' };
  assert.deepEqual(accountsBehind([old], rows, '2026-12-01'), []);
  assert.equal(accountsBehind([{ ...old, balance: 12.4 }], rows, '2026-12-01').length, 1, 'with money in it, it is only behind');
  assert.equal(accountsBehind([{ ...old, type: 'credit' }], rows, '2026-12-01').length, 1, 'a card is often at zero');
  const pay = [{ merchant: 'NORTHWIND', typicalAmount: 2400, cadence: 'biweekly', cadenceDays: 14, nextExpected: '2026-12-04', accountId: 'new' }];
  const at = (balance) => buildRunway([old, { id: 'new', name: 'Citi', type: 'checking', balance }], { items: [] }, { baseline: { spend: 900, income: 4800 } }, pay, '2026-12-01');
  assert.deepEqual([at(null).known, at(null).needs, at(null).nextIncome], [false, 'Citi', '2026-12-04']);
  assert.deepEqual([at(3000).known, at(3000).needs, at(3000).available], [true, null, 3000]);
});
