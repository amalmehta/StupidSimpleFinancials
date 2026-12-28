// HTTP-level tests. The engine had good unit coverage and the API had none,
// so the routing, validation, status codes, cross-origin guard, persistence
// and concurrency behaviour were all untested.
//
// A temporary data directory is set before the server module is imported, so
// these never touch ./.data.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-api-'));
process.env.SSF_DATA_DIR = TMP;
process.env.SSF_MODE = 'live';
process.env.SSF_NO_LISTEN = '1';
process.env.SSF_QUIET = '1';

const { server, store } = await import('../server/index.js');

let base;
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(TMP, { recursive: true, force: true });
});

const get = async (p, headers) => {
  const res = await fetch(base + p, { headers });
  return { status: res.status, body: await res.json() };
};
const post = async (p, body, headers = {}) => {
  const res = await fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
};

const CSV = [
  'Date,Description,Amount',
  '2026-08-01,RENT OAKWOOD PROPERTY MGMT,-2150.00',
  '2026-08-02,ACH CREDIT NORTHWIND PAYROLL,2665.40',
  '2026-08-03,WHOLE FOODS MKT 10382,-128.44',
  '2026-08-05,DOORDASH*ORDER 4471,-48.72',
  '2026-08-05,DOORDASH*ORDER 4471,-48.72',
].join('\n');

const OFX = `OFXHEADER:100<OFX><STMTTRN><DTPOSTED>20260803<TRNAMT>-128.44<FITID>Z1<NAME>WHOLE FOODS MKT 10382</STMTTRN></OFX>`;

// ------------------------------------------------------------------ basics
test('health reports mode and revision', async () => {
  const { status, body } = await get('/api/health');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'live');
  assert.ok(Number.isInteger(body.revision));
});

test('everything you told it can be seen in words, forgotten, and put back', async () => {
  const { store } = await import('../server/index.js');
  const told = async () => (await get('/api/told')).body.told;
  const kept = structuredClone({ rules: store.state.rules, people: store.state.people, moves: store.state.moves, notBills: store.state.notBills, aliases: store.state.aliases });
  await store.mutate(() => {
    Object.assign(store.state, {
      rules: [{ id: 'r1', match: 'ACME DAYCARE', field: 'merchant', category: 'Childcare' }, { id: 'r2', match: 'zoo', field: 'description', category: 'Fun' }],
      people: { 'JAMIE LEE': 'Dining', 'Check for 1,850': 'Childcare', '(Venmo)': 'Transfer' }, moves: {}, notBills: { NETFLIX: true }, aliases: { 'SQ BLUE BOTTLE': 'My coffee' },
    });
    store.touch();
  });
  const said = (await told()).map((t) => `${t.what}: ${t.said}`);
  for (const line of ['Acme Daycare: always Childcare', 'Anything with "zoo": always Fun', 'Money to Jamie Lee: counted as Dining', 'Check for $1,850: counted as Childcare', 'Venmo payments: not spending', 'My coffee: your name for "SQ BLUE BOTTLE"']) {
    assert.ok(said.includes(line), `${line} in ${said.join(' | ')}`);
  }
  assert.ok(said.some((s) => /netflix: not a bill/i.test(s)));

  // A rule comes back in its old place: the first that fits a row is used.
  const gone = await post('/api/rules/remove', { id: 'r1' });
  assert.deepEqual(store.state.rules.map((r) => r.id), ['r2']);
  await post('/api/undo', { token: gone.body.undo });
  assert.deepEqual(store.state.rules.map((r) => r.id), ['r1', 'r2']);

  const key = 'a|X|b|Y';
  await post('/api/moves/answer', { key, moved: true });
  assert.equal(store.state.moves[key], true);
  assert.equal((await post('/api/moves/answer', { key, moved: null })).status, 200);
  assert.ok(!(key in store.state.moves), 'forgotten, so asked again');
  assert.equal((await post('/api/moves/answer', { key, moved: 'yes' })).status, 400);
  await store.mutate(() => { Object.assign(store.state, kept); store.touch(); });
});

test('the page\'s fonts and icon are served as what they are', async () => {
  // Served as application/octet-stream, a font is refused under nosniff and
  // the page falls back to the system font without a word.
  for (const [p, type] of [['/fonts/inter-latin.woff2', 'font/woff2'], ['/fonts/newsreader-latin.woff2', 'font/woff2'], ['/icon.svg', 'image/svg+xml']]) {
    const res = await fetch(base + p);
    assert.equal(res.status, 200, p);
    assert.equal(res.headers.get('content-type'), type, p);
  }
  const html = await (await fetch(base + '/')).text();
  assert.match(html, /<img class="mark" src="\/icon.svg"/, 'the header shows the app icon, not a "$" tile');
});

test('an unknown route is a 404, not a 400', async () => {
  const { status, body } = await get('/api/does-not-exist');
  assert.equal(status, 404);
  assert.match(body.error, /No route/);
});

test('the dashboard is served for an empty store without blowing up', async () => {
  const { status, body } = await get('/api/dashboard');
  assert.equal(status, 200);
  assert.equal(body.transactionCount, 0);
  assert.equal(body.report.affordability.allowance, 0);
  assert.deepEqual(body.alerts, []);
});

// ---------------------------------------------------------------- security
test('cross-origin writes are refused', async () => {
  const { status, body } = await post('/api/reset', {}, { Origin: 'https://evil.example' });
  assert.equal(status, 403);
  assert.match(body.error, /other sites are refused/);
});

