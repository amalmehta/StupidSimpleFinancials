// SimpleFIN adapter tests. Everything runs against an injected fetch, so the
// whole protocol surface is exercised without a Bridge account or network.

import test from 'node:test';
import assert from 'node:assert/strict';

import { categorize, merchantName } from '../server/analysis/categorize.js';
import { normalizeMerchant } from '../server/util.js';
import {
  claimSetupToken, fetchAccounts, syncFromSimpleFIN,
  toTransaction, toAccount, toHoldings, isoFromEpoch, accountIdFor, redact,
} from '../server/ingest/simplefin.js';

const ACCESS = 'https://alice:s3cret@bridge.simplefin.org/simplefin';
const DAY = 86400;
const AUG_3 = Date.UTC(2026, 7, 3) / 1000; // exactly UTC midnight

/** A fetch stub that records what it was called with. */
function stubFetch(responder) {
  const calls = [];
  const impl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const r = await responder(String(url), options);
    return {
      ok: r.status === undefined || (r.status >= 200 && r.status < 300),
      status: r.status ?? 200,
      text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)),
    };
  };
  impl.calls = calls;
  return impl;
}

// A Citi-style depository account and a Fidelity-style brokerage, protocol v2.
const V2_PAYLOAD = {
  errlist: [{ code: 'con.auth', msg: 'Citibank needs you to re-authenticate.', conn_id: 'conn-citi' }],
  connections: [
    { conn_id: 'conn-citi', name: 'Citibank', org_url: 'citi.com', sfin_url: 'https://bridge.simplefin.org/simplefin' },
    { conn_id: 'conn-fid', name: 'Fidelity', org_url: 'fidelity.com', sfin_url: 'https://bridge.simplefin.org/simplefin' },
  ],
  accounts: [
    {
      id: 'ACT-citi-1234',
      conn_id: 'conn-citi',
      name: 'Checking',
      currency: 'USD',
      balance: '4182.55',
      'available-balance': '4100.00',
      'balance-date': AUG_3,
      transactions: [
        { id: 'T1', posted: AUG_3, amount: '-84.20', description: 'WHOLE FOODS MKT 10382' },
        { id: 'T2', posted: AUG_3, amount: '2665.40', description: 'NORTHWIND PAYROLL' },
        { id: 'T3', posted: 0, transacted_at: AUG_3 + 3 * DAY, amount: '-17.99', description: 'NETFLIX.COM', pending: true },
      ],
    },
    {
      id: 'ACT-fid-9876',
      conn_id: 'conn-fid',
      name: 'Individual Brokerage',
      currency: 'USD',
      balance: '152300.10',
      'balance-date': AUG_3,
      transactions: [
        { id: 'F1', posted: AUG_3, amount: '-5000.00', description: 'PURCHASE VTSAX' },
      ],
      // Undocumented and unofficial — read defensively.
      holdings: [
        { id: 'H1', symbol: 'VTSAX', description: 'Vanguard Total Stock', shares: '420.5', market_value: '98000.10', cost_basis: '70000.00' },
        { id: 'H2', symbol: 'FXAIX', description: 'Fidelity 500 Index', shares: '300', market_value: '54300.00', cost_basis: '41000.00' },
      ],
    },
  ],
};

// ------------------------------------------------------------------ claiming
test('a Setup Token is base64-decoded and POSTed to its claim URL', async () => {
  const token = Buffer.from('https://bridge.simplefin.org/simplefin/claim/abc123').toString('base64');
  const fetchImpl = stubFetch(() => ({ body: ACCESS }));
  const url = await claimSetupToken(token, { fetchImpl });

  assert.equal(url, ACCESS);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, 'https://bridge.simplefin.org/simplefin/claim/abc123');
  assert.equal(fetchImpl.calls[0].options.method, 'POST');
});

test('a Setup Token that was already claimed explains itself', async () => {
  const token = Buffer.from('https://bridge.simplefin.org/simplefin/claim/used').toString('base64');
  const fetchImpl = stubFetch(() => ({ status: 403, body: 'Forbidden' }));
  await assert.rejects(
    () => claimSetupToken(token, { fetchImpl }),
    /single-use/,
  );
});

test('something that is not a token is rejected before any request', async () => {
  const fetchImpl = stubFetch(() => ({ body: ACCESS }));
  await assert.rejects(() => claimSetupToken('hello world', { fetchImpl }), /https claim URL/);
  await assert.rejects(() => claimSetupToken('', { fetchImpl }), /Paste the Setup Token/);
  assert.equal(fetchImpl.calls.length, 0);
});

// ------------------------------------------------------------------ fetching
test('credentials move from the URL into an Authorization header', async () => {
  const fetchImpl = stubFetch(() => ({ body: V2_PAYLOAD }));
  await fetchAccounts({ accessUrl: ACCESS, fetchImpl });

  const { url, options } = fetchImpl.calls[0];
  assert.ok(!url.includes('s3cret'), 'the password must not travel in the URL');
  assert.ok(url.startsWith('https://bridge.simplefin.org/simplefin/accounts?'));
  assert.equal(options.headers.authorization, `Basic ${Buffer.from('alice:s3cret').toString('base64')}`);
});

test('query parameters are passed through as the spec defines them', async () => {
  const fetchImpl = stubFetch(() => ({ body: V2_PAYLOAD }));
  await fetchAccounts({ accessUrl: ACCESS, startDate: 1700000000, endDate: 1800000000, pending: true, balancesOnly: true, fetchImpl });
  const q = new URL(fetchImpl.calls[0].url).searchParams;
  assert.equal(q.get('start-date'), '1700000000');
  assert.equal(q.get('end-date'), '1800000000');
  assert.equal(q.get('pending'), '1');
  assert.equal(q.get('balances-only'), '1');
  assert.equal(q.get('version'), '2');
});

test('bad credentials produce a reconnect instruction, not a raw 403', async () => {
  const fetchImpl = stubFetch(() => ({ status: 403, body: 'nope' }));
  await assert.rejects(() => fetchAccounts({ accessUrl: ACCESS, fetchImpl }), /fresh Setup Token/);
});

test('a non-JSON reply fails with its content, not a parse crash', async () => {
  const fetchImpl = stubFetch(() => ({ body: '<html>maintenance</html>' }));
  await assert.rejects(() => fetchAccounts({ accessUrl: ACCESS, fetchImpl }), /was not JSON/);
});

test('v2 errlist and connections are parsed', async () => {
  const fetchImpl = stubFetch(() => ({ body: V2_PAYLOAD }));
  const { errors, connections } = await fetchAccounts({ accessUrl: ACCESS, fetchImpl });
  assert.equal(connections.length, 2);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'con.auth');
  assert.equal(errors[0].connectionId, 'conn-citi');
  assert.match(errors[0].message, /re-authenticate/);
});

test('v1 payloads still parse: plain-string errors and a per-account org', async () => {
  const v1 = {
    errors: ['Connection to Citibank failed'],
    accounts: [{
      id: 'ACT-1', org: { name: 'Citibank', domain: 'citi.com' }, name: 'Checking',
      currency: 'USD', balance: '100.00', 'balance-date': AUG_3,
      transactions: [{ id: 'T1', posted: AUG_3, amount: '-10.00', description: 'CHIPOTLE 2281' }],
    }],
  };
  const fetchImpl = stubFetch(() => ({ body: v1 }));
  const { errors, accounts } = await fetchAccounts({ accessUrl: ACCESS, fetchImpl });
  assert.equal(errors[0].message, 'Connection to Citibank failed');
  assert.equal(toAccount(accounts[0], []).name, 'Citibank · Checking');
});

