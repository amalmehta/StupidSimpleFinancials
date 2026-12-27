// Accounts, what they hold, other currencies, separate books and who can
// open them.

import { ACCOUNT_KINDS } from '../analysis/networth.js';
import { couldJoin } from '../analysis/join.js';
import { buildPortfolio } from '../analysis/portfolio.js';
import { checkStatement } from '../analysis/statement-check.js';
import { accountSummary } from '../analysis/report.js';
import { currencyCoverage, fetchRates, setRate } from '../currency.js';
import { buildDashboard } from '../dashboard.js';
import { DEFAULT_PROFILE } from '../profiles.js';
import { today } from '../util.js';
import { MODES } from '../vault.js';
import {
  MODE, SAMPLE_PROFILE, badRequest, conflict, notFound, offerUndo, profiles, readJSON, store, useProfile, vault,
} from '../context.js';

export default {
  'GET /api/accounts/kinds': async () => ({
    kinds: Object.entries(ACCOUNT_KINDS).map(([id, k]) => ({ id, ...k })),
  }),

  'POST /api/accounts/manual': async (req) => {
    const account = await readJSON(req);
    if (!account.name) throw badRequest('An account needs a name.');
    if (account.kind && !ACCOUNT_KINDS[account.kind]) throw badRequest(`Unknown account kind "${account.kind}".`);
    return store.mutate(() => ({ ok: true, account: store.setManualAccount(account), dashboard: buildDashboard(store) }));
  },

  'POST /api/accounts/manual/remove': async (req) => {
    const { id } = await readJSON(req);
    if (!id) throw badRequest('Missing account id.');
    return store.mutate(() => { store.removeManualAccount(id); return { ok: true, dashboard: buildDashboard(store) }; });
  },

  'POST /api/accounts/balance': async (req) => {
    const { id, balance } = await readJSON(req);
    if (!id) throw badRequest('Missing account id.');
    if (balance === '' || balance === null || !Number.isFinite(Number(balance))) throw badRequest('A balance needs to be a number.');
    return store.mutate(() => ({ ok: true, account: store.setBalanceByHand(id, Number(balance)), dashboard: buildDashboard(store) }));
  },

  'POST /api/accounts/update': async (req) => {
    const { accountId, name, kind } = await readJSON(req);
    if (!accountId) throw badRequest('Missing accountId.');
    if (name !== undefined && typeof name !== 'string') throw badRequest('A name is text.');
    if (kind && !ACCOUNT_KINDS[kind]) throw badRequest(`Unknown account kind "${kind}".`);
    return store.mutate(() => {
      const account = store.updateAccount(accountId, { name, kind });
      return { ok: true, account: { id: account.id, name: account.name, kind: account.kind || null }, dashboard: buildDashboard(store) };
    });
  },

  /** This account is the same one as another: its rows go there, once each. */
  'POST /api/accounts/join': async (req) => {
    const { accountId, into } = await readJSON(req);
    if (!store.accounts.some((a) => a.id === accountId)) throw notFound('That account is no longer here.');
    if (!couldJoin(store.accounts, store.rawTransactions, accountId).some((a) => a.id === into)) throw badRequest("Those two can't be joined.");
    return store.mutate(() => {
      const { undo, ...r } = store.joinAccounts(accountId, into);
      return { ok: true, ...r, undo: offerUndo(undo), dashboard: buildDashboard(store) };
    });
  },

  'POST /api/accounts/remove': async (req) => {
    const { accountId } = await readJSON(req);
    if (!accountId) throw badRequest('Missing accountId.');
    return store.mutate(() => {
      if (!store.accounts.some((a) => a.id === accountId)) throw notFound(`No account "${accountId}".`);
      const r = store.removeAccount(accountId);
      return { ok: true, ...r, dashboard: buildDashboard(store) };
    });
  },

  /** One account against its paper statement: the money out between two dates. */
  'POST /api/accounts/check': async (req) => {
    const { accountId, from, to, total } = await readJSON(req);
    if (!store.accounts.some((a) => a.id === accountId)) throw notFound('No such account.');
    const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
    if (!isDate(from) || !isDate(to) || from > to) throw badRequest("The statement's first day needs to be before its last.");
    if (total === '' || total == null || !(Number(total) >= 0)) throw badRequest('Type the total from the statement, like 1,240.50.');
    return store.mutate(() => {
      // With your categories, but every row the bank sent, hidden or not.
      const rows = [...store.transactions, ...store.hiddenTransactions].filter((t) => t.accountId === accountId);
      const result = checkStatement(rows, { from, to, total: Number(total) });
      store.state.checks = { ...(store.state.checks || {}), [accountId]: { from, to, total: Number(total), diff: result.diff, verdict: result.verdict, on: today() } };
      store.touch();
      return { ok: true, ...result, dashboard: buildDashboard(store) };
    });
  },

  'GET /api/portfolio': async () => {
    const all = [...accountSummary(store.accounts, store.transactions), ...store.manualAccounts];
    return buildPortfolio(all, store.snapshots, today(), { costBasis: store.costBasis });
  },

  /** What you paid for a holding the brokerage sends no cost basis for. */
  'POST /api/portfolio/basis': async (req) => {
    const { symbol, cost } = await readJSON(req);
    return store.mutate(() => ({ ok: true, cost: store.setCostBasis(symbol, cost), dashboard: buildDashboard(store) }));
  },

  'GET /api/currency': async () => ({
    display: store.settings.currency || 'USD',
    rates: store.state.rates || {},
    coverage: currencyCoverage(store.transactions, store.settings.currency || 'USD', store.state.rates || {}),
  }),

  'POST /api/currency/rate': async (req) => {
    const { from, to, rate, date } = await readJSON(req);
    const value = Number(rate);
    if (!from || !to) throw badRequest('Both currencies are required.');
    if (!Number.isFinite(value) || value <= 0) throw badRequest('A rate must be a positive number.');
    return store.mutate(() => {
      store.state.rates = setRate(store.state.rates || {}, from.toUpperCase(), to.toUpperCase(), value, date);
      store.touch();
      return { ok: true, rates: store.state.rates, dashboard: buildDashboard(store) };
    });
  },

  /** The app's only unprompted outbound call, and only when asked. */
  'POST /api/currency/fetch': async () => {
    const display = store.settings.currency || 'USD';
    const needed = currencyCoverage(store.transactions, display, store.state.rates || {}).map((c) => c.currency);
    if (!needed.length) return { ok: true, fetched: 0, message: 'Every transaction is already in your display currency.' };
    let fetched;
    try {
      fetched = await fetchRates({ base: display, symbols: needed });
    } catch (err) {
      throw conflict(err.message);
    }
    return store.mutate(() => {
      store.state.rates = { ...(store.state.rates || {}), ...fetched, base: display };
      store.touch();
      return { ok: true, fetched: needed.length, currencies: needed, rates: store.state.rates, dashboard: buildDashboard(store) };
    });
  },

  'GET /api/profiles': async () => ({ profiles: profiles.list(), active: profiles.active() }),

  'POST /api/profiles/create': async (req) => {
    const { name } = await readJSON(req);
    return store.mutate(() => ({ ok: true, profile: profiles.create(name), profiles: profiles.list() }));
  },

  'POST /api/profiles/switch': async (req) => {
    const { id } = await readJSON(req);
    if (!id) throw badRequest('Missing profile id.');
    return store.mutate(() => {
      const profile = useProfile(id);
      return { ok: true, profile, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/profiles/remove': async (req) => {
    const { id } = await readJSON(req);
    if (!id) throw badRequest('Missing profile id.');
    return store.mutate(() => ({ ok: true, ...profiles.remove(id, MODE), profiles: profiles.list() }));
  },

  // "Try it with sample data" on the first screen used to say "Restart with:
  // npm run demo", a terminal command, to someone who had just opened the
  // app. Now it opens made-up books beside your own, without a restart:
  // a set of books called "Sample data", filled in (and refreshed to today
  // when reopened another day), with a way back on every page.
  'POST /api/sample/open': async () => store.mutate(() => {
    if (!profiles.list().some((p) => p.id === SAMPLE_PROFILE)) profiles.create('Sample data');
    useProfile(SAMPLE_PROFILE);
    if (!store.transactions.length || (store.state.sample && store.state.seededFor !== today())) {
      store.state.alertState = {};
      store.seedDemo();
      store.state.sample = true;
      store.flush();
    }
    return { ok: true, dashboard: buildDashboard(store) };
  }),

  'POST /api/sample/close': async () => store.mutate(() => {
    useProfile(DEFAULT_PROFILE.id);
    return { ok: true, dashboard: buildDashboard(store) };
  }),

  'GET /api/household': async () => ({
    mode: vault.mode(),
    you: vault.whoami(),
    members: vault.members().map((m) => ({ id: m.id, name: m.name, role: m.role, addedAt: m.addedAt })),
    shareable: vault.mode() === MODES.PASSPHRASE,
  }),

  'POST /api/household/add': async (req) => {
    const { name, passphrase } = await readJSON(req);
    try {
      return { ok: true, member: vault.addMember(name, passphrase) };
    } catch (err) {
      throw badRequest(err.message);
    }
  },

  'POST /api/household/remove': async (req) => {
    const { id } = await readJSON(req);
    if (!id) throw badRequest('Missing member id.');
    try {
      vault.removeMember(id);
    } catch (err) {
      throw badRequest(err.message);
    }
    return { ok: true, members: vault.members().map((m) => ({ id: m.id, name: m.name, role: m.role })) };
  },
};
