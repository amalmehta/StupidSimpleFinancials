// What happens without a click: syncing, and telling you about it.

import { buildDashboard, dueNotifications } from './dashboard.js';
import { findNearDuplicates } from './ingest/dedupe.js';
import * as simplefin from './ingest/simplefin.js';
import { log } from './logger.js';
import * as notify from './notify.js';
import { Scheduler } from './scheduler.js';
import { today } from './util.js';
import { exclusiveSync, inSample, store, vault } from './context.js';

export const SYNC_EVERY_MINUTES = Number(process.env.SSF_SYNC_MINUTES || 360);
export const NOTIFY_EVERY_MINUTES = Number(process.env.SSF_NOTIFY_MINUTES || 60);

/**
 * Deliver whatever alerts are due through the configured out-of-band channel.
 *
 * Only the background path calls this. A sync you started by clicking a
 * button happens with the page in front of you, where the browser's own
 * notifications already work and a second toast is just noise. Written to
 * never throw: a notification that fails must not turn a sync that fetched
 * three weeks of transactions into a failure.
 */
async function notifyOutOfBand() {
  if ((store.settings.notifyChannel || 'off') === 'off') return null;
  try {
    return await notify.notifyDue({
      store,
      dashboard: buildDashboard(store),
      dueNotifications,
    });
  } catch (err) {
    log.warn('out-of-band notification failed', { error: err.message });
    return { ok: false, error: err.message };
  }
}

/**
 * The notification tick.
 *
 * Separate from the sync scheduler on purpose. Tying delivery to a sync would
 * mean that someone who imports statements by hand never gets a notification at all, and plenty of flags become due purely
 * through the passage of time: a bill falling due, a runway shortening, a
 * trial about to convert. So this runs on its own as long as the vault is
 * open and a channel is set, and asks for nothing from the network.
 *
 * It overlaps harmlessly with the sync's own call: whichever gets there first
 * marks the alerts notified and the other finds nothing due.
 */
export const notifier = new Scheduler({
  intervalMinutes: NOTIFY_EVERY_MINUTES,
  enabled: () => vault.unlocked
    && store.settings.alertsEnabled
    && (store.settings.notifyChannel || 'off') !== 'off',
  run: async () => (await notifyOutOfBand()) || { skipped: 'channel off' },
});

/**
 * Write one sync's result into the store. The buttons and the background
 * scheduler both come here, so a sync does the same thing however it was
 * started: rows already imported from a file are held back, balances and holdings are refreshed in place (with
 * your own name and type for an account kept), and the sync can be undone.
 * The scheduler used to write rows on its own and refreshed no balances, so
 * with background syncing on, every balance stayed where the first sync
 * left it. Call inside store.mutate.
 */
export function applySync(result) {
  store.keepKnownIds(result.transactions);
  // Guard against the same account being both imported and synced.
  const { duplicates, unique } = findNearDuplicates(store.rawTransactions, result.transactions, { crossSourceOnly: true });
  let added = 0;
  let updated = 0;
  const addedIds = [];
  for (const account of result.accounts) {
    const rows = unique.filter((t) => t.accountId === account.id);
    const r = store.addTransactions(rows, account);
    added += r.added;
    updated += r.updated;
    addedIds.push(...r.addedIds);
    if (!r.accountCreated) store.refreshAccount(account);
  }
  store.state.simplefin = {
    ...(store.state.simplefin || {}),
    lastSync: today(),
    lastSyncAt: new Date().toISOString(),
    connections: result.connections,
    errors: [...result.errors, ...(result.warnings || [])],
    lastResult: { added, updated, accounts: result.accounts.length, window: result.window },
  };
  store.recordImport({
    filename: 'SimpleFIN sync',
    accountId: 'simplefin',
    added,
    duplicates: result.transactions.length - added,
    nearDuplicates: duplicates.length,
    addedIds,
    undoable: true,
    meta: { source: 'simplefin', window: result.window },
  });
  return { added, updated, nearDuplicateCount: duplicates.length };
}

/**
 * Background syncing. Only runs when SimpleFIN is connected, the vault is
 * open and the user asked for it — a locked app must not be quietly reaching
 * out to a bank aggregator.
 */
export const scheduler = new Scheduler({
  intervalMinutes: SYNC_EVERY_MINUTES,
  enabled: () => store.settings.autoSync && vault.unlocked && simplefin.isConfigured() && !inSample(),
  // Through exclusiveSync, like the button: a timer firing while someone
  // presses Sync now would otherwise write the same rows twice at once.
  run: () => exclusiveSync('SimpleFIN', async () => {
    const result = await simplefin.syncFromSimpleFIN({
      since: store.state.simplefin?.lastSync || null,
      displayCurrency: store.settings.currency || 'USD',
    });
    return store.mutate(() => ({ ...applySync(result), provider: 'simplefin' }));
  }),
  // The point of syncing in the background is being told without looking:
  // whatever is due goes out through the channel that was chosen, and only
  // then is marked as sent.
  after: async () => {
    const notified = await notifyOutOfBand();
    return notified ? { notified } : {};
  },
});
