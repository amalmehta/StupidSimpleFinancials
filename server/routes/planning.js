// Budgets, goals, what to cancel, and the things worth a look.

import { judgementId } from '../analysis/bloat.js';
import { buildDashboard, snapshotOf } from '../dashboard.js';
import { hashId, today } from '../util.js';
import { badRequest, keepBudget, keepEntries, offerUndo, readJSON, store } from '../context.js';

export default {
  /** "Not a bill": it stops being listed, forecast or flagged as one, until it is put back. */
  'POST /api/bills/not': async (req) => {
    const { merchant, notBill = true } = await readJSON(req);
    if (typeof merchant !== 'string' || !merchant.trim()) throw badRequest('Missing merchant.');
    return store.mutate(() => {
      const undo = offerUndo(keepEntries('notBills', [merchant]));
      store.setNotBill(merchant, !!notBill);
      return { ok: true, undo, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/budget/set': async (req) => {
    const { category, amount, rollover, from } = await readJSON(req);
    return store.mutate(() => {
      const undo = offerUndo(keepBudget(category));
      return { ok: true, budgets: store.setBudget({ category, amount, rollover, from }), undo, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/budget/remove': async (req) => {
    const { category } = await readJSON(req);
    if (!category) throw badRequest('Missing category.');
    return store.mutate(() => {
      const undo = offerUndo(keepBudget(category));
      store.removeBudget(category);
      return { ok: true, undo, dashboard: buildDashboard(store) };
    });
  },

  /** Accept the suggested starting budget in one go. */
  'POST /api/budget/adopt': async (req) => {
    const { categories, amounts } = await readJSON(req);
    // Amounts edited before adopting: a suggestion is a starting point, and
    // "take all of it or none" made the first budget someone else's.
    if (amounts != null && (typeof amounts !== 'object' || Array.isArray(amounts))) {
      throw badRequest('amounts must map a category to an amount.');
    }
    return store.mutate(() => {
      const suggestions = buildDashboard(store).budgetSuggestions;
      const wanted = Array.isArray(categories) && categories.length
        ? suggestions.filter((b) => categories.includes(b.category))
        : suggestions;
      if (!wanted.length) throw badRequest('Pick at least one category to budget.');
      // Checked before any is saved, so one bad figure doesn't leave half a budget.
      for (const b of wanted) {
        const edited = amounts?.[b.category];
        if (edited != null && edited !== '' && !(Number(edited) >= 0)) throw badRequest(`${b.category} needs an amount of zero or more.`);
      }
      for (const b of wanted) {
        const edited = amounts?.[b.category];
        store.setBudget({ ...b, amount: edited != null && edited !== '' ? edited : b.amount });
      }
      return { ok: true, adopted: wanted.length, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/goals/set': async (req) => {
    const goal = await readJSON(req);
    if (!goal.id && !goal.name) throw badRequest('A goal needs a name.');
    if (!goal.id && !(Number(goal.target) > 0)) throw badRequest('A goal needs a target above zero.');
    return store.mutate(() => ({ ok: true, goal: store.setGoal(goal), dashboard: buildDashboard(store) }));
  },

  'POST /api/goals/remove': async (req) => {
    const { id } = await readJSON(req);
    if (!id) throw badRequest('Missing goal id.');
    return store.mutate(() => { store.removeGoal(id); return { ok: true, dashboard: buildDashboard(store) }; });
  },

  // 'queued' is a to-do list; 'cancelled' is the user telling us they did it,
  // which starts the verification watch.
  'POST /api/cleanup/decide': async (req) => {
    const { id, status, note, cancelledOn } = await readJSON(req);
    if (!id) throw badRequest('Missing cleanup item id.');
    const allowed = ['open', 'queued', 'cancelled', 'kept'];
    if (!allowed.includes(status)) throw badRequest(`status must be one of: ${allowed.join(', ')}`);

    return store.mutate(() => {
      if (status === 'open') {
        store.clearCleanup(id);
      } else {
        const item = buildDashboard(store).bloat.items.find((i) => i.id === id);
        store.setCleanup(id, {
          status,
          note: note || null,
          autoQueued: false,
          cancelledOn: status === 'cancelled' ? (cancelledOn || today()) : null,
        }, item ? snapshotOf(item) : undefined);
      }
      return { ok: true, dashboard: buildDashboard(store) };
    });
  },

  // A person's own answer about a subscription no bank statement can judge.
  // 'unused' turns it into a counted Cleanup item; 'used' settles it; null
  // takes the answer back.
  'POST /api/cleanup/judge': async (req) => {
    const { merchant, verdict } = await readJSON(req);
    if (typeof merchant !== 'string' || !merchant.trim()) throw badRequest('Missing merchant.');
    if (![null, 'unused', 'used'].includes(verdict ?? null)) throw badRequest('verdict must be unused, used or null.');
    const { bloat } = buildDashboard(store);
    const known = bloat.review.some((r) => r.merchant === merchant)
      || bloat.items.some((i) => i.kind === 'self_reported_unused' && i.merchant === merchant);
    if (!known) throw badRequest('That subscription is not waiting for an answer.');
    return store.mutate(() => {
      const id = judgementId(merchant);
      if (!verdict) {
        store.clearCleanup(id);
        // Taking the answer back also takes back the item it created.
        store.clearCleanup(hashId('bloat', 'self_reported_unused', merchant));
      } else {
        store.setCleanup(id, { status: 'judged', verdict, merchant });
      }
      return { ok: true, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/cleanup/sweep': async (req) => {
    const { confidence } = await readJSON(req);
    const levels = confidence === 'medium' ? ['high', 'medium']
      : confidence === 'all' ? ['high', 'medium', 'low']
      : ['high'];
    return store.mutate(() => {
      const target = buildDashboard(store).bloat.open.filter((i) => levels.includes(i.confidence));
      for (const item of target) store.setCleanup(item.id, { status: 'queued', autoQueued: true }, snapshotOf(item));
      const dashboard = buildDashboard(store);
      return { ok: true, queued: target.length, annual: dashboard.bloat.totals.queuedAnnual, dashboard };
    });
  },

  'POST /api/alerts/dismiss': async (req) => {
    const { id, dismissed = true } = await readJSON(req);
    if (!id) throw badRequest('Missing alert id.');
    return store.mutate(() => {
      const undo = offerUndo(keepEntries('alertState', [id]));
      store.dismissAlert(id, !!dismissed);
      return { ok: true, undo, dashboard: buildDashboard(store) };
    });
  },
};
