// Small helpers shared across the app. No dependencies on purpose: this runs
// with a bare `node server/index.js`, no install step, fully offline.

import { createHash } from 'node:crypto';

export const DAY_MS = 86400000;

/** Deterministic PRNG so demo data is stable for a given seed. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 'YYYY-MM-DD' for a Date, in local time (bank statements are local-dated). */
export function toISO(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function fromISO(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// Dates and schedules said in everyday words ("Dec 18", "every 2 weeks"),
// the same on the page and in the alerts the server writes.
export { dateText, howOften } from '../public/views.js';

export function today() {
  return toISO(new Date());
}

/**
 * Days since the epoch, straight from the ISO string.
 *
 * Date arithmetic was the hottest thing in the whole analysis: diffDays built
 * two Date objects per call and the alert rules call it several times per
 * transaction. This is Howard Hinnant's days_from_civil — pure integer maths,
 * no allocation — and as a bonus it is exact across daylight-saving boundaries,
 * where subtracting timestamps gives 23- or 25-hour "days".
 */
const DAY_CACHE = new Map();

export function dayNumber(iso) {
  const hit = DAY_CACHE.get(iso);
  if (hit !== undefined) return hit;
  const y = +iso.slice(0, 4);
  const m = +iso.slice(5, 7);
  const d = +iso.slice(8, 10);
  const yy = y - (m <= 2 ? 1 : 0);
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const n = era * 146097 + doe - 719468;
  if (DAY_CACHE.size < 20000) DAY_CACHE.set(iso, n);
  return n;
}

/** Inverse of dayNumber: civil_from_days. */
export function isoFromDayNumber(n) {
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const year = y + (m <= 2 ? 1 : 0);
  return `${String(year).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function addDays(iso, n) {
  return isoFromDayNumber(dayNumber(iso) + n);
}

/**
 * The same day of the month, n months on, clamped to that month's length:
 * Jan 31 + 1 month is Feb 28 (or 29), not Mar 3. `day` overrides the day kept,
 * so a bill anchored on the 31st comes back to the 31st after a short month.
 */
export function addMonthsKeepDay(iso, n, day = +iso.slice(8, 10)) {
  const total = +iso.slice(0, 4) * 12 + (+iso.slice(5, 7) - 1) + n;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  const len = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(day, len)).padStart(2, '0')}`;
}

export function diffDays(isoA, isoB) {
  return dayNumber(isoA) - dayNumber(isoB);
}

/** 'YYYY-MM' bucket key. */
export function monthKey(iso) {
  return iso.slice(0, 7);
}

export function monthStart(key) {
  return `${key}-01`;
}

export function daysInMonth(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/** Walk back `n` month keys ending at `key` (inclusive), oldest first. */
export function lastMonths(key, n) {
  const [y, m] = key.split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(y, m - 1 - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/**
 * Month labels go through Intl, which costs ~2ms a call — and the report asks
 * for the same handful of months a couple of dozen times per build. There are
 * only ever a few distinct keys, so memoize them.
 */
const LABEL_CACHE = new Map();
const SHORT_LABEL_CACHE = new Map();

export function monthLabel(key) {
  let hit = LABEL_CACHE.get(key);
  if (hit === undefined) {
    const [y, m] = key.split('-').map(Number);
    hit = new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
    LABEL_CACHE.set(key, hit);
  }
  return hit;
}

/** Compact axis label — the year only shows where it changes. */
export function monthLabelShort(key) {
  let hit = SHORT_LABEL_CACHE.get(key);
  if (hit === undefined) {
    const [y, m] = key.split('-').map(Number);
    const mon = new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short' });
    hit = m === 1 ? `${mon} '${String(y).slice(2)}` : mon;
    SHORT_LABEL_CACHE.set(key, hit);
  }
  return hit;
}

export const round2 = (n) => Math.round(n * 100) / 100;

/**
 * What a sum allows a day, over the days left counting today. In whole dollars
 * and rounded down: spend it every day and you never pass the sum.
 */
export const aDay = (sum, days) => Math.floor(Math.max(0, sum) / Math.max(1, days));

/**
 * The one money formatter. It honours the configured currency instead of
 * hardcoding dollars, which the settings screen has always implied it did.
 */
let displayCurrency = 'USD';
let displayLocale = 'en-US';
const formatterCache = new Map();

export function setDisplayCurrency(currency, locale) {
  displayCurrency = currency || 'USD';
  displayLocale = locale || displayLocale;
  formatterCache.clear();
}

export function getDisplayCurrency() {
  return displayCurrency;
}

function formatter(cents) {
  const key = `${displayLocale}:${displayCurrency}:${cents}`;
  let f = formatterCache.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat(displayLocale, {
        style: 'currency',
        currency: displayCurrency,
        minimumFractionDigits: cents ? 2 : 0,
        maximumFractionDigits: cents ? 2 : 0,
      });
    } catch {
      // An unknown currency code must not take the whole page down.
      f = new Intl.NumberFormat(displayLocale, {
        minimumFractionDigits: cents ? 2 : 0,
        maximumFractionDigits: cents ? 2 : 0,
      });
    }
    formatterCache.set(key, f);
  }
  return f;
}

export function fmtMoney(n, cents = true) {
  return formatter(cents).format(Math.abs(Number(n) || 0));
}

/**
 * Money in a sentence that nobody will look up: a total, an average, an
 * estimate. fmtMoney is for a charge as it stands on a statement. "$573.59 a
 * month ($6,883.08 a year)" was four digits of precision about a guess.
 */
export function aboutMoney(n) {
  return fmtMoney(n, Math.abs(Number(n) || 0) < 10);
}

export function sum(arr, fn = (x) => x) {
  let t = 0;
  for (const x of arr) t += fn(x);
  return t;
}

/**
 * A lasting change in the same payment: at least three alike, then `after` or
 * more alike at another amount. Null when the latest is no different.
 * @param {Array<{date: string, amount: number}>} rows  oldest first, amounts above zero
 */
export function stepIn(rows, after = 1, apart = 0.02) {
  const like = (a, b) => Math.abs(a - b) <= Math.max(a, b) * 0.02;
  const now = rows.at(-1)?.amount;
  let i = rows.length - 1;
  while (i > 0 && like(rows[i - 1].amount, now)) i--;
  const old = rows.slice(Math.max(0, i - 3), i);
  if (rows.length - i < after || old.length < 3 || !old.every((r) => like(r.amount, old.at(-1).amount))) return null;
  const was = old.at(-1).amount;
  return Math.abs(now - was) > was * apart ? { was, now, left: old.at(-1).date, rows: rows.slice(i) } : null;
}

export function median(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Stable short hash — used for alert ids so cooldowns survive restarts. */
export function hashId(...parts) {
  const str = parts.join('|');
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

const US_STATES = new Set(('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH ' +
  'NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR').split(' '));
// Words that open a city name. Only cut when they come after the first word,
// so "SANTA FE COFFEE" and "NEW BALANCE" keep their names.
const CITY_OPENERS = new Set(['SAN', 'SANTA', 'LOS', 'LAS', 'NEW', 'ST', 'SAINT', 'FORT', 'FT', 'EL', 'PALO',
  'MOUNTAIN', 'MT', 'NORTH', 'SOUTH', 'EAST', 'WEST', 'REDWOOD', 'DALY', 'MENLO', 'SALT', 'PALM', 'BEVERLY',
  'CULVER', 'FOSTER', 'HALF', 'HUNTINGTON', 'NEWPORT', 'OVERLAND', 'COLORADO', 'KANSAS', 'OKLAHOMA', 'JERSEY',
  'VIRGINIA', 'LONG', 'BATON', 'CORPUS', 'GRAND', 'CEDAR', 'ANN']);
const BIG_CITIES = new Set(['CHICAGO', 'HOUSTON', 'PHOENIX', 'PHILADELPHIA', 'DALLAS', 'AUSTIN', 'SEATTLE', 'DENVER',
  'BOSTON', 'PORTLAND', 'ATLANTA', 'MIAMI', 'OAKLAND', 'BERKELEY', 'SUNNYVALE', 'CUPERTINO', 'BROOKLYN', 'NASHVILLE',
  'DETROIT', 'MINNEAPOLIS', 'SACRAMENTO', 'PASADENA', 'IRVINE', 'ALAMEDA', 'EMERYVILLE', 'MILPITAS', 'FREMONT',
  'HAYWARD', 'BURLINGAME', 'MILLBRAE', 'SAUSALITO', 'ARLINGTON', 'CHARLOTTE', 'PITTSBURGH', 'CLEVELAND',
  'BALTIMORE', 'ORLANDO', 'TAMPA', 'BOULDER', 'HOBOKEN', 'CAMBRIDGE', 'SOMERVILLE', 'EVANSTON', 'BELLEVUE',
  'REDMOND', 'KIRKLAND', 'TACOMA', 'SPOKANE', 'TUCSON', 'SCOTTSDALE', 'TEMPE', 'MESA', 'RENO', 'HONOLULU',
  'ANCHORAGE', 'MADISON', 'MILWAUKEE', 'COLUMBUS', 'CINCINNATI', 'INDIANAPOLIS', 'LOUISVILLE', 'MEMPHIS',
  'RICHMOND', 'RALEIGH', 'DURHAM', 'SAVANNAH', 'CHARLESTON', 'OMAHA', 'TULSA', 'ALBUQUERQUE', 'BOISE']);
// A store number, a long reference, or a web address: what follows it before
// the state code is where the card was used, not who was paid.
const LOCATION_MARKER = /^#?\d{3,}$|\.(COM|NET|ORG|IO|CO)\b|\/BILL|^#\d+$/;

/**
 * Card networks append where a purchase happened: "NETFLIX.COM LOS GATOS CA",
 * "TRADER JOE'S #221 SAN FRANCISCO CA". Kept, the city becomes part of the
 * merchant ("NETFLIX COM LOS"), and the same shop seen in two towns reads as
 * two merchants. This drops a trailing state code and the city before it.
 *
 * Only the merchant name uses this. Transaction ids still hash the
 * description as it was, so nothing already stored changes identity.
 */
export function dropLocation(description) {
  // Apple Card ends with a ZIP and the country: "… SAN MATEO CA 94401 USA".
  // Only after a state code, so SPOTIFY USA keeps its name.
  const raw = String(description || '').trim().replace(/(\s[A-Za-z]{2})\s+\d{5}(-\d{4})?(\s+USA?)?$/, '$1');
  const words = raw.toUpperCase().split(/\s+/);
  if (words.length < 3 || !US_STATES.has(words[words.length - 1])) return raw;
  const keep = words.length - 1; // the state code goes
  // After the last store number or web address, everything is location.
  let marker = -1;
  for (let i = 0; i < keep; i++) if (i > 0 && LOCATION_MARKER.test(words[i])) marker = i;
  if (marker > 0 && marker < keep - 1) return raw.split(/\s+/).slice(0, marker + 1).join(' ');
  if (marker === keep - 1) return raw.split(/\s+/).slice(0, keep).join(' ');
  // Otherwise a recognisable city: a two-word one by its opener, or a known name.
  for (let i = 1; i < keep; i++) {
    if (CITY_OPENERS.has(words[i]) && keep - i <= 3) return raw.split(/\s+/).slice(0, i).join(' ');
  }
  if (keep >= 2 && BIG_CITIES.has(words[keep - 1])) return raw.split(/\s+/).slice(0, keep - 1).join(' ');
  return raw.split(/\s+/).slice(0, keep).join(' ');
}

/**
 * Chase can write a bank payment out in full: "ORIG CO NAME:GEICO  ORIG
 * ID:… DESC DATE:… CO ENTRY DESCR:PREM COLL SEC:PPD … IND NAME:JANE DOE". Its
 * first three words are the same on every one, so GEICO, the IRS and your pay
 * were a single merchant, and your own name could decide the category. This
 * gives the short form Chase uses elsewhere: "GEICO PREM COLL".
 */
export function plainLine(description) {
  const s = String(description || '');
  const name = s.match(/^\s*ORIG CO NAME:\s*(.*?)\s*(?:\b(?:ORIG ID|DESC DATE|CO ENTRY DESCR|SEC|TRACE#|EED|IND ID|IND NAME|TRN):|$)/i)?.[1];
  if (!name) return s;
  const what = s.match(/CO ENTRY DESCR:\s*(.*?)\s*(?:SEC:|TRACE#:|EED:|IND ID:|IND NAME:|TRN:|$)/i)?.[1];
  return what ? `${name} ${what}` : name;
}

/** Collapse a raw bank description into a comparable merchant name. */
export function normalizeMerchant(description) {
  let s = String(description || '').toUpperCase();
  // A number after "#" is a store number however short: "MACY S #12" and
  // "MACY S #0412" are one merchant. Bare short numbers stay ("7 ELEVEN").
  s = s.replace(/#\s*\d+\b/g, ' ');
  s = s.replace(/[*#]/g, ' ');
  // Strip the usual processor noise banks staple onto descriptions.
  s = s.replace(/\b(SQ|TST|PAYPAL|PP|POS|ACH|DEBIT|CREDIT|PURCHASE|RECURRING|PMT|PAYMENT|WEB ID|CARD \d+|XXXX\d*)\b/g, ' ');
  s = s.replace(/\b\d{4,}\b/g, ' ');            // long digit runs (auth/ref numbers)
  s = s.replace(/\b\d{1,2}\/\d{1,2}\b/g, ' ');  // embedded dates
  s = s.replace(/\b[A-Z]{2}\b$/, ' ');          // trailing state code
  s = s.replace(/[^A-Z0-9&' ]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  const words = s
    .split(' ')
    .filter(Boolean)
    // Drop auth/reference codes: mixed letters+digits with 2+ digits, and bare
    // store numbers like "#221" — but keep names such as "7 ELEVEN".
    .filter((w) => !(/[A-Z]/.test(w) && (w.match(/\d/g) || []).length >= 2))
    .filter((w) => !/^\d{3,}$/.test(w))
    .slice(0, 3);
  return words.join(' ') || 'UNKNOWN';
}

/**
 * A rise past tripling as a multiple: 499% up is "6×", 765% is "8.7×".
 * Below that, null, and a percentage reads fine. "Up 2496%" is a number
 * nobody can picture; "26× usual" is the same fact at a glance.
 */
export function timesUsual(pct) {
  if (!Number.isFinite(pct) || pct < 200) return null;
  const times = (pct + 100) / 100;
  return `${times < 10 ? Math.round(times * 10) / 10 : Math.round(times)}×`;
}

export function titleCase(s) {
  return String(s)
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Content-addressed transaction ids.
 *
 * The old scheme hashed the row's position in the file, so re-importing a
 * statement that overlapped a previous one — the normal case, since exports
 * come in date ranges — gave every row a new id and duplicated the lot.
 *
 * Identity is instead the account, the date, the normalized merchant and the
 * amount. Two genuinely separate charges that match on all four (the same
 * coffee twice, or a real double-bill) are told apart by their occurrence
 * number *within that group*, which is stable as long as the file holds the
 * same set of rows. Normalizing the merchant means a descriptor that picks up
 * a different auth code between a CSV and an OFX export still lands on the
 * same id.
 */
export function transactionKey(date, description, amount) {
  return `${date}|${normalizeMerchant(description)}|${Number(amount).toFixed(2)}`;
}

/**
 * A transaction's id. 64 bits, because hashId's 32 are too few to name rows
 * by: at 30,000 of them two would share an id about one time in ten, and the
 * second was dropped as a repeat of the first.
 */
export const rowId = (...parts) => createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);

/** Give a row its id, and the short one it would have had, which is not saved. */
export function setRowId(row, ...parts) {
  row.id = rowId(...parts);
  Object.defineProperty(row, 'shortId', { value: hashId(...parts), configurable: true });
  return row;
}

/** Assign stable ids in place. Rows must already have date/description/amount. */
export function assignStableIds(rows, accountId) {
  const seen = new Map();
  for (const row of rows) {
    const key = transactionKey(row.date, row.description, row.amount);
    const occurrence = seen.get(key) || 0;
    seen.set(key, occurrence + 1);
    setRowId(row, accountId, key, String(occurrence));
  }
  return rows;
}
