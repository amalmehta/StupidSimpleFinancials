// Deterministic demo dataset: 9 months of plausible household activity, ending
// today, seeded so it's identical on every run. It deliberately contains one of
// each thing the alert engine is meant to catch — a price increase, a converted
// trial, an annual renewal, overlapping streaming services, a double-bill, an
// overdraft fee, a dining spike, and one oversized purchase.

import { addDays, assignStableIds, fromISO, hashId, mulberry32, round2, toISO, today } from '../util.js';
import { categorize } from '../analysis/categorize.js';

export const DEMO_ACCOUNTS = [
  { id: 'chk', name: 'Everyday Checking', type: 'checking', balance: 4182.55 },
  { id: 'cc', name: 'Rewards Card', type: 'credit', balance: -1863.4 },
  { id: 'sav', name: 'Emergency Savings', type: 'savings', balance: 11250.0 },
  // A brokerage, so the demo shows the investments view the way a synced
  // account reports it: positions with cost basis, and one without — the
  // transferred-in holding whose basis the provider never sends.
  {
    id: 'inv',
    name: 'Brokerage',
    type: 'investment',
    balance: 86420.5,
    holdingsValue: 86420.5,
    holdings: [
      { symbol: 'VTSAX', description: 'Vanguard Total Stock Market Index', shares: 210.44, marketValue: 31200.4, costBasis: 24180 },
      { symbol: 'VTIAX', description: 'Vanguard Total International Index', shares: 480.1, marketValue: 14120.6, costBasis: 15400 },
      { symbol: 'FXNAX', description: 'Fidelity US Bond Index', shares: 920.0, marketValue: 9840.5, costBasis: 10250 },
      { symbol: 'AAPL', description: 'Apple Inc', shares: 64, marketValue: 17110, costBasis: 8320 },
      { symbol: 'NVDA', description: 'NVIDIA Corp', shares: 38, marketValue: 9900, costBasis: 3110 },
      { symbol: 'GRANDMA', description: 'Transferred-in shares, basis not reported', shares: 150, marketValue: 4249, costBasis: null },
    ],
  },
];

// Re-seeded per call: a module-level generator keeps advancing, so a second
// call in the same process produced different "deterministic" data.
let rnd = mulberry32(20260822);
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const between = (lo, hi) => lo + rnd() * (hi - lo);

// Recurring bills. `amountAt` lets a charge change price partway through.
const RECURRING = [
  { acct: 'chk', desc: 'ACH CREDIT NORTHWIND PAYROLL', every: 14, anchor: 4, amount: 2665.4 },
  { acct: 'chk', desc: 'RENT OAKWOOD PROPERTY MGMT', monthDay: 1, amount: -2150 },
  { acct: 'chk', desc: 'PG&E ELECTRIC UTILITY', monthDay: 12, amount: -104, jitter: 38 },
  { acct: 'chk', desc: 'COMCAST XFINITY INTERNET', monthDay: 8, amount: -79.99 },
  { acct: 'chk', desc: 'T-MOBILE WIRELESS', monthDay: 17, amount: -75 },
  { acct: 'chk', desc: 'GEICO INSURANCE PREMIUM', monthDay: 5, amount: -128.4 },
  { acct: 'chk', desc: 'WEALTHFRONT SAVINGS TRANSFER', monthDay: 6, amount: -500 },
  { acct: 'cc', desc: 'NETFLIX.COM', monthDay: 14, amount: -15.49, amountAt: [{ afterMonths: 2, amount: -17.99 }] },
  { acct: 'cc', desc: 'SPOTIFY USA', monthDay: 22, amount: -11.99 },
  { acct: 'cc', desc: 'DISNEY PLUS', monthDay: 19, amount: -13.99 },
  { acct: 'cc', desc: 'HULU', monthDay: 26, amount: -18.99 },
  { acct: 'cc', desc: 'HBO MAX SUBSCRIPTION', monthDay: 3, startMonthsAgo: 5, amount: -16.99 },
  { acct: 'cc', desc: 'APPLE ICLOUD STORAGE', monthDay: 9, amount: -2.99 },
  { acct: 'cc', desc: 'OPENAI CHATGPT SUBSCRIPTION', monthDay: 11, amount: -20 },
  { acct: 'cc', desc: 'GITHUB.COM', monthDay: 23, amount: -4 },
  { acct: 'cc', desc: 'AUDIBLE MEMBERSHIP', monthDay: 28, amount: -14.95 },
  // Trial that converted three months in.
  { acct: 'cc', desc: 'NYTIMES DIGITAL SUBSCRIPTION', monthDay: 16, amount: -4, amountAt: [{ afterMonths: 3, amount: -17 }] },
  { acct: 'cc', desc: 'PLANET FITNESS MEMBERSHIP', monthDay: 2, amount: -24.99 },
  // A membership that stopped earning its keep, and one that still does.
  { acct: 'cc', desc: 'UBER ONE MEMBERSHIP', monthDay: 13, amount: -9.99 },
  { acct: 'cc', desc: 'DOORDASH DASHPASS', monthDay: 24, amount: -9.99 },
  // Cancelled by the user 45 days ago — and still billing. See DEMO_CLEANUP.
  { acct: 'cc', desc: 'ZENFLOW YOGA ONLINE', monthDay: 7, amount: -29, startMonthsAgo: 11 },
  { acct: 'cc', desc: 'PELOTON MEMBERSHIP', monthDay: 21, amount: -44 },
  // Annual renewal landing in the next couple of weeks.
  { acct: 'cc', desc: '1PASSWORD ANNUAL PLAN', every: 365, anchorFromToday: 12, amount: -59.88 },
  // Signed up five weeks ago — the "new recurring charge" case.
  { acct: 'cc', desc: 'HELLOFRESH MEAL KIT', every: 7, anchorFromToday: 2, startDaysAgo: 36, amount: -71.94 },
];