test('same-origin writes are allowed', async () => {
  const { status } = await post('/api/alerts/dismiss', { id: 'whatever' }, { Origin: base });
  assert.equal(status, 200);
});

test('a request with no Origin header (curl, scripts) is allowed', async () => {
  const { status } = await post('/api/alerts/dismiss', { id: 'whatever' });
  assert.equal(status, 200);
});

// ------------------------------------------------------------------ import
test('importing a CSV adds its rows', async () => {
  const { status, body } = await post('/api/import', { filename: 'chk.csv', content: CSV, accountName: 'Checking' });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.added, 5);
  assert.equal(body.duplicates, 0);
  assert.equal(body.dashboard.transactionCount, 5);
});

test('re-importing the same file adds nothing', async () => {
  const { body } = await post('/api/import', { filename: 'chk.csv', content: CSV, accountName: 'Checking' });
  assert.equal(body.added, 0, 'row-position ids used to make every row look new');
  assert.equal(body.duplicates, 5);
});

test('the same charge from another source is held back and explained', async () => {
  const { body } = await post('/api/import', { filename: 'chk.ofx', content: OFX, accountName: 'Checking' });
  assert.equal(body.added, 0);
  assert.equal(body.nearDuplicateCount, 1);
  assert.match(body.nearDuplicates[0].reason, /another source/);
});

test('a near-duplicate can be forced in deliberately', async () => {
  const { body } = await post('/api/import', { filename: 'chk.ofx', content: OFX, accountName: 'Checking', allowDuplicates: true });
  assert.equal(body.added, 1);
});

test('undo removes exactly the rows the last import added', async () => {
  const before = (await get('/api/dashboard')).body.transactionCount;
  const { status, body } = await post('/api/import/undo', {});
  assert.equal(status, 200);
  assert.equal(body.removed, 1);
  assert.equal(body.dashboard.transactionCount, before - 1);
});

test('undoing a nonexistent import is a 404', async () => {
  const { status } = await post('/api/import/undo', { importId: 'nope' });
  assert.equal(status, 404);
});

test('an empty upload is rejected with a reason', async () => {
  const { status, body } = await post('/api/import', { filename: 'x.csv', content: '   ' });
  assert.equal(status, 400);
  assert.match(body.error, /No file content/);
});

test('an unparseable file reports why rather than failing', async () => {
  const { status, body } = await post('/api/import', { filename: 'x.csv', content: 'foo,bar\n1,2' });
  assert.equal(status, 200);
  assert.equal(body.ok, false);
  assert.match(body.errors.join(' '), /date column/i);
});

// ------------------------------------------------------------ transactions
test('transactions paginate and report the full total', async () => {
  const page = await get('/api/transactions?limit=2');
  assert.equal(page.body.transactions.length, 2);
  assert.equal(page.body.total, 5);
  const next = await get('/api/transactions?limit=2&offset=2');
  assert.notEqual(page.body.transactions[0].id, next.body.transactions[0].id);
});

test('transactions filter by category and search text', async () => {
  const byCat = await get('/api/transactions?category=Housing');
  assert.equal(byCat.body.total, 1);
  const bySearch = await get('/api/transactions?q=DOORDASH');
  assert.equal(bySearch.body.total, 2);
});

test('the month filter offers every month there is data for, newest first, not just the report\'s six', async () => {
  const all = await get('/api/transactions?limit=1');
  const months = all.body.months;
  assert.ok(months.length >= 1);
  assert.deepEqual(months.map((m) => m.key), [...months.map((m) => m.key)].sort().reverse(), 'newest first');
  assert.equal(months.reduce((n, m) => n + m.count, 0), all.body.total, 'counts cover every row');
  assert.match(months[0].label, /^[A-Z][a-z]+ \d{4}$/, 'named, not "2026-12"');
  // Filtering by a month still lists them all, so you can move to another.
  const one = await get(`/api/transactions?month=${months[0].key}`);
  assert.equal(one.body.months.length, months.length);
  assert.equal(one.body.total, months[0].count);
});

test('rows arrive with the name they are shown under, beside the bank\'s text', async () => {
  const page = await get('/api/transactions?limit=5');
  for (const t of page.body.transactions) {
    assert.equal(typeof t.name, 'string');
    assert.ok(t.name.length > 0);
    assert.ok(t.description, 'the raw text is still there');
  }
  const dash = await get('/api/dashboard');
  assert.ok(dash.body.recentTransactions.every((t) => typeof t.name === 'string'));
  assert.equal(typeof dash.body.merchantNames, 'object');
});

test('a goal keeps its date when only the saved amount changes, and can follow an account', async () => {
  const refused = await post('/api/goals/set', { name: 'Nothing' });
  assert.equal(refused.status, 400, 'a goal with no target is refused');

  const added = await post('/api/goals/set', { name: 'Trip', target: 3000, targetDate: '2027-06', saved: 200 });
  assert.equal(added.status, 200);
  const id = added.body.goal.id;
  const updated = await post('/api/goals/set', { id, saved: 950 });
  const trip = updated.body.dashboard.goals.find((g) => g.id === id);
  assert.equal(trip.saved, 950);
  assert.equal(trip.targetDate, '2027-06', 'updating one field leaves the rest alone');
  assert.equal(trip.target, 3000);

  assert.equal((await post('/api/goals/set', { id: 'nope', saved: 1 })).status, 404);

  const account = await post('/api/accounts/manual', { name: 'Rainy Day', kind: 'savings', balance: 2400 });
  const linked = await post('/api/goals/set', { name: 'Cushion', target: 6000, accountId: account.body.account.id });
  const cushion = linked.body.dashboard.goals.find((g) => g.id === linked.body.goal.id);
  assert.equal(cushion.saved, 2400);
  assert.equal(cushion.account.name, 'Rainy Day');

  await post('/api/goals/remove', { id });
  await post('/api/goals/remove', { id: linked.body.goal.id });
  await post('/api/accounts/manual/remove', { id: account.body.account.id });
});

