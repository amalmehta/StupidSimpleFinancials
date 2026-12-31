// Composition layer: turns a Store into the single payload the UI renders,
// and decides which alerts are due to be pushed as notifications.
//
// The whole analysis is one pass, memoized on the store's revision. Before,
// every route that mutated anything called buildDashboard twice, each build
// detected recurring charges three times over, and each one wrote the state
// file. A page load now costs one computation, and a repeat load with nothing
// changed costs none.

import { merchantNames, setMerchantNames, withName } from './analysis/categorize.js';
import { accountsBehind, buildReport, accountSummary, isEarning, isRefund, isSpend } from './analysis/report.js';
import { buildAlerts, buildCardAlerts, sortAlerts, detectIncomeRecurring } from './analysis/alerts.js';
import { findBloat, buildBloatAlerts, applyQueueDecisions, cleanupCovering, settledMerchants, withoutCancelled } from './analysis/bloat.js';
import { detectRecurring, activeRecurring } from './analysis/recurring.js';
import { buildBudget, buildGoals, suggestBudgets } from './analysis/budget.js';
import { buildNetWorth, buildDebtPayoff, makeSnapshot, investmentIds } from './analysis/networth.js';
import { buildUpcoming, buildRunway, withNewJob } from './analysis/insights.js';
import { advancesOwed, cardPayments, regularMoves } from './analysis/card-payments.js';
import { cardsNotHere, findTransferPairs, movesToAsk, paidInto, transferPartners } from './analysis/transfers.js';
import { attachCoaching, buildRunAlerts, findSpendingRuns } from './analysis/coach.js';
import { findLeakage } from './analysis/leakage.js';
import { addsUp, buildAddsUpAlerts } from './analysis/adds-up.js';
import { checksToAsk } from './analysis/checks.js';
import { joinable } from './analysis/join.js';
import { paidBack, peopleToAsk, unsaid } from './analysis/people.js';
import { isConfigured as simplefinConfigured } from './ingest/simplefin.js';
import { addDays, diffDays, setDisplayCurrency, today } from './util.js';

const RECENT_TRANSACTIONS = 40;

let cache = { key: null, value: null };

/** Invalidate the memo — used by tests and after an out-of-band state change. */
export function resetDashboardCache() {
  cache = { key: null, value: null };
}

export function dashboardCacheKey(store, asOf) {
  return `${store.mode}:${store.revision}:${asOf}`;
}

/**
 * Build the UI payload. Pure with respect to analysis; the only writes are the
 * first-seen alert bookkeeping and auto-queueing, both of which are explicit
 * and only happen when something genuinely new has appeared.
 */
export function buildDashboard(store, asOf = today()) {
  const key = dashboardCacheKey(store, asOf);
  if (cache.key === key) return cache.value;

  const value = compute(store, asOf);
  // compute() may have mutated the store (new alerts, auto-queue), so key off
  // the revision as it stands now, not as it was on entry.
  cache = { key: dashboardCacheKey(store, asOf), value };
  return value;
}