// ------------------------------------------------------------------- mapping
test('a UTC-midnight timestamp is read as that date, not shifted by timezone', () => {
  // Converting UTC midnight into local time west of Greenwich lands on the
  // previous day, which would move transactions into the wrong month.
  assert.equal(isoFromEpoch(AUG_3), '2026-08-03');
});

test('a real timestamp is read in local time', () => {
  const noonLocal = new Date(2026, 7, 3, 12, 30).getTime() / 1000;
  assert.equal(isoFromEpoch(noonLocal), '2026-08-03');
});

test('SimpleFIN signs deposits positive, which needs no inversion', () => {
  const acct = V2_PAYLOAD.accounts[0];
  const spend = toTransaction(acct, acct.transactions[0], 'sfin-x');
  const income = toTransaction(acct, acct.transactions[1], 'sfin-x');
  assert.equal(spend.amount, -84.2);
  assert.equal(spend.category, 'Groceries');
  assert.equal(income.amount, 2665.4);
  assert.equal(income.category, 'Income');
});

test('a pending transaction falls back to when it was transacted', () => {
  const acct = V2_PAYLOAD.accounts[0];
  const pending = toTransaction(acct, acct.transactions[2], 'sfin-x');
  assert.equal(pending.pending, true);
  assert.equal(pending.date, isoFromEpoch(AUG_3 + 3 * DAY), 'posted was 0, so transacted_at is used');
});

test('transaction ids are stable across syncs', () => {
  const acct = V2_PAYLOAD.accounts[0];
  const a = toTransaction(acct, acct.transactions[0], 'sfin-x');
  const b = toTransaction(acct, acct.transactions[0], 'sfin-x');
  assert.equal(a.id, b.id, 're-syncing the same row must not duplicate it');
});

test('account ids come from SimpleFIN ids, so a rename does not fragment history', () => {
  const renamed = { ...V2_PAYLOAD.accounts[0], name: 'Everyday Checking (renamed)' };
  assert.equal(accountIdFor(V2_PAYLOAD.accounts[0]), accountIdFor(renamed));
  assert.equal(accountIdFor(renamed), 'sfin-conn-citi-act-citi-1234');
});

test('account ids are scoped by connection, because the spec only promises uniqueness within one', () => {
  // Two institutions can each call an account "1". Keying on the bare id
  // merged them into a single account and mixed two banks' transactions.
  const a = { id: '1', conn_id: 'conn-citi', name: 'Checking' };
  const b = { id: '1', conn_id: 'conn-fid', name: 'Brokerage' };
  assert.notEqual(accountIdFor(a), accountIdFor(b));

  const ta = toTransaction(a, { id: '100', posted: AUG_3, amount: '-10.00', description: 'COFFEE' }, 'x');
  const tb = toTransaction(b, { id: '100', posted: AUG_3, amount: '-99.00', description: 'DIVIDEND' }, 'y');
  assert.notEqual(ta.id, tb.id, 'a Transaction id is only unique within its Account');
});

test('v1 payloads without conn_id scope on the organization instead', () => {
  assert.notEqual(
    accountIdFor({ id: '1', org: { domain: 'citi.com' } }),
    accountIdFor({ id: '1', org: { domain: 'fidelity.com' } }),
  );
});

test('a transaction with no id is dropped rather than collapsing into one row', () => {
  const acct = V2_PAYLOAD.accounts[0];
  assert.equal(toTransaction(acct, { posted: AUG_3, amount: '-1.00', description: 'A' }, 'x'), null);
  assert.equal(toTransaction(acct, { id: '', posted: AUG_3, amount: '-2.00', description: 'B' }, 'x'), null);
});

test('a brokerage account carries its holdings through', () => {
  const fid = toAccount(V2_PAYLOAD.accounts[1], V2_PAYLOAD.connections);
  assert.equal(fid.name, 'Fidelity · Individual Brokerage');
  assert.equal(fid.type, 'investment');
  assert.equal(fid.holdings.length, 2);
  assert.equal(fid.holdings[0].symbol, 'VTSAX');
  assert.equal(fid.holdings[0].shares, 420.5);
  assert.equal(fid.holdingsValue, 152300.1);
});

test('missing or malformed holdings never break a sync', () => {
  assert.deepEqual(toHoldings({}), []);
  assert.deepEqual(toHoldings({ holdings: 'not-an-array' }), []);
  // Holdings are undocumented; an entry with nothing identifying is dropped.
  assert.deepEqual(toHoldings({ holdings: [{ shares: '1' }] }), []);
  const partial = toHoldings({ holdings: [{ symbol: 'AAPL' }] });
  assert.equal(partial.length, 1);
  assert.equal(partial[0].marketValue, null);
});

test('a bank account is not labelled an investment account', () => {
  const citi = toAccount(V2_PAYLOAD.accounts[0], V2_PAYLOAD.connections);
  assert.equal(citi.type, 'simplefin');
  assert.equal(citi.holdingsValue, null);
  assert.equal(citi.balance, 4182.55);
  assert.equal(citi.organization, 'Citibank');
});

// ---------------------------------------------------------------------- sync
test('a first sync asks for two years of history', async () => {
  const fetchImpl = stubFetch(() => ({ body: V2_PAYLOAD }));
  const now = Date.UTC(2026, 9, 20);
  await syncFromSimpleFIN({ since: null, accessUrl: ACCESS, fetchImpl, now });
  const start = Number(new URL(fetchImpl.calls[0].url).searchParams.get('start-date'));
  const days = (now / 1000 - start) / DAY;
  assert.ok(Math.abs(days - 730) < 1, `expected ~730 days, got ${days}`);
});

test('an incremental sync re-fetches a week of overlap', async () => {
  const fetchImpl = stubFetch(() => ({ body: V2_PAYLOAD }));
  const now = Date.UTC(2026, 9, 20);
  await syncFromSimpleFIN({ since: '2026-10-18', accessUrl: ACCESS, fetchImpl, now });
  const start = Number(new URL(fetchImpl.calls[0].url).searchParams.get('start-date'));
  // Banks amend and backdate, so the window reaches back past the last sync.
  assert.equal(start, Date.UTC(2026, 9, 18) / 1000 - 7 * DAY);
});

test('sync maps every account and transaction and reports connection errors', async () => {
  const fetchImpl = stubFetch(() => ({ body: V2_PAYLOAD }));
  const out = await syncFromSimpleFIN({ accessUrl: ACCESS, fetchImpl, now: Date.UTC(2026, 9, 20) });

  assert.equal(out.accounts.length, 2);
  assert.equal(out.transactions.length, 4);
  assert.deepEqual(out.connections.map((c) => c.name), ['Citibank', 'Fidelity']);
  assert.equal(out.errors.length, 1, 'a bank needing re-auth must not be swallowed');
  assert.ok(out.transactions.every((t) => t.source === 'simplefin'));
  // Transactions are attributed to the right account.
  const fidRows = out.transactions.filter((t) => t.accountId === 'sfin-conn-fid-act-fid-9876');
  assert.equal(fidRows.length, 1);
});

test('pending transactions are excluded unless asked for', async () => {
  const fetchImpl = stubFetch(() => ({ body: V2_PAYLOAD }));
  await syncFromSimpleFIN({ accessUrl: ACCESS, fetchImpl, now: Date.now() });
  assert.equal(new URL(fetchImpl.calls[0].url).searchParams.get('pending'), null);

  const withPending = stubFetch(() => ({ body: V2_PAYLOAD }));
  await syncFromSimpleFIN({ accessUrl: ACCESS, fetchImpl: withPending, pending: true, now: Date.now() });
  assert.equal(new URL(withPending.calls[0].url).searchParams.get('pending'), '1');
});