test('a card export with no balance is named in net worth, and a balance can be typed for it', async () => {
  const csv = 'Status,Date,Description,Debit,Credit,Member Name\nCleared,08/10/2026,"NETFLIX.COM LOS GATOS CA",17.99,,A MEMBER\n';
  const imp = await post('/api/import', { filename: 'Citi Double Cash.csv', content: csv });
  assert.equal(imp.status, 200);
  const id = imp.body.accountId || imp.body.dashboard.accounts.find((a) => /Citi/.test(a.name)).id;
  const before = imp.body.dashboard.netWorth.unknown.find((u) => u.id === id);
  assert.ok(before, 'the card is listed by name as left out');
  assert.equal(before.liability, true);
  assert.equal(before.canSet, true);
  assert.ok(imp.body.dashboard.netWorth.uncountedDebts.includes('Citi Double Cash'), 'and its debt is said to be missing, not $0');

  assert.equal((await post('/api/accounts/balance', { id, balance: '' })).status, 400, 'an empty box is not $0');
  assert.equal((await post('/api/accounts/balance', { id: 'nope', balance: 5 })).status, 404);
  const set = await post('/api/accounts/balance', { id, balance: 412.5 });
  assert.equal(set.status, 200);
  const nw = set.body.dashboard.netWorth;
  assert.ok(!nw.unknown.some((u) => u.id === id), 'no longer left out');
  assert.ok(!nw.uncountedDebts.includes('Citi Double Cash'));
  const card = nw.groups.flatMap((g) => g.accounts).find((a) => a.id === id);
  assert.equal(card.signed, -412.5, 'what is owed counts against you');
  assert.equal(card.byHand, true);
  assert.equal(card.ageDays, 0);

  await post('/api/import/undo', { importId: imp.body.importId });
});

test("a bank's own balance says whether anything is missing between two files, and undoing a file puts the balance back", async () => {
  const head = 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\n';
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; };
  const row = (n, what, amount, balance) => `DEBIT,${day(n)},${what},${amount.toFixed(2)},ACH_DEBIT,${balance.toFixed(2)},,\n`;
  const send = (name, rows) => post('/api/import', { filename: `Chase7777_Activity_${name}.csv`, content: head + rows });
  const chase = (d) => d.accounts.find((a) => /7777/.test(a.name));
  const flag = (d) => d.alerts.find((a) => a.type === 'missing_rows');

  const one = (await send('a', row(40, 'ADDSUP PEARS', -10, 890) + row(42, 'ADDSUP PLUMS', -100, 900))).body;
  assert.equal(one.adds.ok, true);
  assert.equal(chase(one.dashboard).addsUp.ok, true);

  // A quiet month is no gap when the balance carries straight on.
  const quiet = (await send('b', row(9, 'ADDSUP FIGS', -40, 850))).body;
  assert.equal(quiet.adds.ok, true);
  assert.equal(quiet.gap, null, 'nothing was missed, and the balance proves it');
  const back = (await post('/api/import/undo', { importId: quiet.importId })).body.dashboard;
  assert.deepEqual([chase(back).balance, chase(back).addsUp.ok, chase(back).count], [890, true, 2], 'the balance goes back with the rows');

  const short = (await send('c', row(9, 'ADDSUP FIGS', -40, 775.5))).body;
  assert.equal(short.adds.ok, false);
  assert.match(short.adds.said[0], /the bank's balance fell \$74\.50 more than the transactions here explain/);
  assert.match(flag(short.dashboard).title, /Something is missing from Chase/);
  assert.ok(!short.dashboard.imports.some((i) => i.before), 'what undo needs stays in the store');

  const filled = (await send('d', row(9, 'ADDSUP FIGS', -40, 775.5) + row(20, 'ADDSUP LIMES', -74.5, 815.5) + row(40, 'ADDSUP PEARS', -10, 890))).body;
  assert.equal(filled.added, 1);
  assert.equal(filled.adds.ok, true);
  assert.equal(flag(filled.dashboard), undefined, 'and the flag goes by itself');
  await post('/api/accounts/remove', { accountId: chase(filled.dashboard).id });
});

test('transactions can be listed for one account, with that account\'s totals', async () => {
  const card = 'Status,Date,Description,Debit,Credit,Member Name\nCleared,08/11/2026,"SPOTIFY USA",11.99,,A MEMBER\nCleared,08/15/2026,"ONLINE PAYMENT, THANK YOU",,-200.00,A MEMBER\n';
  const imp = await post('/api/import', { filename: 'Citi Filter Test.csv', content: card });
  const id = imp.body.dashboard.accounts.find((a) => /Filter Test/.test(a.name)).id;
  const { body } = await get(`/api/transactions?account=${encodeURIComponent(id)}`);
  assert.equal(body.total, 2);
  assert.ok(body.transactions.every((t) => t.accountId === id));
  assert.equal(body.sums.in, 200);
  const all = await get('/api/transactions?limit=1');
  assert.ok(all.body.total > 2, 'without it, every account');
  await post('/api/import/undo', { importId: imp.body.importId });
});

