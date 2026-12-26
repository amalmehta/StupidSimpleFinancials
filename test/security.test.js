// The six critical findings, each with a test that would have failed before
// the fix: silent data loss on corruption, no authentication, plaintext at
// rest, plaintext credentials, no backups, and writes lost on exit.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

import { Vault, MODES } from '../server/vault.js';
import { RateLimiter } from '../server/http-security.js';
import { isEnvelope, open as openEnvelope, seal } from '../server/crypto.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-sec-'));

async function freshStore(dir, vault) {
  const { Store } = await import(`../server/store.js?s=${Math.random()}`);
  return new Store('live', vault);
}

// ----------------------------------------------- 1. corruption and recovery
test('a damaged store is quarantined and restored from backup, never discarded', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });

    const store = await freshStore(dir, vault);
    store.addTransactions(
      [{ id: 't1', accountId: 'a', date: '2026-01-01', description: 'REAL DATA', amount: -10, source: 'csv' }],
      { id: 'a', name: 'A' },
    );
    store.flush();

    // A backup from an earlier day, which is what the daily rotation leaves.
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    fs.copyFileSync(path.join(dir, 'state.json'), path.join(dir, 'backups', 'state-2026-10-20.json'));

    // Truncate the live file the way a half-finished write would.
    const file = path.join(dir, 'state.json');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, 120));

    const reopened = await freshStore(dir, vault);
    assert.equal(reopened.rawTransactions.length, 1, 'the transaction came back');
    assert.ok(reopened.recovery, 'the recovery is reported, not hidden');
    assert.ok(reopened.recovery.restoredFrom.includes('state-2026-10-20'));
    assert.ok(fs.readdirSync(dir).some((f) => f.includes('.corrupt-')), 'the damaged file is kept');

    // The old behaviour lost everything on the next write. It must not now.
    reopened.updateSettings({ savingsTarget: 1 });
    reopened.flush();
    assert.equal((await freshStore(dir, vault)).rawTransactions.length, 1);
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with no backup to fall back on, the damaged file is still preserved', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });
    const store = await freshStore(dir, vault);
    store.addTransactions([{ id: 'z', accountId: 'a', date: '2026-01-01', description: 'X', amount: -1, source: 'csv' }], { id: 'a', name: 'A' });
    store.flush();

    fs.writeFileSync(path.join(dir, 'state.json'), '{"broken');
    const reopened = await freshStore(dir, vault);

    assert.equal(reopened.rawTransactions.length, 0, 'it starts empty rather than pretending');
    assert.equal(reopened.recovery.restoredFrom, null);
    const corrupt = fs.readdirSync(dir).filter((f) => f.includes('.corrupt-') && !f.endsWith('.txt'));
    assert.equal(corrupt.length, 1, 'nothing was deleted — the bytes are still on disk');
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a backup is taken before the store is overwritten, and rotated', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });
    const store = await freshStore(dir, vault);
    store.updateSettings({ savingsTarget: 1 });
    store.flush();
    store.updateSettings({ savingsTarget: 2 });
    store.flush();

    const backups = store.listBackups();
    assert.equal(backups.length, 1, 'one snapshot per day, not one per write');
    assert.equal(fs.statSync(backups[0]).mode & 0o777, 0o600);
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// -------------------------------------------------------- 3. data at rest
test('the store on disk is ciphertext and owner-only', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });
    const store = await freshStore(dir, vault);
    store.addTransactions(
      [{ id: 't', accountId: 'a', date: '2026-01-01', description: 'TARTINE RESTAURANT', amount: -101.04, source: 'csv' }],
      { id: 'a', name: 'A' },
    );
    store.flush();

    const file = path.join(dir, 'state.json');
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(isEnvelope(raw), 'the file is an encrypted envelope');
    assert.ok(!raw.includes('TARTINE'), 'no merchant name is readable');
    assert.ok(!raw.includes('101.04'), 'no amount is readable');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'it used to be world-readable at 0644');
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a store written before encryption still opens, and is sealed on the next write', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    // Exactly what an existing install has on disk today.
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      version: 2, idVersion: 2, syncSchema: 2, revision: 3, settings: {}, accounts: [{ id: 'a', name: 'A' }],
      transactions: [{ id: 'legacy1', accountId: 'a', date: '2026-01-01', description: 'OLD ROW', amount: -5, source: 'csv' }],
      alertState: {}, cleanup: {}, rules: [], overrides: {}, imports: [],
    }));
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });

    const store = await freshStore(dir, vault);
    assert.equal(store.rawTransactions.length, 1, 'the old plaintext store was read');
    store.flush();
    assert.ok(isEnvelope(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), 'and upgraded in place');
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a store cannot be opened with the wrong vault', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });
    const store = await freshStore(dir, vault);
    store.addTransactions([{ id: 't', accountId: 'a', date: '2026-01-01', description: 'X', amount: -1, source: 'csv' }], { id: 'a', name: 'A' });
    store.flush();

    // Someone copies state.json away and tries it against their own key.
    const stranger = { unlocked: true, key: () => Buffer.alloc(32, 9) };
    const other = await freshStore(dir, stranger);
    assert.equal(other.rawTransactions.length, 0, 'the data did not open');
    assert.ok(other.recovery, 'and the failure is reported rather than silent');
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------- 4. provider credentials
test('a SimpleFIN access URL is encrypted on disk', async () => {
  const dir = tmp();
  const prevDir = process.env.SSF_DATA_DIR;
  const prevUrl = process.env.SIMPLEFIN_ACCESS_URL;
  process.env.SSF_DATA_DIR = dir;
  delete process.env.SIMPLEFIN_ACCESS_URL;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });
    const { useVault } = await import('../server/secrets.js');
    useVault(vault);
    const sf = await import('../server/ingest/simplefin.js');

    sf.writeAccessUrl('https://alice:s3cret@bridge.simplefin.org/simplefin');
    const file = path.join(dir, 'simplefin-access');
    const raw = fs.readFileSync(file, 'utf8');

    assert.ok(!raw.includes('s3cret'), 'the password is not readable on disk');
    assert.ok(isEnvelope(raw));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.ok(sf.readAccessUrl().includes('s3cret'), 'and it still round-trips');

    vault.lock();
    assert.equal(sf.readAccessUrl(), null, 'locked means unreadable');
    assert.equal(sf.accessUrlSource(), 'file', 'but the app still knows it is configured');
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    if (prevUrl) process.env.SIMPLEFIN_ACCESS_URL = prevUrl;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------- 2. authentication
const DIR = tmp();
let server;
let base;

