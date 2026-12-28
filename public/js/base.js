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
/** The categories to choose from, with the one it has now even when that is never offered. */
export const choices = (now) => (!now || CATEGORIES.includes(now) ? CATEGORIES : [...CATEGORIES, now]);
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
  `${n < 0 && !opts.noSign ? '\u2212' : ''}${moneyFormatter(!!opts.cents).format(Math.abs(Number(n) || 0))}`;

/**
 * What is left of one figure once another is taken from it, to the dollar both
 * are shown in. $3,205 out of $1,170 was "$2,034 over": right to the cent, and
 * wrong to anyone who checked it.
 */
export const rest = (total, ...parts) => parts.reduce((n, p) => n - Math.round(p), Math.round(total));

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function relDate(iso) {
  const days = Math.round((new Date(data.asOf) - new Date(iso)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 60) return ageText(days);
  return dt(iso);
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

