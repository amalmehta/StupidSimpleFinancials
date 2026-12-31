// Bloat: recurring money that has stopped buying anything.
//
// The engine ranks waste by annual dollars, keeps a cleanup queue, and — the
// part a person genuinely can't do by hand — watches later statements to check
// that a cancellation actually took, catching merchants that keep billing.
//
// It never cancels anything. Cancelling requires your credentials at each
// merchant, which this app deliberately cannot hold.

import { say, isInterest, isForeignFee, feeList } from './categorize.js';
import { sumMoney } from '../money.js';
import { activeRecurring, subscriptionsOnly } from './recurring.js';
import { assessUsage, cancelRoute } from './usage.js';
import { aboutMoney as about, addDays, dateText, diffDays, fmtMoney as money, hashId, howOften, round2, today } from '../util.js';

/** Bills whose price follows use or a tariff rather than a subscription tier. */
const METERED = new Set(['Utilities', 'Insurance']);

function planRoute(merchant, category) {
  return {
    url: null,
    via: null,
    method: 'provider',
    intent: 'plan',
    note: category === 'Insurance'
      ? `Ask ${say(merchant)} why the premium rose and for a re-quote, then compare two or three others: insurers price renewals above what they offer new customers.`
      : `Compare a few months' bills to see whether use went up or the rate did. If the rate, ask ${say(merchant)} which plan you are on and whether a cheaper one fits how you use it.`,
  };
}

/** A price that went up: the cheaper way to keep it first, then how to leave. It gave only the way to cancel. */
function cheaperRoute(r) {
  const leave = cancelRoute(r.merchant, r.displayName);
  return {
    ...leave,
    intent: 'downgrade',
    note: `Look in your account for a cheaper plan. If there isn't one, start to cancel: many offer the old price before you finish. To cancel: ${leave.note}`,
  };
}

const GRACE_DAYS = 3;            // billing lag after a cancellation takes effect
const MICRO_THRESHOLD = 10;      // "too small to notice" monthly cost
const TRIAL_RECENT_DAYS = 120;

const CONFIDENCE_RANK = { high: 0, medium: 1, low: 2 };

const itemId = (kind, key) => hashId('bloat', kind, key);

/**
 * Where a person's own answer about a subscription is kept: "I don't use
 * this" or "I do". Stored alongside cleanup decisions, under an id no cleanup
 * item can have, with a status ('judged') the verification pass ignores.
 */
export const judgementId = (merchant) => hashId('judge', merchant);

/**
 * Merchants the person has already told us they cancelled — whether or not the
 * charges have actually stopped. Nothing should advise cancelling these again:
 * one still billing is a zombie, tracked on its own, not a recommendation.
 */
export function settledMerchants(cleanup = {}) {
  const out = new Set();
  for (const entry of Object.values(cleanup)) {
    if (!['cancelled', 'still_billing', 'verified'].includes(entry.status) || doneNotCancelled(entry)) continue;
    for (const m of merchantsOf(entry)) out.add(m);
  }
  return out;
}

const merchantsOf = (entry) => entry.watch?.merchants || (entry.merchant ? [entry.merchant] : []);

/** A price talked down or fees asked back: done, but the charge itself goes on. */
const doneNotCancelled = (entry) => !!entry.watch?.category || entry.watch?.minAmount != null;

/**
 * What you said you cancelled stops being expected that day, not once it has
 * missed a payment. One that charges again after that is expected again.
 */
export function withoutCancelled(recurring, cleanup = {}) {
  const on = new Map();
  for (const entry of Object.values(cleanup)) {
    if (entry.status !== 'cancelled' || !entry.cancelledOn || doneNotCancelled(entry)) continue;
    for (const m of merchantsOf(entry)) if (!(on.get(m) > entry.cancelledOn)) on.set(m, entry.cancelledOn);
  }
  return recurring.map((r) => {
    const cancelledOn = on.get(r.merchant);
    if (!cancelledOn || r.lastCharge > addDays(cancelledOn, GRACE_DAYS)) return r;
    return { ...r, flags: [...r.flags.filter((f) => f.type !== 'lapsed'), { type: 'lapsed', lastCharge: r.lastCharge, cancelledOn }] };
  });
}

