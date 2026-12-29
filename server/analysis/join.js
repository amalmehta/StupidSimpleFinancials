// Two accounts that are one: joining them.
//
// A card whose files had different names used to become two accounts. A row's
// id is made from its account, so its rows can't just be relabelled: the next
// download would add them all again. Each gets the id it would have had there,
// and whatever you attached to it (a category, a note, a split) goes with it.

import { findNearDuplicates } from '../ingest/dedupe.js';
import { hashId, rowId, transactionKey } from '../util.js';
import { normalizeAccount } from './networth.js';

const SYNCED = new Set(['simplefin', 'plaid']);

/** Which account a name is for, counting the names of accounts joined into it. */
export const goesBy = (account, name) => (account.alsoNamed || []).some((n) => n.toLowerCase() === String(name || '').toLowerCase());

/**
 * The accounts one could be the same as. Not one kept up to date by a bank
 * connection, or numbered by Fidelity: the next sync or download would make
 * it again. Never a card and a checking account.
 */
export function couldJoin(accounts, transactions, id) {
  const from = accounts.find((a) => a.id === id);
  if (!from || from.holdings?.length || /^fidelity-/.test(id)) return [];
  if (transactions.some((t) => t.accountId === id && SYNCED.has(t.source))) return [];
  const owed = normalizeAccount(from).liability;
  return accounts.filter((a) => a.id !== id && !a.holdings?.length && (a.currency || 'USD') === (from.currency || 'USD') && normalizeAccount(a).liability === owed);
}

/**
 * For the accounts list: what one could be joined into, and the one it surely
 * is, when both names end in the same card number.
 */
export function joinable(accounts, transactions, { id }) {
  const could = couldJoin(accounts, transactions, id);
  if (!could.length) return {};
  const number = (a) => [a?.name, a?.originalName].map((n) => String(n || '').match(/··(\d{4})(?!\d)/)?.[1]).find((n) => n && !/^(19|20)\d\d$/.test(n));
  const mine = accounts.find((a) => a.id === id);
  const bank = (a) => String(a.originalName || a.name).toLowerCase().split(' ')[0];
  const same = number(mine) && could.find((a) => number(a) === number(mine) && bank(a) === bank(mine));
  return { couldJoin: could.map((a) => a.id), ...(same ? { sameAs: same.id } : {}) };
}

/** How the rows of one account look in another: {moved, twice}, moved carrying `was`, the old id. */
export function planJoin(transactions, fromId, intoId) {
  const there = transactions.filter((t) => t.accountId === intoId);
  const ids = new Set(there.map((t) => t.id));
  const count = new Map();
  const next = (key) => { const n = count.get(key) || 0; count.set(key, n + 1); return n; };
  const held = new Map();
  for (const t of there) { const k = transactionKey(t.date, t.description, t.amount); held.set(k, (held.get(k) || 0) + 1); }

  const moved = [];
  const twice = [];
  for (const t of transactions) {
    if (t.accountId !== fromId) continue;
    if (t.source === 'manual') { moved.push({ was: t.id, row: { ...t, accountId: intoId } }); continue; }
    const key = transactionKey(t.date, t.description, t.amount);
    let n = next(key);
    // Its number among rows alike on the day, from the id it was given: the
    // second of two coffees stays the second when the first was held back.
    for (let k = 0; k < 6; k++) if (rowId(fromId, key, String(k)) === t.id) { n = k; break; }
    const id = rowId(intoId, key, String(n));
    if (ids.has(id) || n < (held.get(key) || 0)) twice.push({ was: t.id, now: ids.has(id) ? id : null });
    else moved.push({ was: t.id, row: { ...t, id, accountId: intoId } });
  }
  // Into an account a bank connection fills, the same purchase is worded
  // differently, so it is matched as an import is.
  const { duplicates } = findNearDuplicates(there, moved.map((m) => m.row), { crossSourceOnly: true });
  const again = new Map(duplicates.map((d) => [d.incoming.id, d.existing.id]));
  return {
    moved: moved.filter((m) => !again.has(m.row.id)),
    twice: [...twice, ...moved.filter((m) => again.has(m.row.id)).map((m) => ({ was: m.was, now: again.get(m.row.id) }))],
  };
}

/**
 * Join one account into another. Changes `state`, and returns what it did and
 * the function that takes it back, which leaves anything added since alone.
 */
