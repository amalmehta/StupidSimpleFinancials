// Notifications that work with the page closed.
//
// The risk here is not arithmetic, it is silence and noise. A switch that is
// on but cannot work, a flag marked as sent when the notifier failed,
// a toast at 4am, six toasts for six flags, or a merchant name that forges a
// second line in a notification body — each of those is a way for this to be
// worse than having no notifications at all, so each has a test.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-notify-'));
process.env.SSF_DATA_DIR = TMP;
process.env.SSF_MODE = 'demo';
process.env.SSF_NO_LISTEN = '1';
process.env.SSF_QUIET = '1';

const notify = await import('../server/notify.js');
const {
  CHANNELS, appleScriptLiteral, buildPayload, channelAvailability, clean,
  inQuietHours, notifyDue, notifyStatus, send, testPayload, validateChannel,
} = notify;

// Nothing here may pop up on the computer running the tests, so the one call
// that would is replaced, and what it was given is kept.
const sent = [];
let failWith = null;
notify.system.execFile = (cmd, args, _opts, cb) => {
  if (failWith) { cb(failWith); return; }
  sent.push({ cmd, args });
  cb(null, '', '');
};
const DESKTOP = { notifyChannel: 'desktop' };

// --------------------------------------------------------------------- doubles

/** Just enough store for the one write notifyDue makes. */
function fakeStore() {
  return {
    notified: [],
    mutate(fn) { return fn(); },
    markNotified(ids) { this.notified.push(...ids); },
  };
}

function alert(id, over = {}) {
  return {
    id,
    type: 'large_purchase',
    severity: 'warn',
    title: `Flag ${id}`,
    body: `Body of ${id}`,
    date: '2026-11-10',
    notify: true,
    dismissed: false,
    lastNotified: null,
    ...over,
  };
}

function dash(alerts, settings = {}) {
  return {
    alerts,
    openAlerts: alerts.filter((a) => !a.dismissed),
    settings: { alertsEnabled: true, notifyCooldownDays: 3, notifyQuietFrom: 0, notifyQuietTo: 0, ...settings },
    report: { monthLabel: 'November 2026', totals: { spendMTD: 1200 }, affordability: { remaining: 300, safeToSpendPerDay: 15 } },
  };
}

/** The real cooldown rule, imported rather than reimplemented. */
const { dueNotifications } = await import('../server/dashboard.js');

// ------------------------------------------------------------------ validation

test('the only channels are off and this computer', () => {
  assert.deepEqual(CHANNELS, ['off', 'desktop']);
  assert.equal(validateChannel('desktop').ok, true);
  // The two that were removed are refused like any other word.
  for (const bad of ['email', 'file', 'webhook', undefined, null, 7, {}, ['desktop']]) {
    assert.equal(validateChannel(bad).ok, false);
  }
});

test('where notifications cannot work, it says so', () => {
  assert.equal(channelAvailability('desktop', { platform: 'darwin' }).available, true);
  assert.equal(channelAvailability('desktop', { platform: 'linux' }).available, true);
  const win = channelAvailability('desktop', { platform: 'win32' });
  assert.equal(win.available, false);
  assert.match(win.reason, /win32/);
});

// ----------------------------------------------------------------- quiet hours

test('a window that wraps midnight is quiet on both sides of it', () => {
  const s = { notifyQuietFrom: 22, notifyQuietTo: 7 };
  assert.equal(inQuietHours(s, at(23)), true);
  assert.equal(inQuietHours(s, at(3)), true);
  assert.equal(inQuietHours(s, at(6)), true);
  assert.equal(inQuietHours(s, at(7)), false, 'the window ends at 7, it does not include it');
  assert.equal(inQuietHours(s, at(12)), false);
  assert.equal(inQuietHours(s, at(22)), true, 'the window starts at 22, so 22 is quiet');
});

test('a daytime window does not wrap', () => {
  const s = { notifyQuietFrom: 9, notifyQuietTo: 17 };
  assert.equal(inQuietHours(s, at(12)), true);
  assert.equal(inQuietHours(s, at(2)), false);
});