/**
 * Which flags say nothing the Cleanup panel doesn't already say, with the
 * cancellation route beside it. A price rise listed as a flag and again as a
 * cleanup card two inches lower is the same fact twice; the flag keeps firing
 * notifications, but on the page it folds into one line pointing at Cleanup.
 *
 * Only open and queued items count — those are the ones the panel shows. An
 * urgent flag never folds: urgency belongs at the top of the page.
 *
 * @returns {string|null}  the id of the cleanup item that covers the alert,
 *   'cleanup' for a flag that summarises the panel itself, or null.
 */
export function cleanupCovering(alert, bloat) {
  if (alert.severity === 'critical') return null;
  if (alert.type === 'bloat_found' || alert.type === 'cleanup_pending') return 'cleanup';
  const live = [...(bloat.open || []), ...(bloat.queued || [])];
  const find = (kind, test) => live.find((i) => i.kind === kind && test(i))?.id || null;
  const merchant = alert.evidence?.merchant;
  switch (alert.type) {
    case 'price_increase': return find('price_creep', (i) => i.merchant === merchant);
    case 'trial_converted': return find('trial_converted', (i) => i.merchant === merchant);
    case 'annual_renewal': return find('dormant_annual', (i) => i.merchant === merchant);
    case 'overlapping_subscriptions': {
      const same = find('overlap', (i) => i.key === alert.evidence?.group);
      if (same) return same;
      // Cleanup may already settle the overlap another way: "Uber One is
      // unused, cancel it" ends a two-membership overlap too, and a flag still
      // saying "drop DashPass instead" would contradict it.
      const members = (alert.evidence?.members || []).map((m) => m.merchant);
      const covering = live.filter((i) => (i.watch?.merchants || []).some((m) => members.includes(m)));
      const left = members.filter((m) => !covering.some((i) => i.watch.merchants.includes(m)));
      return covering.length && left.length < 2 ? covering[0].id : null;
    }
    case 'fees_charged': return find('fee_waste', () => true);
    default: return null;
  }
}

/**
 * @param {Array}  txns
 * @param {Array}  recurring   output of detectRecurring
 * @param {object} report      output of buildReport
 * @param {object} settings
 * @param {object} cleanup     persisted decisions, keyed by item id
 * @param {string} asOf
 * @param {Map}    seen        how far each account's rows go
 */
