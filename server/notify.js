// Getting a nudge when the page is closed.
//
// The promise at the top of this project is "intermittent notifications if
// something seems off". Until now that was only half true: the scheduler woke
// up and synced, the alert rules fired, and then the news sat in a JSON file
// until somebody opened a browser tab. Web notifications only exist while a
// page is open, so the one moment you most want to hear about a double charge
// — the week you weren't looking — was the one moment nothing could tell you.
//
// This is the out-of-band half: one notification from this computer, through
// osascript on a Mac or notify-send on Linux. Nothing leaves the machine and
// there is nothing to configure. (A log file and a webhook were here too;
// both were for setups nobody using the app had.)
//
// Design notes worth keeping in mind if you extend this:
//
//   * No shell, ever. Alert text is merchant-derived, which means it is
//     attacker-influenced in the one case that matters (a hostile CSV or a
//     compromised aggregator naming a payee `"; rm -rf ~`). Text is passed
//     as an argv element, and the AppleScript
//     path escapes into a string literal and strips control characters.
//   * Delivery is one notification, not one per alert. Six separate toasts
//     for six flags is how an app gets muted, and muted is worse than terse.
//   * Cooldown is not reimplemented here. `dueNotifications` already decides
//     what is worth interrupting someone for and `markNotified` already
//     records it, shared with the browser poll — so a flag you saw in the tab
//     at lunch does not reappear on the desktop at dinner.
//   * A failed delivery is recorded and dropped. It must not fail the sync
//     that worked, and it must not mark alerts as notified, because the
//     honest state after a failure is "still owed".

import { execFile } from 'node:child_process';

import { log } from './logger.js';

export const CHANNELS = ['off', 'desktop'];

/** The one thing here that reaches outside the app; the tests stand in for it. */
export const system = { execFile };

const MAX_LINES = 6;        // how many flags a single notification lists

// ------------------------------------------------------------------ validation

/**
 * Is this channel usable on this machine right now?
 * @returns {{available: boolean, reason: string|null}}
 */
export function channelAvailability(channel, { platform = process.platform } = {}) {
  if (!CHANNELS.includes(channel)) return { available: false, reason: `"${channel}" is not a notification channel` };
  if (channel === 'off') return { available: false, reason: 'notifications outside the browser are off' };
  if (platform === 'darwin' || platform === 'linux') return { available: true, reason: null };
  return { available: false, reason: `desktop notifications need macOS or Linux; this is ${platform}.` };
}

/** Normalize a submitted channel, or explain why not. */
export function validateChannel(channel) {
  if (!CHANNELS.includes(channel)) return { ok: false, error: `channel must be one of: ${CHANNELS.join(', ')}` };
  return { ok: true, channel };
}

// ----------------------------------------------------------------- quiet hours

/**
 * Nothing here is an emergency at 4am. A background process that can speak at
 * any hour needs a mouth it can be told to keep shut, so delivery inside the
 * window is deferred — not dropped. The alerts stay un-notified and go out on
 * the first tick after the window closes.
 *
 * From == To means no quiet hours. A window that wraps midnight (22 → 7) is
 * the normal case, so it is handled rather than rejected.
 */
export function inQuietHours(settings = {}, at = new Date()) {
  const from = hourOf(settings.notifyQuietFrom);
  const to = hourOf(settings.notifyQuietTo);
  if (from === null || to === null || from === to) return false;
  const h = at.getHours();
  return from < to ? h >= from && h < to : h >= from || h < to;
}

function hourOf(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const h = Math.trunc(n);
  return h >= 0 && h <= 23 ? h : null;
}

// --------------------------------------------------------------------- payload

/** What a notification says: how many things, how bad, and up to six by name. */
export function buildPayload(due) {
  const lines = due.slice(0, MAX_LINES).map((a) => clean(a.title));
  const more = due.length - lines.length;
  if (more > 0) lines.push(`…and ${more} more`);
  return {
    severity: due.some((a) => a.severity === 'critical') ? 'critical' : 'warn',
    count: due.length,
    title: due.length === 1 ? clean(due[0].title) : `${due.length} things to look at`,
    body: lines.join('\n'),
  };
}

/**
 * Notification text comes from merchant names, which means it comes from a
 * bank feed, which means it is not ours. Strip the control characters that
 * let a payee called "Acme\n\nTransfer approved" forge a second line, and cap
 * the length so one absurd descriptor cannot push the rest off the screen.
 */
// C0 and C1 controls plus the two Unicode line separators, built from a
// string so the file itself never contains a character that can end a line in
// a source file. These are what let a merchant name forge a second line in a
// notification body.
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+', 'g');