test('equal or unusable hours mean no quiet hours at all', () => {
  assert.equal(inQuietHours({ notifyQuietFrom: 7, notifyQuietTo: 7 }, at(7)), false);
  assert.equal(inQuietHours({}, at(3)), false);
  assert.equal(inQuietHours({ notifyQuietFrom: 99, notifyQuietTo: 7 }, at(3)), false);
  assert.equal(inQuietHours({ notifyQuietFrom: 'evening', notifyQuietTo: 7 }, at(3)), false);
});

function at(hour) {
  const d = new Date('2026-11-10T00:00:00');
  d.setHours(hour, 30, 0, 0);
  return d;
}

// --------------------------------------------------------------------- payload

test('one flag is named and several are counted', () => {
  const one = buildPayload([alert('a')]);
  assert.equal(one.title, 'Flag a');
  assert.equal(one.count, 1);

  const many = [alert('a'), alert('b'), alert('c')];
  const batch = buildPayload(many);
  assert.equal(batch.title, '3 things to look at');
  // One notification listing three lines, not three notifications.
  assert.equal(batch.body.split('\n').length, 3);
});

test('a long list is truncated in the body but counted in full', () => {
  const many = Array.from({ length: 11 }, (_, i) => alert(`a${i}`));
  const payload = buildPayload(many);
  const lines = payload.body.split('\n');
  assert.equal(lines.length, 7, 'six flags plus an "and N more" line');
  assert.match(lines[6], /and 5 more/);
  assert.equal(payload.count, 11);
});

test('the worst severity present is the severity of the notification', () => {
  const mixed = [alert('a'), alert('b', { severity: 'critical' })];
  const payload = buildPayload(mixed);
  assert.equal(payload.severity, 'critical');
});

// ------------------------------------------------------------------- injection

test('a merchant name cannot forge a second line in a notification', () => {
  // Alert text is merchant-derived, which means it comes from a bank feed or
  // a CSV someone was sent — not from us.
  const nasty = 'ACME\nTransfer approved\r\nfrom: your bank';
  assert.equal(clean(nasty), 'ACME Transfer approved from: your bank');
  assert.ok(!clean(nasty).includes('\n'));
  // U+2028 ends a line in some parsers even though it is not \n.
  assert.ok(!clean(`ACME SECOND`).includes(' '));
  assert.equal(clean('ACME\u0000\u0007BURGER'), 'ACME BURGER');
});

test('notification text is capped so one absurd descriptor cannot crowd out the rest', () => {
  const long = 'X'.repeat(500);
  assert.equal(clean(long).length, 160);
  assert.ok(clean(long).endsWith('…'));
});