before(async () => {
  process.env.SSF_DATA_DIR = DIR;
  process.env.SSF_MODE = 'live';
  process.env.SSF_NO_LISTEN = '1';
  process.env.SSF_QUIET = '1';
  delete process.env.SSF_PASSPHRASE;
  delete process.env.SSF_NO_PASSPHRASE;
  ({ server } = await import(`../server/index.js?auth=${Math.random()}`));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(DIR, { recursive: true, force: true });
});

// A tiny cookie jar, because the server now sets a session cookie and a CSRF
// cookie and the client has to behave like a browser about both.
const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
const absorb = (res) => {
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const i = pair.indexOf('=');
    const name = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    if (value === '') jar.delete(name); else jar.set(name, value);
  }
};

const call = async (method, p, body) => {
  const headers = { 'content-type': 'application/json' };
  if (jar.size) headers.cookie = cookieHeader();
  if (method !== 'GET' && jar.has('ssf_csrf')) headers['x-csrf-token'] = jar.get('ssf_csrf');
  const res = await fetch(base + p, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  absorb(res);
  return { status: res.status, body: await res.json() };
};

test('a fresh install asks to be set up before serving any data', async () => {
  const status = await call('GET', '/api/auth/status');
  assert.equal(status.body.needsSetup, true);
  assert.equal(status.body.configured, false);
});

test('setup with a passphrase returns a recovery key exactly once', async () => {
  const weak = await call('POST', '/api/auth/setup', { mode: 'passphrase', passphrase: 'short' });
  assert.equal(weak.status, 400);
  assert.match(weak.body.error, /at least 8/);

  const ok = await call('POST', '/api/auth/setup', { mode: 'passphrase', passphrase: 'a good long passphrase' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.mode, 'passphrase');
  assert.match(ok.body.recoveryKey, /^[A-Z0-9]{4}(-[A-Z0-9]{4}){5}$/);

  const again = await call('POST', '/api/auth/setup', { mode: 'passphrase', passphrase: 'another one entirely' });
  assert.equal(again.status, 409, 'setup cannot be run twice');
});

test('a session from setup can read the dashboard', async () => {
  const dash = await call('GET', '/api/dashboard');
  assert.equal(dash.status, 200);
  assert.equal(dash.body.transactionCount, 0);
});

test('locking refuses every data route until the passphrase is given again', async () => {
  await call('POST', '/api/auth/lock');

  for (const [method, route, body] of [
    ['GET', '/api/dashboard'],
    ['GET', '/api/transactions'],
    ['POST', '/api/settings', { savingsTarget: 10 }],
    ['POST', '/api/import', { filename: 'x.csv', content: 'Date,Description,Amount\n2026-01-01,X,-1' }],
    ['POST', '/api/reset', {}],
    ['POST', '/api/rules/add', { match: 'X', category: 'Dining' }],
  ]) {
    const r = await call(method, route, body);
    assert.equal(r.status, 401, `${method} ${route} must be refused while locked`);
    assert.equal(r.body.locked, true);
  }

  // The lock screen itself still has to work.
  assert.equal((await call('GET', '/api/auth/status')).status, 200);
  assert.equal((await call('GET', '/api/health')).status, 200);
});

test('a wrong passphrase is refused and does not unlock', async () => {
  const bad = await call('POST', '/api/auth/unlock', { passphrase: 'not the passphrase' });
  assert.equal(bad.status, 401);
  assert.equal((await call('GET', '/api/dashboard')).status, 401);
});

test('the right passphrase unlocks and restores access', async () => {
  const good = await call('POST', '/api/auth/unlock', { passphrase: 'a good long passphrase' });
  assert.equal(good.status, 200);
  assert.equal((await call('GET', '/api/dashboard')).status, 200);
});

test('a forged session cookie is rejected', async () => {
  const real = jar.get('ssf_session');
  jar.set('ssf_session', 'forged-token-that-is-not-real');
  assert.equal((await call('GET', '/api/dashboard')).status, 401);
  jar.set('ssf_session', real);
  assert.equal((await call('GET', '/api/dashboard')).status, 200);
});

test('the session cookie is HttpOnly and SameSite=Strict', async () => {
  await call('POST', '/api/auth/lock');
  const res = await fetch(`${base}/api/auth/unlock`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: cookieHeader(),
      'x-csrf-token': jar.get('ssf_csrf'),
    },
    body: JSON.stringify({ passphrase: 'a good long passphrase' }),
  });
  const session = res.headers.getSetCookie().find((c) => c.startsWith('ssf_session='));
  assert.match(session, /HttpOnly/);
  assert.match(session, /SameSite=Strict/);
  absorb(res);
});

