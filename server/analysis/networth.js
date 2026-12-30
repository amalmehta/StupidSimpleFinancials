// Net worth: everything you own minus everything you owe, tracked over time.
//
// The app could only ever see accounts it synced or imported, which means it
// has been reporting on cash flow while staying silent about the number most
// people actually care about. A house, a car, a pension, a crypto wallet and
// a student loan are all things you hold a figure for and update occasionally
// — so they are manual accounts, and they count.
//
// Balances are snapshotted rather than recomputed, because a balance is a
// statement about a moment. Until there are snapshots, though, two years of
// imported history drew no line at all. Months before the first snapshot are
// estimated from the transactions instead, and marked as estimates: today's
// balances less what came in and went out of each since. A snapshot replaces the
// estimate for its month as soon as there is one.

import { addMoney, subMoney, sumMoney } from '../money.js';
import { convert } from '../currency.js';
import { CONTRIBUTION_ACTION } from '../ingest/banks.js';
import { isCardPaymentSent, isTransfer } from './categorize.js';
import { personOf } from './people.js';
import { transferPartners } from './transfers.js';
import { daysInMonth, diffDays, lastMonths, monthKey, monthLabelShort, round2, today } from '../util.js';

/** What a manual account can be. Liabilities are held as positive amounts owed. */
export const ACCOUNT_KINDS = {
  checking:   { label: 'Checking',    liability: false, group: 'Cash' },
  savings:    { label: 'Savings',     liability: false, group: 'Cash' },
  cash:       { label: 'Cash',        liability: false, group: 'Cash' },
  investment: { label: 'Investment',  liability: false, group: 'Investments' },
  retirement: { label: 'Retirement',  liability: false, group: 'Investments' },
  crypto:     { label: 'Crypto',      liability: false, group: 'Investments' },
  property:   { label: 'Property',    liability: false, group: 'Property' },
  vehicle:    { label: 'Vehicle',     liability: false, group: 'Property' },
  other_asset:{ label: 'Other asset', liability: false, group: 'Other' },
  credit:     { label: 'Credit card', liability: true,  group: 'Debt' },
  loan:       { label: 'Loan',        liability: true,  group: 'Debt' },
  mortgage:   { label: 'Mortgage',    liability: true,  group: 'Debt' },
  student:    { label: 'Student loan', liability: true, group: 'Debt' },
  other_debt: { label: 'Other debt',  liability: true,  group: 'Debt' },
};

/** A hand-kept balance older than this is shown with its age. */
export const STALE_MANUAL_DAYS = 90;
// A card balance typed in moves with every purchase: a month is old.
export const STALE_TYPED_DAYS = 35;

export function isLiability(kind) {
  return !!ACCOUNT_KINDS[kind]?.liability;
}

/** Checking and savings: money that can pay a bill this week. */
export const hasCash = (a) => ['checking', 'savings', 'cash', 'depository'].includes(String(a.kind || a.type || '').toLowerCase());

/** Could money moved in these words have gone to this account? "TO SAV ...9876" isn't Fidelity. */
export const couldTake = (a, description) => a.group === 'Cash' || (a.group === 'Investments' && !/\b(SAV|SAVINGS|CHK|CHECKING)\b/i.test(description || ''));

/** Accounts that hold investments: money arriving there is your own, never pay. */
export const investmentIds = (accounts) => new Set(accounts.filter((a) => normalizeAccount(a).group === 'Investments').map((a) => a.id));

/**
 * Normalize an account from any source into the one shape net worth needs.
 * Synced accounts already carry a signed balance; manual ones carry a kind.
 */
export function normalizeAccount(account) {
  const kind = account.kind || inferKind(account);
  const liability = isLiability(kind);
  // Number(null) and Number('') are both 0, so an account with no balance
  // would be counted as worth nothing rather than reported as unknown.
  const missing = account.balance === null || account.balance === undefined || account.balance === '';
  const raw = missing ? NaN : Number(account.balance);
  const balance = Number.isFinite(raw) ? round2(raw) : null;
  return {
    id: account.id,
    name: account.name || account.id,
    kind,
    group: ACCOUNT_KINDS[kind]?.group || 'Other',
    liability,
    manual: !!account.manual,
    byHand: !!account.balanceByHand,
    // The figure you typed and the rows carried onto it since (accountSummary).
    typed: account.typedBalance || null,
    // A liability's contribution is negative however the source signed it,
    // since sources disagree on the sign of what a card owes. A balance typed
    // as "owed" and carried forward (accountSummary) has one meaning: below
    // zero, a return or an overpayment has left the card owing you, and
    // counting that as debt put net worth twice the credit too low.
    signed: balance == null ? null
      : liability ? (account.typedBalance ? -balance : -Math.abs(balance))
      : balance,
    ...(liability && account.typedBalance && balance < 0 ? { inCredit: true } : {}),
    balance,
    currency: account.currency || 'USD',
    updatedAt: account.balanceDate || account.updatedAt || null,
    excluded: !!account.excludeFromNetWorth,
  };
}