test('a month\'s spending in a category opens on the figure the Overview shows', async () => {
  // December Shopping on the Overview is $435.51: Nordstrom, Macy's and an
  // Amazon order, less $45.20 Amazon refunded. The $899.99 TV bought in
  // November came back on December 6th; that belongs to November.
  const H = 'Status,Date,Description,Debit,Credit,Member Name\n';
  const rows = [
    'Cleared,11/28/2026,"BEST BUY 1129 SAN JOSE CA",899.99,,A MEMBER',
    'Cleared,11/14/2026,"AMAZON.COM*M12KD AMZN.COM/BILL WA",66.93,,A MEMBER',
    'Cleared,12/05/2026,"NORDSTROM #0412 SAN FRANCISCO CA",240.00,,A MEMBER',
    'Cleared,12/06/2026,"BEST BUY 1129 SAN JOSE CA",,-899.99,A MEMBER',
    'Cleared,12/09/2026,"AMAZON.COM*R83HD AMZN.COM/BILL WA",,-45.20,A MEMBER',
    'Cleared,12/12/2026,"MACY S #12 SAN FRANCISCO CA",180.00,,A MEMBER',
    'Cleared,12/14/2026,"AMAZON.COM*M12KD AMZN.COM/BILL WA",60.71,,A MEMBER',
  ];
  const imp = await post('/api/import', { filename: 'Citi Returns Test.csv', content: H + rows.join('\n') + '\n' });
  const id = imp.body.dashboard.accounts.find((a) => /Returns Test/.test(a.name)).id;
  const list = (month) => get(`/api/transactions?account=${encodeURIComponent(id)}&category=Shopping&month=${month}`);

  const dec = (await list('2026-12')).body.sums;
  assert.equal(dec.out, 480.71, 'the rows listed still add up as they are');
  assert.equal(dec.in, 945.19);
  assert.equal(dec.spending.spent, 435.51);
  assert.equal(dec.spending.back, 45.2);
  assert.equal(dec.spending.earlierReturns, 899.99);
  assert.deepEqual(dec.spending.earlierMonths, ['2026-11']);
  assert.equal(dec.spending.only, true);

  const nov = (await list('2026-11')).body.sums;
  assert.equal(nov.out, 966.92);
  assert.equal(nov.spending.spent, 66.93, 'November without the TV');
  assert.equal(nov.spending.returnedLater, 899.99);
  assert.deepEqual(nov.spending.laterMonths, ['2026-12']);

  const pay = (await get(`/api/transactions?account=${encodeURIComponent(id)}&category=Transfer`)).body.sums;
  assert.equal(pay.spending, null, 'nothing to count as spending');
  await post('/api/import/undo', { importId: imp.body.importId });
});

test('a statement that leaves days out after the last one says so; an overlapping one does not', async () => {
  const H = 'Status,Date,Description,Debit,Credit,Member Name\n';
  const row = (d, desc, amt) => `Cleared,${d},"${desc}",${amt},,A MEMBER`;
  const weekly = (days) => H + days.map((d) => row(`11/${String(d).padStart(2, '0')}/2026`, 'GAP TEST GROCER', 30 + d)).join('\n') + '\n';
  const first = await post('/api/import', { filename: 'Gap Test Card.csv', content: weekly([2, 6, 9, 13, 16]) });
  assert.equal(first.body.gap, null, 'nothing to compare a first file with');
  // Overlaps the last row: nothing missing.
  const next = await post('/api/import', { filename: 'Gap Test Card.csv', content: weekly([16, 19, 22]) });
  assert.equal(next.body.gap, null);
  assert.equal(next.body.duplicates, 1);
  // Starts eleven days after the last row, where the card never went more than four.
  const late = await post('/api/import', { filename: 'Gap Test Card.csv', content: H + row('12/03/2026', 'GAP TEST GROCER', 51) + '\n' });
  assert.deepEqual(late.body.gap, { from: '2026-11-22', to: '2026-12-03', days: 10 });
  for (const r of [late, next, first]) await post('/api/import/undo', { importId: r.body.importId });
});

test('a gap is judged against how quiet the account usually is', async () => {
  const { importGap } = await import('../server/routes/imports.js');
  const rows = (dates) => dates.map((date) => ({ date }));
  // Checking: paid on the 1st and 15th, nothing else for two weeks at a time.
  const checking = rows(['2026-10-01', '2026-10-15', '2026-11-01', '2026-11-15']);
  assert.equal(importGap(checking, rows(['2026-12-01'])), null, 'sixteen quiet days is what this account does');
  assert.ok(importGap(checking, rows(['2027-01-15'])), 'two months is not');
  assert.ok(importGap(rows(['2026-12-01', '2026-12-04']), rows(['2026-11-01', '2026-11-03'])), 'an older file with a hole after it');
});