test('syncing without a connection fails clearly', async () => {
  await assert.rejects(
    () => syncFromSimpleFIN({ accessUrl: null, fetchImpl: stubFetch(() => ({ body: {} })) }),
    /not connected/,
  );
});

// -------------------------------------------------------------------- safety
test('the access URL password is redacted everywhere it could surface', () => {
  assert.equal(redact(ACCESS), 'https://***:***@bridge.simplefin.org/simplefin');
  assert.match(redact(`failed fetching ${ACCESS}/accounts`), /\*\*\*:\*\*\*@/);
  assert.ok(!redact(`error at ${ACCESS}`).includes('s3cret'));
});

test('a network failure is reported without leaking the URL', async () => {
  const fetchImpl = async () => { throw new Error(`connect ECONNREFUSED ${ACCESS}`); };
  await assert.rejects(
    () => fetchAccounts({ accessUrl: ACCESS, fetchImpl }),
    (err) => !err.message.includes('s3cret') && /Could not reach/.test(err.message),
  );
});

// ---------------------------------------------------------------------------
// End-to-end through the real HTTP routes, against a stand-in Bridge. This
// covers what the unit tests above cannot: the store writes, balance refresh,
// undo, and that a second sync adds nothing.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('syncing through the API stores accounts, transactions and holdings', async (t) => {
  // A stand-in SimpleFIN Bridge.
  let served = structuredClone(V2_PAYLOAD);
  let requests = 0;
  let delayMs = 0;
  const bridge = http.createServer((req, res) => {
    requests++;
    if (req.headers.authorization !== `Basic ${Buffer.from('alice:s3cret').toString('base64')}`) {
      res.writeHead(403).end('forbidden');
      return;
    }
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(served));
    }, delayMs);
  });
  await new Promise((r) => bridge.listen(0, '127.0.0.1', r));
  const bridgePort = bridge.address().port;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-sfin-'));
  process.env.SSF_DATA_DIR = dir;
  delete process.env.SIMPLEFIN_ACCESS_URL;
  // Write the credential the way a real claim would, so disconnect is exercised.
  fs.writeFileSync(path.join(dir, 'simplefin-access'), `http://alice:s3cret@127.0.0.1:${bridgePort}/simplefin\n`, { mode: 0o600 });
  process.env.SSF_MODE = 'live';
  process.env.SSF_NO_LISTEN = '1';
  process.env.SSF_QUIET = '1';

  // Fresh module graph so the server picks up this data dir.
  const { server, scheduler } = await import(`../server/index.js?sfin=${Date.now()}`);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => bridge.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const post = async (p, body) => {
    const res = await fetch(base + p, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const get = async (p) => (await fetch(base + p)).json();

  // --- status reflects the configured access URL
  assert.equal((await get('/api/simplefin/status')).connected, true);
  assert.equal((await get('/api/health')).simplefin, true);

  // --- first sync
  const first = await post('/api/simplefin/sync', { full: true });
  assert.equal(first.status, 200);
  assert.equal(first.body.added, 4);
  assert.equal(first.body.accounts.length, 2);
  assert.equal(first.body.errors.length, 1, 'the Citi re-auth error is surfaced, not swallowed');

  const dash = await get('/api/dashboard');
  assert.equal(dash.transactionCount, 4);
  const fid = dash.accounts.find((a) => a.id === 'sfin-conn-fid-act-fid-9876');
  assert.equal(fid.name, 'Fidelity · Individual Brokerage');
  assert.equal(fid.balance, 152300.1);
  assert.equal(fid.holdings.length, 2);
  assert.equal(fid.holdingsValue, 152300.1);
  assert.equal(dash.simplefin.connected, true);
  assert.equal(dash.simplefin.errors.length, 1);

  // --- a second sync of unchanged data adds nothing
  const second = await post('/api/simplefin/sync', {});
  assert.equal(second.body.added, 0, 'stable ids mean a re-sync is idempotent');
  assert.equal((await get('/api/dashboard')).transactionCount, 4);

  // --- new activity and a moved balance are picked up
  served.accounts[0].balance = '4000.00';
  served.accounts[0].transactions.push({ id: 'T4', posted: AUG_3 + DAY, amount: '-31.19', description: 'CHIPOTLE 2281' });
  const third = await post('/api/simplefin/sync', { full: true });
  assert.equal(third.body.added, 1);
  const refreshed = (await get('/api/dashboard')).accounts.find((a) => a.id === 'sfin-conn-citi-act-citi-1234');
  assert.equal(refreshed.balance, 4000, 'balances refresh in place');

  // --- an amended amount is applied, not ignored
  served.accounts[0].transactions[0].amount = '-92.00'; // a tip was added
  const amendedSync = await post('/api/simplefin/sync', { full: true });
  assert.equal(amendedSync.body.updated, 1, 'the overlap window exists to catch exactly this');
  assert.equal(amendedSync.body.added, 0);
  const amendedRow = (await get('/api/dashboard')).recentTransactions.find((t) => t.description.includes('WHOLE FOODS'));
  assert.equal(amendedRow.amount, -92, 'the stored row was corrected in place');

  // --- your name and type for an account survive the next sync, and the
  //     background sync refreshes balances as the button does (it used to
  //     write rows only, so every balance stayed at the first sync's figure)
  const renamed = await post('/api/accounts/update', { accountId: fid.id, name: 'Joint brokerage', kind: 'retirement' });
  assert.equal(renamed.status, 200);
  assert.equal((await post('/api/accounts/update', { accountId: fid.id, kind: 'spaceship' })).status, 400);
  assert.equal((await post('/api/accounts/update', { accountId: 'nope', name: 'x' })).status, 404);
  served.accounts.find((a) => a.id === 'ACT-fid-9876').balance = '160000.00';
  const background = await scheduler.run();
  assert.equal(background.provider, 'simplefin');
  const after = (await get('/api/dashboard')).accounts.find((a) => a.id === fid.id);
  assert.equal(after.balance, 160000, 'a background sync refreshes the balance');
  assert.equal(after.name, 'Joint brokerage', 'and keeps your name for the account');
  assert.equal(after.kind, 'retirement', 'and the type you chose');
  assert.equal(after.originalName, 'Fidelity · Individual Brokerage', 'the bank\'s name is kept to show and to go back to');
  const reverted = await post('/api/accounts/update', { accountId: fid.id, name: '' });
  assert.equal(reverted.body.account.name, 'Fidelity · Individual Brokerage');

  // --- two syncs at once: the second is refused, not run twice
  delayMs = 300;
  const [first2, second2] = await Promise.all([
    post('/api/simplefin/sync', {}),
    new Promise((r) => setTimeout(() => r(post('/api/simplefin/sync', {})), 40)),
  ]);
  delayMs = 0;
  const statuses = [first2.status, second2.status].sort();
  assert.deepEqual(statuses, [200, 409], 'one ran, one was refused');
  const refused = [first2, second2].find((r) => r.status === 409);
  assert.match(refused.body.error, /already running/);

  // --- undo reverses the most recent import that actually added rows, not the
  //     no-op syncs that followed it
  const undone = await post('/api/import/undo', {});
  assert.equal(undone.body.removed, 1);

  // --- disconnect, keeping the data
  const off = await post('/api/simplefin/disconnect', { removeData: false });
  assert.equal(off.body.dashboard.simplefin.connected, false);
  assert.ok(off.body.dashboard.transactionCount > 0, 'history is kept unless asked otherwise');
  assert.ok(requests > 0);
  assert.equal((await get('/api/simplefin/status')).connected, false);
});