const VARIABLE = [
  { p: 0.18, acct: 'chk', lo: 42, hi: 165, names: ['WHOLE FOODS MKT 10382', 'TRADER JOE\'S #221', 'SAFEWAY STORE 1140'] },
  { p: 0.62, acct: 'cc',  lo: 9,  hi: 38,  names: ['SQ *BLUE BOTTLE COFFEE', 'STARBUCKS STORE 8871', 'TST* SWEETGREEN', 'CHIPOTLE 2281', 'DOORDASH*ORDER', 'TAQUERIA CANCUN'] },
  { p: 0.14, acct: 'cc',  lo: 24, hi: 118, names: ['AMAZON.COM*M12KD', 'TARGET 00021384', 'UNIQLO USA'] },
  { p: 0.10, acct: 'cc',  lo: 8,  hi: 34,  names: ['LYFT RIDE', 'BART CLIPPER TRANSIT'] },
  { p: 0.07, acct: 'cc',  lo: 9,  hi: 36,  names: ['UBER TRIP'], stopDaysAgo: 120 },
  { p: 0.06, acct: 'chk', lo: 38, hi: 74,  names: ['SHELL OIL 574122', 'CHEVRON 00204'] },
  { p: 0.04, acct: 'cc',  lo: 14, hi: 62,  names: ['CVS PHARMACY 4471', 'WALGREENS 7712'] },
  { p: 0.05, acct: 'cc',  lo: 18, hi: 95,  names: ['AMC THEATRES 14', 'TICKETMASTER EVENT', 'STEAM GAMES'] },
  // Uber Eats ordering stopped four months ago. The Uber One fee did not.
  { p: 0.14, acct: 'cc',  lo: 18, hi: 52,  names: ['UBER EATS'], stopDaysAgo: 120 },
];

function amountFor(item, monthsAgo) {
  let amt = item.amount;
  for (const change of item.amountAt || []) {
    if (monthsAgo <= change.afterMonths) amt = change.amount;
  }
  return amt;
}

function push(rows, accountId, date, description, amount) {
  const { category, merchant } = categorize(description, amount);
  rows.push({
    accountId,
    date,
    description,
    amount: round2(amount),
    category,
    merchant,
    source: 'demo',
  });
}