function inferKind(account) {
  const t = String(account.type || '').toLowerCase();
  // Already one of the kinds: a Roth IRA's "retirement" was listed as "Other asset".
  if (Object.hasOwn(ACCOUNT_KINDS, t)) return t;
  if (t.includes('credit')) return 'credit';
  if (t.includes('loan') || t.includes('mortgage')) return 'loan';
  if (t.includes('invest') || t.includes('brokerage')) return 'investment';
  if (t.includes('saving')) return 'savings';
  if (t.includes('check') || t === 'depository') return 'checking';
  return 'other_asset';
}

/**
 * Net worth now, grouped. Accounts with no known balance are listed but left
 * out of the total rather than counted as zero, which would quietly
 * understate what you have.
 */
export function buildNetWorth(accounts, snapshots = [], asOf = today(), months = 12, money = {}, transactions = []) {
  const { currency: display = null, rates = {} } = money;
  const normalized = accounts.map(normalizeAccount).filter((a) => !a.excluded).map((a) => {
    // A pound balance added to a dollar total is a wrong number that looks
    // right. Convert it when a rate is known; otherwise set it aside.
    if (!display || a.signed == null || a.currency === display) return a;
    const converted = convert(a.signed, a.currency, display, rates, asOf);
    return converted == null
      ? { ...a, signed: null, unconverted: true }
      : { ...a, signed: converted, convertedFrom: { amount: a.balance, currency: a.currency } };
  });
  // A balance typed in by hand is only as current as the day it was typed.
  // A house valued two years ago is still counted, but the page should say
  // how old the figure is rather than present it as today's.
  for (const a of normalized) {
    if ((a.manual || a.byHand) && a.updatedAt) {
      a.ageDays = Math.max(0, diffDays(asOf, String(a.updatedAt).slice(0, 10)));
      a.stale = a.ageDays > (a.byHand ? STALE_TYPED_DAYS : STALE_MANUAL_DAYS);
    }
    a.kindLabel = ACCOUNT_KINDS[a.kind]?.label || a.kind;
  }
  const counted = normalized.filter((a) => a.signed != null);
  const unknown = normalized.filter((a) => a.signed == null);

  // A card in credit is money owed to you: it counts with what you have.
  const assets = sumMoney(counted.filter((a) => !a.liability || a.signed > 0), (a) => a.signed);
  const debts = sumMoney(counted.filter((a) => a.liability && a.signed < 0), (a) => -a.signed);
  const net = subMoney(assets, debts);

  const groups = {};
  for (const a of counted) {
    const g = groups[a.group] || (groups[a.group] = { group: a.group, total: 0, accounts: [] });
    g.total = addMoney(g.total, a.signed);
    g.accounts.push(a);
  }
  for (const g of Object.values(groups)) g.accounts.sort((x, y) => Math.abs(y.signed) - Math.abs(x.signed));

  // The past is worked back from what came in and went out. With a card here
  // and not the account pay lands in, only the going out shows, and net worth
  // fell every month by whatever the card bought.
  const noPay = transactions.length > 0 && !transactions.some((t) => t.amount > 0 && t.category === 'Income');
  const estimates = noPay ? new Map() : estimatePast(transactions, net, asOf, months, counted);
  const history = buildHistory(snapshots, net, asOf, months, estimates);
  const previous = history.length > 1 ? history[history.length - 2].net : null;

  return {
    asOf,
    net,
    assets,
    debts,
    groups: Object.values(groups).sort((a, b) => Math.abs(b.total) - Math.abs(a.total)),
    // Debts with no balance. Without them, "$0 debts" beside a card that is
    // carried every month read as owing nothing.
    uncountedDebts: unknown.filter((a) => a.liability).map((a) => a.name),
    // And accounts you own with no value: a Fidelity account known only from
    // its activity. The headline named the card and not these.
    uncountedAssets: unknown.filter((a) => !a.liability).map((a) => a.name),
    unknown: unknown.map((a) => ({
      id: a.id,
      name: a.name,
      liability: a.liability,
      // Only an imported account can take a typed balance here; a hand-kept
      // one is edited under Accounts.
      canSet: !a.manual && !a.unconverted,
      reason: a.unconverted ? `held in ${a.currency}, and no rate for it yet` : 'no balance reported',
      // Fidelity's activity download has no value in it, but its Positions
      // download does, and lands on the same account.
      fromPositions: /^fidelity-/.test(a.id) && !a.unconverted,
    })),
    history,
    // Hand-entered figures old enough to be worth a second look.
    staleManual: counted.filter((a) => a.stale).map((a) => ({ id: a.id, name: a.name, updatedAt: a.updatedAt, ageDays: a.ageDays, signed: a.signed, byHand: a.byHand })),
    // With no balance known at all, $0 is not a figure to be up or down from.
    change: previous == null || !counted.length ? null : {
      amount: subMoney(net, previous),
      pct: previous !== 0 ? Math.round(((net - previous) / Math.abs(previous)) * 100) : null,
      since: history[history.length - 2].label,
      estimated: !!history[history.length - 2].estimated,
    },
    // Why there is no line yet, when that is the reason.
    noPay,
    estimatedThrough: history.filter((h) => h.estimated).at(-1)?.month || null,
    debtFree: debts === 0,
  };
}