test('changing the passphrase invalidates existing sessions', async () => {
  const changed = await call('POST', '/api/auth/passphrase', {
    current: 'a good long passphrase', next: 'an even better passphrase',
  });
  assert.equal(changed.status, 200);
  assert.equal((await call('GET', '/api/dashboard')).status, 401, 'the old session is gone');

  assert.equal((await call('POST', '/api/auth/unlock', { passphrase: 'a good long passphrase' })).status, 401);
  assert.equal((await call('POST', '/api/auth/unlock', { passphrase: 'an even better passphrase' })).status, 200);
});

test('the page checking for news does not count as someone using it', async () => {
  const { sessions, LOCK_MINUTES } = await import('../server/session.js');
  const [meta] = sessions.values();
  const ago = Date.now() - (LOCK_MINUTES - 1) * 60_000;
  const get = (headers) => fetch(`${base}/api/dashboard`, { headers: { cookie: cookieHeader(), ...headers } });

  meta.seen = ago;
  assert.equal((await get({ 'x-ssf-background': '1' })).status, 200);
  assert.equal(meta.seen, ago, 'a timer leaves the clock running');
  assert.equal((await get({})).status, 200);
  assert.ok(meta.seen > ago, 'a person resets it');

  const kept = meta.seen;
  meta.seen = Date.now() - (LOCK_MINUTES + 1) * 60_000;
  assert.equal((await get({})).status, 401, 'left alone too long, it locks');
  const back = await call('POST', '/api/auth/unlock', { passphrase: 'an even better passphrase' });
  assert.equal(back.status, 200);
  assert.ok(kept);
});

