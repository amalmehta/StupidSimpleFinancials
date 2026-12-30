// The transaction list and everything you can change about a row: its
// category, notes, whether it counts, the rules that sort it, and undo.

import { CATEGORIES, PICKABLE, categorize, matchesSearch, merchantNames, withName } from '../analysis/categorize.js';
import { buildLearning, recordCorrection } from '../analysis/learn.js';
import { spendDate, spendOf } from '../analysis/report.js';
import { investmentIds } from '../analysis/networth.js';
import { fromKey, partyOf } from '../analysis/people.js';
import { whatYouSaid } from '../analysis/told.js';
import { transferPartners } from '../analysis/transfers.js';
import { judgementId } from '../analysis/bloat.js';
import { buildDashboard } from '../dashboard.js';
import { addMoney } from '../money.js';
import { hashId, monthKey, monthLabel, normalizeMerchant, round2, rowId } from '../util.js';
import { badRequest, keepEntries, offerUndo, readJSON, store, undos } from '../context.js';

/** Transfer legs and their partners, worked out once per revision. */
let partnerMemo = { store: null, revision: -1, map: new Map() };
function partnersNow() {
  if (partnerMemo.store !== store || partnerMemo.revision !== store.revision) {
    partnerMemo = { store, revision: store.revision, map: transferPartners(store.transactions) };
  }
  return partnerMemo.map;
}

/** What the app would file each shop under, from what you've changed, once per revision. */
let guessMemo = { store: null, revision: -1, map: new Map() };
function guessesNow() {
  if (guessMemo.store !== store || guessMemo.revision !== store.revision) {
    const { promotable, suggestions } = buildLearning(store.transactions, store.state.corrections || {}, store.state.rules,
      { dismissed: store.state.dismissedSuggestions || [] });
    guessMemo = { store, revision: store.revision, map: new Map([
      ...suggestions.map((s) => [s.merchant.toUpperCase(), { merchant: s.merchant, category: s.suggestion.category, count: s.count }]),
      // A choice you've made twice beats a guess from the words.
      ...promotable.map((p) => [p.merchant.toUpperCase(), { merchant: p.merchant, category: p.category, moved: p.count }]),
    ]) };
  }
  return guessMemo.map;
}

/**
 * What the matching rows add up to, across every page rather than the one
 * shown: the figure someone filtering to "Dining, November" came for. Rows in
 * another currency are left out, since adding pounds to dollars gives a wrong
 * number that looks right, and counted so the page can say so. (Hidden rows
 * never reach here: the store leaves them out of every list and report.)
 */
function sumRows(rows, currency) {
  const sums = { out: 0, in: 0, counted: 0, otherCurrency: 0 };
  for (const t of rows) {
    if (t.currency && t.currency !== currency) { sums.otherCurrency++; continue; }
    if (t.amount < 0) sums.out = addMoney(sums.out, -t.amount);
    else sums.in = addMoney(sums.in, t.amount);
    sums.counted++;
  }
  return sums;
}

/**
 * What the matching rows come to as spending, counted as the Overview counts
 * it, so a number opened from there is the number at the top. December's
 * Shopping read $436 on the Overview and opened as "$480.71 out · $945.19
 * in": a $45.20 refund comes off, and a $899.99 return of a November
 * purchase belongs to November. `rows` are the matches before the month
 * filter; a row's spending month is spendDate. Null when nothing matching is
 * spending or a refund.
 */
function spendingSums(rows, month, currency) {
  const inMonth = (d) => !month || monthKey(d) === month;
  const out = { spent: 0, back: 0, returnedLater: 0, laterMonths: [], earlierReturns: 0, earlierMonths: [], only: true };
  let counted = 0;
  for (const t of rows) {
    if (t.currency && t.currency !== currency) continue;
    const amt = spendOf(t);
    const here = inMonth(t.date);
    if (!amt) { if (here) out.only = false; continue; }
    const own = inMonth(spendDate(t));
    if (own) { out.spent = addMoney(out.spent, amt); counted++; }
    if (amt > 0) continue;
    if (own && here) out.back = addMoney(out.back, -amt);
    else if (own) {
      out.returnedLater = addMoney(out.returnedLater, -amt);
      if (!out.laterMonths.includes(monthKey(t.date))) out.laterMonths.push(monthKey(t.date));
    } else if (here) {
      out.earlierReturns = addMoney(out.earlierReturns, -amt);
      const k = monthKey(spendDate(t));
      if (!out.earlierMonths.includes(k)) out.earlierMonths.push(k);
    }
  }
  return counted ? out : null;
}