export function findBloat(txns, recurring, report, settings, cleanup = {}, asOf = today(), seen = new Map()) {
  const found = [];
  // assessUsage scans every transaction for a merchant's companion activity.
  // Three separate passes used to call it for the same subscriptions.
  const usageCache = new Map();
  const usageOf = (r) => {
    if (!usageCache.has(r.merchant)) usageCache.set(r.merchant, assessUsage(r, txns, asOf));
    return usageCache.get(r.merchant);
  };
  const review = [];
  const active = activeRecurring(recurring);
  const subs = subscriptionsOnly(recurring);

  // A merchant's annual cost can only be saved once. Recommendations run in
  // priority order and each claims the merchants it accounts for; later ones
  // skip or shrink around what's taken. Without this the headline total quietly
  // inflates — Netflix counted under both "price rise" and "drop a streamer".
  //
  // Anything already dealt with is off the table: don't tell someone to cancel
  // a service they cancelled last month, even if it is still charging them —
  // that one is tracked as a zombie, not re-recommended.
  const settled = settledMerchants(cleanup);
  const claimed = new Set(settled);
  // Savings already counted for a merchant that is still running (a price rise
  // recovered, say). If that merchant is later proposed for cancellation, the
  // amount already counted is deducted so the totals never overstate.
  const partial = new Map();

  const add = (item, claims = []) => {
    for (const m of claims) claimed.add(m);
    const id = itemId(item.kind, item.key);
    const saved = cleanup[id] || {};
    found.push({
      ...item,
      id,
      status: saved.status || 'open',
      decidedAt: saved.decidedAt || null,
      cancelledOn: saved.cancelledOn || null,
      verifiedOn: saved.verifiedOn || null,
      autoQueued: !!saved.autoQueued,
      note: saved.note || null,
    });
  };

  // ------------------------------------- 1. memberships that go unused
  // The strongest signal available: a perk membership whose companion
  // transactions have stopped. Not a guess about habits — an absence in data.
  for (const r of active) {
    const usage = usageOf(r);
    if (!usage || !usage.unused) continue;
    if (claimed.has(r.merchant)) continue;

    const spentSinceUse = usage.lastUsed
      ? r.history.filter((h) => h.date > usage.lastUsed).reduce((t, h) => t + h.amount, 0)
      : r.history.reduce((t, h) => t + h.amount, 0);

    add({
      kind: 'unused_membership',
      key: r.merchant,
      merchant: r.merchant,
      description: r.displayName,
      category: r.category,
      confidence: 'high',
      monthlyCost: r.monthlyCost,
      annualCost: r.annualCost,
      annualSaving: r.annualCost,
      wasted: round2(spentSinceUse),
      title: `You pay for ${say(r.merchant)} but don't use it`,
      reason: usage.lastUsed
        ? `No ${usage.label} since ${dateText(usage.lastUsed, asOf)}, but the ${money(r.typicalAmount)} fee kept coming: ${about(spentSinceUse)} since then.`
        : `${usage.label} have never appeared in your data, yet it has charged you ${r.count} times: ${about(spentSinceUse)} so far.`,
      evidence: { link: usage.link, lastUsed: usage.lastUsed, daysSinceUse: usage.daysSinceUse, charges: r.count },
      action: cancelRoute(r.merchant, r.displayName),
      recurring: snapshot(r),
      watch: { merchants: [r.merchant] },
    }, [r.merchant]);
  }

  // ------------------------------------- 2. trials nobody meant to keep
  for (const r of subs) {
    const flag = r.flags.find((f) => f.type === 'trial_converted');
    if (!flag || claimed.has(r.merchant)) continue;
    if (diffDays(asOf, flag.date) > TRIAL_RECENT_DAYS) continue;
    const paidSince = r.history.filter((h) => h.date >= flag.date).reduce((t, h) => t + h.amount, 0);
    add({
      kind: 'trial_converted',
      key: r.merchant,
      merchant: r.merchant,
      description: r.displayName,
      category: r.category,
      confidence: 'high',
      monthlyCost: r.monthlyCost,
      annualCost: r.annualCost,
      annualSaving: r.annualCost,
      wasted: round2(paidSince),
      title: `${say(r.merchant)}'s trial price ended: now ${money(flag.to)}`,
      reason: `It was ${money(flag.from)} until ${dateText(flag.date, asOf)}. You've paid ${about(paidSince)} since.`,
      evidence: { from: flag.from, to: flag.to, since: flag.date },
      action: cancelRoute(r.merchant, r.displayName),
      recurring: snapshot(r),
      watch: { merchants: [r.merchant] },
    }, [r.merchant]);
  }

  // ------------------------------------- 3. annual plans about to auto-renew
  // Time-critical: after the charge lands you are committed for another year.
  for (const r of subs) {
    const flag = r.flags.find((f) => f.type === 'annual_renewal_soon');
    if (!flag || claimed.has(r.merchant)) continue;
    add({
      kind: 'dormant_annual',
      key: r.merchant,
      merchant: r.merchant,
      description: r.displayName,
      category: r.category,
      confidence: 'medium',
      monthlyCost: r.monthlyCost,
      annualCost: r.annualCost,
      annualSaving: r.annualCost,
      wasted: 0,
      deadline: addDays(flag.on, -1),
      title: `${say(r.merchant)} renews for ${money(flag.amount)} in ${r.daysUntilNext} days`,
      reason: `Cancel before ${dateText(flag.on, asOf)}, or you've paid for another year.`,
      evidence: { on: flag.on, amount: flag.amount },
      action: cancelRoute(r.merchant, r.displayName),
      recurring: snapshot(r),
      watch: { merchants: [r.merchant] },
    }, [r.merchant]);
  }

  // ------------------------------------- 4. quiet price creep
  for (const r of active) {
    const flag = r.flags.find((f) => f.type === 'price_increase');
    // Nor is rent: "look for cancel subscription in your landlord's settings".
    if (!flag || claimed.has(r.merchant) || r.category === 'Housing') continue;
    // An electricity or insurance bill is not a subscription: there is no
    // "cancel subscription" in its settings and no app store behind it. Its
    // price moves with use, season and tariff, so the advice is the plan.
    const metered = METERED.has(r.category);
    add({
      kind: 'price_creep',
      key: r.merchant,
      merchant: r.merchant,
      description: r.displayName,
      category: r.category,
      confidence: metered ? 'medium' : 'high',
      monthlyCost: r.monthlyCost,
      annualCost: r.annualCost,
      annualSaving: round2(flag.annualImpact),
      wasted: round2(flag.annualImpact),
      title: `${say(r.merchant)} costs ${flag.pct}% more than it used to`,
      reason: metered
        ? `From ${money(flag.from)} to ${money(flag.to)} on ${dateText(flag.date, asOf)}: ${about(flag.annualImpact)} more a year if it stays there. A bill like this moves with use and season, so check whether the rate itself went up.`
        : `From ${money(flag.from)} to ${money(flag.to)} on ${dateText(flag.date, asOf)}: ${about(flag.annualImpact)} more a year. A cheaper plan, or asking for the old price, often gets it back.`,
      evidence: { from: flag.from, to: flag.to, date: flag.date },
      action: metered ? planRoute(r.merchant, r.category) : cheaperRoute(r),
      recurring: snapshot(r),
      watch: { merchants: [r.merchant], minAmount: round2(flag.to - 0.01) },
    });
    partial.set(r.merchant, round2(flag.annualImpact));
  }

  // ------------------------------------- 5. redundant services
  for (const group of groupOverlaps(subs)) {
    const available = group.members.filter((r) => !claimed.has(r.merchant));
    if (available.length < 2) continue;
    const sorted = [...available].sort((a, b) => b.monthlyCost - a.monthlyCost);
    const keep = sorted[0];
    const drop = sorted.slice(1);
    // Deduct anything already counted for these merchants elsewhere.
    const alreadyCounted = sumMoney(drop, (r) => partial.get(r.merchant) || 0);
    const saving = round2(sumMoney(drop, (r) => r.annualCost) - alreadyCounted);
    if (saving <= 0) continue;
    add({
      kind: 'overlap',
      key: group.group,
      merchant: drop.map((r) => r.merchant).join(' + '),
      category: keep.category,
      confidence: 'medium',
      monthlyCost: sumMoney(drop, (r) => r.monthlyCost),
      annualCost: sumMoney(sorted, (r) => r.annualCost),
      annualSaving: saving,
      wasted: saving,
      title: `${sorted.length} ${group.label} running at once`,
      // With two, dropping the cheapest is keeping the other: the same saving, said once.
      reason: `${sorted.map((r) => `${say(r.merchant)} ${money(r.monthlyCost)}`).join(', ')} a month. Keeping only ${say(keep.merchant)} saves ${about(saving)} a year${sorted.length > 2 ? `; dropping just the cheapest saves ${about(sorted[sorted.length - 1].annualCost)}` : ''}.`,
      evidence: { keep: keep.merchant, drop: drop.map((r) => r.merchant) },
      action: { intent: 'consolidate', members: drop.map((r) => ({ merchant: r.merchant, ...cancelRoute(r.merchant, r.displayName) })) },
      members: sorted.map((r) => ({ merchant: r.merchant, monthlyCost: r.monthlyCost, annualCost: r.annualCost })),
      watch: { merchants: drop.map((r) => r.merchant) },
    }, drop.map((r) => r.merchant));
  }

  // ------------------------------------- 6. the small stuff, together
  const micro = subs.filter((r) => {
    if (r.monthlyCost >= MICRO_THRESHOLD || claimed.has(r.merchant)) return false;
    const usage = usageOf(r);
    return !(usage && usage.recentUses > 0); // demonstrably earning its keep
  });
  if (micro.length >= 3) {
    const annual = sumMoney(micro, (r) => r.annualCost);
    add({
      kind: 'micro_pileup',
      key: 'micro',
      merchant: `${micro.length} small subscriptions`,
      confidence: 'low',
      monthlyCost: sumMoney(micro, (r) => r.monthlyCost),
      annualCost: annual,
      annualSaving: annual,
      wasted: 0,
      title: `${micro.length} charges under ${money(MICRO_THRESHOLD, false)} add up to ${about(annual)} a year`,
      reason: `${micro.map((r) => `${say(r.merchant)} ${money(r.monthlyCost)}`).join(' \u00b7 ')}. Small one by one; worth one look to see which you'd miss.`,
      evidence: { members: micro.map((r) => r.merchant) },
      action: { intent: 'review', members: micro.map((r) => ({ merchant: r.merchant, ...cancelRoute(r.merchant, r.displayName) })) },
      watch: { merchants: micro.map((r) => r.merchant) },
    }, micro.map((r) => r.merchant));
  }

  // ------------------------------------- 7. bank fee drip
  const yearAgo = addDays(asOf, -365);
  const fees = txns.filter((t) => t.category === 'Fees' && t.amount < 0 && t.date >= yearAgo && !isInterest(t) && !isForeignFee(t));
  if (fees.length) {
    const total = sumMoney(fees, (f) => Math.abs(f.amount));
    add({
      kind: 'fee_waste',
      key: 'fees',
      merchant: 'Bank fees',
      confidence: 'high',
      monthlyCost: round2(total / 12),
      annualCost: total,
      annualSaving: total,
      wasted: total,
      title: `${about(total)} of bank fees in the last year`,
      reason: `${fees.length} charge${fees.length === 1 ? '' : 's'}: ${feeList(fees)}. Banks often give these back if you call, and an account with no fees stops them.`,
      evidence: { count: fees.length, transactions: fees.map((f) => f.id).slice(-10) },
      action: { intent: 'call_bank', url: null, method: 'phone', note: 'Call the number on your card, ask for a courtesy refund of the recent fees, then ask what it takes to avoid them.' },
      watch: { category: 'Fees', foreign: false },
    });
  }
  const abroad = txns.filter((t) => isForeignFee(t) && t.date >= yearAgo);
  if (abroad.length) {
    const total = sumMoney(abroad, (f) => Math.abs(f.amount));
    add({
      kind: 'fee_waste',
      key: 'foreign-fees',
      merchant: 'Foreign fees',
      confidence: 'high',
      monthlyCost: round2(total / 12),
      annualCost: total,
      annualSaving: total,
      wasted: total,
      title: `${about(total)} of foreign fees in the last year`,
      reason: `${abroad.length === 1 ? 'One charge' : `${abroad.length} charges`} for paying in another currency. Banks don't give these back, but many cards don't charge them.`,
      evidence: { count: abroad.length, transactions: abroad.map((f) => f.id).slice(-10) },
      action: { intent: 'review', url: null, method: null, note: 'Before your next trip, check whether another card you have charges no foreign transaction fee, and pay with that one abroad.' },
      watch: { category: 'Fees', foreign: true },
    });
  }

  // ---------------- recurring charges we genuinely cannot judge for the user
  // Nobody can tell from a bank statement whether Spotify gets played. Listing
  // these without counting them keeps the savings figure honest.
  //
  // Unless the person has told us. Their word is the usage signal a bank
  // statement can't carry: "not used" makes it a counted finding, "used"
  // takes it out of the pile still waiting for an answer.
  for (const r of subs) {
    if (settled.has(r.merchant) || found.some((f) => f.merchant === r.merchant)) continue;
    if (usageOf(r)) continue;
    const verdict = cleanup[judgementId(r.merchant)]?.verdict || null;
    if (verdict === 'unused' && !claimed.has(r.merchant)) {
      // Kept after all: "You don't use Adobe" under "you decided to keep" argued with them.
      const kept = cleanup[itemId('self_reported_unused', r.merchant)]?.status === 'kept';
      add({
        kind: 'self_reported_unused',
        key: r.merchant,
        merchant: r.merchant,
        description: r.displayName,
        category: r.category,
        confidence: 'high',
        monthlyCost: r.monthlyCost,
        annualCost: r.annualCost,
        annualSaving: r.annualCost,
        wasted: 0,
        title: kept ? say(r.merchant) : `You don't use ${say(r.merchant)}`,
        reason: `${money(r.typicalAmount)} ${howOften(r.cadence)}, ${about(r.annualCost)} a year, last charged ${dateText(r.lastCharge, asOf)}.${kept ? '' : ' You said so yourself.'}`,
        evidence: { judged: true, charges: r.count },
        action: cancelRoute(r.merchant, r.displayName),
        recurring: snapshot(r),
        watch: { merchants: [r.merchant] },
      }, [r.merchant]);
      continue;
    }
    review.push({
      judgementId: judgementId(r.merchant),
      judged: verdict,
      merchant: r.merchant,
      category: r.category,
      monthlyCost: r.monthlyCost,
      annualCost: r.annualCost,
      lastCharge: r.lastCharge,
      cadence: r.cadence,
      action: cancelRoute(r.merchant, r.displayName),
      reason: 'No usage signal exists in bank data for this kind of service, so only you know if it earns its keep.',
    });
  }
  review.sort((a, b) => ((a.judged === 'used') - (b.judged === 'used')) || (b.annualCost - a.annualCost));

  // ---------------- did the cancellations actually take?
  const zombies = [];
  const verified = [];
  const pending = [];
  for (const [id, entry] of Object.entries(cleanup)) {
    if (!['cancelled', 'verified', 'still_billing'].includes(entry.status)) continue;
    const outcome = checkCancellation(entry, txns, asOf, seen);
    const record = { id, ...entry, ...outcome, merchants: merchantsOf(entry), cancelled: !doneNotCancelled(entry) };
    if (outcome.status === 'still_billing') zombies.push({ ...record, ...stillCharging(record, asOf) });
    if (outcome.status === 'verified') verified.push(record);
    if (outcome.status === 'cancelled') pending.push(record);
  }
  // What you said is done, newest first: once cancelled it leaves every list
  // above, and with nothing in its place the button looked like it had failed.
  const done = [...pending, ...verified.filter((v) => v.cancelledOn >= addDays(asOf, -365))]
    .sort((a, b) => ((a.status === 'verified') - (b.status === 'verified')) || (a.cancelledOn < b.cancelledOn ? 1 : -1))
    .map(({ id, merchant, merchants, cancelled, status, annualCost, cancelledOn, nextCheck, behind, category }) =>
      ({ id, merchant, merchants, cancelled, status, annualCost: annualCost || 0, cancelledOn, nextCheck, behind, category }));

  found.sort((a, b) =>
    (CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence]) || (b.annualSaving - a.annualSaving));

  const open = found.filter((i) => i.status === 'open');
  const queued = found.filter((i) => i.status === 'queued');
  const kept = found.filter((i) => i.status === 'kept');
  const totalOf = (list) => sumMoney(list, asShown);

  return {
    items: found,
    open,
    queued,
    kept,
    review,
    zombies,
    verified,
    done,
    totals: {
      identifiedAnnual: round2(totalOf(open) + totalOf(queued)),
      availableAnnual: totalOf(open),
      queuedAnnual: totalOf(queued),
      realizedAnnual: sumMoney(verified, (v) => v.annualCost || 0),
      atRiskAnnual: sumMoney(zombies, (z) => z.chargedSince || 0),
      // Only what is still waiting for an answer; "I use it" settles it.
      reviewAnnual: sumMoney(review.filter((r) => r.judged !== 'used'), (r) => r.annualCost),
    },
  };
}