test('an access URL supplied by the environment cannot be silently disconnected', async () => {
  const prev = process.env.SIMPLEFIN_ACCESS_URL;
  process.env.SIMPLEFIN_ACCESS_URL = ACCESS;
  try {
    const { accessUrlSource } = await import(`../server/ingest/simplefin.js?env=${Date.now()}`);
    assert.equal(accessUrlSource(), 'env', 'the route refuses rather than pretending it worked');
  } finally {
    if (prev) process.env.SIMPLEFIN_ACCESS_URL = prev;
    else delete process.env.SIMPLEFIN_ACCESS_URL;
  }
});

test('a credential file is written owner-only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-perm-'));
  const prev = process.env.SSF_DATA_DIR;
  const prevUrl = process.env.SIMPLEFIN_ACCESS_URL;
  process.env.SSF_DATA_DIR = dir;
  delete process.env.SIMPLEFIN_ACCESS_URL;
  try {
    const { writeAccessUrl, readAccessUrl, clearAccessUrl } = await import(`../server/ingest/simplefin.js?perm=${Date.now()}`);
    writeAccessUrl(ACCESS);
    const file = path.join(dir, 'simplefin-access');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'the access URL is a credential');
    assert.equal(readAccessUrl(), ACCESS);
    clearAccessUrl();
    assert.equal(readAccessUrl(), null);
  } finally {
    process.env.SSF_DATA_DIR = prev;
    if (prevUrl) process.env.SIMPLEFIN_ACCESS_URL = prevUrl;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a claim URL may be plain http only on loopback', async () => {
  const fetchImpl = stubFetch(() => ({ body: 'http://demo:demo@127.0.0.1:4455/simplefin' }));
  const local = Buffer.from('http://127.0.0.1:4455/simplefin/claim/abc').toString('base64');
  assert.ok(await claimSetupToken(local, { fetchImpl }), 'a local bridge is reachable over http');

  const remote = Buffer.from('http://bridge.example.com/claim/abc').toString('base64');
  await assert.rejects(() => claimSetupToken(remote, { fetchImpl }), /https claim URL/,
    'plain http to a remote host would downgrade the connection');
});

test('buying a fund is a transfer, not spending', () => {
  const fid = V2_PAYLOAD.accounts[1]; // has holdings
  const buy = toTransaction(fid, { id: 'x', posted: AUG_3, amount: '-5000.00', description: 'PURCHASE VTSAX' }, 'sfin-fid');
  assert.equal(buy.category, 'Savings', 'a $5,000 fund purchase must not read as discretionary spend');

  const sell = toTransaction(fid, { id: 'y', posted: AUG_3, amount: '2500.00', description: 'SOLD 10 FXAIX' }, 'sfin-fid');
  assert.equal(sell.category, 'Savings');

  const reinvest = toTransaction(fid, { id: 'z', posted: AUG_3, amount: '-120.00', description: 'DIVIDEND REINVESTMENT' }, 'sfin-fid');
  assert.equal(reinvest.category, 'Savings');

  const dividend = toTransaction(fid, { id: 'd', posted: AUG_3, amount: '182.44', description: 'DIVIDEND RECEIVED VTI' }, 'sfin-fid');
  assert.equal(dividend.category, 'Savings', 'a dividend in a brokerage stays invested, as in a Fidelity file');
});

test('interest in an ordinary bank account is still income', () => {
  const citi = V2_PAYLOAD.accounts[0]; // no holdings
  const interest = toTransaction(citi, { id: 'i', posted: AUG_3, amount: '4.12', description: 'INTEREST PAID' }, 'sfin-citi');
  assert.equal(interest.category, 'Income');
});

test('securities wording does not hijack ordinary card descriptions', () => {
  const citi = V2_PAYLOAD.accounts[0]; // no holdings
  const pos = toTransaction(citi, { id: 'p', posted: AUG_3, amount: '-42.10', description: 'POS PURCHASE WHOLE FOODS MKT' }, 'sfin-citi');
  assert.equal(pos.category, 'Groceries', 'a card purchase in a bank account is still spending');
});

test('fund purchases are excluded from the spend total', async () => {
  const { buildReport } = await import('../server/analysis/report.js');
  const fid = V2_PAYLOAD.accounts[1];
  const rows = [
    toTransaction(fid, { id: 'b', posted: Date.now() / 1000, amount: '-5000.00', description: 'PURCHASE VTSAX' }, 'sfin-fid'),
    toTransaction(V2_PAYLOAD.accounts[0], { id: 'c', posted: Date.now() / 1000, amount: '-40.00', description: 'CHIPOTLE 2281' }, 'sfin-citi'),
  ];
  const report = buildReport(rows, {}, new Date().toISOString().slice(0, 10));
  assert.equal(report.thisMonth.spend, 40, 'only the burrito counts');
});