test('another site pointed at this computer cannot read anything', async () => {
  // fetch won't send a made-up Host, which is what DNS rebinding produces.
  const read = (host) => new Promise((resolve, reject) => {
    http.get(`${base}/api/export`, { headers: { host, cookie: cookieHeader() } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(await read('evil.example:4173'), 403);
  assert.equal(await read(new URL(base).host), 200);
});

// ------------------------------------------- the ways it could lock you out
test('a 24-character passphrase from a password manager opens it again', () => {
  const dir = tmp();
  try {
    const vault = new Vault(dir);
    const passphrase = 'aB3dE6gH9jK2mN5pQ8sT1vW4';
    const { recoveryKey } = vault.initialize({ mode: MODES.PASSPHRASE, passphrase });
    vault.lock();
    vault.unlock(passphrase);
    vault.lock();
    vault.unlock(recoveryKey.toLowerCase().replaceAll('-', ' '));
    assert.equal(vault.whoami().via, 'recovery', 'the recovery key can still be typed loosely');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the recovery key can set a new passphrase, and the forgotten one stops working', () => {
  const dir = tmp();
  try {
    const vault = new Vault(dir);
    const { recoveryKey } = vault.initialize({ mode: MODES.PASSPHRASE, passphrase: 'the forgotten one' });
    vault.addMember('Sam', 'the one Sam uses');
    vault.lock();
    vault.changePassphrase(recoveryKey, 'the new passphrase');
    vault.lock();
    vault.unlock('the new passphrase');
    vault.lock();
    vault.unlock('the one Sam uses');
    assert.equal(vault.whoami().name, 'Sam');
    assert.throws(() => vault.unlock('the forgotten one'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nothing is written readably while it is locked', async () => {
  const dir = tmp();
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.PASSPHRASE, passphrase: 'a good long passphrase' });
    const { Store } = await import('../server/store.js');
    const books = new Store('live', vault);
    books.file = path.join(dir, 'state.json');
    books.backupDir = path.join(dir, 'backups');
    books.addTransactions([{ id: 'a', accountId: 'x', date: '2026-12-01', description: 'SECRET SHOP', amount: -5 }], { id: 'x', name: 'X' });
    books.flush();
    const sealed = fs.readFileSync(books.file, 'utf8');
    assert.ok(isEnvelope(sealed));

    vault.lock();
    books.touch();
    assert.equal(books.flush(), false);
    assert.equal(fs.readFileSync(books.file, 'utf8'), sealed, 'the encrypted file is untouched');
    books.close();
    assert.equal(books.rawTransactions.length, 0, 'and nothing is left open in memory');
    vault.unlock('a good long passphrase');
    books.load();
    assert.equal(books.rawTransactions[0].description, 'SECRET SHOP');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------- one server a folder
const launch = (dir, env = {}) => spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
  env: { ...process.env, SSF_DATA_DIR: dir, SSF_MODE: 'live', SSF_NO_PASSPHRASE: '1', PORT: '0', SSF_NO_LISTEN: '', ...env },
  stdio: ['pipe', 'pipe', 'pipe'],
});
const says = (child, stream, pattern) => new Promise((resolve, reject) => {
  let out = '';
  child[stream].on('data', (d) => { out += d; if (pattern.test(out)) resolve(out); });
  child.on('exit', () => reject(new Error(`stopped after saying: ${out}`)));
});
const stops = (child) => new Promise((r) => { child.on('exit', r); });

test('a second copy on the same data says so and stops; one left by a crash is no obstacle', async (t) => {
  const dir = tmp();
  const running = [];
  t.after(() => { running.forEach((c) => c.kill('SIGKILL')); fs.rmSync(dir, { recursive: true, force: true }); });
  const start = () => { const c = launch(dir); running.push(c); return c; };

  const first = start();
  const url = (await says(first, 'stdout', /http:\/\/127\.0\.0\.1:\d+/)).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const second = start();
  let said = '';
  second.stderr.on('data', (d) => { said += d; });
  assert.equal(await stops(second), 3);
  assert.ok(said.includes(url), said);

  const gone = stops(first);
  first.kill('SIGKILL');
  await gone;
  assert.ok(fs.existsSync(path.join(dir, 'running.json')), 'a crash leaves its note behind');
  await says(start(), 'stdout', /http:\/\/127/);
});

test('the server stops when the Mac app that started it is gone', async (t) => {
  const dir = tmp();
  const child = launch(dir, { SSF_STOP_WITH_STDIN: '1' });
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
  await says(child, 'stdout', /http:\/\/127/);
  const gone = stops(child);
  child.stdin.end();
  assert.equal(await gone, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'running.json')));
});

// --------------------------------------------------- 6. graceful shutdown
test('pending writes are flushed when the process is told to stop', async (t) => {
  const dir = tmp();
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    env: {
      ...process.env,
      SSF_DATA_DIR: dir, SSF_MODE: 'live', SSF_QUIET: '1',
      SSF_NO_PASSPHRASE: '1', PORT: '0', SSF_NO_LISTEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { if (!child.killed) child.kill('SIGKILL'); });

  // Wait for it to report the port it chose.
  const port = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server never started: ${out}`)), 10000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
  });

  // A mutation, then an immediate signal — the window the old code lost.
  const wrote = await fetch(`http://127.0.0.1:${port}/api/settings`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ savingsTarget: 4321 }),
  });
  assert.equal(wrote.status, 200, 'the mutation was accepted');
  child.kill('SIGTERM');
  const code = await new Promise((r) => child.on('exit', r));
  assert.equal(code, 0, 'it exited cleanly rather than being killed');

  const prevDir = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir; // store.js reads this when the module loads
  try {
    const vault = new Vault(dir);
    vault.unlock();
    const store = await freshStore(dir, vault);
    assert.equal(store.settings.savingsTarget, 4321, 'the change survived the signal');
  } finally {
    process.env.SSF_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('closing the terminal or pressing Control-C ends it cleanly too', async (t) => {
  await Promise.all(['SIGINT', 'SIGHUP'].map(async (signal) => {
    const dir = tmp();
    const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
      env: { ...process.env, SSF_DATA_DIR: dir, SSF_MODE: 'live', SSF_QUIET: '1', SSF_NO_PASSPHRASE: '1', PORT: '0', SSF_NO_LISTEN: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => { if (!child.killed) child.kill('SIGKILL'); });
    await new Promise((ok) => { child.stdout.on('data', (d) => { if (/127\.0\.0\.1:\d+/.test(d)) ok(); }); });
    child.kill(signal);
    assert.equal(await new Promise((ok) => { child.on('exit', ok); }), 0, signal);
    fs.rmSync(dir, { recursive: true, force: true });
  }));
});

// ------------------------------------------------- headers, CSRF, throttling
test('every response carries the security headers', async () => {
  const res = await fetch(`${base}/api/auth/status`);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/, 'an injected script cannot run');
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), "script-src must not allow 'unsafe-inline'");
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);

  // Static files too, not only the API.
  const page = await fetch(`${base}/index.html`);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
});

test('a browser session without the CSRF header is refused', async () => {
  // The jar holds a session and a CSRF cookie; send the cookies but omit the header.
  const res = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieHeader() },
    body: JSON.stringify({ savingsTarget: 1 }),
  });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /CSRF/);
});