/**
 * Net worth at the end of each past month, estimated: each balance counted
 * today, less everything its own rows brought in or took out since. That is
 * the bank's own figure for the day, as long as no row is missing.
 *
 * Money sent to an account that isn't here left what this counts, like any
 * other: it was treated as still yours, and $1,300 a month to savings and
 * Fidelity drew a bank that held $5,653 in May at -$3,447. Sent to one that is
 * here with no rows to show it arrive (a balance you typed, a Positions file),
 * it only changed place.
 *
 * Market moves are not in transactions, so an investment counts at what was
 * put in, not what it did. Only months the data fully covers: a month-end
 * before an account's first row would miss what it did until then.
 * @param {Array} counted  the accounts in today's figure, as normalizeAccount gives them
 */
export function estimatePast(transactions, currentNet, asOf = today(), months = 12, counted = []) {
  const accounts = new Map(counted.map((a) => [a.id, a]));
  const invested = (a) => a.group === 'Investments';
  const rows = (transactions || []).filter((t) => accounts.has(t.accountId) && t.date && t.date <= asOf && Number.isFinite(t.amount));
  const first = new Map();
  for (const t of rows) if (!first.has(t.accountId) || t.date < first.get(t.accountId)) first.set(t.accountId, t.date);
  const starts = [...first].filter(([id]) => !invested(accounts.get(id))).map(([, date]) => date);
  if (!starts.length) return new Map();
  const coveredFrom = starts.sort().at(-1);

  // Could it have gone to one of these accounts without showing there? Not when
  // its other side is known, or when it went to a person.
  const partners = transferPartners(transactions || []);
  const unseen = (t) => !partners.has(t.id) && !personOf(t.description) && counted.some((a) => a.id !== t.accountId && !(first.get(a.id) <= t.date)
    && (isCardPaymentSent(t.description, t.amount) ? a.kind === 'credit' : couldTake(a, t.description)));
  const counts = (t) => {
    if (!isTransfer(t.category)) return !t.investment;
    // Inside an investment, only money arriving or leaving; not what it bought or earned.
    if (invested(accounts.get(t.accountId))) {
      return (t.category === 'Transfer' && !t.trade && !t.investment) || CONTRIBUTION_ACTION.test(String(t.description || '').toUpperCase());
    }
    return !unseen(t);
  };
  const moved = rows.filter(counts).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const out = new Map();
  const current = monthKey(asOf);
  for (const m of lastMonths(current, months)) {
    if (m === current) continue;
    const end = `${m}-${String(daysInMonth(m)).padStart(2, '0')}`;
    if (end < coveredFrom) continue;
    let since = 0;
    for (let i = moved.length - 1; i >= 0 && moved[i].date > end; i--) since = addMoney(since, moved[i].amount);
    out.set(m, { date: end, net: subMoney(currentNet, since), estimated: true });
  }
  return out;
}

/**
 * One point per month, ending with today's figure: a stored snapshot where
 * there is one, an estimate from the transactions where there is not.
 */