function compute(store, asOf) {
  const { settings, accounts } = store;
  // Alert and cleanup copy is built as text on the server, so the formatter
  // has to know the currency before any of it is generated.
  setDisplayCurrency(settings.currency, settings.locale);
  const transactions = store.transactions;
  // And the name each merchant goes by, for the same reason.
  const names = merchantNames(transactions);
  setMerchantNames(names);

  // --- one detection pass, shared by every consumer below
  // What you said isn't a bill is left out here, so no list, alert or
  // forecast below counts it as one.
  const notBills = store.state.notBills || {};
  const summary = accountSummary(accounts, transactions, asOf);
  const seen = new Map(summary.map((a) => [a.id, a.balanceByHand ? a.lastActivity : a.lastSeen]));
  const detected = detectRecurring(transactions, asOf, seen);
  const recurring = withoutCancelled(detected.filter((r) => !notBills[r.merchant]), store.cleanup);
  const incomeRecurring = detectIncomeRecurring(transactions, asOf, seen);
  const report = buildReport(transactions, settings, asOf, recurring);
  const { alerts } =
    buildAlerts(transactions, report, settings, asOf, {
      recurring,
      incomeRecurring,
      settledMerchants: settledMerchants(store.cleanup),
    });

  let bloat = findBloat(transactions, recurring, report, settings, store.cleanup, asOf, seen);

  // The "automatic" half of automatic cleanup: confident waste moves into the
  // queue on its own. Queueing is a to-do list, never a cancellation — nothing
  // leaves this machine and every item can be put back.
  if (settings.autoQueueBloat) {
    const toQueue = bloat.open.filter((i) => i.confidence === 'high');
    if (toQueue.length) {
      for (const item of toQueue) store.setCleanup(item.id, { status: 'queued', autoQueued: true }, snapshotOf(item));
      bloat = applyQueueDecisions(bloat, toQueue.map((i) => i.id));
    }
  }

  // The habits half of waste, and one figure across it and Cleanup. Built
  // after auto-queue so queued items still count: queued is not yet saved.
  const leakage = findLeakage(transactions, recurring, bloat, settings, asOf);

  // A fortnight-long run of spending is invisible to the monthly rules until
  // the month turns, by which point it is history rather than something that
  // can still be changed. Categories the monthly rule already flagged are
  // skipped so the same fact is not reported twice in two dialects.
  // A purchase flagged on its own is likewise kept out of the runs.
  const spikedCategories = new Set(alerts.filter((a) => a.type === 'category_spike').map((a) => a.category));
  const flaggedPurchases = new Set(alerts.filter((a) => a.type === 'large_purchase').map((a) => a.evidence.transaction));
  const runs = findSpendingRuns(transactions, report, settings, asOf, {
    skipCategories: spikedCategories,
    excludeTransactions: flaggedPurchases,
    recurring,
  });
  const runAlerts = buildRunAlerts(runs, report, settings, asOf);

  const awayCards = cardsNotHere(transactions, accounts, asOf);
  const countedCards = [...new Set(transactions.filter((t) => t.categorySource === 'card').map((t) => t.merchant))];
  const adding = new Map(accounts.filter((a) => a.balances).map((a) => [a.id, addsUp(store.rawTransactions.filter((t) => t.accountId === a.id), a.balances)]));
  const allAlerts = sortAlerts([
    ...alerts,
    ...buildAddsUpAlerts(accounts.map((a) => ({ id: a.id, name: a.name, addsUp: adding.get(a.id) })), asOf),
    ...runAlerts,
    ...buildCardAlerts(awayCards, asOf),
    ...buildBloatAlerts(bloat, asOf),
  ]);
  store.touchAlerts(allAlerts);
  store.pruneAlertState();
  // Every flag that implies an action gets the arithmetic for taking it,
  // worked from this person's own figures. A flag that only measures
  // something gets nothing — an advice block on every row is noise.
  const coached = attachCoaching(allAlerts, { report, transactions, recurring, settings, asOf });
  const annotated = coached.map((a) => {
    const meta = store.alertMeta(a.id) || {};
    return {
      ...a,
      // Set when the Cleanup panel already says this, with what to do. The
      // flag still notifies; the page shows it once, in Cleanup.
      inCleanup: cleanupCovering(a, bloat),
      firstSeen: meta.firstSeen || null,
      lastNotified: meta.lastNotified || null,
      // Dismissed, a missing card left "$1,150 a day is safe" with a $1,700
      // bill counted nowhere. It goes once the card is added or its bill counted.
      dismissed: a.type !== 'card_missing' && !!meta.dismissed,
    };
  });

  // Already sorted oldest-first by the store, so the tail is the newest.
  const partners = transferPartners(transactions);
  const recent = transactions.slice(-RECENT_TRANSACTIONS).reverse().map(withName)
    .map((t) => (partners.has(t.id) ? { ...t, pair: partners.get(t.id) } : t));

  // --- the things a budgeting product is expected to show on the front page
  const budget = buildBudget(report, store.budgets, asOf);
  const allAccounts = [...accountSummary(accounts, transactions, asOf), ...store.manualAccounts];
  const netWorth = buildNetWorth(allAccounts, store.snapshots, asOf, 12, {
    currency: settings.currency || 'USD',
    rates: store.state.rates || {},
  }, transactions);
  const goals = buildGoals(store.goals, transactions, asOf, netWorth.groups.flatMap((g) => g.accounts));
  const upcoming = buildUpcoming(recurring, asOf, 30);
  const toCards = cardPayments(transactions, accounts, asOf);
  const movesOut = regularMoves(transactions, allAccounts, asOf, seen);
  const advances = advancesOwed(transactions, asOf);
  // What is bought on a card whose payment is forecast leaves the bank in that
  // payment, so day-to-day spending until payday is what the bank pays itself.
  const paidByCard = new Set(toCards.map((c) => c.accountId).filter(Boolean));
  const fromBank = paidByCard.size ? transactions.filter((t) => !paidByCard.has(t.accountId)) : transactions;
  const bankBills = paidByCard.size ? withoutCancelled(detectRecurring(fromBank, asOf, seen).filter((r) => !notBills[r.merchant]), store.cleanup) : recurring;
  const runway = buildRunway(allAccounts, paidByCard.size ? buildUpcoming(bankBills, asOf, 30) : upcoming,
    paidByCard.size ? buildReport(fromBank, settings, asOf) : report,
    withNewJob(incomeRecurring, report, asOf), asOf, activeRecurring(bankBills).filter((r) => r.kind !== 'regular'), toCards, movesOut, advances, paidBack(transactions, asOf.slice(0, 7)));
  const transfers = findTransferPairs(transactions);
  const moves = movesToAsk(transactions, store.state.moves || {}, store.state.overrides || {});
  // One question at a time about a row: not also who it was paid to.
  const spokenFor = new Map([...partners, ...moves.flatMap((m) => m.ids).map((id) => [id, true])]);
  const people = peopleToAsk(transactions, store.state.people || {}, store.state.overrides || {}, spokenFor, asOf.slice(0, 7), investmentIds(accounts));

  // One net-worth point a day, so the chart fills itself in over time.
  const todaysSnapshot = store.snapshots.find((s) => s.date === asOf);
  if (!todaysSnapshot && netWorth.net !== 0) store.recordSnapshot(makeSnapshot(allAccounts, asOf));

  return {
    mode: store.mode,
    // Made-up books opened from "Try it with sample data".
    sample: store.state?.sample === true,
    revision: store.revision,
    simplefin: {
      connected: simplefinConfigured(),
      lastSync: store.state.simplefin?.lastSync || null,
      connections: store.state.simplefin?.connections || [],
      errors: store.state.simplefin?.errors || [],
    },
    asOf,
    settings,
    accounts: (() => {
      const summary = accountSummary(accounts, transactions, asOf);
      const paid = paidInto(transfers.pairs, summary);
      const checks = store.state.checks || {};
      return summary.map((a) => ({ ...a, ...joinable(accounts, store.rawTransactions, a), paidFrom: paid.get(a.id) || null, check: checks[a.id] || null, addsUp: adding.get(a.id) || null }));
    })(),
    manualAccounts: store.manualAccounts,
    report,
    budget,
    budgetSuggestions: budget.configured ? [] : suggestBudgets(report).slice(0, 10),
    goals,
    netWorth,
    debtPayoff: buildDebtPayoff(allAccounts, store.snapshots, asOf, transactions),
    upcoming,
    cardPayments: toCards,
    regularMoves: movesOut,
    advances,
    runway,
    // Cards whose bills are counted whole: what is owed on them isn't known.
    cardsCounted: countedCards.length,
    moves: moves.map(({ ids, ...m }) => m),
    alerts: annotated,
    openAlerts: annotated.filter((a) => !a.dismissed),
    recurring,
    activeRecurring: activeRecurring(recurring),
    notBills: activeRecurring(detected.filter((r) => notBills[r.merchant])).map((r) => r.merchant),
    checks: checksToAsk(transactions, store.state.people || {}),
    people: { ...people, unsaid: unsaid(people, report.affordability.income) },
    bloat,
    leakage,
    rules: store.state.rules,
    recentTransactions: recent,
    merchantNames: Object.fromEntries(names),
    // The history without each import's row ids: those exist for undo on
    // the server, and a two-year file sent thousands of them to the page on
    // every refresh.
    // Entries for an account since removed are left out: their rows went
    // with it, so there is nothing left to undo.
    imports: store.state.imports
      .filter((i) => ['simplefin', 'plaid', 'holdings'].includes(i.accountId)
        || [i.accountId, ...(i.accountIds || [])].some((id) => store.accounts.some((a) => a.id === id)))
      .map(({ addedIds, before, meta, ...rest }) => ({ ...rest, source: meta?.source })),
    transactionCount: transactions.length,
    // False with only a brokerage in: $0 spent would describe a card never added.
    everyday: transactions.some((t) => isSpend(t) || isEarning(t) || isRefund(t)),
    dateRange: transactions.length
      ? { from: transactions[0].date, to: transactions[transactions.length - 1].date }
      : null,
    // Accounts missing their latest weeks, even when another is up to date.
    accountsBehind: accountsBehind(summary, transactions, asOf),
    // A week or more since the newest row: on January 3 with nothing imported
    // since December 19, the month read "$0 spent, $121 a day safe to spend".
    // An account you spend from whose own balance is newer than that is up to
    // date and has only been quiet.
    dataBehind: (() => {
      const last = transactions.at(-1)?.date;
      const spent = new Set(last ? transactions.filter((t) => isSpend(t) && t.date > addDays(last, -60)).map((t) => t.accountId) : []);
      const to = [last, ...summary.filter((a) => spent.has(a.id)).map((a) => seen.get(a.id))].filter(Boolean).sort().at(-1);
      const days = to ? diffDays(asOf, to) : 0;
      return days >= 7 ? { through: to, days } : null;
    })(),
  };
}

