// Response headers, CSRF and rate limiting.
//
// None of this matters much against a careful attacker who already has code
// running as you — but all of it matters against the realistic threat for a
// local app: another page in the same browser, and a runaway script.

import { randomBytes, timingSafeEqual } from './crypto.js';

export const CSRF_COOKIE = 'ssf_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/**
 * Security headers on every response.
 *
 * script-src is strict: the app has no inline scripts and no inline event
 * handlers, so an injected <script> simply will not run. style-src has to
 * allow inline because the UI sets style attributes in about seventy places;
 * that is a real weakening, and a deliberate one — injected CSS can reskin a
 * page, injected JavaScript can read every transaction you have.
 */
export function securityHeaders() {
  return {
    'content-security-policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "object-src 'none'",
    ].join('; '),
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
  };
}

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/**
 * Stateless double-submit CSRF.
 *
 * The token is in a cookie the page can read and must be echoed in a header.
 * Another origin can do neither: it cannot read the cookie, and it cannot set
 * a custom header on a cross-site request without CORS consent. A client with
 * no cookies at all — curl, a script, the test suite — is not a CSRF target
 * and is allowed through, which is the same reasoning the Origin check uses.
 */
export function csrfOk(req) {
  const cookies = parseCookies(req);
  const cookieToken = cookies[CSRF_COOKIE];
  if (!cookieToken) return !req.headers.cookie; // no cookies at all: not a browser session
  const header = req.headers[CSRF_HEADER];
  return !!header && timingSafeEqual(cookieToken, header);
}

export function newCsrfToken() {
  return randomBytes(24).toString('base64url');
}

/** Readable by script on purpose — the page has to echo it back. */
export function csrfCookie(token) {
  return `${CSRF_COOKIE}=${token}; SameSite=Strict; Path=/`;
}

/**
 * Fixed-window rate limiting, per route class.
 *
 * Unlocking is the one endpoint worth guessing at, so it gets a slow limit —
 * but not so tight that someone who mistypes their own passphrase a few times
 * is locked out of their own finances. Twenty tries per quarter hour against
 * a scrypt-derived key is useless to an attacker and forgiving to a human.
 * Bulk endpoints get a modest limit to stop a runaway loop filling the disk;
 * reads are loose enough never to be noticed.
 */
const LIMITS = {
  unlock: { max: 20, windowMs: 15 * 60_000 },
  bulk: { max: 30, windowMs: 60_000 },
  write: { max: 240, windowMs: 60_000 },
  read: { max: 1200, windowMs: 60_000 },
};

export function routeClass(method, pathname) {
  if (pathname === '/api/auth/unlock' || pathname === '/api/auth/setup') return 'unlock';
  if (pathname === '/api/import' || pathname === '/api/sync' || pathname === '/api/simplefin/sync') return 'bulk';
  return method === 'GET' ? 'read' : 'write';
}

export class RateLimiter {
  constructor(limits = LIMITS) {
    this.limits = limits;
    this.windows = new Map();
  }

  /** @returns {{ok: boolean, retryAfter?: number}} */
  check(key, now = Date.now()) {
    const limit = this.limits[key.split(':')[0]] || this.limits.write;
    const entry = this.windows.get(key);
    if (!entry || now >= entry.resetAt) {
      if (this.windows.size > 500) for (const [k, w] of this.windows) if (now >= w.resetAt) this.windows.delete(k);
      this.windows.set(key, { count: 1, resetAt: now + limit.windowMs });
      return { ok: true };
    }
    entry.count++;
    if (entry.count > limit.max) {
      return { ok: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
    }
    return { ok: true };
  }

  /** Called after a successful unlock so a legitimate user is not punished. */
  clear(key) {
    this.windows.delete(key);
  }
}