test('a card paid from checking says how much, so removing it can warn; an import uses the account\'s current name', async () => {
  const chk = 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #,\nDEBIT,09/15/2026,CITI AUTOPAY PAYMENT 091526,-212.40,ACH_DEBIT,4000.00,,\nDEBIT,08/15/2026,CITI AUTOPAY PAYMENT 091526,-180.00,ACH_DEBIT,4212.40,,\n';
  const card = 'Status,Date,Description,Debit,Credit,Member Name\nCleared,09/15/2026,"ONLINE PAYMENT, THANK YOU",,-212.40,A MEMBER\nCleared,08/15/2026,"ONLINE PAYMENT, THANK YOU",,-180.00,A MEMBER\nCleared,09/03/2026,"PAIDFROM TEST SHOP",212.40,,A MEMBER\n';
  const a = await post('/api/import', { filename: 'Chase7777_Activity_20260920.CSV', content: chk });
  const b = await post('/api/import', { filename: 'Citi Paid From Test.csv', content: card });
  const cardAcct = b.body.dashboard.accounts.find((x) => /Paid From Test/.test(x.name));
  assert.deepEqual(cardAcct.paidFrom, { total: 392.4, count: 2, from: ['Chase ··7777'] });
  assert.equal(b.body.dashboard.accounts.find((x) => x.id === a.body.account.id).paidFrom, null, 'nothing was paid into checking');

  await post('/api/accounts/update', { accountId: a.body.account.id, name: 'Joint checking' });
  const again = await post('/api/import', { filename: 'Chase7777_Activity_20261020.CSV', content: chk.replace('09/15/2026', '10/15/2026').replace('-212.40', '-99.00') });
  assert.equal(again.body.account.name, 'Joint checking', 'not the name the file would give it');
  for (const r of [again, b, a]) await post('/api/import/undo', { importId: r.body.importId });
});

test('a download of exactly 1,000 rows is said to have probably been cut short', async () => {
  const H = 'Status,Date,Description,Debit,Credit,Member Name\n';
  const rows = (n) => Array.from({ length: n }, (_, i) => {
    const day = new Date(Date.UTC(2025, 0, 1) + Math.floor(i / 3) * 86400000);
    const d = `${String(day.getUTCMonth() + 1).padStart(2, '0')}/${String(day.getUTCDate()).padStart(2, '0')}/${day.getUTCFullYear()}`;
    return `Cleared,${d},"CAP TEST STORE ${i}",${(5 + (i % 40)).toFixed(2)},,A MEMBER`;
  }).join('\n');
  const full = await post('/api/import', { filename: 'Cap Test Card.csv', content: H + rows(1000) + '\n' });
  assert.equal(full.status, 200);
  assert.deepEqual(full.body.capped, { rows: 1000, earliest: '2025-01-01' });
  await post('/api/import/undo', { importId: full.body.importId });
  const short = await post('/api/import', { filename: 'Cap Test Card.csv', content: H + rows(999) + '\n' });
  assert.equal(short.body.capped, null);
  await post('/api/import/undo', { importId: short.body.importId });
});

test('the weekday report leaves rent out and says what it left out', async () => {
  const { status, body } = await get('/api/reports/weekday?months=6');
  assert.equal(status, 200);
  assert.ok(body.leftOut.bills > 0, 'the imported rent is set aside, not counted against its weekday');
  const counted = body.days.reduce((t, d) => t + d.total, 0);
  assert.ok(counted < 2150, 'rent is not in any day');
  assert.ok(body.weeks >= 1);
});

test('a filtered list says what its rows add up to across every page, and a hidden row drops out of both', async () => {
  const csv = ['Date,Description,Amount',
    '2026-07-01,TESTSUM CAFE 1,-10.10', '2026-07-02,TESTSUM CAFE 2,-20.20',
    '2026-07-03,TESTSUM CAFE 3,-30.30', '2026-07-04,TESTSUM CAFE REFUND,5.00'].join('\n');
  await post('/api/import', { filename: 'sums.csv', content: csv, accountName: 'Sums' });

  const page = await get('/api/transactions?q=TESTSUM&limit=1');
  assert.equal(page.body.total, 4);
  assert.equal(page.body.transactions.length, 1);
  const { spending, ...sums } = page.body.sums;
  assert.deepEqual(sums, { out: 60.6, in: 5, counted: 4, otherCurrency: 0 }, 'every page, not the one shown');
  assert.equal(spending.spent, 55.6, 'spent, after the $5 back');

  const row = (await get('/api/transactions?q=TESTSUM CAFE 3')).body.transactions[0];
  await post('/api/transactions/bulk', { ids: [row.id], hidden: true });
  const after = await get('/api/transactions?q=TESTSUM&limit=1');
  assert.equal(after.body.total, 3);
  assert.equal(after.body.sums.out, 30.3, 'a hidden row is left out, as the reports leave it out');
  await post('/api/transactions/bulk', { ids: [row.id], hidden: false });
});

test('a hidden row can be listed and brought back, and moving rows in bulk teaches a rule', async () => {
  const csv = ['Date,Description,Amount',
    '2026-07-05,TESTHIDE KIOSK A,-12.00', '2026-07-06,TESTHIDE KIOSK B,-14.00',
    '2026-07-07,TESTLEARN ODDSHOP,-40.00', '2026-07-08,TESTLEARN ODDSHOP,-41.00'].join('\n');
  await post('/api/import', { filename: 'hide.csv', content: csv, accountName: 'Hide' });

  const [a] = (await get('/api/transactions?q=TESTHIDE KIOSK A')).body.transactions;
  const before = (await get('/api/transactions?limit=1')).body.hiddenCount;
  await post('/api/transactions/bulk', { ids: [a.id], hidden: true });
  const hidden = await get('/api/transactions?hidden=1&q=TESTHIDE');
  assert.equal(hidden.body.total, 1, 'only the hidden one');
  assert.equal(hidden.body.transactions[0].id, a.id);
  assert.equal(hidden.body.transactions[0].hidden, true);
  assert.equal(hidden.body.hiddenCount, before + 1, 'the count the page shows to find them');
  assert.equal((await get('/api/transactions?q=TESTHIDE')).body.total, 1, 'and gone from the ordinary list');
  await post('/api/transactions/bulk', { ids: [a.id], hidden: false });
  assert.equal((await get('/api/transactions?q=TESTHIDE')).body.total, 2, 'back');
  assert.equal((await get('/api/transactions?hidden=1&q=TESTHIDE')).body.total, 0);

  const odd = (await get('/api/transactions?q=TESTLEARN')).body.transactions;
  await post('/api/transactions/bulk', { ids: odd.map((t) => t.id), category: 'Pets' });
  const offered = async () => (await get('/api/transactions?q=TESTLEARN')).body.transactions.map((t) => t.guess).filter(Boolean);
  const [offer] = await offered();
  assert.ok(offer, 'two rows moved at once count as two corrections, and the row itself makes the offer');
  assert.equal(offer.category, 'Pets');
  assert.equal(offer.moved, 2);
  await post('/api/learning/dismiss', { merchant: offer.merchant });
  assert.deepEqual(await offered(), [], '"No" is not asked again');
});

