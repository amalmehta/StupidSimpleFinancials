// The dashboard itself, settings, notifications and starting over.

import { CATEGORY_NAMES } from '../analysis/categorize.js';
import { AVOID_GROUPS } from '../analysis/leakage.js';
import { NOTIFY_EVERY_MINUTES, notifier } from '../background.js';
import { buildDashboard, digest, dueNotifications } from '../dashboard.js';
import * as simplefin from '../ingest/simplefin.js';
import * as notify from '../notify.js';
import { MODES } from '../vault.js';
import { INSTANCE, MODE, badRequest, readJSON, store, vault } from '../context.js';

export default {
  'GET /api/dashboard': async () => ({ ...buildDashboard(store), recovery: store.recovery }),

  'GET /api/health': async () => ({
    ok: true,
    instance: INSTANCE,
    mode: MODE,
    transactions: store.transactions.length,
    revision: store.revision,
    simplefin: simplefin.isConfigured(),
    locked: vault.mode() === MODES.PASSPHRASE && !vault.unlocked,
  }),

  'POST /api/settings': async (req) => {
    const patch = await readJSON(req);
    // Checked here, at the edge, so a bad value is a 400 now rather than a
    // silent "notifications are on" that never delivers anything.
    if ('notifyChannel' in patch) {
      const check = notify.validateChannel(patch.notifyChannel);
      if (!check.ok) throw badRequest(check.error);
    }
    if ('avoidGroups' in patch) {
      const list = patch.avoidGroups;
      if (!Array.isArray(list) || list.length > 20) throw badRequest('avoidGroups must be a list of up to 20 names.');
      const known = new Set([...AVOID_GROUPS.map((g) => g.key), ...CATEGORY_NAMES]);
      const bad = list.find((k) => typeof k !== 'string' || !known.has(k));
      if (bad !== undefined) throw badRequest(`Unknown watch-list entry: ${String(bad).slice(0, 40)}`);
      patch.avoidGroups = [...new Set(list)];
    }
    for (const key of ['notifyQuietFrom', 'notifyQuietTo']) {
      if (!(key in patch)) continue;
      const n = Number(patch[key]);
      if (!Number.isInteger(n) || n < 0 || n > 23) throw badRequest(`${key} must be an hour from 0 to 23.`);
    }
    return store.mutate(() => {
      const settings = store.updateSettings(patch);
      return { settings, dashboard: buildDashboard(store) };
    });
  },

  'POST /api/notifications/poll': async () => store.mutate(() => {
    const dashboard = buildDashboard(store);
    const due = dueNotifications(dashboard);
    store.markNotified(due.map((a) => a.id));
    return {
      due: due.map((a) => ({ id: a.id, severity: a.severity, title: a.title, body: a.body, type: a.type })),
      digest: digest(dashboard),
      openAlerts: dashboard.openAlerts.length,
    };
  }),

  // What the UI shows under Notifications, and why the app might be silent:
  // the channel, whether it can work on this machine, and whether now counts
  // as a quiet hour.
  'GET /api/notify': async () => ({
    ...notify.notifyStatus(store.settings),
    everyMinutes: NOTIFY_EVERY_MINUTES,
    lastRun: notifier.status().lastRun,
    lastResult: notifier.status().lastResult,
  }),

  // Prove it works, with nothing real in it, before the switch is even saved.
  // Deliberately ignores quiet hours and the cooldown — you pressed a button, you are
  // awake, and a test that silently does nothing teaches you nothing.
  'POST /api/notify/test': async () => {
    const result = await notify.send(notify.testPayload(), { notifyChannel: 'desktop' });
    if (!result.ok) return { ok: false, error: result.reason };
    return { ok: true };
  },

  'POST /api/reset': async (req) => {
    const { reseedDemo } = await readJSON(req);
    return store.mutate(() => {
      if (MODE === 'demo' && reseedDemo !== false) {
        store.state.alertState = {};
        store.seedDemo();
      } else {
        store.clearAll();
      }
      return { ok: true, dashboard: buildDashboard(store) };
    });
  },
};