/** A year's saving is an estimate shown in whole dollars, so it is added up in them: three rows that come to $918 said $917. */
const asShown = (i) => Math.round(i.annualSaving);

/**
 * Move items into the queue without re-running detection. Auto-queue used to
 * call findBloat a second time purely to observe the statuses it had just
 * written; the buckets and totals are derived here instead.
 */
export function applyQueueDecisions(bloat, ids) {
  const queueing = new Set(ids);
  if (!queueing.size) return bloat;
  const items = bloat.items.map((i) =>
    (queueing.has(i.id) && i.status === 'open' ? { ...i, status: 'queued', autoQueued: true } : i));
  const open = items.filter((i) => i.status === 'open');
  const queued = items.filter((i) => i.status === 'queued');
  const totalOf = (list) => sumMoney(list, asShown);
  return {
    ...bloat,
    items,
    open,
    queued,
    kept: items.filter((i) => i.status === 'kept'),
    totals: {
      ...bloat.totals,
      identifiedAnnual: round2(totalOf(open) + totalOf(queued)),
      availableAnnual: totalOf(open),
      queuedAnnual: totalOf(queued),
    },
  };
}

/** Everything needed to keep tracking a charge after it leaves the active set. */
function snapshot(r) {
  return {
    merchant: r.merchant,
    cadence: r.cadence,
    cadenceDays: r.cadenceDays,
    typicalAmount: r.typicalAmount,
    monthlyCost: r.monthlyCost,
    annualCost: r.annualCost,
    lastCharge: r.lastCharge,
  };
}