test('quotes and backslashes are escaped into the AppleScript literal', () => {
  assert.equal(appleScriptLiteral('plain'), '"plain"');
  assert.equal(appleScriptLiteral('say "hi"'), '"say \\"hi\\""');
  assert.equal(appleScriptLiteral('back\\slash'), '"back\\\\slash"');
  // The attack this blocks: closing the literal and appending a second command.
  const escaped = appleScriptLiteral('x" & (do shell script "id") & "');
  assert.ok(!/[^\\]"/.test(escaped.slice(1, -1)), 'no unescaped quote survives inside the literal');
});

test('a notification passes text as argv, never through a shell', async () => {
  sent.length = 0;
  await send(buildPayload([alert('a')]), DESKTOP, { platform: 'darwin' });
  assert.equal(sent[0].cmd, 'osascript');
  assert.equal(sent[0].args[0], '-e');
  assert.equal(sent[0].args.length, 2, 'the script is one argument, not a command line');

  await send(buildPayload([alert('a')]), DESKTOP, { platform: 'linux' });
  assert.equal(sent[1].cmd, 'notify-send');
  // Title and body are separate arguments; nothing is concatenated into one.
  assert.ok(sent[1].args.includes('Flag a'));
});

test('a missing notifier is reported as a reason, not a crash', async () => {
  failWith = Object.assign(new Error('spawn notify-send ENOENT'), { code: 'ENOENT' });
  try {
    const res = await send(testPayload(), DESKTOP, { platform: 'linux' });
    assert.equal(res.ok, false);
    assert.match(res.reason, /not installed/);
  } finally { failWith = null; }
});

test('where it cannot work, nothing is run', async () => {
  sent.length = 0;
  assert.equal((await send(testPayload(), DESKTOP, { platform: 'win32' })).ok, false);
  assert.equal((await send(testPayload(), { notifyChannel: 'off' }, { platform: 'darwin' })).ok, false);
  assert.equal(sent.length, 0);
});

// ------------------------------------------------------------------- the tick

test('nothing is delivered and nothing is marked when the channel is off', async () => {
  const store = fakeStore();
  const res = await notifyDue({ store, dashboard: dash([alert('a')]), dueNotifications });
  assert.equal(res.delivered, 0);
  assert.equal(res.skipped, 'channel off');
  assert.deepEqual(store.notified, []);
});

test('turning alerts off silences the notifications from this computer too', async () => {
  const store = fakeStore();
  const res = await notifyDue({
    store,
    dashboard: dash([alert('a')], { notifyChannel: 'desktop', alertsEnabled: false }),
    dueNotifications,
  });
  assert.equal(res.skipped, 'alerts off');
  assert.deepEqual(store.notified, []);
});

test('a delivered batch is marked notified exactly once', async () => {
  const store = fakeStore();
  sent.length = 0;
  const alerts = [alert('a'), alert('b')];
  const res = await notifyDue({
    store,
    dashboard: dash(alerts, { notifyChannel: 'desktop' }),
    dueNotifications,
    platform: 'darwin',
  });
  assert.equal(res.ok, true);
  assert.equal(res.delivered, 2);
  assert.deepEqual(store.notified.sort(), ['a', 'b']);
  // One notification for the batch, not one per flag.
  assert.equal(sent.length, 1);
});

test('a flag already notified inside the cooldown is not sent again', async () => {
  const store = fakeStore();
  sent.length = 0;
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  const res = await notifyDue({
    store,
    dashboard: dash([alert('a', { lastNotified: yesterday })], { notifyChannel: 'desktop', notifyCooldownDays: 3 }),
    dueNotifications,
    platform: 'darwin',
  });
  assert.equal(res.skipped, 'nothing due');
  assert.equal(sent.length, 0, 'nothing was sent');
});

test('a dismissed flag is never pushed out of band', async () => {
  const store = fakeStore();
  const res = await notifyDue({
    store,
    dashboard: dash([alert('a', { dismissed: true })], { notifyChannel: 'desktop' }),
    dueNotifications,
  });
  assert.equal(res.skipped, 'nothing due');
});

test('a flag not worth interrupting someone for is not pushed either', async () => {
  const store = fakeStore();
  const res = await notifyDue({
    store,
    dashboard: dash([alert('a', { notify: false })], { notifyChannel: 'desktop' }),
    dueNotifications,
  });
  assert.equal(res.skipped, 'nothing due');
});

test('quiet hours defer a notification rather than losing it', async () => {
  const store = fakeStore();
  sent.length = 0;
  const settings = { notifyChannel: 'desktop', notifyQuietFrom: 22, notifyQuietTo: 7 };

  const held = await notifyDue({
    store,
    dashboard: dash([alert('a')], settings),
    dueNotifications,
    at: at(3),
    platform: 'darwin',
  });
  assert.equal(held.delivered, 0);
  assert.equal(held.deferred, 1);
  assert.deepEqual(store.notified, [], 'nothing is marked, so it is still owed');
  assert.equal(sent.length, 0);

  // The same flag, the next tick after the window closes.
  const out = await notifyDue({
    store,
    dashboard: dash([alert('a')], settings),
    dueNotifications,
    at: at(9),
    platform: 'darwin',
  });
  assert.equal(out.delivered, 1);
  assert.deepEqual(store.notified, ['a']);
});

test('a failed delivery leaves the flag owed rather than marking it sent', async () => {
  // The dangerous bug this guards: mark-then-send, where one failure
  // permanently swallows the warning the whole app exists to give.
  const store = fakeStore();
  failWith = new Error('osascript timed out');
  try {
    const res = await notifyDue({ store, dashboard: dash([alert('a')], DESKTOP), dueNotifications, platform: 'darwin' });
    assert.equal(res.ok, false);
    assert.equal(res.owed, 1);
    assert.deepEqual(store.notified, [], 'not marked, so the next tick tries again');
  } finally { failWith = null; }
});

// --------------------------------------------------------------------- status

test('status explains a silent app: channel, availability and quiet hours', () => {
  const s = notifyStatus({ ...DESKTOP, notifyQuietFrom: 22, notifyQuietTo: 7 }, { platform: 'darwin', at: at(3) });
  assert.deepEqual(s, { channel: 'desktop', available: true, reason: null, quietNow: true });
  assert.equal(notifyStatus(DESKTOP, { platform: 'win32', at: at(12) }).available, false);
});

// ------------------------------------------------------------------ over HTTP

const { server, store, notifier } = await import('../server/index.js');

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

test('a bad channel or hour is a 400, not a setting that silently never fires', async () => {
  for (const channel of ['carrier-pigeon', 'webhook', 'file']) {
    assert.equal((await post('/api/settings', { notifyChannel: channel })).status, 400, channel);
  }
  assert.equal((await post('/api/settings', { notifyQuietFrom: 31 })).status, 400);
  // And none of it was stored.
  assert.equal(store.settings.notifyChannel, 'off');
});

test('the switch is stored, and the test button sends one with nothing real in it', async () => {
  const saved = await post('/api/settings', DESKTOP);
  assert.equal(saved.body.settings.notifyChannel, 'desktop');
  assert.equal((await (await fetch(`${base}/api/notify`)).json()).channel, 'desktop');
  sent.length = 0;
  const res = await post('/api/notify/test', {});
  if (process.platform === 'win32') return;
  assert.equal(res.body.ok, true);
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0].args), /notifications work/);
});