test('rows synced under the old id scheme are dropped so a re-sync restores them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-mig-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    // A store written before ids carried their connection.
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 1, revision: 5,
      settings: {}, alertState: {}, cleanup: {}, rules: [], imports: [],
      overrides: { old1: 'Pets' },
      accounts: [
        { id: 'sfin-act-citi-1234', name: 'Citibank · Checking' },
        { id: 'everyday-checking', name: 'Everyday Checking' },
      ],
      transactions: [
        { id: 'old1', accountId: 'sfin-act-citi-1234', date: '2026-08-03', description: 'WHOLE FOODS', amount: -84.2, source: 'simplefin' },
        { id: 'keep1', accountId: 'everyday-checking', date: '2026-08-03', description: 'RENT', amount: -2150, source: 'csv' },
      ],
      simplefin: { lastSync: '2026-08-03' },
    }));

    const { Store } = await import(`../server/store.js?mig=${Date.now()}`);
    const store = new Store('live');

    assert.equal(store.rawTransactions.length, 1, 'the stale synced row is gone');
    assert.equal(store.rawTransactions[0].id, 'keep1', 'the imported statement is untouched');
    assert.ok(!store.accounts.some((a) => a.id.startsWith('sfin-')), 'and its account with it');
    assert.equal(store.state.simplefin.lastSync, null, 'the watermark is cleared so the next sync is full');
    assert.equal(Object.keys(store.state.overrides).length, 0, 'orphaned overrides are pruned');
    assert.equal(store.state.syncSchema, 2);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('housing is re-read once as whole words, from a version-2 store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules3-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, rulesVersion: 2, revision: 5,
      settings: {}, alertState: {}, rules: [], imports: [],
      overrides: { kept: 'Housing' },
      accounts: [{ id: 'chk', name: 'Checking' }],
      transactions: [
        { id: 'car', accountId: 'chk', date: '2026-08-03', description: 'RENTAL CAR HERTZ', merchant: 'RENTAL CAR HERTZ', amount: -240, category: 'Housing', source: 'csv' },
        { id: 'zelle', accountId: 'chk', date: '2026-08-03', description: 'ZELLE PAYMENT TO OAKWOOD MGMT', merchant: 'ZELLE TO OAKWOOD', amount: -1950, category: 'Transfer', source: 'csv' },
        { id: 'bins', accountId: 'chk', date: '2026-08-04', description: 'WASTE MGMT 123', merchant: 'WASTE MGMT', amount: -40, category: 'Housing', source: 'csv' },
        { id: 'friend', accountId: 'chk', date: '2026-08-05', description: 'ZELLE PAYMENT TO JANE DOE', merchant: 'ZELLE TO JANE DOE', amount: -30, category: 'Transfer', source: 'csv' },
        { id: 'kept', accountId: 'chk', date: '2026-08-06', description: 'RENTAL CAR HERTZ', merchant: 'RENTAL CAR HERTZ', amount: -90, category: 'Housing', source: 'csv' },
        { id: 'plaid', accountId: 'chk', date: '2026-08-07', description: 'RENTAL CAR HERTZ', merchant: 'RENTAL CAR HERTZ', amount: -90, category: 'Housing', source: 'plaid' },
      ],
    }));
    const { Store } = await import(`../server/store.js?rules3=${Date.now()}`);
    const by = Object.fromEntries(new Store('live').state.transactions.map((t) => [t.id, t.category]));
    assert.equal(by.car, 'Travel', 'RENTAL CAR is not rent');
    assert.equal(by.zelle, 'Housing', 'rent paid by Zelle is rent, not a transfer');
    assert.equal(by.bins, 'Utilities');
    assert.equal(by.friend, 'Transfer', 'a payment to a person is still unknowable');
    assert.equal(by.kept, 'Housing', 'a category chosen by hand is kept');
    assert.equal(by.plaid, 'Housing', "the provider's category is the provider's");
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rows stored under the old rules are re-read once, leaving hand-made choices alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5,
      settings: {}, alertState: {}, rules: [], imports: [],
      overrides: { mine: 'Income' },
      aliases: { 'NETFLIX COM LOS': 'Netflix' },
      corrections: { 'NETFLIX COM LOS': { Entertainment: 2 } },
      cleanup: { c1: { status: 'cancelled', watch: { merchants: ['NETFLIX COM LOS'] } } },
      accounts: [
        { id: 'card', name: 'Citi card' },
        { id: 'sfin-fid', name: 'Fidelity', holdings: [{ symbol: 'VTI', value: 1000 }] },
      ],
      transactions: [
        { id: 'refund', accountId: 'card', date: '2026-08-03', description: 'AMAZON.COM REFUND', merchant: 'AMAZON COM REFUND', amount: 25, category: 'Income' },
        { id: 'mine', accountId: 'card', date: '2026-08-04', description: 'TARGET REFUND', merchant: 'TARGET REFUND', amount: 10, category: 'Income' },
        { id: 'payoff', accountId: 'card', date: '2026-08-05', description: 'ONLINE PAYMENT, THANK YOU', merchant: 'ONLINE THANK YOU', amount: 1250, category: 'Income' },
        { id: 'div', accountId: 'sfin-fid', date: '2026-08-06', description: 'DIVIDEND RECEIVED VTI', merchant: 'DIVIDEND RECEIVED VTI', amount: 182.44, category: 'Income' },
        { id: 'pay', accountId: 'card', date: '2026-08-07', description: 'ACH CREDIT NORTHWIND PAYROLL', merchant: 'NORTHWIND PAYROLL', amount: 3000, category: 'Income' },
        { id: 'flix', accountId: 'card', date: '2026-08-08', description: 'NETFLIX.COM LOS GATOS CA', merchant: 'NETFLIX COM LOS', amount: -17.99, category: 'Entertainment' },
        { id: 'named', accountId: 'card', date: '2026-08-09', description: 'BLUE BOTTLE SAN FRANCISCO CA', merchant: 'MY COFFEE', amount: -6, category: 'Dining' },
      ],
    }));

    const { Store } = await import(`../server/store.js?rules=${Date.now()}`);
    const store = new Store('live');
    const by = Object.fromEntries(store.state.transactions.map((t) => [t.id, t]));

    assert.equal(by.refund.category, 'Shopping', 'a refund goes back to what it refunded');
    assert.equal(by.mine.category, 'Income', 'a category you chose by hand is kept');
    assert.equal(by.payoff.category, 'Transfer', 'a card payment is not pay');
    assert.equal(by.div.category, 'Savings', 'a brokerage dividend stays invested');
    assert.equal(by.pay.category, 'Income', 'pay is still pay');
    assert.equal(by.flix.merchant, 'NETFLIX COM', 'the town is gone');
    assert.equal(by.named.merchant, 'MY COFFEE', 'a name that was chosen is kept');
    assert.equal(by.flix.id, 'flix', 'ids never change');
    assert.deepEqual(store.state.aliases, { 'NETFLIX COM': 'Netflix' }, 'your name for it follows');
    assert.deepEqual(store.state.cleanup.c1.watch.merchants, ['NETFLIX COM'], 'so does the cancellation watch');
    assert.deepEqual(store.state.corrections, { 'NETFLIX COM': { Entertainment: 2 } });
    assert.equal(store.state.rulesVersion, 21);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an amended transaction is applied on the next sync', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-amend-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const { Store } = await import(`../server/store.js?amend=${Date.now()}`);
    const store = new Store('live');
    const acct = V2_PAYLOAD.accounts[0];
    const first = toTransaction(acct, { id: 'T9', posted: AUG_3, amount: '-84.20', description: 'RESTAURANT' }, 'sfin-x');
    store.addTransactions([first], { id: 'sfin-x', name: 'X' });

    // The restaurant adds a tip; the Bridge re-serves the same id, amended.
    // This is exactly what the week of overlap is fetched for.
    const amended = toTransaction(acct, { id: 'T9', posted: AUG_3, amount: '-101.04', description: 'RESTAURANT' }, 'sfin-x');
    const r = store.addTransactions([amended], { id: 'sfin-x', name: 'X' });

    assert.equal(r.updated, 1);
    assert.equal(r.added, 0);
    assert.equal(store.rawTransactions.length, 1, 'amended, not duplicated');
    assert.equal(store.rawTransactions[0].amount, -101.04);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a non-USD account is reported rather than silently mis-totalled', async () => {
  const gbp = {
    connections: [{ conn_id: 'c-uk', name: 'Monzo', org_url: 'monzo.com' }],
    accounts: [{
      id: 'uk-1', conn_id: 'c-uk', name: 'Current', currency: 'GBP',
      balance: '1500.00', 'balance-date': AUG_3,
      transactions: [{ id: 'g1', posted: AUG_3, amount: '-50.00', description: 'TESCO' }],
    }],
  };
  const fetchImpl = stubFetch(() => ({ body: gbp }));
  const out = await syncFromSimpleFIN({ accessUrl: ACCESS, fetchImpl, now: Date.now() });

  assert.equal(out.warnings.length, 1);
  assert.equal(out.warnings[0].code, 'currency.mixed');
  assert.match(out.warnings[0].message, /not converted/);
  assert.equal(out.transactions[0].currency, 'GBP', 'the row carries its own currency');
});

test('connections report their own health', async () => {
  const fetchImpl = stubFetch(() => ({ body: V2_PAYLOAD }));
  const out = await syncFromSimpleFIN({ accessUrl: ACCESS, fetchImpl, now: Date.now() });
  const citi = out.connections.find((c) => c.id === 'conn-citi');
  const fid = out.connections.find((c) => c.id === 'conn-fid');
  assert.equal(citi.healthy, false, 'Citi reported a re-auth error');
  assert.equal(fid.healthy, true);
});

