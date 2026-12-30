// What you tell the app and what it gives back: a full backup loaded again,
// whether money sent to someone was spending, what isn't a bill, your own name
// for a shop, a statement checked, and bank files found in Downloads.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-answers-'));
const DOWNLOADS = path.join(TMP, 'Downloads');
fs.mkdirSync(DOWNLOADS);
Object.assign(process.env, { SSF_DATA_DIR: path.join(TMP, 'data'), SSF_DOWNLOADS_DIR: DOWNLOADS, SSF_MODE: 'live', SSF_NO_LISTEN: '1', SSF_QUIET: '1' });

const { server, store } = await import('../server/index.js');
const { applyPeople, paidBack, partyOf, peopleToAsk, personOf, unsaid } = await import('../server/analysis/people.js');
const { whatYouSaid } = await import('../server/analysis/told.js');
const { checkStatement } = await import('../server/analysis/statement-check.js');
const { findDownloads } = await import('../server/ingest/downloads.js');
const { addDays, today } = await import('../server/util.js');
const { parseCSV } = await import('../server/ingest/csv.js');

let base;
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(TMP, { recursive: true, force: true });
});

const read = async (res) => ({ status: res.status, body: await res.json() });
const get = async (p) => read(await fetch(base + p));
const post = async (p, body = {}) => read(await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const undo = (token) => post('/api/undo', { token });
const rows = async (q) => (await get(`/api/transactions?q=${encodeURIComponent(q)}`)).body.transactions;
const ago = (n) => addDays(today(), -n);

/** Start the shared store again with these rows, each [days ago, description, amount]. */
async function start(list, accountName = 'Checking') {
  await post('/api/reset', {});
  const res = await post('/api/import', { filename: 'bank.csv', accountName, content: ['Date,Description,Amount', ...list.map(([d, s, a]) => `${ago(d)},${s},${a}`)].join('\n') });
  assert.equal(res.body.ok, true, JSON.stringify(res.body.errors));
  return res.body;
}
const spentOn = (d, category) => d.report.monthly.reduce((n, m) => n + (m.byCategory[category] || 0), 0);

// ---------------------------------------------------------------- backup
test('a full backup, loaded into an empty app, brings everything back', async () => {
  await start([[70, 'BLUE BOTTLE COFFEE', -6], [40, 'BLUE BOTTLE COFFEE', -6], [10, 'TRADER JOE S', -90], [9, 'ACME PAYROLL', 3000]]);
  const [coffee] = await rows('BLUE BOTTLE');
  await post('/api/transactions/meta', { id: coffee.id, note: 'with Sam' });
  await post('/api/merchants/alias', { merchant: coffee.merchant, name: 'Coffee place' });
  await post('/api/budget/set', { category: 'Dining', amount: 200 });
  await post('/api/goals/set', { name: 'Trip', target: 1000, saved: 50 });
  await post('/api/rules/add', { match: 'TRADER JOE', category: 'Gifts' });
  await post('/api/settings', { savingsTarget: 321 });
  const want = structuredClone(store.state);
  const file = (await get('/api/export?format=json')).body;
  assert.equal(file.rows, 4);

  await post('/api/reset', {});
  await post('/api/settings', { savingsTarget: 1 });
  const seen = (await post('/api/import', { filename: file.filename, content: file.content })).body;
  assert.equal(seen.ok, false, 'it is not added like a statement');
  assert.deepEqual([seen.backup.transactions, seen.backup.accounts], [4, 1]);
  assert.equal(store.state.transactions.length, 0, 'and nothing has changed yet');

  const back = (await post('/api/backup/restore', { content: file.content })).body;
  assert.equal(back.transactions, 4);
  for (const part of ['transactions', 'accounts', 'txnMeta', 'aliases', 'rules', 'budgets', 'goals', 'overrides']) {
    assert.deepEqual(store.state[part], want[part], part);
  }
  assert.ok(want.budgets.length && want.goals.length, 'there were budgets and goals to bring back');
  assert.equal(store.settings.savingsTarget, 321);
  assert.equal((await rows('with Sam')).length, 1, 'the note is found again');

  await undo(back.undo);
  assert.equal(store.state.transactions.length, 0, 'Undo puts back what it replaced');
});

test('a backup leaves out the bank connection, and loading one keeps the connection that is here', async () => {
  await start([[5, 'CAFE', -5]]);
  store.state.simplefin = { lastSync: '2026-12-01', connections: [{ name: 'SECRET BANK' }] };
  const { content } = (await get('/api/export?format=json')).body;
  assert.ok(!content.includes('SECRET BANK'));
  await post('/api/backup/restore', { content });
  assert.equal(store.state.simplefin.connections[0].name, 'SECRET BANK');
  delete store.state.simplefin;
});

test('a damaged backup changes nothing and says what is wrong', async () => {
  await start([[5, 'CAFE', -5]]);
  const { content } = (await get('/api/export?format=json')).body;
  const spoil = (fn) => { const b = JSON.parse(content); fn(b); return JSON.stringify(b); };
  for (const [bad, said] of [
    [spoil((b) => { b.transactions[0].amount = 'lots'; }), /Transaction 1/],
    [spoil((b) => { b.budgets = { oops: 1 }; }), /budgets/],
    [spoil((b) => { delete b.accounts; }), /missing/],
  ]) {
    const res = await post('/api/backup/restore', { content: bad });
    assert.equal(res.status, 400);
    assert.match(res.body.error, said);
    assert.equal(store.state.transactions.length, 1);
  }
  assert.equal((await post('/api/backup/restore', { content: '{"hello":1}' })).status, 400);
});

test('a backup saved by an older version, with rows as they were shown, still loads', async () => {
  await post('/api/reset', {});
  const row = { accountId: 'chk', date: ago(5), source: 'csv', category: 'Dining' };
  const old = {
    exportedAt: '2026-11-01T10:00:00.000Z', currency: 'USD', settings: { savingsTarget: 12, marketWatch: true, notifyChannel: 'webhook', notifyWebhookUrl: 'https://x.example' },
    accounts: [{ id: 'chk', name: 'Checking', type: 'checking' }], rules: [], overrides: {},
    transactions: [
      { ...row, id: 'a', description: 'BLUE BOTTLE COFFEE', merchant: 'Coffee place', aliasOf: 'BLUE BOTTLE COFFEE', name: 'Coffee place', amount: -6, note: 'with Sam' },
      { ...row, id: 'b:0', splitOf: 'b', description: 'COSTCO', merchant: 'COSTCO', amount: -60, category: 'Groceries' },
      { ...row, id: 'b:1', splitOf: 'b', description: 'COSTCO', merchant: 'COSTCO', amount: -40, category: 'Gifts' },
    ],
  };
  assert.equal((await post('/api/backup/restore', { content: JSON.stringify(old) })).status, 200);
  assert.equal(store.rawTransactions.length, 2, 'the split is one charge again');
  assert.equal(store.rawTransactions.find((t) => t.id === 'b').amount, -100);
  assert.deepEqual((await rows('COSTCO')).map((t) => t.amount).sort(), [-40, -60], 'and still shown as its two parts');
  assert.equal((await rows('with Sam')).length, 1);
  assert.equal(store.rawTransactions.find((t) => t.id === 'a').merchant, 'BLUE BOTTLE COFFEE');
  assert.ok(!('marketWatch' in store.settings), 'a setting that no longer exists goes');
  assert.equal(store.settings.notifyChannel, 'off', 'and a channel that no longer exists is off, not broken');
});

// ---------------------------------------------------------------- people
test('who a payment was to, however the bank writes it', () => {
  const who = (s) => { const p = personOf(s); return p && (p.name || p.key); };
  assert.equal(who('VENMO *JAMIE LEE'), 'Jamie Lee');
  assert.equal(who('VENMO *JAMIE LEE 855-812-4430 NY'), 'Jamie Lee');
  assert.equal(who('Zelle payment to Maria Lopez JPM99a1b2c3'), 'Maria Lopez');
  assert.equal(who('Zelle payment to Maria Lopez for "dinner"; Conf# x1'), 'Maria Lopez');
  assert.equal(who('ZELLE TO JOHN SMITH ON 12/03 REF #WFCT0ABC'), 'John Smith');
  assert.equal(who('CASH APP*SAM P'), 'Sam P');
  assert.equal(who('VENMO PAYMENT 1032391827 WEB ID: 3264681992'), '(Venmo)', 'nobody named: one question for them all');
  assert.equal(who('VENMO CASHOUT'), null, 'your own balance, not a person');
  assert.equal(who('CAFE ZELLER'), null);
});

test('payments to a person count as nothing until you say, and then as what you said', async () => {
  const start1 = await start([[50, 'VENMO *JAMIE LEE', -40], [30, 'Zelle payment to Jamie Lee JPM99a1b2c3', -40], [12, 'VENMO *JAMIE LEE', -40], [11, 'VENMO *JAMIE LEE', 15], [20, 'VENMO *PAT ROE', -500], [3, 'CAFE', -5]]);
  const { ask } = start1.dashboard.people;
  assert.deepEqual(ask.map((p) => [p.name, p.count, p.total]), [['Pat Roe', 1, 500], ['Jamie Lee', 3, 120]], 'one question a person, whichever app');
  assert.equal(spentOn(start1.dashboard, 'Dining') < 100, true);

  const before = spentOn(start1.dashboard, 'Gifts');
  const said = (await post('/api/people/answer', { key: 'JAMIE LEE', category: 'Gifts' })).body;
  assert.equal(spentOn(said.dashboard, 'Gifts') - before, 105, 'three payments, less what came back');
  assert.deepEqual(said.dashboard.people.ask.map((p) => p.name), ['Pat Roe']);
  const no = (await post('/api/people/answer', { key: 'PAT ROE', category: 'Transfer' })).body;
  assert.deepEqual(no.dashboard.people.ask, [], '"No" is an answer too');

  // The next payment to the same person follows without asking.
  await post('/api/import', { filename: 'more.csv', accountName: 'Checking', content: `Date,Description,Amount\n${ago(1)},VENMO *JAMIE LEE,-22` });
  assert.deepEqual((await rows('jamie')).map((t) => t.category), ['Gifts', 'Gifts', 'Gifts', 'Gifts', 'Gifts']);

  await undo(no.undo);
  assert.deepEqual((await get('/api/dashboard')).body.people.ask.map((p) => p.name), ['Pat Roe']);
  assert.equal((await post('/api/people/answer', { key: 'X', category: 'Nonsense' })).status, 400);
});

test("a flatmate's share of the rent comes off the rent, by Zelle or cashed out of Venmo", () => {
  const list = ['09', '10', '11'].flatMap((m) => [['01', 'Zelle payment to Greg Novak JPM99a1b2c3', -2700], ['01', 'Zelle payment from PRIYA SHAH 2234567890', 900], ['02', 'VENMO            CASHOUT    1029384756      WEB ID: 5264681992', 900], ['05', 'Zelle payment from PAT ROE 77', 40]]
    .map(([d, description, amount], n) => ({ id: `${m}-${n}`, accountId: 'chk', date: `2026-${m}-${d}`, description, amount, category: 'Transfer' })));
  const before = peopleToAsk(list, {}, {}, new Map(), '2026-12');
  assert.deepEqual(before.from.map((p) => [p.key, p.total]).sort(), [['from:(Venmo cash-outs)', 2700], ['from:PRIYA SHAH', 2700]]);
  assert.deepEqual(unsaid(before, 4000), { sum: 2700, now: false }, 'too much to give a daily figure without');
  assert.equal(unsaid(before, 40000), null);
  const said = { 'GREG NOVAK': 'Housing', 'from:PRIYA SHAH': 'Housing', 'from:(Venmo cash-outs)': 'Housing' };
  const after = applyPeople(list, said);
  assert.equal(after.filter((t) => t.category === 'Housing').reduce((n, t) => n - t.amount, 0), 2700, 'her own $900, three times');
  assert.equal(paidBack(after, '2026-12'), 1800);
  assert.equal(unsaid(peopleToAsk(after, said, {}, new Map(), '2026-12'), 4000), null);
  assert.equal(whatYouSaid({ people: said }, after).find((p) => p.key === 'from:PRIYA SHAH').said, 'paying you back for Housing');
});

test('money from a client is asked about, and is income once you say so', async () => {
  const { dashboard } = await start([[70, 'Zelle payment from BRIGHTLINE STUDIO LLC 1234567890', 1800], [40, 'Zelle payment from BRIGHTLINE STUDIO LLC 1234567891', 2200],
    [39, 'Zelle payment to Brightline Studio LLC JPM99a1', -30], [20, 'VENMO *JAMIE LEE', 45], [10, 'Zelle payment from PAT ROE 77', 300], [9, 'VENMO *PAT ROE', -280], [3, 'CAFE', -5]]);
  const came = (d) => d.report.monthly.reduce((n, m) => n + m.income, 0);
  assert.equal(came(dashboard), 0);
  assert.deepEqual(dashboard.people.from.map((p) => [p.name, p.count, p.total]), [['Brightline Studio LLC', 2, 4000]], 'not what a friend pays back');
  const { key } = dashboard.people.from[0];
  const yes = (await post('/api/people/answer', { key, category: 'Income' })).body;
  assert.equal(came(yes.dashboard), 4000);
  assert.deepEqual(yes.dashboard.people.from, []);
  assert.ok(yes.dashboard.people.ask.some((p) => p.key === 'BRIGHTLINE STUDIO LLC'), 'what you send them is a question of its own');
  assert.deepEqual((await rows('brightline')).filter((t) => t.amount > 0).map((t) => t.person), [key, key]);
  await undo(yes.undo);
  const no = (await post('/api/people/answer', { key, category: 'Transfer' })).body;
  assert.deepEqual([came(no.dashboard), no.dashboard.people.from], [0, []], '"No" is an answer too');
});

// ----------------------------------------------------------------- bills
const DENTIST = [155, 125, 95, 65, 35, 5].map((d) => [d, 'BRIGHT SMILE DENTAL', -80]);

test('money you moved yourself counts twice until you say so, then as nothing, and the next one follows', async () => {
  await start([[70, 'ONLINE BANKING', -500], [40, 'ONLINE BANKING', -500], [12, 'SWEETGREEN', -20], [9, 'ACME PAYROLL', 3000]], 'Checking');
  await post('/api/import', { filename: 'ally.csv', accountName: 'Ally Savings', content: `Date,Description,Amount\n${ago(69)},DEPOSIT,500\n${ago(39)},DEPOSIT,500\n${ago(38)},MONTHLY FEE,-3\n${ago(11)},DEPOSIT,20` });
  const dash = async () => (await get('/api/dashboard')).body;
  const earned = (d) => d.report.monthly.reduce((n, m) => n + m.income, 0);
  const was = await dash();
  assert.equal(was.moves.length, 1, 'two moves, one question, and lunch is not one');
  const [m] = was.moves;
  assert.deepEqual([m.count, m.total], [2, 1000]);
  assert.equal(spentOn(was, 'Other'), 1000, 'counted as spent');
  const before = earned(was);

  const yes = (await post('/api/moves/answer', { key: m.key, moved: true })).body;
  assert.equal(yes.dashboard.moves.length, 0);
  assert.equal(spentOn(yes.dashboard, 'Other'), 0);
  assert.equal(earned(yes.dashboard), before - 1000, 'and no longer as earned');
  assert.equal((await rows('ONLINE BANKING')).every((t) => t.category === 'Transfer' && t.pair), true, 'each row knows its other half');

  // Next month's, without being asked.
  await post('/api/import', { filename: 'b.csv', accountName: 'Checking', content: `Date,Description,Amount\n${ago(5)},ONLINE BANKING,-450` });
  const next = (await post('/api/import', { filename: 'c.csv', accountName: 'Ally Savings', content: `Date,Description,Amount\n${ago(4)},DEPOSIT,450` })).body.dashboard;
  assert.equal(next.moves.length, 0);
  assert.equal(spentOn(next, 'Other'), 0);

  // A category chosen by hand wins over the answer.
  const [row] = await rows('ONLINE BANKING');
  assert.equal(spentOn((await post('/api/transactions/categorize', { id: row.id, category: 'Gifts' })).body.dashboard, 'Gifts'), 450);

  const back = (await undo(yes.undo)).body.dashboard;
  assert.equal(back.moves.length, 1, 'Undo asks again');
  const no = (await post('/api/moves/answer', { key: m.key, moved: false })).body.dashboard;
  assert.equal(no.moves.length, 0, 'No is an answer too');
  assert.equal(spentOn(no, 'Other'), 1000, 'and leaves them counted');
  assert.equal((await post('/api/moves/answer', { key: 'x', moved: true })).status, 400);
});

test('"Not a bill" takes it off every list that counts bills, until it is put back', async () => {
  const d = (await start([...DENTIST, [2, 'CAFE', -5]])).dashboard;
  const [bill] = d.activeRecurring;
  assert.match(bill.merchant, /DENTAL/);
  assert.ok(d.upcoming.items.length);
  const off = (await post('/api/bills/not', { merchant: bill.merchant })).body;
  assert.deepEqual([off.dashboard.activeRecurring.length, off.dashboard.upcoming.items.length], [0, 0]);
  assert.deepEqual(off.dashboard.notBills, [bill.merchant]);
  const on = (await post('/api/bills/not', { merchant: bill.merchant, notBill: false })).body;
  assert.equal(on.dashboard.activeRecurring.length, 1);
  await post('/api/bills/not', { merchant: bill.merchant });
});

// ----------------------------------------------------------------- names
test('a shop renamed keeps what was decided about it, and two under one name count as one', async () => {
  await start([...DENTIST, [4, 'SMILE CO ONLINE', -20]]);
  const [row] = await rows('BRIGHT SMILE');
  await post('/api/bills/not', { merchant: row.merchant });
  const named = (await post('/api/merchants/alias', { merchant: row.merchant, name: 'Dentist' })).body;
  assert.equal((await rows('Dentist')).length, 6, 'every one of them, and found by the new name');
  assert.deepEqual(named.dashboard.activeRecurring, [], 'still not a bill');
  assert.equal((await rows('BRIGHT SMILE')).length, 6, "the bank's words still find it");

  const [other] = await rows('SMILE CO');
  assert.equal((await post('/api/merchants/alias', { merchant: other.merchant, name: 'dentist' })).body.ok, true);
  assert.equal(new Set((await rows('dentist')).map((t) => t.merchant)).size, 1, 'counted together');

  // Back to the bank's names, one step at a time.
  await undo(named.undo);
  assert.equal((await rows('BRIGHT SMILE'))[0].merchant, row.merchant);
  assert.equal(store.state.notBills[row.merchant], true);
});

test('a rule made on a shop you renamed still finds it', async () => {
  await start([[40, 'ODDSHOP 12', -30], [20, 'ODDSHOP 12', -30]]);
  const [row] = await rows('ODDSHOP');
  await post('/api/merchants/alias', { merchant: row.merchant, name: 'Corner shop' });
  await post('/api/learning/accept', { merchant: 'Corner shop', category: 'Gifts' });
  assert.deepEqual((await rows('Corner shop')).map((t) => t.category), ['Gifts', 'Gifts']);
});

// ------------------------------------------------------------- statement
const row = (date, amount, description = 'SHOP', category = 'Shopping') => ({ date, amount, description, category });
const NOV = { from: '2026-11-01', to: '2026-11-30' };

test('a statement that agrees matches to the cent, and money in is left out of it', () => {
  const r = checkStatement([row('2026-11-01', -10.1), row('2026-11-30', -20.2), row('2026-11-10', 500), row('2026-12-01', -9)], { ...NOV, total: 30.3 });
  assert.deepEqual([r.verdict, r.have, r.count, r.diff, r.reasons], ['match', 30.3, 2, 0, []]);
});

test('when it does not agree, it looks for the reason', () => {
  const why = (rows, total) => checkStatement(rows, { ...NOV, total }).reasons.map((r) => r.kind);
  const full = [row('2026-11-01', -100), row('2026-11-30', -200)];
  assert.ok(why([...full, row('2026-11-12', -25, 'INTEREST CHARGE', 'Fees')], 300).includes('fees'));
  assert.ok(why([...full, row('2026-11-12', -45), row('2026-11-13', -45)], 345).includes('twice'));
  assert.deepEqual(why([...full, row('2026-11-12', -45)], 300), ['extra']);
  assert.deepEqual(why([...full, row('2026-12-01', -45)], 345), ['just-outside']);
  assert.ok(why(full, 100).includes('last-day'));
  assert.deepEqual(why([row('2026-11-08', -100), row('2026-11-20', -200)], 900), ['starts-late', 'ends-early']);
  assert.deepEqual(why(full, 900), [], 'nothing to blame, so nothing is');
  assert.equal(checkStatement(full, { ...NOV, total: 340 }).verdict, 'close', 'under $50 is close enough');
});

test('checking an account counts what was hidden from reports, and remembers how it came out', async () => {
  await start([[20, 'SHOP A', -30], [19, 'SHOP B', -12]]);
  const [b] = await rows('SHOP B');
  await post('/api/transactions/bulk', { ids: [b.id], hidden: true });
  const accountId = store.accounts[0].id;
  const res = (await post('/api/accounts/check', { accountId, from: ago(30), to: ago(1), total: 42 })).body;
  assert.equal(res.verdict, 'match', 'the bank charged it, whatever the reports leave out');
  assert.equal(res.dashboard.accounts[0].check.verdict, 'match');
  assert.equal((await post('/api/accounts/check', { accountId, from: ago(1), to: ago(30), total: 42 })).status, 400);
  assert.equal((await post('/api/accounts/check', { accountId, from: ago(30), to: ago(1), total: '' })).status, 400);
});

// ------------------------------------------------------------- Downloads
const CHASE = `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #,\nDEBIT,12/02/2026,CAFE,-5.00,ACH,95.00,,\n`;

test('Downloads is only looked at when asked, and only a bank\'s file is offered', async () => {
  await post('/api/reset', {});
  fs.writeFileSync(path.join(DOWNLOADS, 'Chase1234_Activity_20261220.CSV'), CHASE);
  fs.writeFileSync(path.join(DOWNLOADS, 'Chase1234_Activity_20261220 (1).CSV'), CHASE);
  fs.writeFileSync(path.join(DOWNLOADS, 'guests.csv'), 'Name,Table\nSam,4\n');
  fs.writeFileSync(path.join(DOWNLOADS, 'taxes.pdf'), 'private');
  fs.writeFileSync(path.join(TMP, 'elsewhere.csv'), CHASE.replace('CAFE', 'ELSEWHERE'));
  fs.symlinkSync(path.join(TMP, 'elsewhere.csv'), path.join(DOWNLOADS, 'link.csv'));
  assert.deepEqual((await get('/api/downloads')).body, { on: false, files: [] });
  assert.equal((await post('/api/downloads/add', { hash: 'x' })).status, 400, 'nor added from, while it is off');

  await post('/api/settings', { watchDownloads: true });
  const { files } = (await get('/api/downloads')).body;
  assert.equal(files.length, 1, 'the same download twice is one file; the guest list, the PDF and the link are not offered');
  assert.equal(files[0].bank, 'Chase');

  const added = (await post('/api/downloads/add', { hash: files[0].hash })).body;
  assert.equal(added.added, 1);
  assert.deepEqual((await get('/api/downloads')).body.files, [], 'and it is not offered again');
  assert.equal((await post('/api/downloads/add', { hash: '../../etc/passwd' })).status, 404);
});

test('a file dropped by hand, or turned down, is not offered; an old one never is', async () => {
  await post('/api/reset', {});
  await post('/api/settings', { watchDownloads: true });
  const put = (name, words, days = 0) => {
    const f = path.join(DOWNLOADS, name);
    fs.writeFileSync(f, CHASE.replace('CAFE', words));
    const at = Date.now() / 1000 - days * 86400;
    fs.utimesSync(f, at, at);
  };
  put('Chase1.csv', 'ONE'); put('Chase2.csv', 'TWO'); put('Chase3.csv', 'THREE', 45);
  await post('/api/import', { filename: 'Chase1.csv', content: CHASE.replace('CAFE', 'ONE') });
  const names = async () => (await get('/api/downloads')).body.files.map((f) => f.name);
  assert.ok(!(await names()).includes('Chase1.csv'));
  assert.ok(!(await names()).includes('Chase3.csv'));
  const two = (await get('/api/downloads')).body.files.find((f) => f.name === 'Chase2.csv');
  await post('/api/downloads/skip', { hash: two.hash });
  assert.ok(!(await names()).includes('Chase2.csv'));
});

test('a folder that cannot be read says so instead of failing', async () => {
  assert.deepEqual(await findDownloads([], { dir: path.join(TMP, 'nope') }), { ok: false, reason: 'missing', files: [] });
});

test('a Quicken card file joins the card a CSV made, and once moved elsewhere the next one follows', async () => {
  const { store } = await import('../server/index.js');
  const kept = structuredClone(store.state);
  const csv = ['Status,Date,Description,Debit,Credit', 'Cleared,08/03/2026,SHOE SHOP,41.00,', 'Cleared,08/05/2026,CAFE LUNA,12.00,', 'Cleared,08/09/2026,BOOK SHOP,20.00,'].join('\n');
  const card = (bal, ...rows) => `<OFX><FI><ORG>Citigroup<FID>24909</FI><CCSTMTRS><CURDEF>USD<CCACCTFROM><ACCTID>5555444433334821</CCACCTFROM><BANKTRANLIST>${rows.map(([d, a, n]) => `<STMTTRN><DTPOSTED>${d}<TRNAMT>${a}<FITID>${d}${a}<NAME>${n}</STMTTRN>`).join('')}</BANKTRANLIST><LEDGERBAL><BALAMT>${bal}<DTASOF>20260828</LEDGERBAL></CCSTMTRS></OFX>`;
  const first = (await post('/api/import', { filename: 'Since Aug 1, 2026.CSV', content: csv })).body;
  const old = [['20260803', '-41.00', 'SHOE SHOP'], ['20260805', '-12.00', 'CAFE LUNA'], ['20260809', '-20.00', 'BOOK SHOP']];
  const more = (await post('/api/import', { filename: 'Since Aug 1.QFX', content: card('-90.00', ...old, ['20260820', '-17.00', 'GARDEN SHOP']) })).body;
  assert.deepEqual([more.account.id, more.added, more.nearDuplicateCount], [first.account.id, 1, 3], 'one card, nothing twice');
  assert.equal(more.dashboard.accounts.find((a) => a.id === first.account.id).balance, -90);

  await post('/api/import/undo', { importId: more.importId });
  const moved = (await post('/api/import', { filename: 'Since Aug 1.QFX', content: card('-90.00', ['20260820', '-17.00', 'GARDEN SHOP']), newAccount: 'Other card' })).body;
  const next = (await post('/api/import', { filename: 'Since Sep 1.QFX', content: card('-99.00', ['20260825', '-9.00', 'CAFE LUNA']) })).body;
  assert.deepEqual([moved.account.name, next.account.name], ['Other card', 'Other card']);
  await store.mutate(() => { const { revision } = store.state; store.state = kept; store.state.revision = revision; store.touch(); });
});

test("month by month, Quicken files add up to the bank's balance, and one with nothing new still brings it", async () => {
  const kept = structuredClone(store.state);
  const file = (from, to, bal, rows) => `<OFX><FI><ORG>B1<FID>10898</FI><STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>21<ACCTID>997070<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST><DTSTART>${from}<DTEND>${to}${rows.map(([d, a, n]) => `<STMTTRN><DTPOSTED>${d}<TRNAMT>${a}<FITID>${d}${a}<NAME>${n}</STMTTRN>`).join('')}</BANKTRANLIST><LEDGERBAL><BALAMT>${bal}<DTASOF>${to}</LEDGERBAL></STMTRS></OFX>`;
  const add = async (...args) => (await post('/api/import', { filename: 'stmt.qfx', content: file(...args) })).body;
  const nothing = await add('20260601', '20260630', '500.00', []);
  assert.equal(nothing.ok, false, 'for an account not here yet, an empty file is most likely the wrong dates');

  const june = await add('20260601', '20260630', '480.00', [['20260611', '-20.00', 'SHOE SHOP']]);
  assert.equal(june.adds, null, 'one balance proves nothing');
  const july = await add('20260701', '20260731', '450.00', [['20260704', '-30.00', 'CAFE LUNA']]);
  assert.deepEqual([july.adds.ok, july.adds.count, july.adds.balance], [true, 2, 450]);
  const quiet = await add('20260801', '20260815', '450.00', []);
  assert.deepEqual([quiet.ok, quiet.added, quiet.adds.to], [true, 0, '2026-08-15']);
  const account = (d) => d.accounts.find((a) => a.id === june.account.id);
  assert.equal(account(quiet.dashboard).balanceDate, '2026-08-15');

  // August alone, asked for in December: today's balance doesn't bring the rows up to date.
  const kind = (d) => [account(d).balanceDate, account(d).lastSeen];
  assert.deepEqual(kind(quiet.dashboard), ['2026-08-15', '2026-08-15']);
  const old = (await post('/api/import', { filename: 'stmt.qfx', content: file('20260816', '20260831', '400.00', [['20260820', '-50.00', 'GARDEN SHOP']]).replace('<DTASOF>20260831', '<DTASOF>20261210') })).body;
  assert.deepEqual([kind(old.dashboard), old.adds], [['2026-12-10', '2026-08-20'], null]);
  await post('/api/import/undo', { importId: old.importId });

  const short = await add('20260901', '20260930', '360.00', [['20260920', '-10.00', 'BOOK SHOP']]);
  assert.match(short.adds.said[0], /Between Aug 15 and Sep 20, the bank's balance fell \$80\.00 more/);
  const back = (await post('/api/import/undo', { importId: short.importId })).body;
  assert.deepEqual([account(back.dashboard).addsUp.ok, account(back.dashboard).balance], [true, 450]);
  await store.mutate(() => { const { revision } = store.state; store.state = kept; store.state.revision = revision; store.touch(); });
});

test('a Quicken file with checking and savings fills two accounts, each undone on its own', async () => {
  const kept = structuredClone(store.state);
  const st = (id, type, bal, rows) => `<STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>21<ACCTID>${id}<ACCTTYPE>${type}</BANKACCTFROM><BANKTRANLIST>${rows.map(([d, a, n]) => `<STMTTRN><DTPOSTED>${d}<TRNAMT>${a}<FITID>${d}${a}<NAME>${n}</STMTTRN>`).join('')}</BANKTRANLIST><LEDGERBAL><BALAMT>${bal}<DTASOF>20260828</LEDGERBAL></STMTRS>`;
  const file = (...s) => `<OFX><FI><ORG>B1<FID>10898</FI>${s.join('')}</OFX>`;
  const checking = st('991234', 'CHECKING', '900.10', [['20260811', '-41.00', 'SHOE SHOP'], ['20260812', '-1,850.00', 'CHECK 104']]);
  const savings = st('995678', 'SAVINGS', '5000.00', [['20260813', '3.11', 'INTEREST PAYMENT']]);

  const { body } = await post('/api/import', { filename: 'download.qfx', content: file(checking, savings) });
  assert.deepEqual(body.parts.map((p) => [p.account.name, p.added, p.meta.balance.amount]), [['Chase ··1234', 2, 900.1], ['Chase savings ··5678', 1, 5000]], 'all three went into one account called Imported');
  const find = (d, name) => d.accounts.find((a) => a.name === name);
  assert.deepEqual([find(body.dashboard, 'Chase ··1234').balance, find(body.dashboard, 'Chase savings ··5678').balance], [900.1, 5000]);
  assert.equal(new Set(body.parts.map((p) => p.importId)).size, 2);

  // Renamed, and the next file called something else: the bank's number finds it.
  await store.mutate(() => { store.accounts.find((a) => a.name === 'Chase ··1234').name = 'Joint'; store.touch(); });
  const next = await post('/api/import', { filename: 'stmt (3).qfx', content: file(st('991234', 'CHECKING', '880.10', [['20260812', '-1,850.00', 'CHECK 104'], ['20260820', '-20.00', 'BOOK SHOP']])) });
  assert.deepEqual([next.body.account.name, next.body.added, next.body.duplicates, find(next.body.dashboard, 'Joint').balance], ['Joint', 1, 1, 880.1]);
  assert.equal(JSON.stringify(store.state).includes('991234'), false, 'the account number is not kept');

  // Savings with nothing in it that month still brings its balance.
  const quiet = await post('/api/import', { filename: 'download.qfx', content: file(st('991234', 'CHECKING', '870.10', [['20260821', '-10.00', 'CAFE']]), st('995678', 'SAVINGS', '5100.00', [])) });
  assert.deepEqual(quiet.body.parts.map((p) => [p.account.name, p.added]), [['Joint', 1], ['Chase savings ··5678', 0]]);
  assert.equal(find(quiet.body.dashboard, 'Chase savings ··5678').balance, 5100);

  const back = await post('/api/import/undo', { importId: body.parts[1].importId });
  assert.equal(back.body.removed, 1);
  assert.equal(find(back.body.dashboard, 'Chase savings ··5678'), undefined);
  assert.ok(find(back.body.dashboard, 'Joint'), 'the other one stays');
  await store.mutate(() => { const { revision } = store.state; store.state = kept; store.state.revision = revision; store.touch(); });
});

test('the same file again sorts what was left unsorted, and leaves your own choices', async () => {
  const content = ['Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
    ...[[9, 'NOPALITO', 'Food & Drink', 'Sale', -80], [7, 'NOPALITO', 'Food & Drink', 'Return', 30], [5, 'QT 881', 'Gas', 'Sale', -40]]
      .map(([d, s, c, k, a]) => `${ago(d)},${ago(d)},${s},${c},${k},${a},`)].join('\n');
  // Straight to the store: the app takes 30 files a minute, and this file has sent them.
  const bring = () => store.mutate(() => store.addTransactions(parseCSV(content, { accountId: 'chase-4477' }).transactions, { id: 'chase-4477', name: 'Chase ··4477', type: 'credit' }));
  assert.equal((await bring()).added, 3);
  const mine = () => Object.fromEntries(store.rawTransactions.filter((t) => /NOPALITO|QT 881/.test(t.description)).map((t) => [`${t.description} ${t.amount}`, t]));
  assert.deepEqual(Object.values(mine()).map((t) => t.category), ['Dining', 'Dining', 'Fuel']);

  // As an older version left them.
  mine()['NOPALITO -80'].category = 'Other';
  mine()['NOPALITO 30'].category = 'Income';
  mine()['QT 881 -40'].category = 'Shopping';
  const again = await bring();
  assert.deepEqual([again.added, again.duplicates, again.sorted], [0, 3, 2]);
  assert.deepEqual(Object.values(mine()).map((t) => t.category), ['Dining', 'Dining', 'Shopping']);
});

test('money a brokerage sends every month is asked about once, and only in the bank account', () => {
  const row = (date, amount, accountId = 'chk', description = 'FID BKG SVC LLC MONEYLINE') => ({ id: `${date}${accountId}`, date, amount, accountId, description, category: 'Savings' });
  const months = ['2026-10-09', '2026-11-10', '2026-12-10'];
  const monthly = months.map((d) => row(d, 1500));
  const from = (rows, people = {}, invested = new Set()) => peopleToAsk(rows, people, {}, new Map(), '2026-12', invested).from.map((p) => [p.key, p.name, p.total]);
  assert.deepEqual(from(monthly), [['from:(Fidelity)', 'Fidelity', 4500]]);
  assert.deepEqual(from(monthly.slice(0, 2)), [], 'twice is moving your own money');
  assert.deepEqual(from(months.map((d) => row(d, -500))), [], 'money you put in is saving');
  assert.deepEqual(from(monthly, {}, new Set(['chk'])), [], "the brokerage's own rows are not pay");
  assert.deepEqual(from(monthly, { 'from:(Fidelity)': 'Transfer' }), [], 'answered');
  const inside = row('2026-12-10', 500, 'fid');
  const after = applyPeople([...monthly, inside, row('2026-12-11', -500)], { 'from:(Fidelity)': 'Income' }, {}, new Set(['fid']));
  assert.deepEqual(after.map((t) => t.category), ['Income', 'Income', 'Income', 'Savings', 'Savings']);
  assert.equal(partyOf({ description: 'Zelle payment from FIDELITY JONES', amount: 50, accountId: 'chk' }).name, 'Fidelity Jones', 'a person is a person');
});