test('a wrong CSRF token is refused', async () => {
  const res = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieHeader(), 'x-csrf-token': 'not-the-token' },
    body: JSON.stringify({ savingsTarget: 1 }),
  });
  assert.equal(res.status, 403);
});

test('the matching CSRF token is accepted', async () => {
  assert.equal((await call('POST', '/api/settings', { savingsTarget: 11 })).status, 200);
});

// ------------------------------------------------------------------ export
test('transactions export as CSV, with spreadsheet formulas neutralised', async () => {
  await call('POST', '/api/import', {
    filename: 'export.csv', accountName: 'Exportable',
    content: 'Date,Description,Amount\n2026-09-02,=cmd|calc,-12.00\n2026-09-03,"COMMA, INC",-8.50',
  });

  const res = await call('GET', '/api/export?format=csv');
  assert.equal(res.status, 200);
  assert.match(res.body.filename, /^transactions-\d{4}-\d{2}-\d{2}\.csv$/);

  const lines = res.body.content.split('\n');
  assert.match(lines[0], /^date,account,description/);
  const formula = lines.find((l) => l.includes('cmd|calc'));
  assert.ok(formula.includes("'=cmd|calc"), 'a leading = is escaped so no spreadsheet runs it');
  const comma = lines.find((l) => l.includes('COMMA'));
  assert.ok(comma.includes('"COMMA, INC"'), 'a field with a comma is quoted');
  assert.ok(comma.endsWith(',-8.50,USD,csv,') || comma.includes(',-8.50,'), `an amount spent stays a number a spreadsheet can add (${comma})`);
  assert.ok(!res.body.content.includes("'-8.5"), 'no apostrophe in front of a negative amount');
});

test('a JSON export round-trips the data that matters', async () => {
  const res = await call('GET', '/api/export?format=json');
  const parsed = JSON.parse(res.body.content);
  assert.ok(Array.isArray(parsed.transactions));
  assert.ok(Array.isArray(parsed.accounts));
  assert.ok(parsed.exportedAt);
  assert.equal(parsed.transactions.length, res.body.rows);
});

// ---------------------------------------------------------------- currency
test('the configured currency is used, not a hardcoded dollar sign', async () => {
  const { fmtMoney, setDisplayCurrency } = await import('../server/util.js');
  setDisplayCurrency('USD');
  assert.equal(fmtMoney(1284.99), '$1,284.99');
  setDisplayCurrency('EUR', 'de-DE');
  assert.match(fmtMoney(1284.99), /1\.284,99/);
  setDisplayCurrency('GBP', 'en-GB');
  assert.match(fmtMoney(1284.99), /^£/);
  setDisplayCurrency('NOT-A-CODE');
  assert.match(fmtMoney(12.5), /12\.50/, 'an unknown code must not break the page');
  setDisplayCurrency('USD', 'en-US');
});