test('a stalled Bridge fails with a deadline instead of hanging forever', async () => {
  // A real Bridge that accepts the request and never answers. The open socket
  // is what keeps a real stalled sync alive; AbortSignal.timeout's own timer is
  // unref'd by Node, so a stub that holds nothing open lets the event loop
  // drain before the deadline fires (Node 20/22 cancel the test outright).
  const stalled = http.createServer(() => {});
  await new Promise((r) => stalled.listen(0, '127.0.0.1', r));
  const accessUrl = `http://alice:s3cret@127.0.0.1:${stalled.address().port}/simplefin`;

  // A short deadline for the test; the module reads it at load, so re-import.
  const prev = process.env.SIMPLEFIN_TIMEOUT_MS;
  process.env.SIMPLEFIN_TIMEOUT_MS = '150';

  // Nothing here holds the event loop open on its own: the stub below never
  // settles, and the timer inside AbortSignal.timeout is unref'd on Node 20
  // and 22, so the loop drained before the deadline could fire and the
  // runner failed the test with a promise still pending. A plain setTimeout
  // is ref'd, so it keeps the process alive the few hundred milliseconds
  // this needs. Node 24 does not need it; the versions CI also builds do.
  const keepAlive = setTimeout(() => {}, 10000);
  try {
    const mod = await import(`../server/ingest/simplefin.js?timeout=${Date.now()}`);
    let sawSignal = false;
    const fetchImpl = (url, options) => {
      sawSignal = !!options.signal;
      return fetch(url, options);
    };
    await assert.rejects(
      () => mod.fetchAccounts({ accessUrl, fetchImpl }),
      /did not respond within/,
    );
    assert.ok(sawSignal, 'the request carries an AbortSignal');
  } finally {
    clearTimeout(keepAlive);
    if (prev) process.env.SIMPLEFIN_TIMEOUT_MS = prev;
    else delete process.env.SIMPLEFIN_TIMEOUT_MS;
    stalled.closeAllConnections();
    await new Promise((r) => stalled.close(r));
  }
});