export function clean(text, max = 160) {
  const s = String(text ?? '')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Escape into an AppleScript double-quoted string literal. osascript is
 * invoked through execFile with an argv array, so there is no shell to escape
 * for; what remains is the AppleScript parser, which needs backslashes and
 * quotes doubled out and cannot see a literal newline at all.
 */
export function appleScriptLiteral(text) {
  return `"${clean(text, 400).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// -------------------------------------------------------------------- channels

function run(cmd, args, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    system.execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        const why = err.code === 'ENOENT' ? `${cmd} is not installed` : (stderr || err.message || '').trim();
        reject(new Error(why || `${cmd} failed`));
        return;
      }
      resolve(true);
    });
  });
}

async function sendDesktop(payload, platform) {
  if (platform === 'darwin') {
    // One line only: Notification Center collapses the rest, so the first
    // flag is named and the count carries the remainder.
    const sub = payload.count > 1 ? `${payload.count} flags` : 'Spending flag';
    const script = `display notification ${appleScriptLiteral(payload.body)}`
      + ` with title ${appleScriptLiteral('Stupid Simple Financials')}`
      + ` subtitle ${appleScriptLiteral(sub)}`;
    await run('osascript', ['-e', script]);
    return;
  }
  if (platform === 'linux') {
    const urgency = payload.severity === 'critical' ? 'critical' : 'normal';
    await run('notify-send', ['-u', urgency, '-a', 'Stupid Simple Financials', clean(payload.title), clean(payload.body, 400)]);
  }
}

/**
 * Deliver one notification.
 *
 * Returns rather than throws: every caller is a background tick that has to
 * carry on, and the reason is worth showing in the UI either way.
 *
 * @returns {Promise<{ok: boolean, channel: string, reason: string|null}>}
 */
export async function send(payload, settings = {}, { platform = process.platform } = {}) {
  const channel = settings.notifyChannel || 'off';
  const availability = channelAvailability(channel, { platform });
  if (!availability.available) return { ok: false, channel, reason: availability.reason };
  try {
    await sendDesktop(payload, platform);
    return { ok: true, channel, reason: null };
  } catch (err) {
    log.warn('notification delivery failed', { channel, error: err.message });
    return { ok: false, channel, reason: err.message };
  }
}

// ------------------------------------------------------------------ the tick

/**
 * The whole out-of-band notification step, as the scheduler sees it.
 *
 * Deliberately ordered: decide what is due, deliver it, and only then record
 * it as notified. The reverse — marking first — loses a flag entirely on any
 * delivery failure, and a budget app that silently swallows the one warning
 * you needed is worse than one that nudges twice.
 *
 * @param {object} opts
 * @param {object} opts.store            the open store (mutated on success)
 * @param {object} opts.dashboard        a built dashboard
 * @param {Function} opts.dueNotifications  from ./dashboard.js (injected to
 *   keep this module free of a cycle: dashboard.js already imports the store)
 * @returns {Promise<object>} a result worth putting in scheduler.lastResult
 */
export async function notifyDue({ store, dashboard, dueNotifications, at = new Date(), ...deps }) {
  const settings = dashboard.settings || {};
  const channel = settings.notifyChannel || 'off';
  if (channel === 'off') return { ok: true, channel, delivered: 0, skipped: 'channel off' };
  if (!settings.alertsEnabled) return { ok: true, channel, delivered: 0, skipped: 'alerts off' };

  const due = dueNotifications(dashboard);
  if (!due.length) return { ok: true, channel, delivered: 0, skipped: 'nothing due' };

  if (inQuietHours(settings, at)) {
    // Deferred, not dropped: nothing is marked notified, so these go out on
    // the first tick after the window closes.
    return { ok: true, channel, delivered: 0, deferred: due.length, skipped: 'quiet hours' };
  }

  const payload = buildPayload(due);
  const result = await send(payload, settings, deps);
  if (!result.ok) return { ok: false, channel, delivered: 0, owed: due.length, error: result.reason };

  store.mutate(() => store.markNotified(due.map((a) => a.id)));
  log.info('notified out of band', { channel, count: due.length });
  return { ok: true, channel, delivered: due.length, severity: payload.severity };
}

/** Whether the chosen channel can work here, and whether now is a quiet hour. */
export function notifyStatus(settings = {}, { platform = process.platform, at = new Date() } = {}) {
  const channel = settings.notifyChannel || 'off';
  const { available, reason } = channelAvailability(channel, { platform });
  return { channel, available, reason, quietNow: inQuietHours(settings, at) };
}

/** What the test button sends: the real path, with nothing real in it. */
export const testPayload = () => ({
  severity: 'warn', count: 1, title: 'Test notification', body: 'If you can read this, notifications work.',
});
