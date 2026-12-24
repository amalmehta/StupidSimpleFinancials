// What every route works on: the vault, the open set of books, the errors a
// route may throw, reading a request, and undo. Kept apart from index.js so a
// route file can import these without importing the HTTP server.

import { randomUUID } from 'node:crypto';
import { Store, DATA_DIR } from './store.js';
import { Vault, MODES } from './vault.js';
import { Profiles } from './profiles.js';
import { useVault } from './secrets.js';
import { resetDashboardCache } from './dashboard.js';

export const MODE = process.env.SSF_MODE === 'demo' ? 'demo' : 'live';
const MAX_BODY = 25 * 1024 * 1024;

export const vault = new Vault(DATA_DIR);
useVault(vault);

// A vault that has never been set up starts in local mode automatically for
// demo runs and for anyone who set SSF_PASSPHRASE; otherwise the UI asks.
if (!vault.exists()) {
  if (process.env.SSF_PASSPHRASE) {
    vault.initialize({ mode: MODES.PASSPHRASE, passphrase: process.env.SSF_PASSPHRASE });
  } else if (MODE === 'demo' || process.env.SSF_NO_PASSPHRASE === '1') {
    vault.initialize({ mode: MODES.LOCAL });
  }
} else if (vault.mode() === MODES.LOCAL) {
  vault.unlock();
} else if (process.env.SSF_PASSPHRASE) {
  vault.unlock(process.env.SSF_PASSPHRASE);
}

export const profiles = new Profiles(DATA_DIR);
// Reassigned when you switch books; every module that imports it sees the change.
export let store = new Store(MODE, vault, profiles.fileFor(profiles.active().id, MODE));

export const SAMPLE_PROFILE = 'sample-data';
/** Looking at the made-up accounts, where a real bank must not be synced in. */
export const inSample = () => profiles.active().id === SAMPLE_PROFILE;

/** This run of the server, so a second one can tell it is still going. */
export const INSTANCE = randomUUID();

/** Point the app at another set of books. */
export function useProfile(id) {
  const profile = profiles.switchTo(id);
  store.flush();
  store = new Store(MODE, vault, profiles.fileFor(profile.id, MODE));
  // With no vault set up there is nothing to unlock, so the Store does not
  // read its file on its own; switching back to books written a moment ago
  // found them empty.
  if (!store.loaded && !vault.exists()) store.load();
  resetDashboardCache();
  return profile;
}

/** An error carrying the HTTP status it should produce. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const badRequest = (m) => new HttpError(400, m);
export const notFound = (m) => new HttpError(404, m);
export const conflict = (m) => new HttpError(409, m);

// A sync is a long network round trip that happens outside the write lock.
// Two overlapping ones would duplicate all that work and race to write the
// same watermark, so the second is refused rather than queued.
const syncing = new Set();
export async function exclusiveSync(name, fn) {
  if (syncing.has(name)) {
    throw new HttpError(409, `A ${name} sync is already running. Wait for it to finish.`);
  }
  syncing.add(name);
  try {
    return await fn();
  } finally {
    syncing.delete(name);
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Request body too large (limit 25MB).'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function readJSON(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw badRequest('Body was not valid JSON.');
  }
}

// ------------------------------------------------------------------- undo
// A category changed, rows hidden, a rule added, a flag dismissed, a budget
// line removed: each was a toast and no way back. Each now keeps exactly the
// entries it is about to change and hands the page a one-time token. Undo puts
// those entries back and nothing else, so a change made since is untouched.
// Tokens live in memory: a restart, a lock or a switch of books ends them.
export const undos = new Map();
const UNDO_KEEP = 20;

/** Remember the entries of state[part] named by keys; the function puts them back. */
export function keepEntries(part, keys) {
  const s = store;
  const obj = (s.state[part] ||= {});
  const was = [...new Set(keys)].map((k) => [k, Object.hasOwn(obj, k) ? structuredClone(obj[k]) : undefined]);
  return () => {
    const now = (s.state[part] ||= {});
    for (const [k, v] of was) { if (v === undefined) delete now[k]; else now[k] = v; }
  };
}

/** Every budget row for one category, as it stands. */
export function keepBudget(category) {
  const s = store;
  const rows = structuredClone(s.state.budgets.filter((b) => b.category === category));
  return () => { s.state.budgets = s.state.budgets.filter((b) => b.category !== category).concat(rows); };
}

/** Hand out a token that runs these reversals, in reverse order, once. */
export function offerUndo(...reversals) {
  const token = randomUUID();
  undos.set(token, { store, run: () => { for (const r of reversals.reverse()) r(); } });
  while (undos.size > UNDO_KEEP) undos.delete(undos.keys().next().value);
  return token;
}