/**
 * Did a cancellation actually take? Three answers: still billing (the merchant
 * ignored you), verified (a full billing cycle passed in silence), or pending.
 */
export function checkCancellation(entry, txns, asOf = today(), seen = new Map()) {
  const cancelledOn = entry.cancelledOn;
  const watch = entry.watch || (entry.merchant ? { merchants: [entry.merchant] } : null);
  if (!watch || !cancelledOn) return { status: entry.status };

  const effectiveFrom = addDays(cancelledOn, GRACE_DAYS);
  const charges = chargesMatching(watch, txns);
  const laterCharges = charges.filter((t) => t.date > effectiveFrom);
  const last = charges[charges.length - 1];
  const category = watch.category || last?.category;

  if (laterCharges.length) {
    return {
      status: 'still_billing',
      category,
      chargedSince: round2(laterCharges.reduce((s, t) => s + Math.abs(t.amount), 0)),
      chargeCount: laterCharges.length,
      lastChargeDate: last.date,
      lastChargeAmount: round2(Math.abs(last.amount)),
      lastChargeMerchant: last.merchant,
    };
  }

  // Silence only proves anything once a full billing cycle has gone by, in
  // rows that go that far: with no file added since, "saved" was a guess.
  const dueBy = addDays(cancelledOn, (entry.cadenceDays || 30) + GRACE_DAYS);
  const through = seen.get(last?.accountId) || asOf;
  if (asOf >= dueBy && through >= dueBy) {
    return { status: 'verified', verifiedOn: entry.verifiedOn || asOf, chargedSince: 0, category };
  }
  return { status: 'cancelled', nextCheck: dueBy, daysToConfirm: Math.max(0, diffDays(dueBy, asOf)), behind: asOf >= dueBy, category };
}