test('the dashboard says when nothing has been imported for a week or more', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-behind-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 11,
      settings: {}, alertState: {}, rules: [], imports: [],
      accounts: [{ id: 'chk', name: 'Chase' }],
      transactions: [
        { id: 'a', accountId: 'chk', date: '2026-12-01', description: 'NORTHWIND INC PAYROLL', merchant: 'NORTHWIND INC PAYROLL', amount: 3200, category: 'Income' },
        { id: 'b', accountId: 'chk', date: '2026-12-19', description: "TRADER JOE'S", merchant: "TRADER JOE'S", amount: -110, category: 'Groceries' },
      ],
    }));
    const { Store } = await import(`../server/store.js?behind=${Date.now()}`);
    const { buildDashboard } = await import(`../server/dashboard.js?behind=${Date.now()}`);
    const store = new Store('live');
    assert.equal(buildDashboard(store, '2026-12-22').dataBehind, null, 'three days is a normal wait');
    assert.deepEqual(buildDashboard(store, '2027-01-03').dataBehind, { through: '2026-12-19', days: 15 });
    // A download from today with nothing new in it: quiet, not behind.
    const at = store.accounts.find((a) => a.id === store.rawTransactions.findLast((t) => t.amount < 0).accountId);
    const was = { balance: at.balance, balanceDate: at.balanceDate };
    Object.assign(at, { balance: 900, balanceDate: '2027-01-02' });
    store.touch();
    assert.equal(buildDashboard(store, '2027-01-03').dataBehind, null, "the bank's own balance is a day old");
    Object.assign(at, { balance: 900, balanceDate: '2027-01-02', balanceByHand: true });
    store.touch();
    assert.equal(buildDashboard(store, '2027-01-03').dataBehind?.days, 15, 'one you typed says nothing about the rows');
    delete at.balanceByHand;
    Object.assign(at, was);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('versions 10 to 13: a Fidelity contribution stored as income, and a Chase transfer to savings, become savings, and AT&amp;T is AT&T', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules10-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 9,
      settings: {}, alertState: {}, rules: [], imports: [],
      accounts: [{ id: 'fidelity-7890', name: 'Fidelity · ROTH IRA ····7890' }, { id: 'chk', name: 'Chase' }],
      transactions: [
        { id: 'ira', accountId: 'fidelity-7890', date: '2026-12-18', description: 'CONTRIBUTIONS', merchant: 'CONTRIBUTIONS', amount: 500, category: 'Income', source: 'fidelity' },
        { id: 'k401', accountId: 'fidelity-7890', date: '2026-12-18', description: 'PARTIC CONTR CURRENT PARTICIPANT', merchant: 'PARTIC CONTR CURRENT', amount: 250, category: 'Income', source: 'fidelity' },
        { id: 'pay', accountId: 'chk', date: '2026-12-15', description: 'NORTHWIND INC PAYROLL', merchant: 'NORTHWIND INC PAYROLL', amount: 3200, category: 'Income' },
        { id: 'sav', accountId: 'chk', date: '2026-12-20', description: 'ONLINE TRANSFER TO SAV ...7788', merchant: 'ONLINE TRANSFER TO', amount: -300, category: 'Transfer' },
        { id: 'att', accountId: 'chk', date: '2026-12-09', description: 'AT&amp;T *PAYMENT', merchant: merchantName('AT&amp;T *PAYMENT'), amount: -84, category: 'Other', source: 'ofx' },
        { id: 'phone', accountId: 'chk', date: '2026-12-09', description: 'ATT*BILL PAYMENT', merchant: merchantName('ATT*BILL PAYMENT'), amount: -84, category: 'Other' },
        { id: 'own', accountId: 'chk', date: '2026-12-08', description: 'B&amp;B HARDWARE', merchant: 'The hardware shop', amount: -12, category: 'Fun', source: 'ofx' },
      ],
      overrides: { own: 'Fun' },
    }));
    const { Store } = await import(`../server/store.js?rules10=${Date.now()}`);
    const store = new Store('live');
    const by = Object.fromEntries(store.state.transactions.map((t) => [t.id, t.category]));
    assert.deepEqual(by, { ira: 'Savings', k401: 'Savings', pay: 'Income', sav: 'Savings', att: 'Utilities', phone: 'Utilities', own: 'Fun' });
    const { att, own } = Object.fromEntries(store.state.transactions.map((t) => [t.id, t]));
    assert.deepEqual([att.description, att.merchant], ['AT&T *PAYMENT', merchantName('AT&T *PAYMENT')]);
    assert.deepEqual([own.description, own.merchant], ['B&B HARDWARE', 'The hardware shop'], 'a name you chose stays');
    assert.equal(store.state.transactions.find((t) => t.id === 'ira').trade, true);
    assert.equal(store.state.rulesVersion, 21);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('version 9: Amazon, Toast restaurants, Uber Eats and Costco gas on a card are re-read once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules9-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 8,
      settings: {}, alertState: {}, rules: [], imports: [],
      overrides: { kept: 'Other' },
      accounts: [{ id: 'card', name: 'Citi' }],
      transactions: [
        { id: 'amzn', accountId: 'card', date: '2026-12-02', description: 'AMZN Mktp US*2K4XY7AB3 Amzn.com/bill WA', merchant: 'AMZN MKTP US', amount: -34.99, category: 'Other' },
        { id: 'tst', accountId: 'card', date: '2026-12-03', description: 'TST* BURMA SUPERSTAR SAN FRANCISCO CA', merchant: 'BURMA SUPERSTAR', amount: -64.2, category: 'Other' },
        { id: 'eats', accountId: 'card', date: '2026-12-04', description: 'UBER   *EATS PENDING', merchant: 'UBER EATS PENDING', amount: -32, category: 'Transport' },
        { id: 'gas', accountId: 'card', date: '2026-12-05', description: 'COSTCO GAS #0123 FOSTER CITY CA', merchant: 'COSTCO GAS', amount: -61, category: 'Groceries' },
        { id: 'trip', accountId: 'card', date: '2026-12-06', description: 'UBER *TRIP', merchant: 'UBER TRIP', amount: -14.5, category: 'Transport' },
        { id: 'whse', accountId: 'card', date: '2026-12-07', description: 'COSTCO WHSE #0123', merchant: 'COSTCO WHSE', amount: -210, category: 'Groceries' },
        { id: 'kept', accountId: 'card', date: '2026-12-08', description: 'AMZN Mktp US*9ZZ', merchant: 'AMZN MKTP US', amount: -10, category: 'Other' },
      ],
    }));
    const { Store } = await import(`../server/store.js?rules9=${Date.now()}`);
    const store = new Store('live');
    const by = Object.fromEntries(store.state.transactions.map((t) => [t.id, t.category]));
    assert.deepEqual(by, { amzn: 'Shopping', tst: 'Dining', eats: 'Dining', gas: 'Fuel', trip: 'Transport', whse: 'Groceries', kept: 'Other' });
    assert.equal(store.state.rulesVersion, 21);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('version 8: a pharmacy is not a gas station, autopay is not a loan, and Fidelity as Chase writes it is savings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules8-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 7,
      settings: {}, alertState: {}, rules: [], imports: [],
      overrides: { chosen: 'Fuel' },
      accounts: [{ id: 'chk', name: 'Chase' }],
      transactions: [
        { id: 'cvs', accountId: 'chk', date: '2026-12-02', description: 'CVS/PHARMACY #09876 SAN MATEO CA', merchant: 'CVS PHARMACY', amount: -14, category: 'Fuel' },
        { id: 'tmo', accountId: 'chk', date: '2026-12-03', description: 'TMOBILE*AUTO PAY 800-937-8997 WA', merchant: 'TMOBILE AUTO PAY', amount: -85, category: 'Debt' },
        { id: 'fid', accountId: 'chk', date: '2026-12-18', description: 'FID BKG SVC LLC MONEYLINE PPD ID: 1035141383', merchant: 'FID BKG SVC', amount: -500, category: 'Other' },
        { id: 'gas', accountId: 'chk', date: '2026-12-04', description: 'CHEVRON 0098765 SAN MATEO CA', merchant: 'CHEVRON', amount: -58, category: 'Fuel' },
        { id: 'chosen', accountId: 'chk', date: '2026-12-05', description: 'CVS/PHARMACY #09876 SAN MATEO CA', merchant: 'CVS PHARMACY', amount: -30, category: 'Fuel' },
      ],
    }));
    const { Store } = await import(`../server/store.js?rules8=${Date.now()}`);
    const store = new Store('live');
    const by = Object.fromEntries(store.state.transactions.map((t) => [t.id, t.category]));
    assert.deepEqual(by, { cvs: 'Health', tmo: 'Utilities', fid: 'Savings', gas: 'Fuel', chosen: 'Fuel' });
    assert.equal(store.state.rulesVersion, 21);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('version 7 makes every branch one merchant, and your name for it follows', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules7-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 6,
      settings: {}, alertState: {}, rules: [], imports: [],
      aliases: { 'MACY S 12': "Macy's" },
      accounts: [{ id: 'card', name: 'Citi' }],
      transactions: [
        { id: 'a', accountId: 'card', date: '2026-12-05', description: 'MACY S #12 SAN FRANCISCO CA', merchant: 'MACY S 12', amount: -180, category: 'Shopping' },
        { id: 'b', accountId: 'card', date: '2026-12-09', description: 'MACY S #0412 SAN JOSE CA', merchant: 'MACY S', amount: -60, category: 'Shopping' },
        { id: 'c', accountId: 'card', date: '2026-12-10', description: 'SAFEWAY 12', merchant: 'SAFEWAY 12', amount: -40, category: 'Groceries' },
      ],
    }));
    const { Store } = await import(`../server/store.js?rules7=${Date.now()}`);
    const store = new Store('live');
    const by = Object.fromEntries(store.state.transactions.map((t) => [t.id, t]));
    assert.equal(by.a.merchant, 'MACY S');
    assert.equal(by.b.merchant, 'MACY S');
    assert.equal(by.c.merchant, 'SAFEWAY 12', 'a number without # is left alone');
    assert.deepEqual(store.state.aliases, { 'MACY S': "Macy's" }, 'your name for it follows');
    assert.equal(store.state.rulesVersion, 21);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('version 6: money sent to Fidelity is not Dining, and its Visa bill is a transfer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules6-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 5,
      settings: {}, alertState: {}, rules: [], imports: [],
      overrides: { lunch: 'Dining' },
      accounts: [{ id: 'chk', name: 'Chase' }],
      transactions: [
        { id: 'invest', accountId: 'chk', date: '2026-12-02', description: 'FIDELITY INVESTMENTS MONEYLINE', merchant: 'FIDELITY INVESTMENTS MONEYLINE', amount: -1000, category: 'Dining' },
        { id: 'visa', accountId: 'chk', date: '2026-12-05', description: 'FIDELITY VISA PAYMENT', merchant: 'FIDELITY VISA', amount: -640, category: 'Dining' },
        { id: 'red', accountId: 'chk', date: '2026-12-06', description: 'TARGET CARD SRVC PAYMENT', merchant: 'TARGET CARD SRVC', amount: -120, category: 'Shopping' },
        { id: 'deli', accountId: 'chk', date: '2026-12-07', description: 'KATZ DELI NYC', merchant: 'KATZ DELI', amount: -24, category: 'Dining' },
        { id: 'lunch', accountId: 'chk', date: '2026-12-08', description: 'FIDELITY CAFE', merchant: 'FIDELITY CAFE', amount: -14, category: 'Dining' },
      ],
    }));
    const { Store } = await import(`../server/store.js?rules6=${Date.now()}`);
    const store = new Store('live');
    const by = Object.fromEntries(store.state.transactions.map((t) => [t.id, t]));
    assert.equal(by.invest.category, 'Savings', 'money put into Fidelity is saved, not eaten');
    assert.equal(by.visa.category, 'Transfer', 'paying the Fidelity Visa is a transfer');
    assert.equal(by.red.category, 'Transfer', 'so is paying the Target card');
    assert.equal(by.deli.category, 'Dining', 'a deli is still a deli');
    assert.equal(by.lunch.category, 'Dining', 'a category you chose is kept');
    assert.equal(store.state.rulesVersion, 21);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('version 5 re-reads what is still in Other, and leaves what you chose', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules5-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 4,
      settings: {}, alertState: {}, rules: [], imports: [],
      overrides: { mine: 'Other' },
      accounts: [{ id: 'chk', name: 'Chase' }],
      transactions: [
        { id: 'power', accountId: 'chk', date: '2026-12-08', description: 'PGANDE WEB ONLINE', merchant: 'PGANDE WEB ONLINE', amount: -112.1, category: 'Other' },
        { id: 'mine', accountId: 'chk', date: '2026-12-09', description: 'DUKE ENERGY PAYMENT', merchant: 'DUKE ENERGY', amount: -80, category: 'Other' },
        { id: 'odd', accountId: 'chk', date: '2026-12-10', description: 'HELIOSTAT MEDIA LLC', merchant: 'HELIOSTAT MEDIA LLC', amount: -198, category: 'Other' },
        { id: 'food', accountId: 'chk', date: '2026-12-11', description: 'SAFEWAY #1711', merchant: 'SAFEWAY', amount: -40, category: 'Dining' },
      ],
    }));
    const { Store } = await import(`../server/store.js?rules5=${Date.now()}`);
    const store = new Store('live');
    const by = Object.fromEntries(store.state.transactions.map((t) => [t.id, t]));
    assert.equal(by.power.category, 'Utilities', 'learned since it was stored');
    assert.equal(by.mine.category, 'Other', 'a category you chose is kept, even Other');
    assert.equal(by.odd.category, 'Other', 'still unknown is still Other');
    assert.equal(by.food.category, 'Dining', 'only Other is re-read');
    assert.equal(store.state.rulesVersion, 21);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('version 4 tidies bank wording in names and makes card payments transfers on both sides', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules4-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 3,
      settings: {}, alertState: {}, rules: [], imports: [],
      overrides: { kept: 'Other' },
      aliases: { 'NORTHWIND INC DES': 'Northwind' },
      accounts: [{ id: 'chk', name: 'BofA' }, { id: 'cap', name: 'Capital One' }],
      transactions: [
        { id: 'pay', accountId: 'chk', date: '2026-12-01', description: 'NORTHWIND INC DES:PAYROLL ID:XXXXX12 INDN:DOE,JANE CO ID:XXXXX PPD', merchant: 'NORTHWIND INC DES', amount: 3150, category: 'Income' },
        { id: 'sent', accountId: 'chk', date: '2026-12-10', description: 'CAPITAL ONE DES:CRCARDPMT ID:XXXX', merchant: 'CAPITAL ONE DES', amount: -500, category: 'Other' },
        { id: 'got', accountId: 'cap', date: '2026-12-10', description: 'CAPITAL ONE MOBILE PYMT', merchant: 'CAPITAL ONE MOBILE', amount: 500, category: 'Income' },
        { id: 'kept', accountId: 'chk', date: '2026-12-11', description: 'AMEX EPAYMENT DES:ACH PMT', merchant: 'AMEX EPAYMENT DES', amount: -90, category: 'Other' },
        { id: 'rent', accountId: 'chk', date: '2026-12-03', description: 'CHASE MORTGAGE PAYMENT', merchant: 'CHASE MORTGAGE', amount: -1950, category: 'Housing' },
      ],
    }));
    const { Store } = await import(`../server/store.js?rules4=${Date.now()}`);
    const store = new Store('live');
    const by = Object.fromEntries(store.state.transactions.map((t) => [t.id, t]));
    assert.equal(by.pay.merchant, 'NORTHWIND INC', 'no DES: in the name');
    assert.deepEqual(store.state.aliases, { 'NORTHWIND INC': 'Northwind' }, 'your name for it follows');
    assert.equal(by.sent.category, 'Transfer', 'a card bill leaving the bank is not spending');
    assert.equal(by.got.category, 'Transfer', 'and arriving on the card is not pay');
    assert.equal(by.kept.category, 'Other', 'a category you chose is kept');
    assert.equal(by.rent.category, 'Housing', 'a mortgage is not a card payment');
    assert.equal(store.state.rulesVersion, 21);
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('versions 14 to 19: bills and taxes left in Other are filed, an advance is not pay, pay is income, and a category from another app stays', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules14-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  const rows = [
    ['TOYOTA ACH LEASE PPD ID: 1953666000', 'Other', 'Debt'],
    ['BRIGHT HORIZONS CHILD CARE 617-673-8000 MA', 'Other', 'Childcare'],
    ['NEWREZ-SHELLPOIN ACH PMT', 'Fuel', 'Housing'],
    ['CARMAX AUTO FINANCE', 'Subscriptions', 'Debt'],
    ['CVS/PHARMACY #09876', 'Groceries', 'Groceries'],
    ['T-MOBILE', 'Subscriptions', 'Subscriptions'],
    ['NOPALITO', 'Other', 'Other'],
    ['IRS USATAXPYMT 270', 'Other', 'Taxes'],
    ['TITHE.LY* ST PAULS CHURCH', 'Other', 'Gifts'],
    ['ORIG CO NAME:GEICO                  ORIG ID:1530075853 DESC DATE:261215 CO ENTRY DESCR:PREM COLL SEC:PPD    TRACE#:021000021234567 EED:261215   IND ID:1                      IND NAME:JANE DOE', 'Housing', 'Insurance'],
    ['ALAMEDA COUNTY TAX COLLECTOR', 'Housing', 'Housing'],
    ['WALGREENS CO     DIR DEP', 'Health', 'Income', 1200],
    ['STRIPE           TRANSFER   ST-A1B2C3', 'Transfer', 'Income', 900],
    ['AMAZON.COM PAYMENT - THANK YOU', 'Transfer', 'Transfer', 80],    ['DAVE INC         EXTRACASH  PPD ID: 88213', 'Income', 'Transfer', 75],
    ['EARNIN           REPAYMENT  PPD ID: 1462883', 'Other', 'Transfer'],
    ['FOOD LION #1153', 'Other', 'Groceries'],
    ['FOOD LION #1101', 'Shopping', 'Shopping'],
    ['MTA*NYCT PAYGO NEW YORK NY', 'Other', 'Transport'],
    ['HALVORSEN GROUP  EXP REIMB  PPD ID: 9222222204', 'Income', 'Travel', 1650],
    ['HALVORSEN GROUP  PAYROLL    PPD ID: 9222222201', 'Income', 'Income', 2486],
    ['PARKVIEW APTS    WEB PMTS', 'Other', 'Housing'],
    ['UBER   *TRIP', 'Travel', 'Transport', -24, 'csv'],
    ['UBER *TRIP AIRPORT', 'Travel', 'Travel', -30, 'mint'],
    ['HYATT PLACE AUSTIN', 'Travel', 'Travel', -480, 'csv'],
    ['TARGET 00012', 'Shopping', 'Shopping', -60, 'csv'],
  ];
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 13,
      settings: {}, alertState: {}, rules: [], imports: [], accounts: [{ id: 'chk', name: 'Chase' }],
      transactions: rows.map(([description, category, , amount = -120, source], i) => ({ source, id: `r${i}`, accountId: 'chk', date: `2026-12-${10 + i}`, description, merchant: description.startsWith('ORIG') ? 'ORIG CO NAME' : description, amount, category })),
    }));
    const { Store } = await import(`../server/store.js?rules14=${Date.now()}`);
    const store = new Store('live');
    assert.equal(store.state.rulesVersion, 21);
    assert.deepEqual(store.rawTransactions.map((t) => t.category), rows.map((r) => r[2]));
    assert.equal(store.rawTransactions.find((t) => /GEICO/.test(t.description)).merchant, 'GEICO PREM COLL');
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a saved payment is filed again on the first opening after an update, not the second', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-rules20-'));
  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 5, rulesVersion: 19, settings: {}, alertState: {}, rules: [], imports: [], accounts: [{ id: 'chk', name: 'Chase' }, { id: 'citi-4821', name: 'Citi ··4821', type: 'credit' }, { id: 'citi-card', name: 'Citi card', type: 'credit' }],
      transactions: [['WEX HEALTH INC COBRA PREM', 'Other'], ['NOPALITO', 'Other'], ['ACH Electronic Debit PARKVIEW APTS WEB PMTS', 'Other', 'citi-4821'], ['ACH Electronic Credit JPMORGAN CHASE EXT TRNSFR', 'Income', 'citi-4821', 500], ['BEST BUY 1129', 'Shopping', 'citi-card']]
        .map(([description, category, accountId = 'chk', amount = -612], i) => ({ id: `r${i}`, accountId, date: '2026-12-04', description, merchant: normalizeMerchant(description), amount, category })),
    }));
    const { Store } = await import(`../server/store.js?rules20=${Date.now()}`);
    const store = new Store('live');
    assert.deepEqual(store.rawTransactions.map((t) => t.category), ['Insurance', 'Other', 'Housing', 'Transfer', 'Shopping']);
    assert.equal(store.rawTransactions[2].merchant, 'PARKVIEW APTS WEB', 'the same payee as at the last bank');
    assert.deepEqual(store.state.accounts.map((a) => a.type), [undefined, 'checking', 'credit'], 'and Citi checking is not a card');
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