test('transactions in another currency are left out of the totals, not mixed in', async () => {
  const { buildReport } = await import('../server/analysis/report.js');
  const day = new Date().toISOString().slice(0, 10);
  const rows = [
    { id: 'a', accountId: 'us', date: day, description: 'CHIPOTLE', amount: -40, category: 'Dining', merchant: 'CHIPOTLE', currency: 'USD' },
    { id: 'b', accountId: 'uk', date: day, description: 'TESCO', amount: -50, category: 'Groceries', merchant: 'TESCO', currency: 'GBP' },
  ];
  const report = buildReport(rows, { currency: 'USD' }, day);
  assert.equal(report.thisMonth.spend, 40, 'GBP 50 must not be added as if it were dollars');
  assert.equal(report.excludedForeign.count, 1);
  assert.deepEqual(report.excludedForeign.currencies, ['GBP']);
});

// ------------------------------------------------------------ money and state
test('money sums exactly, and equality means equality', async () => {
  const { sumMoney, addMoney, sameMoney } = await import('../server/money.js');
  assert.equal(addMoney(0.1, 0.2), 0.3);
  assert.equal(sameMoney(addMoney(0.1, 0.2), 0.3), true, '0.1 + 0.2 !== 0.3 as plain floats');
  assert.equal(sumMoney([0.07, 0.07, 0.07]), 0.21);

  const rows = Array.from({ length: 10000 }, (_, i) => ({ amount: -((i % 977) / 100 + 0.07) }));
  const exact = sumMoney(rows, (r) => r.amount);
  const truth = rows.reduce((t, r) => t + Math.round(r.amount * 100), 0) / 100;
  assert.equal(exact, truth, 'ten thousand rows sum exactly');
});

test('alert bookkeeping is pruned but decisions are kept', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const store = await freshStore(dir, null);
    const old = new Date(Date.now() - 200 * 86400000).toISOString();
    for (let i = 0; i < 500; i++) {
      store.state.alertState[`stale${i}`] = { firstSeen: old, lastNotified: null, dismissed: false };
    }
    store.state.alertState.decided = { firstSeen: old, lastNotified: null, dismissed: true };
    store.state.alertState.recent = { firstSeen: new Date().toISOString(), lastNotified: null, dismissed: false };
    store.touchAlerts([{ id: 'onscreen' }]);
    store.state.alertState.onscreen = { firstSeen: old, lastNotified: null, dismissed: false };

    assert.equal(store.pruneAlertState(), 500);
    assert.ok(store.state.alertState.decided, 'a dismissal is a decision worth keeping');
    assert.ok(store.state.alertState.recent, 'recent records stay');
    assert.ok(store.state.alertState.onscreen, 'and anything currently raised');
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Deliberately last: throttling leaves the app locked, which is the point.
test('repeated unlock attempts are throttled', async () => {
  await call('POST', '/api/auth/lock');
  let throttled = 0;
  for (let i = 0; i < 30; i++) {
    const r = await call('POST', '/api/auth/unlock', { passphrase: `guess-${i}` });
    if (r.status === 429) throttled++;
  }
  assert.ok(throttled > 0, 'brute forcing the passphrase must not be free');

  // And a real person who mistypes a handful of times is not locked out.
  const fresh = new RateLimiter();
  for (let i = 0; i < 5; i++) assert.equal(fresh.check('unlock:me').ok, true);
  fresh.clear('unlock:me');
  assert.equal(fresh.check('unlock:me').ok, true, 'a correct unlock resets the count');
});

test('a locked vault is never mistaken for a damaged store', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.PASSPHRASE, passphrase: 'a good long passphrase' });
    const store = await freshStore(dir, vault);
    store.addTransactions(
      [{ id: 't', accountId: 'a', date: '2026-01-01', description: 'REAL', amount: -10, source: 'csv' }],
      { id: 'a', name: 'A' },
    );
    store.flush();

    // Open it again with the vault locked, as happens on every restart.
    vault.lock();
    const locked = await freshStore(dir, vault);
    assert.equal(locked.loaded, false, 'it stays sealed rather than pretending to be empty');
    assert.equal(locked.recovery, null, 'and is not reported as damaged');
    assert.ok(
      !fs.readdirSync(dir).some((f) => f.includes('.corrupt-')),
      'the store must not be quarantined just because nobody has unlocked it',
    );

    // Unlocking reads it, intact.
    vault.unlock('a good long passphrase');
    locked.load();
    assert.equal(locked.rawTransactions.length, 1);
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// -------------------------- 7. a vault with no passphrase can be given one
//
// The first-run screen promises "you can change this later", and for a local
// vault that was false: changePassphrase refused it, addMember told you to
// set a passphrase with nothing that could, and the only way across was to
// delete the vault and everything it protected.