/**
 * Transactions the watch descriptor covers. Merchant descriptors drift slightly
 * between statements, so matching is prefix-tolerant rather than exact.
 */
function chargesMatching(watch, txns) {
  return txns.filter((t) => {
    if (t.amount >= 0) return false;
    if (watch.category) return t.category === watch.category && (watch.foreign == null || watch.foreign === isForeignFee(t));
    const merchants = watch.merchants || [];
    const hit = merchants.some((m) => t.merchant === m || t.merchant.startsWith(m) || m.startsWith(t.merchant));
    if (!hit) return false;
    // For a price rise, only a charge still at the raised amount means failure.
    if (watch.minAmount != null && Math.abs(t.amount) < watch.minAmount) return false;
    return true;
  });
}

/** Same-kind services, using the service groups already assigned by the categorizer. */
function groupOverlaps(subs) {
  const LABELS = {
    streaming_video: 'video streaming services',
    music: 'music services',
    audiobooks: 'audiobook services',
    cloud_storage: 'cloud storage plans',
    ai_assistant: 'AI assistants',
    news: 'news subscriptions',
    fitness: 'fitness memberships',
    security: 'VPN / password managers',
    food_delivery: 'food-delivery memberships',
  };
  const groups = new Map();
  for (const r of subs) {
    if (!r.serviceGroup || !LABELS[r.serviceGroup]) continue;
    if (!groups.has(r.serviceGroup)) groups.set(r.serviceGroup, []);
    groups.get(r.serviceGroup).push(r);
  }
  return [...groups.entries()]
    .filter(([, members]) => members.length >= 2)
    .map(([group, members]) => ({ group, label: LABELS[group], members }));
}