export function generateDemoData(asOf = today()) {
  rnd = mulberry32(20260822);
  const rows = [];
  const end = fromISO(asOf);
  const start = new Date(end.getFullYear(), end.getMonth() - 25, 1);
  const startISO = toISO(start);
  const totalDays = Math.round((end - start) / 86400000);

  for (let i = 0; i <= totalDays; i++) {
    const date = addDays(startISO, i);
    const d = fromISO(date);
    const dom = d.getDate();
    const monthsAgo = (end.getFullYear() - d.getFullYear()) * 12 + (end.getMonth() - d.getMonth());

    // ---- recurring
    for (const item of RECURRING) {
      if (item.startMonthsAgo != null && monthsAgo > item.startMonthsAgo) continue;
      if (item.startDaysAgo != null && Math.round((end - d) / 86400000) > item.startDaysAgo) continue;
      let due = false;
      if (item.monthDay) due = dom === item.monthDay;
      else if (item.anchorFromToday) {
        // Land the last occurrence so the next one is `anchorFromToday` days out.
        const daysFromEnd = Math.round((end - d) / 86400000);
        due = (daysFromEnd - (item.every - item.anchorFromToday)) % item.every === 0 && daysFromEnd >= 0;
      } else if (item.every) due = i % item.every === item.anchor % item.every;
      if (!due) continue;
      let amt = amountFor(item, monthsAgo);
      if (item.jitter) amt = round2(amt + between(-item.jitter, item.jitter));
      push(rows, item.acct, date, item.desc, amt);
    }

    // ---- variable day-to-day spend
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    for (const v of VARIABLE) {
      if (v.stopDaysAgo != null && Math.round((end - d) / 86400000) < v.stopDaysAgo) continue;
      // The current month runs hot on dining/shopping — that's the spike the
      // report is supposed to notice.
      const heat = monthsAgo === 0 && (v.names[0].includes('COFFEE') || v.names[0].includes('AMAZON')) ? 1.7 : 1;
      const p = v.p * (weekend ? 1.25 : 1) * heat;
      if (rnd() > p) continue;
      const amt = -round2(between(v.lo, v.hi) * (weekend ? 1.15 : 1));
      push(rows, v.acct, date, pick(v.names), amt);
    }

    // ---- credit-card payoff mid-month
    if (dom === 20) {
      const paid = round2(between(700, 1400));
      push(rows, 'chk', date, 'CREDIT CARD PMT AUTOPAY', -paid);
      push(rows, 'cc', date, 'AUTOPAY PAYMENT THANK YOU', paid);
    }
  }

  // ---- planted anomalies in the current month -----------------------------
  const dayOfMonth = Number(asOf.slice(8, 10));
  const back = (n) => addDays(asOf, -Math.min(n, Math.max(0, dayOfMonth - 1)));

  // One purchase far above the usual size.
  push(rows, 'cc', back(5), 'BEST BUY 1129 ELECTRONICS', -1284.99);
  // A textbook double-bill.
  push(rows, 'cc', back(3), 'DOORDASH*ORDER 4471', -48.72);
  push(rows, 'cc', back(3), 'DOORDASH*ORDER 4471', -48.72);
  // A fee worth clawing back.
  push(rows, 'chk', back(8), 'OVERDRAFT FEE', -35);
  // A first-time merchant with real money attached.
  push(rows, 'cc', back(2), 'HELIOSTAT MEDIA LLC', -198);

  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const acct of DEMO_ACCOUNTS) {
    assignStableIds(rows.filter((r) => r.accountId === acct.id), acct.id);
  }
  // Balances dated today, the way a synced provider reports them.
  const accounts = DEMO_ACCOUNTS.map((a) => ({ ...a, balanceDate: asOf }));
  return { accounts, transactions: rows, cleanup: demoCleanup(asOf) };
}

/**
 * One pre-seeded decision, so the demo shows the case the feature exists for:
 * a subscription the user cancelled that kept charging anyway.
 */
function demoCleanup(asOf) {
  const cancelledOn = addDays(asOf, -45);
  return {
    [hashId('bloat', 'unused_membership', 'ZENFLOW YOGA')]: {
      status: 'cancelled',
      merchant: 'ZENFLOW YOGA ONLINE',
      kind: 'unused_membership',
      annualCost: 348,
      cadenceDays: 30,
      watch: { merchants: ['ZENFLOW YOGA ONLINE'] },
      cancelledOn,
      decidedAt: `${cancelledOn}T12:00:00.000Z`,
      note: 'Cancelled through their website (demo)',
    },
  };
}
