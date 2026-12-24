// Formatting, the shared state, and the helpers every screen uses. Imports nothing, so it is ready before anything else runs.
import { dateText } from '../views.js';


export const $ = (sel) => document.querySelector(sel);
export let data = null;
export let pollTimer = null;

// ------------------------------------------------------------- formatting
// Mirrors the server formatter: the configured currency, not a hardcoded $.
export let CURRENCY = 'USD';
export let LOCALE = 'en-US';

// Shared state. Other modules read these live; only base assigns them, through the setters.
export let CATEGORIES = [];
export let pendingFiles = [];
export let ACCOUNT_KINDS = [];
export function setData(d) { data = d; }
export function setCurrency(c) { CURRENCY = c; }
export function setLocale(l) { LOCALE = l; }
export function setPollTimer(t) { pollTimer = t; }
export function setCategories(c) { CATEGORIES = c; }
export function setAccountKinds(k) { ACCOUNT_KINDS = k; }
export function setPendingFiles(f) { pendingFiles = f; }
export const moneyFormatters = new Map();

export function moneyFormatter(cents) {
  const key = `${LOCALE}:${CURRENCY}:${cents}`;
  if (!moneyFormatters.has(key)) {
    let f;
    try {
      f = new Intl.NumberFormat(LOCALE, {
        style: 'currency', currency: CURRENCY,
        minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0,
      });
    } catch {
      f = new Intl.NumberFormat(LOCALE, {
        minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0,
      });
    }
    moneyFormatters.set(key, f);
  }
  return moneyFormatters.get(key);
}

export const money = (n, opts = {}) =>
  `${n < 0 && !opts.noSign ? '-' : ''}${moneyFormatter(!!opts.cents).format(Math.abs(Number(n) || 0))}`;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function relDate(iso) {
  const days = Math.round((new Date(data.asOf) - new Date(iso)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return iso;
}

/** 140 → "5 months ago", 400 → "over a year ago". */
export function ageText(days) {
  if (days < 1) return 'today';
  if (days < 60) return `${Math.round(days / 7) || 1} week${Math.round(days / 7) === 1 ? '' : 's'} ago`;
  if (days < 365) return `${Math.round(days / 30.4)} months ago`;
  return days < 730 ? 'over a year ago' : `${Math.floor(days / 365)} years ago`;
}

/** "Dec 18" for a date this year, "Jun 8, 2025" for another (views.js). */
/** The day a moment fell on by this computer's clock: a stamp is UTC, and ten at night on the 23rd read as the 24th. */
export const dayOf = (stamp) => { const d = new Date(stamp); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const dt = (iso) => dateText(iso, data?.asOf || new Date().toISOString());

/** "2027-04" as "April 2027". */
export function monthName(key) {
  const [y, m] = String(key).split('-').map(Number);
  if (!y || !m) return String(key);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The name a merchant goes by on screen: yours if you gave one, else readable. */
export function nameOf(merchant) {
  return data?.merchantNames?.[merchant] || merchant;
}

export function deltaTag(pct) {
  // A bare dash read as "no data"; level with usual is a fact worth saying.
  if (pct === 0) return '<span class="delta flat" title="The same as usual">as usual</span>';
  if (!Number.isFinite(pct)) return '';
  const cls = pct > 0 ? 'up' : 'down';
  // Past tripling, a percentage stops meaning anything ("+2496%"); a multiple
  // is the same fact in a form people read at a glance ("26× usual").
  if (pct >= 200) {
    const times = (pct + 100) / 100;
    const shown = times < 10 ? String(Math.round(times * 10) / 10) : String(Math.round(times));
    return `<span class="delta ${cls}" title="${pct > 0 ? '+' : ''}${pct}%">${shown}× usual</span>`;
  }
  return `<span class="delta ${cls}">${pct > 0 ? '+' : ''}${pct}%</span>`;
}