/** A row the bank never sent: cash, or something owed. */
function manualTransaction({ date, description, amount, category, accountId }) {
  const { category: guessed, merchant } = categorize(description, amount, category);
  return {
    id: rowId('manual', accountId, date, description, amount.toFixed(2), String(Date.now())),
    accountId,
    date,
    description: String(description).slice(0, 200),
    amount: round2(amount),
    category: guessed,
    merchant,
    currency: store.settings.currency || 'USD',
    source: 'manual',
  };
}

export default {
  'GET /api/transactions': async (_req, url) => {
    const month = url.searchParams.get('month');
    const category = url.searchParams.get('category');
    const merchant = url.searchParams.get('merchant');
    const account = url.searchParams.get('account');
    const q = url.searchParams.get('q') || '';
    const limitRaw = Number(url.searchParams.get('limit') || 200);
    if (!Number.isFinite(limitRaw) || limitRaw < 1) throw badRequest('limit must be a positive number.');
    const limit = Math.min(2000, limitRaw);
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));

    // ?hidden=1 lists what was hidden from reports, so it can be brought back.
    const showHidden = url.searchParams.get('hidden') === '1';
    const hiddenRows = store.hiddenTransactions;
    let matching = showHidden ? hiddenRows : store.transactions;
    if (category) matching = matching.filter((t) => t.category === category);
    if (merchant) matching = matching.filter((t) => t.merchant === merchant);
    if (account) matching = matching.filter((t) => t.accountId === account);
    // Search finds a row by anything it shows (matchesSearch).
    if (q.trim()) matching = matching.filter((t) => matchesSearch(t, q));
    const rows = month ? matching.filter((t) => monthKey(t.date) === month) : matching;
    const ordered = [...rows].reverse(); // stored oldest-first
    // Every month there is data for, newest first, so the month filter
    // reaches back as far as the history does; the report only covers six,
    // and a link from the year in review to March had no March to select.
    const counts = new Map();
    for (const t of store.transactions) { const k = monthKey(t.date); counts.set(k, (counts.get(k) || 0) + 1); }
    const months = [...counts].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([key, count]) => ({ key, label: monthLabel(key), count }));
    const invested = investmentIds(store.accounts);
    return {
      transactions: ordered.slice(offset, offset + limit).map(withName).map((t) => {
        const pair = partnersNow().get(t.id);
        const person = pair ? null : partyOf(t, invested);
        const guesses = pair || t.splitOf ? null : guessesNow();
        const guess = guesses && (guesses.get(String(t.aliasOf || t.merchant).toUpperCase()) || guesses.get(String(t.merchant).toUpperCase()));
        return { ...t, ...(pair && { pair }), ...(person && { person: t.amount > 0 && person.name ? fromKey(person.key) : person.key }), ...(guess && { guess }) };
      }),
      total: ordered.length, offset, limit, months,
      hiddenCount: hiddenRows.length,
      sums: {
        // sumRows: the rows listed; spending: them counted as the Overview counts.
        ...sumRows(rows, store.settings.currency || 'USD'),
        spending: showHidden ? null : spendingSums(matching, month, store.settings.currency || 'USD'),
      },
    };
  },

  'GET /api/categories': async () => ({ categories: PICKABLE }),

  'POST /api/transactions/meta': async (req) => {
    const { id, ...patch } = await readJSON(req);
    if (!id) throw badRequest('Missing transaction id.');
    return store.mutate(() => {
      const undo = offerUndo(keepEntries('txnMeta', [id]));
      return { ok: true, meta: store.setTransactionMeta(id, patch), undo, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/transactions/bulk': async (req) => {
    const { ids, category, tags, hidden } = await readJSON(req);
    if (!Array.isArray(ids) || !ids.length) throw badRequest('Nothing selected.');
    if (ids.length > 2000) throw badRequest('Too many rows in one go (limit 2000).');
    if (category && !CATEGORIES[category]) throw badRequest(`Unknown category "${category}".`);
    return store.mutate(() => {
      let changed = 0;
      // A correction made here teaches the same as one made on the Overview:
      // the learning panel offers a rule once a merchant keeps being moved.
      const byId = new Map(store.rawTransactions.map((t) => [t.id, t]));
      const undo = offerUndo(keepEntries('overrides', ids), keepEntries('txnMeta', ids),
        keepEntries('corrections', ids.map((id) => byId.get(id)?.merchant).filter(Boolean).map(normalizeMerchant)));
      for (const id of ids) {
        try {
          if (category) {
            const row = byId.get(id);
            const moved = store.state.overrides[id] !== category; // picking the same one again teaches nothing new
            store.setOverride(id, category);
            if (row && moved) store.state.corrections = recordCorrection(store.state.corrections || {}, row.merchant, category);
          }
          if (tags || hidden !== undefined) store.setTransactionMeta(id, { ...(tags ? { tags } : {}), ...(hidden !== undefined ? { hidden } : {}) });
          changed++;
        } catch { /* a row that vanished mid-edit is not worth failing over */ }
      }
      return { ok: true, changed, undo, dashboard: buildDashboard(store) };
    });
  },

  /** Add something the bank cannot see — cash, or a reimbursement owed. */
  'POST /api/transactions/add': async (req) => {
    const { date, description, amount, category, accountId } = await readJSON(req);
    const value = Number(amount);
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('A date of the form YYYY-MM-DD is required.');
    if (!description) throw badRequest('A description is required.');
    if (!Number.isFinite(value) || value === 0) throw badRequest('An amount is required.');
    if (category && !CATEGORIES[category]) throw badRequest(`Unknown category "${category}".`);

    return store.mutate(() => {
      const account = accountId || 'manual';
      const row = manualTransaction({ date, description, amount: value, category, accountId: account });
      const r = store.addTransactions([row], { id: account, name: account === 'manual' ? 'Manual entries' : account, type: 'manual' });
      return { ok: true, added: r.added, transaction: row, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/transactions/categorize': async (req) => {
    const { id, category } = await readJSON(req);
    if (!id) throw badRequest('Missing transaction id.');
    if (category !== null && !CATEGORIES[category]) throw badRequest(`Unknown category "${category}".`);
    return store.mutate(() => {
      const row = store.rawTransactions.find((t) => t.id === id);
      const undo = offerUndo(keepEntries('overrides', [id]), keepEntries('corrections', row ? [normalizeMerchant(row.merchant)] : []));
      const moved = store.state.overrides[id] !== category;
      store.setOverride(id, category);
      // Remember the correction so the same merchant stops needing it.
      if (row && category && moved) {
        store.state.corrections = recordCorrection(store.state.corrections || {}, row.merchant, category);
      }
      return { ok: true, undo, dashboard: buildDashboard(store) };
    });
  },

  /**
   * Your own name for a shop. Two shops given one name are counted as one,
   * and giving a shop the name another already goes by joins them: "Starbucks"
   * typed on STARBUCKS STORE means that Starbucks. What you decided about it
   * (kept, to cancel, not a bill) follows the new name.
   */
  'POST /api/merchants/alias': async (req) => {
    const { merchant, name } = await readJSON(req);
    if (typeof merchant !== 'string' || !merchant.trim()) throw badRequest('Missing merchant.');
    const next = String(name ?? '').trim().slice(0, 80);
    return store.mutate(() => {
      const raw = store.bankNames(merchant);
      const said = (t) => (t.aliasOf ? t.merchant : withName(t).name);
      const joined = next ? [...new Set(store.transactions
        .filter((t) => t.merchant !== merchant && said(t).toLowerCase() === next.toLowerCase())
        .map((t) => t.merchant))] : [];
      const all = [...new Set([...raw, ...joined.flatMap((m) => store.bankNames(m))])];
      const goesBy = next || raw[0];
      const moves = [merchant, ...joined].filter((m) => m !== goesBy);
      const ids = Object.entries(store.state.cleanup).flatMap(([id, c]) => {
        if (!moves.includes(c.merchant)) return [];
        const to = id === judgementId(c.merchant) ? judgementId(goesBy) : c.kind && id === hashId('bloat', c.kind, c.merchant) ? hashId('bloat', c.kind, goesBy) : id;
        return [[id, to]];
      });
      const undo = offerUndo(
        keepEntries('aliases', all.map((m) => m.toUpperCase())),
        keepEntries('notBills', [...moves, goesBy]),
        keepEntries('cleanup', ids.flat()),
      );
      for (const m of all) store.setAlias(m, next);
      for (const m of moves) if (store.state.notBills?.[m]) { store.setNotBill(m, false); store.setNotBill(goesBy, true); }
      for (const [id, to] of ids) {
        const item = store.state.cleanup[id];
        delete store.state.cleanup[id];
        store.state.cleanup[to] = {
          ...item,
          merchant: goesBy,
          ...(item.watch?.merchants ? { watch: { ...item.watch, merchants: [...new Set(item.watch.merchants.map((m) => (moves.includes(m) ? goesBy : m)))] } } : {}),
        };
      }
      store.touch();
      return { ok: true, name: goesBy, joined: joined.length, undo, dashboard: buildDashboard(store) };
    });
  },

  /** Whether payments to one person are spending, and on what. Null asks again. */
  'POST /api/people/answer': async (req) => {
    const { key, category } = await readJSON(req);
    if (typeof key !== 'string' || !key.trim() || key.length > 120) throw badRequest('Missing person.');
    if (category !== null && !CATEGORIES[category]) throw badRequest(`Unknown category "${category}".`);
    return store.mutate(() => {
      const undo = offerUndo(keepEntries('people', [key]));
      store.setPerson(key, category);
      return { ok: true, undo, dashboard: buildDashboard(store) };
    });
  },

  /** Whether a pair of rows was your own money moving between accounts. */
  'POST /api/moves/answer': async (req) => {
    const { key, moved } = await readJSON(req);
    if (typeof key !== 'string' || key.split('|').length < 4 || key.length > 600) throw badRequest('Missing the pair this is about.');
    if (moved !== null && typeof moved !== 'boolean') throw badRequest('Say yes or no.');
    return store.mutate(() => {
      const undo = offerUndo(keepEntries('moves', [key]));
      store.setMove(key, moved);
      return { ok: true, undo, dashboard: buildDashboard(store) };
    });
  },

  /** Count the bill of a card that isn't here as spending, or (null) stop. */
  'POST /api/cards/answer': async (req) => {
    const { merchant, count } = await readJSON(req);
    if (typeof merchant !== 'string' || !merchant || merchant.length > 200) throw badRequest('Missing the card this is about.');
    if (count !== null && count !== true) throw badRequest('Say whether to count it.');
    return store.mutate(() => {
      const undo = offerUndo(keepEntries('cards', [merchant]));
      store.setCard(merchant, count);
      return { ok: true, undo, dashboard: buildDashboard(store) };
    });
  },

  /** Every rule and answer you've given, in words. */
  'GET /api/told': async () => ({ told: whatYouSaid(store.state, store.transactions, merchantNames(store.transactions)) }),

  'POST /api/rules/add': async (req) => {
    const { match, category, field } = await readJSON(req);
    if (!match || !String(match).trim()) throw badRequest('A rule needs something to match on.');
    if (!CATEGORIES[category]) throw badRequest(`Unknown category "${category}".`);
    return store.mutate(() => {
      const rule = store.addRule({ match, category, field });
      const undo = offerUndo(() => { try { store.removeRule(rule.id); } catch { /* already gone */ } });
      return { ok: true, rule, undo, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/rules/remove': async (req) => {
    const { id } = await readJSON(req);
    if (!id) throw badRequest('Missing rule id.');
    return store.mutate(() => {
      const at = store.state.rules.findIndex((r) => r.id === id);
      const rule = store.state.rules[at];
      store.removeRule(id);
      // Back where it was: the first rule that fits a row is the one used.
      const undo = offerUndo(() => { if (!store.state.rules.some((r) => r.id === id)) store.state.rules.splice(at, 0, rule); });
      return { ok: true, undo, dashboard: buildDashboard(store) };
    });
  },

  /** Turn a pattern the app has noticed into a rule you can see and remove. */
  'POST /api/learning/accept': async (req) => {
    const { merchant, category } = await readJSON(req);
    if (!merchant || !CATEGORIES[category]) throw badRequest('A merchant and a known category are required.');
    return store.mutate(() => {
      // Rules read the bank's name for a shop, so one you renamed gets a rule for each.
      const rules = store.bankNames(merchant).map((m) => store.addRule({ match: m, category, field: 'merchant' }));
      const undo = offerUndo(() => { for (const r of rules) { try { store.removeRule(r.id); } catch { /* already gone */ } } });
      return { ok: true, rule: rules[0], undo, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/learning/dismiss': async (req) => {
    const { merchant } = await readJSON(req);
    if (!merchant) throw badRequest('Missing merchant.');
    return store.mutate(() => {
      store.state.dismissedSuggestions = [...new Set([...(store.state.dismissedSuggestions || []), merchant])];
      store.touch();
      return { ok: true };
    });
  },

  'POST /api/undo': async (req) => {
    const { token } = await readJSON(req);
    const entry = undos.get(token);
    // A different set of books, or a token already spent or forgotten.
    if (!entry || entry.store !== store) throw badRequest('That change can no longer be undone.');
    return store.mutate(() => {
      undos.delete(token);
      entry.run();
      store.touch();
      return { ok: true, dashboard: buildDashboard(store) };
    });
  },
};
