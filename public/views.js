// The page's tabs, the #links that open them, and the everyday words dates
// and schedules are said in. Its own module so the tests (and the server,
// which writes the alerts) can import it: app.js needs a DOM, this doesn't.
//
// Links read like the tab names ("#overview", "#net-worth"). The view ids
// inside the page are older ("dashboard", "networth"), and "#overview" used to
// be ignored: typed into the address bar it left you on whatever tab was open.

export const VIEWS = ['dashboard', 'budget', 'bills', 'save', 'transactions', 'networth', 'investments', 'reports'];

const LINK_OF = { dashboard: 'overview', networth: 'net-worth', save: 'ways-to-save' };

/** The #link for a view: what the address bar shows. */
export function hashFor(view) {
  return LINK_OF[view] || view;
}

/**
 * The view a #link names, or null. Case, spaces and dashes don't matter, so
 * "#Net-Worth", "#networth" and "#net%20worth" all open Net worth; the old
 * "#dashboard" still opens the Overview.
 */
export function viewFromHash(hash) {
  let h = String(hash || '').replace(/^#/, '');
  try { h = decodeURIComponent(h); } catch { /* keep it as it came */ }
  h = h.toLowerCase().replace(/[^a-z]/g, '');
  if (h === 'overview' || h === 'home') return 'dashboard';
  if (h === 'waystosave') return 'save';
  return VIEWS.includes(h) ? h : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "2026-12-18" as "Dec 18", with the year only when the date is more than
 * about five months from `asOf` ("Jun 8, 2025", "Jul 4, 2027"). Every date
 * on the page and in the alerts read like a database field. The year used to
 * show whenever it differed, so in late December every next charge read
 * "Jan 14, 2027, in 23 days"; a date that close can only be one Jan 14.
 * Anything that isn't a date comes back as it was.
 */
export function dateText(iso, asOf = '') {
  const s = String(iso ?? '');
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m || +m[2] < 1 || +m[2] > 12) return s;
  const md = `${MONTHS[+m[2] - 1]} ${+m[3]}`;
  const a = String(asOf).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!a) return md;
  const days = Math.abs(Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3])) / 86400000;
  return a[1] === m[1] || days <= 150 ? md : `${md}, ${m[1]}`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A day's heading in the transactions list: "Today", "Yesterday", "Thursday, Dec 18". */
export function dayText(iso, asOf = '') {
  const m = String(iso ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso ?? '');
  const day = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const a = String(asOf).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (a) {
    const gap = Math.round((Date.UTC(+a[1], +a[2] - 1, +a[3]) - day) / 86400000);
    if (gap === 0) return 'Today';
    if (gap === 1) return 'Yesterday';
  }
  return `${WEEKDAYS[new Date(day).getUTCDay()]}, ${dateText(iso, asOf)}`;
}

const HOW_OFTEN = {
  weekly: 'every week',
  biweekly: 'every 2 weeks',
  'twice-monthly': 'twice a month',
  monthly: 'every month',
  quarterly: 'every 3 months',
  'tax-quarters': 'four times a year',
  'two-halves': 'twice a year',
  'twice-yearly': 'every 6 months',
  annual: 'every year',
};

/** "biweekly" as "every 2 weeks": how often, said the way people say it. */
export function howOften(cadence) {
  return HOW_OFTEN[cadence] || String(cadence || '');
}
