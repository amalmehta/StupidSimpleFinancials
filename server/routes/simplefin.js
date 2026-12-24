// The one automatic connection: SimpleFIN, which reads and can't pay.

import { applySync } from '../background.js';
import { buildDashboard } from '../dashboard.js';
import * as simplefin from '../ingest/simplefin.js';
import { badRequest, conflict, exclusiveSync, inSample, readJSON, store } from '../context.js';

export default {
  'GET /api/simplefin/status': async () => ({
    connected: simplefin.isConfigured(),
    source: simplefin.accessUrlSource(),
    lastSync: store.state.simplefin?.lastSync || null,
    lastResult: store.state.simplefin?.lastResult || null,
    connections: store.state.simplefin?.connections || [],
    errors: store.state.simplefin?.errors || [],
  }),

  'POST /api/simplefin/claim': async (req) => {
    const { setupToken } = await readJSON(req);
    if (!setupToken || !String(setupToken).trim()) throw badRequest('Paste your SimpleFIN Setup Token.');
    let accessUrl;
    try {
      accessUrl = await simplefin.claimSetupToken(setupToken);
    } catch (err) {
      throw badRequest(err.message);
    }
    simplefin.writeAccessUrl(accessUrl);
    return store.mutate(() => {
      store.state.simplefin = { ...(store.state.simplefin || {}), connectedAt: new Date().toISOString(), lastSync: null };
      store.touch();
      return { ok: true, connected: true };
    });
  },

  'POST /api/simplefin/sync': async (req) => {
    const { full, pending } = await readJSON(req);
    if (inSample()) throw conflict('These are the sample accounts. Go back to your own to fetch from your bank.');
    return exclusiveSync('SimpleFIN', async () => {
    if (!simplefin.isConfigured()) {
      throw conflict('SimpleFIN is not connected. Paste a Setup Token first.');
    }
    const since = full ? null : (store.state.simplefin?.lastSync || null);

    let result;
    try {
      result = await simplefin.syncFromSimpleFIN({ since, pending: !!pending, displayCurrency: store.settings.currency || 'USD' });
    } catch (err) {
      // Never let an Access URL leak into an error shown in the UI.
      throw conflict(simplefin.redact(err.message));
    }

    return store.mutate(() => {
      const { added, updated, nearDuplicateCount } = applySync(result);
      return {
        ok: true,
        added,
        updated,
        seen: result.transactions.length,
        nearDuplicateCount,
        warnings: result.warnings || [],
        accounts: result.accounts.map((a) => ({
          id: a.id, name: a.name, balance: a.balance, holdings: a.holdings.length, holdingsValue: a.holdingsValue,
        })),
        connections: result.connections,
        errors: result.errors,
        window: result.window,
        dashboard: buildDashboard(store),
      };
    });
    });
  },

  'POST /api/simplefin/disconnect': async (req) => {
    const { removeData } = await readJSON(req);
    if (simplefin.accessUrlSource() === 'env') {
      throw conflict('The access URL comes from SIMPLEFIN_ACCESS_URL in the environment. Unset it and restart to disconnect.');
    }
    simplefin.clearAccessUrl();
    return store.mutate(() => {
      if (removeData) {
        for (const a of store.accounts.filter((x) => String(x.id).startsWith('sfin-'))) store.removeAccount(a.id);
      }
      store.state.simplefin = null;
      store.touch();
      return { ok: true, dashboard: buildDashboard(store) };
    });
  },
};