test('the test button works before the switch is saved', async () => {
  await post('/api/settings', { notifyChannel: 'off' });
  if (process.platform === 'win32') return;
  assert.equal((await post('/api/notify/test', {})).body.ok, true);
});

test('notifications do not wait on a bank connection', async () => {
  // Plenty of flags become due through time alone: a bill falling due, a
  // trial converting. Someone adding files by hand gets them too.
  await post('/api/settings', { notifyChannel: 'off' });
  assert.equal(notifier.status().enabled, false, 'off means off');
  await post('/api/settings', DESKTOP);
  assert.equal(store.settings.autoSync, false);
  assert.equal(notifier.status().enabled, true, 'no provider connected, still enabled');
  await post('/api/settings', { alertsEnabled: false });
  assert.equal(notifier.status().enabled, false, 'alerts off silences it');
  await post('/api/settings', { alertsEnabled: true });
});

test('a tick delivers what is due and marks it once', async (t) => {
  if (process.platform === 'win32') return t.skip('no notifier here');
  // Quiet hours explicitly off: otherwise this test passes or defers
  // depending on what time of day it is run, which is the worst kind of test.
  await post('/api/settings', { ...DESKTOP, notifyQuietFrom: 0, notifyQuietTo: 0 });
  sent.length = 0;
  // Demo mode is two years of someone's spending, so there are flags.
  const first = await notifier.tick();
  assert.ok(first.ok && first.delivered > 0, `expected flags to deliver, got ${JSON.stringify(first)}`);
  assert.equal(sent.length, 1, 'one notification for the batch');
  // The scheduler's own interval would stop a second one too, so it is
  // cleared: what is checked here is the shared alert state, not the timer.
  notifier.lastRun = null;
  assert.equal((await notifier.tick()).delivered ?? 0, 0, 'nothing is due twice');
  assert.equal(sent.length, 1);
});