test('a nonsense limit is rejected', async () => {
  const { status } = await get('/api/transactions?limit=-5');
  assert.equal(status, 400);
});

// ------------------------------------------------------- user categorization
test('a rule recategorizes matching history retroactively', async () => {
  const added = await post('/api/rules/add', { match: 'WHOLE FOODS', category: 'Childcare' });
  assert.equal(added.status, 200);
  const aug = added.body.dashboard.report.monthly.find((m) => m.key === '2026-08');
  assert.ok(aug.byCategory.Childcare, 'the corrected category reaches the report');
  assert.equal(aug.byCategory.Groceries, undefined);

  const removed = await post('/api/rules/remove', { id: added.body.rule.id });
  const after = removed.body.dashboard.report.monthly.find((m) => m.key === '2026-08');
  assert.ok(after.byCategory.Groceries, 'removing the rule reverts it');
});

test('an unknown category is rejected', async () => {
  const { status, body } = await post('/api/rules/add', { match: 'X', category: 'Imaginary' });
  assert.equal(status, 400);
  assert.match(body.error, /Unknown category/);
});

test('a rule with nothing to match on is rejected', async () => {
  const { status } = await post('/api/rules/add', { match: '  ', category: 'Dining' });
  assert.equal(status, 400);
});

test('removing a rule that does not exist is a 404', async () => {
  const { status } = await post('/api/rules/remove', { id: 'r-nope' });
  assert.equal(status, 404);
});

test('a single transaction can be recategorized and reverted', async () => {
  const { body: list } = await get('/api/transactions?q=CHIPOTLE');
  const { body: all } = await get('/api/transactions?limit=50');
  const target = all.transactions.find((t) => t.description.includes('WHOLE FOODS'));
  assert.ok(target);

  const set = await post('/api/transactions/categorize', { id: target.id, category: 'Pets' });
  assert.equal(set.status, 200);
  const changed = set.body.dashboard.recentTransactions.find((t) => t.id === target.id);
  assert.equal(changed.category, 'Pets');

  const cleared = await post('/api/transactions/categorize', { id: target.id, category: null });
  const reverted = cleared.body.dashboard.recentTransactions.find((t) => t.id === target.id);
  assert.equal(reverted.category, 'Groceries');
  void list;
});

test('recategorizing an unknown transaction is a 404', async () => {
  const { status } = await post('/api/transactions/categorize', { id: 'ghost', category: 'Dining' });
  assert.equal(status, 404);
});

// ----------------------------------------------------------------- cleanup
test('a cleanup decision validates its status', async () => {
  const { status, body } = await post('/api/cleanup/decide', { id: 'x', status: 'banana' });
  assert.equal(status, 400);
  assert.match(body.error, /status must be one of/);
});

test('a cleanup decision needs an id', async () => {
  const { status } = await post('/api/cleanup/decide', { status: 'queued' });
  assert.equal(status, 400);
});

// ---------------------------------------------------------------- accounts
test('removing an account that does not exist is a 404', async () => {
  const { status } = await post('/api/accounts/remove', { accountId: 'ghost' });
  assert.equal(status, 404);
});

test('syncing with nothing connected is a 409, not a 400', async () => {
  const { status, body } = await post('/api/simplefin/sync', {});
  assert.equal(status, 409);
  assert.match(body.error, /SimpleFIN is not connected/);
});

// ---------------------------------------------------------------- settings
test('settings round-trip and reshape the budget', async () => {
  const { body } = await post('/api/settings', { monthlyIncome: 6000, fixedExpensesOverride: 3000, savingsTarget: 500 });
  assert.equal(body.settings.monthlyIncome, 6000);
  assert.equal(body.dashboard.report.affordability.allowance, 2500);
});

test('unknown settings keys are ignored rather than stored', async () => {
  const { body } = await post('/api/settings', { attacker: 'payload' });
  assert.equal(body.settings.attacker, undefined);
});

test('a blank fixed-expense override falls back to inference', async () => {
  const { body } = await post('/api/settings', { fixedExpensesOverride: '' });
  assert.equal(body.settings.fixedExpensesOverride, null);
  assert.equal(body.dashboard.report.affordability.fixedExpensesInferred, true);
});

// ------------------------------------------------------------- persistence
test('state is written to disk and survives a reload', async () => {
  const file = path.join(TMP, 'state.json');
  assert.ok(fs.existsSync(file), 'store file exists');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.settings.monthlyIncome, 6000);
  assert.equal(onDisk.transactions.length, store.rawTransactions.length);
});