test('a local vault takes a passphrase, and the data survives the move', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });
    const store = await freshStore(dir, vault);
    store.addTransactions(
      [{ id: 't', accountId: 'a', date: '2026-01-01', description: 'TARTINE', amount: -101.04, source: 'csv' }],
      { id: 'a', name: 'A' },
    );
    store.updateSettings({ savingsTarget: 777 });
    store.flush();

    const { recoveryKey } = vault.setPassphrase('a good long passphrase');
    assert.equal(vault.mode(), MODES.PASSPHRASE);
    assert.ok(recoveryKey, 'a recovery key is minted, as at first run');
    assert.ok(!fs.existsSync(path.join(dir, 'local.key')),
      'the key file is gone — it opens nothing now, and leaving it reads as "still local"');

    // Everything was re-encrypted on the way, and reads back the same.
    const reopened = new Vault(dir);
    reopened.unlock('a good long passphrase');
    const after = await freshStore(dir, reopened);
    after.load();
    assert.equal(after.settings.savingsTarget, 777);
    assert.equal(after.transactions.length, 1, 'the transaction came through the mode change');

    // And the recovery key opens the same books.
    const viaRecovery = new Vault(dir);
    viaRecovery.unlock(recoveryKey);
    assert.ok(viaRecovery.unlocked);
  } finally {
    process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A local vault with everything the data key protects: two sets of books, a daily backup, removed books, a bank connection. */
function localBooks(dir) {
  const vault = new Vault(dir);
  vault.initialize({ mode: MODES.LOCAL });
  fs.mkdirSync(path.join(dir, 'backups'));
  const files = {
    'state.json': ['{"books":"mine"}', 'store'], 'state-business.json': ['{"books":"business"}', 'store'],
    'state-removed.json': ['{"books":"removed"}', 'store'], 'backups/state-2026-01-01.json': ['{"books":"older"}', 'store'],
    'simplefin-access.json': ['https://user:pass@bridge.example/simplefin', 'secret'],
  };
  for (const [name, [text, aad]] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), seal(text, vault.key(), aad));
  return { vault, files };
}
const allOpen = (vault, dir, files, when) => {
  for (const [name, [text]] of Object.entries(files)) assert.equal(vault.open(fs.readFileSync(path.join(dir, name), 'utf8')), text, `${name} ${when}`);
};