function buildHistory(snapshots, currentNet, asOf, months, estimates = new Map()) {
  const byMonth = new Map();
  for (const s of snapshots) {
    // The last snapshot in a month is that month's figure.
    const m = monthKey(s.date);
    const prev = byMonth.get(m);
    if (!prev || prev.date <= s.date) byMonth.set(m, s);
  }
  byMonth.set(monthKey(asOf), { date: asOf, net: currentNet });

  return lastMonths(monthKey(asOf), months)
    .map((m) => {
      const s = byMonth.get(m) || estimates.get(m);
      return s ? { month: m, label: monthLabelShort(m), net: round2(s.net), date: s.date, ...(s.estimated ? { estimated: true } : {}) } : null;
    })
    .filter(Boolean);
}

/**
 * Debt payoff. At the current rate of repayment, when is each debt gone?
 * Repayment is measured from what has actually been paid, not from a promise.
 */
/**
 * What a card's own rows say about paying it off, over the last three full
 * months: payments in (a month behind, as a statement is paid) against
 * charges. A card cleared every month has nothing to "pay off"; one paid
 * ahead of its spending shrinks by the difference.
 */
function cardPaydown(rows, asOf) {
  const months = lastMonths(asOf, 4); // three full months and this one
  const charged = months.slice(0, 3);
  const paidIn = months.slice(1);
  let charges = 0;
  let payments = 0;
  let paymentCount = 0;
  for (const t of rows) {
    const m = monthKey(t.date);
    if (t.amount < 0 && t.category !== 'Transfer' && charged.includes(m)) charges += -t.amount;
    if (t.amount > 0 && t.category === 'Transfer' && paidIn.includes(m)) { payments += t.amount; paymentCount++; }
  }
  if (paymentCount < 2 || charges <= 0) return null;
  if (payments >= charges * 0.95 && payments <= charges * 1.05) return { paidInFull: true };
  const net = round2((payments - charges) / 3);
  return net > 0 ? { monthlyPayoff: net } : null;
}

export function buildDebtPayoff(accounts, snapshots = [], asOf = today(), transactions = []) {
  const debts = accounts.map(normalizeAccount).filter((a) => a.liability && a.balance > 0 && !a.inCredit);
  const byAccount = new Map();
  for (const s of snapshots) {
    for (const [id, balance] of Object.entries(s.balances || {})) {
      if (!byAccount.has(id)) byAccount.set(id, []);
      byAccount.get(id).push({ date: s.date, balance: Number(balance) });
    }
  }

  return debts.map((d) => {
    const series = (byAccount.get(d.id) || []).sort((a, b) => (a.date < b.date ? -1 : 1));
    let monthlyPayoff = null;
    if (series.length >= 2) {
      const first = series[0];
      const last = series[series.length - 1];
      const monthsApart = Math.max(1, monthsBetween(first.date, last.date));
      const reduced = Math.abs(first.balance) - Math.abs(last.balance);
      if (reduced > 0) monthlyPayoff = round2(reduced / monthsApart);
    }
    const balance = Math.abs(d.balance);
    // No balance history (an imported card): its own payments and charges.
    const rows = d.kind === 'credit' ? transactions.filter((t) => t.accountId === d.id) : [];
    const fromRows = rows.length ? cardPaydown(rows, asOf) : null;
    if (monthlyPayoff == null && fromRows?.monthlyPayoff) monthlyPayoff = fromRows.monthlyPayoff;
    const paidInFull = monthlyPayoff == null && !!fromRows?.paidInFull;
    return {
      id: d.id,
      name: d.name,
      kind: d.kind,
      balance,
      paidInFull,
      monthlyPayoff,
      // Honest about the unknown: no observed repayment means no estimate.
      monthsToClear: monthlyPayoff > 0 ? Math.ceil(balance / monthlyPayoff) : null,
      payoffDate: monthlyPayoff > 0 ? addMonths(asOf, Math.ceil(balance / monthlyPayoff)) : null,
      shrinking: monthlyPayoff != null && monthlyPayoff > 0,
    };
  }).sort((a, b) => b.balance - a.balance);
}

function monthsBetween(a, b) {
  const [ay, am] = a.slice(0, 7).split('-').map(Number);
  const [by, bm] = b.slice(0, 7).split('-').map(Number);
  return (by - ay) * 12 + (bm - am);
}

function addMonths(iso, n) {
  const [y, m] = iso.slice(0, 7).split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** A point-in-time record of every balance, written at most once a day. */
export function makeSnapshot(accounts, asOf = today()) {
  const normalized = accounts.map(normalizeAccount).filter((a) => a.signed != null && !a.excluded);
  return {
    date: asOf,
    net: sumMoney(normalized, (a) => a.signed),
    balances: Object.fromEntries(normalized.map((a) => [a.id, a.signed])),
  };
}
