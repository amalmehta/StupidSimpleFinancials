// Who is asking: sessions, their cookies, and which origins may write.

import { randomBytes, timingSafeEqual } from './crypto.js';
import { MODES } from './vault.js';
import { CSRF_COOKIE, RateLimiter, csrfCookie, newCsrfToken, parseCookies } from './http-security.js';
import { vault } from './context.js';

export const LOCK_MINUTES = Number(process.env.SSF_LOCK_MINUTES || 30);

/**
 * Sessions live in memory only: a restart locks the app again, which is the
 * behaviour you want from something holding your bank history.
 */
export const sessions = new Map();
const SESSION_COOKIE = 'ssf_session';
export const limiter = new RateLimiter();

const idle = (meta) => Date.now() - meta.seen > LOCK_MINUTES * 60000;

export function createSession() {
  for (const [t, meta] of sessions) if (idle(meta)) sessions.delete(t);
  const token = randomBytes(32).toString('base64url');
  sessions.set(token, { created: Date.now(), seen: Date.now() });
  return token;
}

function sessionFrom(req) {
  const header = req.headers.cookie || '';
  const match = header.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  if (!match) return null;
  const token = match.slice(SESSION_COOKIE.length + 1);
  for (const [known, meta] of sessions) {
    if (!timingSafeEqual(known, token)) continue;
    if (idle(meta)) {
      sessions.delete(known);
      return null;
    }
    // The page checks for news on its own. That isn't someone using it.
    if (!req.headers['x-ssf-background']) meta.seen = Date.now();
    return meta;
  }
  return null;
}

/** Does this request get to touch the data? */
export function authorized(req) {
  if (vault.mode() !== MODES.PASSPHRASE) return true; // local mode: no login
  return !!sessionFrom(req);
}

export function authState(req) {
  return {
    configured: vault.exists(),
    mode: vault.mode(),
    needsSetup: !vault.exists(),
    locked: vault.mode() === MODES.PASSPHRASE && !authorized(req),
    lockMinutes: LOCK_MINUTES,
    olderCopiesOpen: vault.olderCopiesOpen(),
  };
}

/**
 * Cross-origin protection, for reads and writes.
 *
 * A page on any website can POST to http://localhost:4173 in the background;
 * the browser sends the request whether or not it can read the reply, which is
 * enough to wipe the store or queue cleanup decisions. Browsers always attach
 * Origin to cross-site requests, so same-origin and genuinely origin-less
 * callers (curl, the test suite) pass and everything else is refused.
 *
 * Host is checked too: DNS rebinding resolves an attacker's domain to
 * 127.0.0.1, which would otherwise look same-origin and could read everything.
 */
export function originAllowed(req) {
  const host = String(req.headers.host || '');
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const localHosts = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
  if (!localHosts.has(hostname)) return false;

  const origin = req.headers.origin;
  if (!origin) return true; // non-browser client
  try {
    const u = new URL(origin);
    return localHosts.has(u.hostname);
  } catch {
    return false;
  }
}

/**
 * HttpOnly so script cannot read it, SameSite=Strict so it never rides along
 * on a cross-site request. No Secure flag: this is served over plain http on
 * loopback, where setting it would stop the cookie working at all. No expiry
 * either: it had one, counted from unlocking, so the app locked on someone
 * half an hour in however busy they were. The server counts idle time instead.
 */
export function setSessionCookie(res, token) {
  appendCookie(res, `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`);
}

function appendCookie(res, cookie) {
  const existing = res.getHeader('set-cookie');
  const list = existing ? (Array.isArray(existing) ? existing : [existing]) : [];
  res.setHeader('set-cookie', [...list, cookie]);
}

export function clearSessionCookie(res) {
  appendCookie(res, `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

/** Hand the page a CSRF token the first time it asks for anything. */
export function ensureCsrf(req, res) {
  const existing = parseCookies(req)[CSRF_COOKIE];
  if (existing) return existing;
  const token = newCsrfToken();
  appendCookie(res, csrfCookie(token));
  return token;
}