export function joinAccounts(state, fromId, intoId) {
  const from = state.accounts.find((a) => a.id === fromId);
  const into = state.accounts.find((a) => a.id === intoId);
  const { moved, twice } = planJoin(state.transactions, fromId, intoId);
  const rows = state.transactions.filter((t) => t.accountId === fromId);
  const before = structuredClone(into);
  const at = state.accounts.indexOf(from);
  const back = [];

  state.transactions = state.transactions.filter((t) => t.accountId !== fromId).concat(moved.map((m) => m.row)).sort(byDate);
  const added = new Set(moved.map((m) => m.row.id));
  back.push(() => { state.transactions = state.transactions.filter((t) => !added.has(t.id)).concat(rows).sort(byDate); });

  // What you said about a row, kept under its id. On a row that was in both,
  // what the one staying already has wins.
  const now = new Map([...moved.map((m) => [m.was, m.row.id]), ...twice.filter((t) => t.now).map((t) => [t.was, t.now])]);
  const carry = (part, rename) => {
    const all = (state[part] ||= {});
    for (const [k, v] of Object.entries(all)) {
      const to = rename(k);
      if (!to || to === k) continue;
      const had = Object.hasOwn(all, to);
      if (!had) all[to] = v;
      delete all[k];
      back.push(() => { const s = (state[part] ||= {}); if (!had) delete s[to]; s[k] = v; });
    }
  };
  carry('overrides', (k) => now.get(k));
  carry('txnMeta', (k) => now.get(k));
  // A flag about one purchase is known by the purchase: dismissed stays dismissed.
  const flags = new Map();
  for (const t of rows) for (const type of ['large_purchase', 'new_merchant']) if (now.has(t.id)) flags.set(hashId(type, t.id, t.date), hashId(type, now.get(t.id), t.date));
  carry('alertState', (k) => flags.get(k));
  carry('moves', (k) => { const p = k.split('|'); return [p[0] === fromId ? intoId : p[0], p[1], p[2] === fromId ? intoId : p[2], ...p.slice(3)].join('|'); });
  carry('checks', (k) => (k === fromId ? `joined:${fromId}` : null));

  for (const g of state.goals || []) if (g.accountId === fromId) { g.accountId = intoId; back.push(() => { g.accountId = fromId; }); }
  const imports = state.imports;
  state.imports = imports.map((i) => {
    if (i.accountId !== fromId && !i.accountIds?.includes(fromId)) return i;
    return {
      ...i,
      accountId: i.accountId === fromId ? intoId : i.accountId,
      ...(i.accountIds ? { accountIds: [...new Set(i.accountIds.map((id) => (id === fromId ? intoId : id)))] } : {}),
      ...(i.addedIds ? { addedIds: i.addedIds.map((id) => now.get(id) || id).filter((id) => added.has(id) || !rows.some((r) => r.id === id)) } : {}),
      // Undoing it later takes its rows out, not the account they went into.
      accountCreated: false,
    };
  });
  const olds = new Map(imports.map((i) => [i.at, i]));
  back.push(() => { state.imports = state.imports.map((i) => olds.get(i.at) || i); });

  // The newer of two balances, and every name it has gone by, so that the
  // next file called what the other was called comes here.
  if (from.balance != null && (into.balance == null || String(from.balanceDate || '') > String(into.balanceDate || ''))) {
    into.balance = from.balance;
    into.balanceDate = from.balanceDate;
    if (from.balanceByHand) into.balanceByHand = true; else delete into.balanceByHand;
  }
  if (from.balances) into.balances = joinBalances(into.balances, from.balances);
  into.alsoNamed = [...new Set([...(into.alsoNamed || []), from.name, from.originalName, ...(from.alsoNamed || [])].filter(Boolean))];
  if (from.ofx) into.ofx = [...new Set([...(into.ofx || []), ...from.ofx])];
  if (!into.bank && from.bank) into.bank = from.bank;
  state.accounts = state.accounts.filter((a) => a !== from);
  back.push(() => {
    const here = state.accounts.find((a) => a.id === intoId);
    if (here) { for (const k of ['balance', 'balanceDate', 'balanceByHand', 'balances', 'alsoNamed', 'bank', 'ofx']) if (k in before) here[k] = before[k]; else delete here[k]; }
    if (!state.accounts.some((a) => a.id === fromId)) state.accounts.splice(Math.min(at, state.accounts.length), 0, from);
  });

  return { moved: moved.length, twice: twice.length, undo: () => { for (const f of [...back].reverse()) f(); } };
}

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