test('reads do not write to disk', async () => {
  const file = path.join(TMP, 'state.json');
  const before = fs.statSync(file).mtimeMs;
  for (let i = 0; i < 5; i++) await get('/api/dashboard');
  await get('/api/transactions');
  assert.equal(fs.statSync(file).mtimeMs, before, 'a GET used to rewrite the whole store');
});

test('concurrent mutations all survive', async () => {
  const before = (await get('/api/dashboard')).body.rules.length;
  await Promise.all(
    Array.from({ length: 10 }, (_, i) => post('/api/rules/add', { match: `BULK${i}`, category: 'Dining' })),
  );
  const after = (await get('/api/dashboard')).body.rules.length;
  assert.equal(after - before, 10, 'read-modify-write used to drop concurrent updates');

  const onDisk = JSON.parse(fs.readFileSync(path.join(TMP, 'state.json'), 'utf8'));
  assert.equal(onDisk.rules.length, after, 'and the file matches memory');
});

test('the dashboard cache invalidates when state changes', async () => {
  const a = (await get('/api/dashboard')).body;
  const b = (await get('/api/dashboard')).body;
  assert.equal(a.revision, b.revision, 'an unchanged store serves the same revision');
  await post('/api/rules/add', { match: 'CACHEBUST', category: 'Dining' });
  const c = (await get('/api/dashboard')).body;
  assert.ok(c.revision > a.revision, 'a mutation bumps the revision and rebuilds');
});

// ------------------------------------------------------------------- reset
test('reset clears transactions but keeps settings and rules', async () => {
  const { body } = await post('/api/reset', {});
  assert.equal(body.dashboard.transactionCount, 0);
  assert.equal(body.dashboard.settings.monthlyIncome, 6000);
  assert.ok(body.dashboard.rules.length > 0);
});

test('overrides pointing at deleted transactions are pruned', async () => {
  const csv = 'Date,Description,Amount\n2026-09-01,ODDBALL MERCHANT LLC,-42.00\n';
  const imported = await post('/api/import', { filename: 'prune.csv', content: csv, accountName: 'Prune' });
  const row = imported.body.dashboard.recentTransactions.find((t) => t.description.includes('ODDBALL'));
  await post('/api/transactions/categorize', { id: row.id, category: 'Pets' });
  assert.equal(Object.keys(store.state.overrides).length, 1);

  await post('/api/import/undo', {});
  assert.equal(Object.keys(store.state.overrides).length, 0, 'the override outlived its transaction');
});

test('undo skips no-op imports and reverses the last one that added rows', async () => {
  const csv = 'Date,Description,Amount\n2026-09-02,UNDO TARGET LLC,-19.00\n';
  const real = await post('/api/import', { filename: 'undo-a.csv', content: csv, accountName: 'UndoA' });
  assert.equal(real.body.added, 1);

  // Re-importing the same file adds nothing, so it must not become the target.
  const noop = await post('/api/import', { filename: 'undo-a.csv', content: csv, accountName: 'UndoA' });
  assert.equal(noop.body.added, 0);

  const undone = await post('/api/import/undo', {});
  assert.equal(undone.body.removed, 1, 'the no-op import is skipped');
});

test('the page gets the import history without the row ids, and can undo an earlier one by its time', async () => {
  const one = await post('/api/import', { filename: 'hist-a.csv', content: 'Date,Description,Amount\n2026-09-03,HISTORY ONE,-11.00\n', accountName: 'HistA' });
  await post('/api/import', { filename: 'hist-b.csv', content: 'Date,Description,Amount\n2026-09-04,HISTORY TWO,-12.00\n', accountName: 'HistB' });
  const dash = (await get('/api/dashboard')).body;
  const entry = dash.imports.find((i) => i.filename === 'hist-a.csv');
  assert.ok(entry, 'listed');
  assert.equal(entry.addedIds, undefined, 'row ids stay on the server');
  assert.equal(entry.undoable, true);
  assert.equal(entry.added, 1);

  // Not the latest: undone by the time the page was given.
  const undone = await post('/api/import/undo', { importId: one.body.importId });
  assert.equal(undone.body.removed, 1);
  assert.equal((await get('/api/transactions?q=HISTORY')).body.total, 1, 'only the older file is gone');
  assert.ok(!undone.body.dashboard.imports.some((i) => i.filename === 'hist-a.csv'));

  // Removing the account takes its imports with it: nothing is left to undo.
  const histB = undone.body.dashboard.accounts.find((a) => a.name === 'HistB');
  const removed = await post('/api/accounts/remove', { accountId: histB.id });
  assert.ok(!removed.body.dashboard.imports.some((i) => i.filename === 'hist-b.csv'));
});