test('a copy of the folder from before the passphrase opens nothing saved since', () => {
  const dir = tmp(); const copy = tmp();
  try {
    const { vault, files } = localBooks(dir);
    fs.cpSync(dir, copy, { recursive: true });
    fs.writeFileSync(path.join(dir, 'state.json.corrupt-x'), seal('{}', Buffer.alloc(32, 7), 'store'));
    const damaged = fs.readFileSync(path.join(dir, 'state.json.corrupt-x'), 'utf8');
    const { recoveryKey } = vault.setPassphrase('a good long passphrase');

    const old = new Vault(copy);
    old.unlock();
    allOpen(old, copy, files, 'still opens in the old copy, as it was then');
    for (const name of Object.keys(files)) {
      assert.throws(() => old.open(fs.readFileSync(path.join(dir, name), 'utf8')), undefined, `${name} must not open with the older key`);
    }
    const record = JSON.parse(fs.readFileSync(path.join(dir, 'vault.json'), 'utf8'));
    assert.ok(!record.previous, 'the older key is forgotten once nothing needs it');
    assert.equal(vault.olderCopiesOpen(), false);
    assert.equal(fs.readFileSync(path.join(dir, 'state.json.corrupt-x'), 'utf8'), damaged, 'what no key opens is left alone');

    for (const secret of ['a good long passphrase', recoveryKey]) {
      const again = new Vault(dir);
      again.unlock(secret);
      allOpen(again, dir, files, 'opens with the new key');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

test('stopped at any moment while a passphrase is added, everything still opens', () => {
  // The process ends just before its nth file lands: a crash, or a power cut.
  const script = `
    import fs from 'node:fs';
    const { Vault } = await import(process.argv[1]);
    const vault = new Vault(process.argv[2]);
    vault.unlock();
    let n = Number(process.argv[3]); const real = fs.renameSync;
    fs.renameSync = (...a) => { if (n-- === 0) process.exit(9); return real(...a); };
    vault.setPassphrase('a good long passphrase');`;
  let stops = 0;
  for (let n = 0; ; n++) {
    const dir = tmp();
    try {
      const { files } = localBooks(dir);
      const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script, path.join(ROOT, 'server', 'vault.js'), dir, String(n)], { encoding: 'utf8' });
      assert.ok(status === 9 || status === 0, stderr);
      const vault = new Vault(dir);
      if (n === 0) assert.equal(vault.mode(), MODES.LOCAL, 'before the first file nothing has changed');
      vault.unlock(vault.mode() === MODES.LOCAL ? null : 'a good long passphrase');
      allOpen(vault, dir, files, `after stopping at file ${n}`);
      if (n > 0) {
        assert.ok(!vault.read().previous, `the next unlock finishes the move (stopped at ${n})`);
        assert.ok(!fs.existsSync(path.join(dir, 'local.key')));
      }
      if (status === 0) break;
      stops++;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  assert.equal(stops, 7, 'the vault, five files, and the vault again');
});

test('a file that cannot be rewritten keeps opening, and moves at the next unlock', () => {
  const dir = tmp();
  const real = fs.renameSync; const say = console.error;
  try {
    const { vault, files } = localBooks(dir);
    console.error = () => {};
    fs.renameSync = (from, to) => { if (to.endsWith('state-business.json')) throw new Error('ENOSPC'); return real(from, to); };
    const { recoveryKey } = vault.setPassphrase('a good long passphrase');
    assert.ok(recoveryKey, 'the recovery key is still handed over: there is no second chance to see it');
    allOpen(vault, dir, files, 'opens with a file left behind');
    vault.lock();
    fs.renameSync = real;
    vault.unlock('a good long passphrase');
    assert.ok(!vault.read().previous);
    allOpen(vault, dir, files, 'opens once moved');
  } finally {
    fs.renameSync = real; console.error = say;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a passphrase added by an earlier version is known to leave older copies open', () => {
  const dir = tmp();
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.PASSPHRASE, passphrase: 'a good long passphrase' });
    assert.equal(vault.olderCopiesOpen(), false, 'chosen on first run, there is no older copy');
    const record = vault.read();
    record.members[0].addedAt = '2030-01-01T00:00:00.000Z'; // as 1.3.0 left it
    fs.writeFileSync(path.join(dir, 'vault.json'), JSON.stringify(record));
    assert.equal(vault.olderCopiesOpen(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a vault that already has a passphrase is told to change it instead', () => {
  const dir = tmp();
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.PASSPHRASE, passphrase: 'a good long passphrase' });
    assert.throws(() => vault.setPassphrase('another good passphrase'), /already has a passphrase/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a passphrase too short to be worth typing is refused', () => {
  const dir = tmp();
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });
    assert.throws(() => vault.setPassphrase('short'), /at least 8 characters/);
    assert.equal(vault.mode(), MODES.LOCAL, 'and the vault is left exactly as it was');
    assert.ok(fs.existsSync(path.join(dir, 'local.key')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------- 8. sample data does not decide how real money is kept
//
// Demo and live used to share a directory, and therefore a vault. The demo
// initialises one in local mode without asking — correctly, nobody should
// invent a passphrase to look at sample data — and a later `npm start` found
// it already set up and adopted it in silence. Anyone who tried the demo
// first was never asked how their own money should be protected.

/** Start the real server on a free port and resolve once it says where. */
function startServer(env, t) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    env: { ...process.env, PORT: '0', SSF_NO_LISTEN: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { if (!child.killed) child.kill('SIGKILL'); });
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server never started: ${out}`)), 15000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]) }); }
    });
  });
}

test('running the demo leaves the live vault unset, so live mode still asks', async (t) => {
  const dir = tmp();
  try {
    const demo = await startServer({ SSF_DATA_DIR: dir, SSF_MODE: 'demo', SSF_QUIET: '' }, t);
    const demoStatus = await (await fetch(`http://127.0.0.1:${demo.port}/api/auth/status`)).json();
    assert.equal(demoStatus.needsSetup, false, 'the demo sets itself up, as it always did');
    demo.child.kill('SIGTERM');
    await new Promise((r) => demo.child.on('exit', r));

    assert.ok(fs.existsSync(path.join(dir, 'demo', 'vault.json')),
      'the demo vault lives in its own directory');
    assert.ok(!fs.existsSync(path.join(dir, 'vault.json')),
      'and nothing was written where live mode looks');

    const live = await startServer({ SSF_DATA_DIR: dir, SSF_MODE: 'live', SSF_QUIET: '' }, t);
    const liveStatus = await (await fetch(`http://127.0.0.1:${live.port}/api/auth/status`)).json();
    assert.equal(liveStatus.needsSetup, true,
      'live mode asks how real money is protected, instead of inheriting the demo answer');
    assert.equal(liveStatus.mode, null);
    live.child.kill('SIGTERM');
    await new Promise((r) => live.child.on('exit', r));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