/** What to say about a charge that came after you'd dealt with it. A price rise or a bank fee was never cancelled. */
export function stillCharging(z, asOf = today()) {
  const since = dateText(z.cancelledOn, asOf), last = dateText(z.lastChargeDate, asOf);
  if (z.watch?.category) return {
    title: z.watch.foreign ? 'Another foreign fee' : 'Your bank charged a fee again',
    reason: `You marked these done on ${since}. ${z.chargeCount === 1 ? `One of ${money(z.chargedSince)} came` : `${z.chargeCount} more came to ${money(z.chargedSince)}, the last`} on ${last}.`,
  };
  const name = say(z.lastChargeMerchant || z.merchant);
  const took = z.chargeCount === 1 ? `it took ${money(z.chargedSince)} on ${last}` : `it has charged you ${z.chargeCount} times since, ${about(z.chargedSince)} in all, most recently ${money(z.lastChargeAmount)} on ${last}`;
  if (z.watch?.minAmount != null) return {
    title: `${name} is still charging the higher price`,
    reason: `You marked this done on ${since}, but ${took}. If you were promised a lower price, ask for the difference back.`,
  };
  return {
    title: `${name} billed you again after you cancelled`,
    reason: `You marked this cancelled on ${since}, but ${took}. Your bank can usually take this back. Check it isn't billed through Apple or Google too.`,
  };
}