test('a suggested budget can be adopted in part, at edited figures, and a bad figure saves none of it', async () => {
  // Three whole months of spending before this one, so there is a baseline.
  const now = new Date();
  const monthsBack = [1, 2, 3].map((k) => {
    const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() - k, 10));
    return d.toISOString().slice(0, 10);
  });
  const csv = ['Date,Description,Amount',
    ...monthsBack.flatMap((d) => [`${d},WHOLE FOODS MKT 10382,-310.00`, `${d},NETFLIX.COM,-17.99`])].join('\n');
  await post('/api/import', { filename: 'budget-base.csv', content: csv, accountName: 'BudgetBase' });

  const dash = (await get('/api/dashboard')).body;
  assert.equal(dash.budget.configured, false, 'starts with no budget');
  const [first, second] = dash.budgetSuggestions;
  assert.ok(first && second, 'the fixture spends in at least two categories');

  const bad = await post('/api/budget/adopt', { categories: [first.category, second.category], amounts: { [second.category]: -5 } });
  assert.equal(bad.status, 400);
  assert.equal((await get('/api/dashboard')).body.budget.configured, false, 'nothing half-saved');
  assert.equal((await post('/api/budget/adopt', { amounts: [1, 2] })).status, 400);

  const res = await post('/api/budget/adopt', { categories: [first.category, second.category], amounts: { [first.category]: 123 } });
  assert.equal(res.status, 200);
  assert.equal(res.body.adopted, 2);
  const envs = res.body.dashboard.budget.envelopes;
  assert.deepEqual(envs.map((e) => e.category).sort(), [first.category, second.category].sort(), 'only the ticked ones');
  assert.equal(envs.find((e) => e.category === first.category).budgeted, 123, 'the edited figure');
  assert.equal(envs.find((e) => e.category === second.category).budgeted, second.amount, 'the suggestion where untouched');

  for (const c of [first.category, second.category]) await post('/api/budget/remove', { category: c });
});

test('an entered cost basis is stored by ticker, checked, and can be cleared', async () => {
  assert.equal((await post('/api/portfolio/basis', { cost: 10 })).status, 400, 'needs a ticker');
  assert.equal((await post('/api/portfolio/basis', { symbol: 'gold', cost: -1 })).status, 400);
  const set = await post('/api/portfolio/basis', { symbol: 'gold', cost: '6000' });
  assert.equal(set.status, 200);
  assert.equal(set.body.cost, 6000, 'kept under the ticker, whatever its case');
  const cleared = await post('/api/portfolio/basis', { symbol: 'GOLD', cost: null });
  assert.equal(cleared.body.cost, null);
});

// Last in the file: switching books replaces the server's store, and the
// `store` imported at the top of this file is the one it started with.
test('sample data opens beside your own books and closes back to them, untouched', async () => {
  // "Try it with sample data" used to answer "Restart with: npm run demo".
  const own = (await get('/api/transactions?limit=1')).body.total;
  const open = await post('/api/sample/open', {});
  assert.equal(open.status, 200);
  assert.equal(open.body.dashboard.sample, true, 'the page can say it is made up');
  assert.ok(open.body.dashboard.transactionCount > 500, 'two years of made-up activity');
  const books = (await get('/api/profiles')).body;
  assert.equal(books.active.id, 'sample-data');

  const again = await post('/api/sample/open', {});
  assert.equal(again.body.dashboard.transactionCount, open.body.dashboard.transactionCount, 'opened twice, filled once');

  const close = await post('/api/sample/close', {});
  assert.equal(close.body.dashboard.sample, false);
  assert.equal((await get('/api/profiles')).body.active.id, 'default');
  assert.equal((await get('/api/transactions?limit=1')).body.total, own, 'your own rows, as they were');
});

test('Undo puts back exactly what a change touched, once, and leaves later changes alone', async () => {
  const { body: all } = await get('/api/transactions?limit=50');
  const [a, b] = all.transactions.filter((t) => t.amount < 0).slice(0, 2);
  const categoryOf = async (id) => (await get('/api/transactions?limit=50')).body.transactions.find((t) => t.id === id).category;
  const wasA = await categoryOf(a.id);

  const first = await post('/api/transactions/categorize', { id: a.id, category: 'Pets' });
  assert.ok(first.body.undo, 'a change hands back an undo token');
  const { normalizeMerchant } = await import('../server/util.js');
  const learned = async () => (await import('../server/index.js')).store.state.corrections?.[normalizeMerchant(a.merchant)]?.Pets;
  assert.equal(await learned(), 1, 'the change taught the learner');
  // A second, unrelated change made after the first.
  await post('/api/transactions/categorize', { id: b.id, category: 'Travel' });

  const undone = await post('/api/undo', { token: first.body.undo });
  assert.equal(undone.status, 200);
  assert.equal(await categoryOf(a.id), wasA, 'the first change is undone');
  assert.equal(await categoryOf(b.id), 'Travel', 'the later one is not');
  // Read through the module namespace, which follows a switch of books; the destructured store does not.
  assert.equal(await learned(), undefined, 'what it taught is forgotten too');

  const again = await post('/api/undo', { token: first.body.undo });
  assert.equal(again.status, 400, 'a token works once');
  assert.match(again.body.error, /can no longer be undone/);

  // Hiding rows, and a dismissed flag, come back the same way.
  const hide = await post('/api/transactions/bulk', { ids: [a.id, b.id], hidden: true });
  assert.equal((await get('/api/transactions?limit=50')).body.transactions.some((t) => t.id === a.id), false);
  await post('/api/undo', { token: hide.body.undo });
  assert.equal((await get('/api/transactions?limit=50')).body.transactions.some((t) => t.id === a.id), true);
  await post('/api/transactions/categorize', { id: b.id, category: null });
});

test('a budget line removed by mistake comes back with Undo', async () => {
  const dining = (res) => res.body.dashboard.budget?.envelopes?.find((e) => e.category === 'Dining');
  await post('/api/budget/set', { category: 'Dining', amount: 220, rollover: true });
  const gone = await post('/api/budget/remove', { category: 'Dining' });
  assert.equal(dining(gone), undefined);
  const back = await post('/api/undo', { token: gone.body.undo });
  assert.equal(back.status, 200);
  assert.ok(dining(back), 'Dining is budgeted again');
  assert.equal(dining(back).budgeted ?? dining(back).amount, 220);
  await post('/api/budget/remove', { category: 'Dining' });
});