/** What a cleanup decision needs to remember once the charge stops appearing. */
export function snapshotOf(item) {
  return {
    merchant: item.merchant,
    kind: item.kind,
    annualCost: item.annualSaving,
    cadenceDays: item.recurring?.cadenceDays || 30,
    watch: item.watch || { merchants: [item.merchant] },
  };
}

/**
 * Which alerts should fire a notification right now? Notification-worthy,
 * not dismissed, and either never sent or past the cooldown — so the app nudges
 * intermittently instead of nagging on every poll.
 */
export function dueNotifications(dashboard) {
  if (!dashboard.settings.alertsEnabled) return [];
  const cooldown = Math.max(0, dashboard.settings.notifyCooldownDays || 0);
  const now = Date.now();
  return dashboard.alerts.filter((a) => {
    if (!a.notify || a.dismissed) return false;
    if (!a.lastNotified) return true;
    const ageDays = (now - new Date(a.lastNotified).getTime()) / 86400000;
    return ageDays >= cooldown;
  });
}

/**
 * One-line digest suitable for a notification body. It counts flags the way
 * the page does: one Cleanup already lists, with what to do, is counted
 * there and not again here. Past what there is for extras it says how far, since "$0 left
 * ($0/day)" hides the one number that matters.
 */
export function digest(dashboard) {
  const aff = dashboard.report.affordability;
  const open = dashboard.openAlerts.filter((a) => !a.inCleanup).length;
  const cleanup = dashboard.openAlerts.length - open;
  // Only what the page itself would say: not what's left on a guess, on old
  // rows, with a card's spending missing, or with much sent to people not explained.
  const unsure = aff.allowance <= 0 || aff.provisional || dashboard.dataBehind || dashboard.openAlerts.some((a) => a.type === 'card_missing') || (dashboard.people?.unsaid && aff.remaining >= 0);
  const budget = unsure ? null : aff.remaining < 0
    ? `${fmt(-aff.remaining)} over what you had for extras`
    : `${fmt(aff.remaining)} left${dashboard.report.daysLeft === 1 ? '' : ` (${fmt(aff.safeToSpendPerDay)}/day)`}`;
  const flags = open ? `${open} thing${open === 1 ? '' : 's'} to look at` : 'nothing to look at';
  return `${dashboard.report.monthLabel}: ${fmt(dashboard.report.totals.spendMTD)} spent${budget ? ` · ${budget}` : ''} · ${flags}${cleanup ? `, ${cleanup} more under Ways to save` : ''}`;
}

function fmt(n) {
  return `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

export { diffDays };