/** Alerts derived from the cleanup state, merged into the main feed. */
export function buildBloatAlerts(bloat, asOf = today()) {
  const out = [];

  for (const z of bloat.zombies) {
    const { title, reason } = stillCharging(z, asOf);
    out.push({
      id: hashId('zombie', z.merchant, z.lastChargeDate),
      type: 'zombie_charge',
      severity: z.watch && doneNotCancelled(z) ? 'warn' : 'critical',
      notify: true,
      date: z.lastChargeDate || asOf,
      title,
      body: reason,
      amount: -z.chargedSince,
      evidence: { merchant: z.merchant, cancelledOn: z.cancelledOn, charges: z.chargeCount },
    });
  }

  if (bloat.totals.availableAnnual >= 60) {
    const top = bloat.open[0];
    out.push({
      id: hashId('bloat', 'available', String(Math.round(bloat.totals.availableAnnual))),
      type: 'bloat_found',
      severity: 'warn',
      notify: true,
      date: asOf,
      title: `${about(bloat.totals.availableAnnual)} a year you could stop paying`,
      body: `${bloat.open.length} item${bloat.open.length === 1 ? '' : 's'} worth cutting${top ? `, starting with ${say(top.merchant)} at ${about(top.annualSaving)} a year` : ''}. They're under Ways to save.`,
      amount: -bloat.totals.availableAnnual,
      evidence: { count: bloat.open.length, items: bloat.open.slice(0, 5).map((i) => i.merchant) },
    });
  }

  if (bloat.queued.length) {
    out.push({
      id: hashId('bloat', 'queued', String(bloat.queued.length)),
      type: 'cleanup_pending',
      severity: 'info',
      notify: false,
      date: asOf,
      title: `${bloat.queued.length} thing${bloat.queued.length === 1 ? '' : 's'} on your list under Ways to save`,
      body: `${about(bloat.totals.queuedAnnual)} a year. It says what to do about each one.`,
      amount: -bloat.totals.queuedAnnual,
      evidence: { items: bloat.queued.map((i) => i.merchant) },
    });
  }

  return out;
}
