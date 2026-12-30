// Local JSON store. Everything stays in ./.data — no account data leaves this
// machine, which is the whole point of running it locally.
//
// Three things this layer is responsible for beyond holding the data:
//
//   * Writes are batched. Previously every mutation — and every dashboard
//     build, via alert bookkeeping — rewrote the whole file, so a single page
//     load could fsync a dozen times. Mutations now mark the store dirty and
//     one atomic write happens when the request finishes.
//   * Mutations are serialized. Two concurrent POSTs used to read, modify and
//     write the same object, and the slower one silently clobbered the other.
//   * A `revision` counter changes on every mutation, which is what lets the
//     dashboard cache know whether anything it computed is still valid.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { joinBalances } from './analysis/adds-up.js';
import { plain } from './ingest/ofx.js';
import { applyChecks, guessBills, nameChecks } from './analysis/checks.js';
import { joinAccounts } from './analysis/join.js';
import { applyPeople } from './analysis/people.js';
import { investmentIds } from './analysis/networth.js';
import { applyCards, applyMoves, creditIds } from './analysis/transfers.js';
import { DEFAULT_SETTINGS, matchReturns, matchTrips } from './analysis/report.js';
import { generateDemoData } from './ingest/demo.js';
import { assignStableIds, today } from './util.js';
import { CATEGORY_NAMES, applyTransactionMeta, applyUserCategories, categorize, compileRules, isAdvance, isPay, paidBackFor, isCardPaymentReceived, isCardPaymentSent, merchantName } from './analysis/categorize.js';
import { dropLocation, normalizeMerchant } from './util.js';
import { isEnvelope, seal, writeFileSecure } from './crypto.js';
import { round2 } from './util.js';
import { CONTRIBUTION_ACTION } from './ingest/banks.js';
import { CITI_CHECKING } from './ingest/csv.js';
import { sameMoney } from './money.js';
import { CHANNELS } from './notify.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Overridable so tests (and anyone keeping data elsewhere) never touch the
// real store at ./.data.
const BASE_DIR = process.env.SSF_DATA_DIR
  ? path.resolve(process.env.SSF_DATA_DIR)
  : path.join(ROOT, '.data');

/**
 * Demo mode gets its own directory, and therefore its own vault.
 *
 * The two modes used to share one. Demo auto-initialises a vault in local
 * mode — no passphrase, by design, because nobody should have to invent one
 * to look at sample data — and a later `npm start` found that vault already
 * set up and quietly adopted it. Someone who tried the demo first never got
 * asked how their real money should be protected, and ended up with a store
 * no passphrase opens. Sample data must not be able to decide that.
 *
 * A `demo.json` left in the base directory by an older version is simply
 * orphaned: never read, never written, never deleted.
 */
export const dataDirFor = (mode) => (mode === 'demo' ? path.join(BASE_DIR, 'demo') : BASE_DIR);

export const DATA_DIR = dataDirFor(process.env.SSF_MODE === 'demo' ? 'demo' : 'live');

const ID_VERSION = 2;       // content-addressed transaction ids
const SYNC_SCHEMA = 2;      // SimpleFIN ids scoped by connection
const RULES_VERSION = 21;    // 2: refunds, dividends, no towns. 3: housing as whole words. 4: bank wording, card payments. 5: Other re-read. 6: FIDELITY is not a deli. 7: short store numbers. 8: Other, Fuel and Debt re-read (CVS, T-Mobile, Fidelity as Chase writes it). 9: card rows (AMZN, Toast restaurants, Uber Eats, Costco gas, airline tickets). 10: Fidelity retirement contributions were income. 11: Chase's transfer to savings is savings. 12: "AT&amp;T" from a QFX file is AT&T. 13: Chase's "ATT*BILL PAYMENT" is a phone bill. 14: lenders, insurers, daycare, water and gas companies. 15: paychecks from shops and schools, Stripe and other payouts. 16: taxes, giving, Chase's long wording. 17: cash advances, more shops. 18: transit. 19: expenses paid back, Uber as the bank's Travel. 20: COBRA. 21: Citi checking
const BILL_READ_AS_A_SHOP = /SHELLPOIN|CARMAX AUTO|RENTCAFE|\bCHILD ?CARE\b/i;
const BACKUP_KEEP = 30;     // daily snapshots retained
const ALERT_TTL_DAYS = 90;  // how long an untouched alert record is kept
const UNDOABLE_IMPORTS = 5; // how many imports keep their row ids for undo
/** What importing a file changes on the account it goes to, besides its rows. */
const BALANCE_KEYS = ['balance', 'balanceDate', 'balanceByHand', 'balances'];

/**
 * A split divides one charge across categories — the supermarket run that was
 * half groceries and half a birthday present. The parts must add up to the
 * whole, or the books stop balancing.
 */
function normalizeSplits(splits, transaction) {
  if (!Array.isArray(splits) || !splits.length) return undefined;
  const total = Math.abs(Number(transaction.amount));
  const parts = splits
    .map((s) => ({
      category: s.category,
      amount: round2(Math.abs(Number(s.amount) || 0)),
      note: s.note ? String(s.note).slice(0, 200) : undefined,
    }))
    .filter((s) => s.amount > 0 && CATEGORY_NAMES.includes(s.category));
  if (parts.length < 2) {
    throw Object.assign(new Error('A split needs at least two parts.'), { status: 400 });
  }
  const sum = parts.reduce((t, p) => t + Math.round(p.amount * 100), 0);
  if (sum !== Math.round(total * 100)) {
    throw Object.assign(
      new Error(`Split parts come to ${(sum / 100).toFixed(2)} but the transaction is ${total.toFixed(2)}.`),
      { status: 400 },
    );
  }
  return parts;
}

/** Has anything a sync could legitimately amend actually changed? */
function transactionChanged(a, b) {
  return !sameMoney(a.amount, b.amount)
    || a.date !== b.date
    || a.description !== b.description
    || !!a.pending !== !!b.pending;
}

/** Parts a store has only once they are used. */
const KEPT_WHEN_PRESENT = ['simplefin', 'sample', 'dismissedSuggestions'];
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(obj, k)).map((k) => [k, obj[k]]));

export const BACKUP_APP = 'stupid-simple-financials';

/** Is this the text of one of the app's own full backups? */
export function readBackup(content) {
  if (!/^\s*\{/.test(content)) return null;
  try {
    const parsed = JSON.parse(content);
    const ours = parsed?.app === BACKUP_APP || (parsed?.exportedAt && Array.isArray(parsed.transactions) && Array.isArray(parsed.accounts));
    return ours ? parsed : null;
  } catch {
    return null;
  }
}

/** A backup from before the whole store was saved: shown rows back to stored ones, splits joined up. */
function fromShownRows(state) {
  const txnMeta = {};
  const rows = new Map();
  for (const t of state.transactions) {
    const { returnOf, returnedOn, paidFor, aliasOf, categorySource, name, splitOf, note, tags, ...row } = t;
    if (aliasOf) row.merchant = aliasOf;
    if (splitOf) row.id = splitOf;
    const meta = { ...(note ? { note } : {}), ...(tags?.length ? { tags } : {}) };
    if (splitOf) meta.splits = [...(txnMeta[splitOf]?.splits || []), { amount: Math.abs(t.amount), category: t.category }];
    if (Object.keys(meta).length) txnMeta[row.id] = meta;
    const part = splitOf && rows.get(splitOf);
    if (part) part.amount = round2(part.amount + t.amount);
    else rows.set(row.id, row);
  }
  return { ...state, transactions: [...rows.values()], txnMeta: { ...txnMeta, ...(state.txnMeta || {}) } };
}

/** Why a backup can't be used, in words, or '' when it can. */
export function backupProblem(b) {
  if (!Array.isArray(b?.transactions) || !Array.isArray(b?.accounts)) return 'That backup is missing its transactions or accounts, so nothing was changed.';
  const bad = b.transactions.findIndex((t) => typeof t?.id !== 'string' || typeof t.accountId !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || !Number.isFinite(t.amount));
  if (bad >= 0) return `Transaction ${bad + 1} in that backup has no usable date or amount, so nothing was changed.`;
  const isMap = (v) => v == null || (typeof v === 'object' && !Array.isArray(v));
  for (const k of ['settings', 'overrides', 'txnMeta', 'aliases', 'cleanup', 'alertState', 'corrections', 'people', 'moves', 'cards', 'notBills', 'checks', 'rates', 'costBasis']) {
    if (!isMap(b[k])) return `The "${k}" part of that backup can't be read, so nothing was changed.`;
  }
  for (const k of ['rules', 'budgets', 'goals', 'manualAccounts', 'snapshots', 'imports', 'seenFiles']) {
    if (b[k] != null && !Array.isArray(b[k])) return `The "${k}" part of that backup can't be read, so nothing was changed.`;
  }
  return '';
}

function emptyState(mode) {
  return {
    version: 2,
    idVersion: ID_VERSION,
    syncSchema: SYNC_SCHEMA,
    rulesVersion: RULES_VERSION,
    mode,
    revision: 1,
    seededFor: null,
    settings: { ...DEFAULT_SETTINGS },
    accounts: [],
    transactions: [],
    alertState: {},
    cleanup: {},
    rules: [],      // user categorization rules, applied before the built-ins
    overrides: {},  // per-transaction category corrections
    budgets: [],    // per-category envelopes
    goals: [],      // savings goals
    manualAccounts: [], // property, pensions, loans — things with no feed
    snapshots: [],  // dated net-worth points
    txnMeta: {},    // notes, tags, splits and hidden flags, keyed by transaction
    aliases: {},    // merchant -> the name you actually call it
    costBasis: {},  // ticker -> what you paid in all, for holdings that report none
    rates: {},      // exchange rates, by currency pair and date
    corrections: {},// merchant -> how often you moved it to each category
    people: {},     // person paid by Venmo or Zelle, or a repeating check -> the category you said, or Transfer
    moves: {},      // two accounts and wordings -> whether it was your own money moving
    cards: {},      // a card that isn't here, by how its payment reads -> the cards that were here when you said to count its bill
    notBills: {},   // merchants you said aren't a bill, though they repeat
    checks: {},     // account -> the last statement it was checked against
    seenFiles: [],  // hashes of files added or turned down, newest first
    imports: [],
  };
}

export class Store {
  /**
   * @param {string} mode  'live' or 'demo'
   * @param {object} vault key holder. The store cannot be read before it is
   *   unlocked, so in passphrase mode construction leaves the store empty and
   *   load() is called again once the user has unlocked.
   */
  constructor(mode = 'live', vault = null, fileName = null) {
    this.mode = mode;
    this.vault = vault;
    this.file = path.join(DATA_DIR, fileName || (mode === 'demo' ? 'demo.json' : 'state.json'));
    this.backupDir = path.join(DATA_DIR, 'backups');
    this.state = emptyState(mode);
    this.loaded = false;
    this.recovery = null;   // set when a damaged store was found at load
    this._dirty = false;
    this._queue = Promise.resolve(); // mutation serialization
    this._derived = null;
    this._derivedRev = -1;
    if (!vault || vault.unlocked) this.load();
  }

  // --- persistence ---------------------------------------------------------

  /** The key everything on disk is encrypted with, or null before encryption. */
  key() {
    return this.vault?.unlocked ? this.vault.key() : null;
  }

  load() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.recovery = null;

    if (fs.existsSync(this.file)) {
      const result = this.readStateFile(this.file);
      if (result.ok) {
        this.adopt(result.state);
      } else if (result.locked) {
        // Leave the file exactly where it is and stay empty until unlocked.
        this.loaded = false;
        console.error('[store] the vault is locked; the store stays sealed until it is opened.');
        return this.state;
      } else {
        // Never silently discard someone's financial history. Put the damaged
        // file beyond reach of the next write, then try the newest backup.
        const quarantined = this.quarantine(this.file, result.error);
        const restored = this.restoreFromBackups();
        this.recovery = {
          at: new Date().toISOString(),
          reason: result.error,
          quarantined,
          restoredFrom: restored?.from || null,
          transactionsRecovered: restored ? this.state.transactions.length : 0,
        };
        if (restored) {
          console.error(`[store] ${this.file} was unreadable (${result.error}).`);
          console.error(`[store] the damaged file is kept at ${path.basename(quarantined)}`);
          console.error(`[store] restored ${this.state.transactions.length} transactions from ${path.basename(restored.from)}`);
        } else {
          console.error(`[store] ${this.file} was unreadable (${result.error}) and no usable backup exists.`);
          console.error(`[store] the damaged file is kept at ${path.basename(quarantined)} — nothing has been deleted.`);
          this.state = emptyState(this.mode);
        }
        this._dirty = true;
      }
    }

    this.loaded = true;
    // Demo data belongs to the first profile only — a second set of books
    // that arrives pre-filled is not a second set of books.
    const isPrimary = path.basename(this.file) === 'demo.json';
    if (this.mode === 'demo' && isPrimary && this.state.seededFor !== today()) this.seedDemo();
    this.flush();
    return this.state;
  }

  /** Put the open copy out of memory, once it is saved. load() brings it back. */
  close() {
    this.state = emptyState(this.mode);
    this.loaded = false;
    this._dirty = false;
    this._derived = null;
    this._derivedRev = -1;
  }

  /** Read and decrypt a store file. Legacy plaintext is accepted and upgraded. */
  readStateFile(file) {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (err) {
      return { ok: false, error: `unreadable: ${err.message}` };
    }
    try {
      if (isEnvelope(raw)) {
        const key = this.key();
        // Locked is not damaged. Quarantining here would move someone's
        // entire history aside because they had not typed their passphrase.
        if (!key) return { ok: false, locked: true, error: 'encrypted, and the vault is locked' };
        return { ok: true, state: JSON.parse(this.vault.open(raw)), encrypted: true };
      }
      // Written before encryption. Parse it, and the next save re-writes it
      // sealed — which is how an existing install upgrades with no extra step.
      const state = JSON.parse(raw);
      this._dirty = true;
      return { ok: true, state, encrypted: false };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  adopt(parsed) {
    // Only what this version keeps: a feature since removed doesn't leave its
    // data, or a setting nobody can see any more, in the file.
    const base = emptyState(this.mode);
    this.state = { ...base, ...pick(parsed, [...Object.keys(base), ...KEPT_WHEN_PRESENT]) };
    this.state.settings = { ...DEFAULT_SETTINGS, ...pick(parsed.settings || {}, Object.keys(DEFAULT_SETTINGS)) };
    if (!CHANNELS.includes(this.state.settings.notifyChannel)) this.state.settings.notifyChannel = 'off';
    // A file from before a version stamp existed is version 1, not the
    // current version the empty defaults carry.
    this.state.rulesVersion = parsed.rulesVersion || 1;
    this.migrate();
  }

  /**
   * Everything a full backup holds: the whole store, except the bank
   * connection, which is a secret of this computer's and not in the file.
   */
  toBackup() {
    const { simplefin, sample, ...state } = this.state;
    return { app: BACKUP_APP, exportedAt: new Date().toISOString(), ...state };
  }

  /**
   * Put a full backup in place of what is here. It is checked before anything
   * changes. A backup saved before December 2026 held the transactions as
   * shown rather than as stored, and no budgets, goals or notes; what it has
   * is brought back.
   */
  restoreBackup(parsed) {
    const problem = backupProblem(parsed);
    if (problem) throw Object.assign(new Error(problem), { status: 400 });
    const { simplefin, revision, sample } = this.state;
    const state = parsed.app === BACKUP_APP ? structuredClone(parsed) : fromShownRows(structuredClone(parsed));
    this.adopt({ ...state, mode: this.mode, seededFor: this.state.seededFor });
    if (simplefin) this.state.simplefin = simplefin;
    if (sample) this.state.sample = sample;
    this.state.revision = Math.max(revision, Number(this.state.revision) || 0);
    this.touch();
    return { transactions: this.state.transactions.length, accounts: this.state.accounts.length };
  }

  /** Move a damaged file aside so no later write can overwrite it. */
  quarantine(file, reason) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = `${file}.corrupt-${stamp}`;
    try {
      fs.renameSync(file, target);
      fs.writeFileSync(`${target}.txt`, `Quarantined ${new Date().toISOString()}\nReason: ${reason}\n`);
    } catch (err) {
      console.error(`[store] could not quarantine the damaged file: ${err.message}`);
    }
    return target;
  }

  listBackups() {
    try {
      return fs.readdirSync(this.backupDir)
        .filter((f) => f.startsWith(`${path.basename(this.file, '.json')}-`) && f.endsWith('.json'))
        .sort()
        .reverse()
        .map((f) => path.join(this.backupDir, f));
    } catch {
      return [];
    }
  }

  /** Newest backup that actually opens wins. */
  restoreFromBackups() {
    for (const candidate of this.listBackups()) {
      const result = this.readStateFile(candidate);
      if (!result.ok) continue;
      this.adopt(result.state);
      return { from: candidate };
    }
    return null;
  }

  /**
   * One snapshot per day, thirty kept. Taken from the file as it stands
   * *before* it is overwritten, so a backup is always a state that loaded.
   */
  backup() {
    if (!fs.existsSync(this.file)) return null;
    fs.mkdirSync(this.backupDir, { recursive: true });
    const name = `${path.basename(this.file, '.json')}-${today()}.json`;
    const target = path.join(this.backupDir, name);
    if (fs.existsSync(target)) return target; // already have today's
    try {
      fs.copyFileSync(this.file, target);
      fs.chmodSync(target, 0o600);
    } catch (err) {
      console.error(`[store] backup failed: ${err.message}`);
      return null;
    }
    for (const stale of this.listBackups().slice(BACKUP_KEEP)) {
      try { fs.rmSync(stale); } catch { /* leave it */ }
    }
    return target;
  }

  /** Mark the state changed. The write itself is deferred to flush(). */
  touch() {
    this.state.revision++;
    this._dirty = true;
  }

  /** Write if anything changed. Safe and cheap to call on every request. */
  flush() {
    if (!this._dirty) return false;
    // Locked while something was still finishing (a sync, say). There is no
    // key to seal it with, and writing it anyway replaced the encrypted file
    // with a readable one. Unlocking reads the file again, and the next sync
    // fetches what this one brought.
    if (this.vault && !this.vault.unlocked && this.vault.exists()) return false;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.backup();
    const json = JSON.stringify(this.state);
    const key = this.key();
    // writeFileSecure is atomic and owner-only: the store holds every
    // transaction and used to be the most readable file in the directory.
    writeFileSecure(this.file, key ? seal(json, key, 'store') : json);
    this._dirty = false;
    return true;
  }

  /**
   * Stores written before content-addressed ids have row-position ids, which
   * duplicate on any overlapping re-import. Rewrite them once.
   */
  migrate() {
    this.migrateSyncSchema();
    this.migrateRules();
    if (this.state.idVersion === ID_VERSION) return;
    const byAccount = new Map();
    for (const t of this.state.transactions) {
      if (!byAccount.has(t.accountId)) byAccount.set(t.accountId, []);
      byAccount.get(t.accountId).push(t);
    }
    for (const [accountId, rows] of byAccount) assignStableIds(rows, accountId);
    this.state.idVersion = ID_VERSION;
    this._dirty = true;
    console.log(`[store] migrated ${this.state.transactions.length} transactions to stable ids`);
  }

  /**
   * SimpleFIN rows synced before ids were scoped by connection carry ids that
   * can no longer be reproduced, so a re-sync would duplicate rather than
   * update them. Synced data is derived and re-fetchable by definition, so the
   * safe move is to drop it and clear the watermark; the next sync repopulates
   * it under the correct ids. Imported statements are untouched.
   */
  migrateSyncSchema() {
    if ((this.state.syncSchema || 1) >= SYNC_SCHEMA) return;
    const stale = this.state.transactions.filter((t) => t.source === 'simplefin').length;
    if (stale) {
      this.state.transactions = this.state.transactions.filter((t) => t.source !== 'simplefin');
      this.state.accounts = this.state.accounts.filter((a) => !String(a.id).startsWith('sfin-'));
      this.pruneOverrides();
      console.log(`[store] dropped ${stale} SimpleFIN rows written under the old id scheme; re-sync to restore them`);
    }
    if (this.state.simplefin) this.state.simplefin = { ...this.state.simplefin, lastSync: null };
    this.state.syncSchema = SYNC_SCHEMA;
    this._dirty = true;
  }

  /**
   * Categories and merchant names are worked out once, when a row arrives, so
   * a change to the rules reaches only what is imported after it. Rows stored
   * before RULES_VERSION 2 are brought up to date once:
   *  - a refund that was counted as income goes back to the category it came
   *    from (and a card payment that was counted as income becomes a transfer);
   *  - a dividend or interest inside a brokerage stays invested (Savings);
   *  - a merchant that carried the town it was bought in loses it, and the
   *    names, cleanup items and learned corrections keyed by it follow.
   * Version 3 re-reads housing: "RENT" inside RENTAL CAR or PARENTAL stops
   * counting as housing, rent paid by Zelle to a "… MGMT" landlord stops
   * counting as a transfer, and WASTE MGMT becomes a utility.
   * Version 4 tidies merchant names banks wrap in their own wording (Bank of
   * America's "DES:", Wells Fargo's "PURCHASE AUTHORIZED ON 12/17", US Bank's
   * "WEB AUTHORIZED PMT") and makes a card payment received a transfer.
   * Version 5 re-reads what is still in Other, so rules learned since (PG&E
   * paying as "PGANDE WEB ONLINE", Duke Energy, Lowe's) reach rows already
   * stored rather than only the next import.
   * Version 6 undoes "DELI" matching inside FIDELITY (and "THAI" inside
   * other words): money moved to Fidelity, and the Fidelity Visa bill, sat in
   * Dining. It also makes the card bills newly recognised (Fidelity Visa,
   * Elan, Target card, "CHASE EPAY") transfers wherever they landed.
   * Version 7 drops a short store number from the merchant ("MACY S 12"
   * becomes "MACY S"), so every branch is one merchant in reports and
   * recurring; your names, cleanup items and corrections follow.
   * Anything you categorised by hand is left exactly as it is. Ids don't
   * change, so re-importing an old statement still finds its rows.
   */
  migrateRules() {
    const from = this.state.rulesVersion || 1;
    if (from >= RULES_VERSION) return;
    const brokerage = new Set(this.state.accounts
      .filter((a) => a.type === 'investment' || (a.holdings || []).length)
      .map((a) => a.id));
    const renamed = new Map();
    let recategorised = 0;
    let housing = 0;
    let payments = 0;
    let sorted = 0;
    let deli = 0;
    let reread = 0;
    let card = 0;
    let contributions = 0;
    let saved = 0;
    for (const t of this.state.transactions) {
      // 12: a QFX file writes AT&T as "AT&amp;T", and that is how it was kept.
      if (from < 12 && t.source === 'ofx' && plain(t.description || '') !== t.description) {
        const ownName = t.merchant !== merchantName(t.description);
        t.description = plain(t.description || '');
        if (!ownName) {
          renamed.set(t.merchant, merchantName(t.description));
          t.merchant = merchantName(t.description);
        }
        if (!this.state.overrides?.[t.id]) t.category = categorize(t.description, t.amount).category;
      }
      // Names: only ones the app derived itself, under any earlier rules; a
      // name that differs from all of them was chosen, and stays.
      if (t.merchant && t.description) {
        // Before version 7, "#12" stayed in the name as "12".
        const legacy = (d) => d.replace(/#\s*(\d{1,3})\b/g, ' $1');
        const derived = t.merchant === normalizeMerchant(t.description)
          || t.merchant === normalizeMerchant(dropLocation(t.description))
          || t.merchant === normalizeMerchant(legacy(t.description))
          || t.merchant === normalizeMerchant(dropLocation(legacy(t.description)))
          || t.merchant === merchantName(legacy(t.description));
        const next = derived ? merchantName(t.description) : t.merchant;
        if (next !== t.merchant) {
          // One name for every company at once can't be renamed to any of them.
          if (t.merchant !== 'ORIG CO NAME') renamed.set(t.merchant, next);
          t.merchant = next;
        }
      }
      // Categories you chose, and a provider's (rows from Plaid, which the app once synced), are left as they are.
      if (this.state.overrides?.[t.id] || !t.description) continue;

      // 2: refunds and card payments were income; brokerage dividends stay invested.
      if (from < 2 && t.category === 'Income' && t.amount > 0) {
        const investmentIncome = t.investment || (brokerage.has(t.accountId)
          && /DIVIDEND|INTEREST|CAP(ITAL)? GAIN|DISTRIBUTION|REINVEST/i.test(t.description));
        const next = investmentIncome ? 'Savings' : categorize(t.description, t.amount).category;
        if (next !== 'Income') { t.category = next; recategorised++; }
      }
      if (t.source === 'plaid') continue;
      // 3: housing as whole words.
      if (from < 3 && (t.category === 'Housing' || t.category === 'Transfer')) {
        const next = categorize(t.description, t.amount).category;
        if ((t.category === 'Housing' && next !== 'Housing') || (t.category === 'Transfer' && next === 'Housing')) {
          t.category = next;
          housing++;
        }
      }
      // 4: a card being paid off ("CAPITAL ONE MOBILE PYMT", "INTERNET
      // PAYMENT - THANK YOU") is a transfer, not pay or an internet bill.
      // So is the same bill leaving the bank ("CHASE CREDIT CRD AUTOPAY"),
      // which sat in Other or Debt and counted the card's spending twice.
      const sent = (t.category === 'Other' || t.category === 'Debt') && isCardPaymentSent(t.description, t.amount);
      if (from < 4 && t.category !== 'Transfer' && (sent || isCardPaymentReceived(t.description, t.amount))) {
        t.category = 'Transfer';
        payments++;
      }
      // 5: anything still in Other, under the rules as they are now.
      if (from < 5 && t.category === 'Other') {
        const next = categorize(t.description, t.amount).category;
        if (next !== 'Other') { t.category = next; sorted++; }
      }
      // 6: Dining by a word inside another word, and card bills paid as spending.
      if (from < 6 && t.category !== 'Transfer') {
        const next = categorize(t.description, t.amount).category;
        const inside = /\B(DELI|THAI)|(DELI|THAI)\B/i.test(t.description) && !/\b(DELI|THAI)\b|DELICATESSEN/i.test(t.description);
        const misread = t.category === 'Dining' && next !== 'Dining' && inside;
        const cardBill = next === 'Transfer' && isCardPaymentSent(t.description, t.amount);
        if (misread || cardBill) { t.category = next; deli++; }
      }
      // 8: a store number read as a 76 station, AUTO PAY read as a loan, and
      // Fidelity's "FID BKG SVC LLC MONEYLINE" left in Other.
      if (from < 8 && ['Other', 'Fuel', 'Debt'].includes(t.category)) {
        const next = categorize(t.description, t.amount).category;
        if (next !== t.category && next !== 'Other') { t.category = next; reread++; }
      }
      // 17: borrowed until payday, which was pay and then spending; and grocers and restaurants left in Other.
      // 18: subway and train fares, the same way. 20: COBRA, health cover after a job ends.
      // 21: names after Citi checking's own words, and "EXT TRNSFR", your own money going to or coming from another bank.
      if ((from < 21 && (t.category === 'Other' || (t.category === 'Income' && /\bEXT(ERNAL)? TR/i.test(t.description)))) || (from < 17 && ['Income', 'Subscriptions'].includes(t.category) && isAdvance(t.description))) {
        const next = categorize(t.description, t.amount).category;
        if (next !== t.category && next !== 'Other') { t.category = next; reread++; }
      }
      // 19: work expenses paid back were pay; a card's own "Travel" on an Uber ride, and "Shopping" on Prime; "APTS" left in Other.
      if (from < 19 && ((t.category === 'Income' && paidBackFor(t.description, t.amount)) || t.category === 'Other'
        || (t.source === 'csv' && ['Travel', 'Shopping', 'Entertainment'].includes(t.category)))) {
        const next = categorize(t.description, t.amount, t.category === 'Income' || t.category === 'Other' ? undefined : t.category, { bank: true }).category;
        if (next !== t.category && next !== 'Other') { t.category = next; reread++; }
      }
      // 16: tax payments and giving, left in Other, and Chase's long form, filed by any word in it.
      if (from < 16 && /^\s*ORIG CO NAME:/i.test(t.description)) {
        const next = categorize(t.description, t.amount).category;
        if (next !== t.category) { t.category = next; reread++; }
      } else if (from < 16 && t.category === 'Other' && ['Taxes', 'Gifts'].includes(categorize(t.description, t.amount).category)) {
        t.category = categorize(t.description, t.amount).category;
        reread++;
      }
      // 15: a paycheck filed by what its sender sells, a payout as a transfer.
      if (from < 15 && t.category !== 'Income' && t.source !== 'fidelity' && isPay(t.description, t.amount)) {
        t.category = 'Income';
        reread++;
      }
      // 14: who bills are paid to. Mostly in Other; these few by a shop's word
      // in their name (Shellpoint as Shell, CarMax's loan as Max). Nothing else
      // is moved: another app's category for it may have been your choice.
      if (from < 14 && (t.category === 'Other' || BILL_READ_AS_A_SHOP.test(t.description))) {
        const next = categorize(t.description, t.amount).category;
        if (next !== t.category && next !== 'Other') { t.category = next; reread++; }
      }
      // 13: "ATT*BILL PAYMENT" was named AT&T and still left in Other.
      if (from < 13 && t.category === 'Other') {
        const next = categorize(t.description, t.amount).category;
        if (next !== 'Other') { t.category = next; reread++; }
      }
      // 9: Amazon as "AMZN Mktp", Toast restaurants, Uber Eats as Transport,
      // Costco gas as Groceries, airline tickets and Bay Area transit in Other.
      if (from < 9 && ['Other', 'Transport', 'Groceries'].includes(t.category)) {
        const next = categorize(t.description, t.amount).category;
        if (next !== t.category && next !== 'Other') { t.category = next; card++; }
      }
      // 10: an IRA's "Contributions" or a 401(k)'s "PARTIC CONTR" counted as pay.
      if (from < 10 && t.source === 'fidelity' && t.category === 'Income' && CONTRIBUTION_ACTION.test(String(t.description).toUpperCase())) {
        t.category = 'Savings';
        t.trade = true;
        contributions++;
      }
      // 11: "ONLINE TRANSFER TO SAV ...7788" was a transfer to nowhere in particular.
      if (from < 11 && t.category === 'Transfer' && t.amount < 0 && categorize(t.description, t.amount).category === 'Savings') {
        t.category = 'Savings';
        saved++;
      }
    }
    // 21: Citi's checking comes in the columns of its cards, and was kept as one. A kind you chose is apart, and stays.
    if (from < 21) {
      const checking = new Set(this.state.transactions.filter((t) => CITI_CHECKING.test(t.description || '')).map((t) => t.accountId));
      for (const a of this.state.accounts) if (a.type === 'credit' && checking.has(a.id) && /citi/i.test(`${a.id} ${a.name} ${a.originalName || ''}`)) a.type = 'checking';
    }
    if (renamed.size) {
      const rename = (m) => renamed.get(m) || m;
      const aliases = {};
      for (const [k, v] of Object.entries(this.state.aliases || {})) aliases[rename(k)] = aliases[rename(k)] || v;
      this.state.aliases = aliases;
      for (const item of Object.values(this.state.cleanup || {})) {
        if (item.merchant) item.merchant = rename(item.merchant);
        if (item.watch?.merchants) item.watch.merchants = [...new Set(item.watch.merchants.map(rename))];
      }
      const corrections = {};
      for (const [k, counts] of Object.entries(this.state.corrections || {})) {
        const to = corrections[rename(k)] || (corrections[rename(k)] = {});
        for (const [cat, n] of Object.entries(counts)) to[cat] = (to[cat] || 0) + n;
      }
      this.state.corrections = corrections;
    }
    this.state.rulesVersion = RULES_VERSION;
    this._dirty = true;
    const said = [
      recategorised && `${recategorised} refunds, dividends or card payments re-read`,
      renamed.size && `${renamed.size} merchant names tidied`,
      housing && `${housing} rows re-read for housing`,
      payments && `${payments} card payments made transfers`,
      sorted && `${sorted} rows moved out of Other`,
      deli && `${deli} rows re-read (Fidelity was Dining; card bills)`,
      reread && `${reread} rows re-read (store numbers as gas, autopay as a loan, Fidelity transfers)`,
      card && `${card} card rows re-read (Amazon, restaurants, Uber Eats, Costco gas, flights)`,
      contributions && `${contributions} retirement contributions no longer counted as income`,
      saved && `${saved} transfers to savings counted as savings`,
    ].filter(Boolean);
    if (said.length) console.log(`[store] rules updated: ${said.join(', ')}`);
  }


  /**
   * Run a mutation with exclusive access, then persist once. Concurrent calls
   * queue behind each other instead of racing on read-modify-write.
   */
  mutate(fn) {
    const run = this._queue.then(async () => {
      const result = await fn(this);
      this.flush();
      return result;
    });
    // Keep the chain alive even if this mutation threw.
    this._queue = run.then(() => undefined, () => undefined);
    return run;
  }

  seedDemo() {
    const { accounts, transactions, cleanup } = generateDemoData();
    this.state.accounts = accounts;
    this.state.transactions = transactions;
    this.state.cleanup = { ...cleanup, ...this.state.cleanup };
    this.state.seededFor = today();
    this.state.idVersion = ID_VERSION;
    this.pruneOverrides();
    this.touch();
  }

  // --- reads ---------------------------------------------------------------

  get settings() { return this.state.settings; }
  get accounts() { return this.state.accounts; }
  get cleanup() { return this.state.cleanup; }
  get revision() { return this.state.revision; }
  get rawTransactions() { return this.state.transactions; }

  /**
   * Transactions with the user's own categorization applied. Derived once per
   * revision, so a corrected rule takes effect everywhere immediately without
   * rewriting stored rows.
   */
  get transactions() {
    if (this._derivedRev !== this.state.revision) {
      this._derived = matchTrips(matchReturns(applyTransactionMeta(
        applyCards(applyMoves(applyPeople(applyChecks(guessBills(applyUserCategories(
          nameChecks(this.state.transactions),
          compileRules(this.state.rules),
          this.state.overrides,
        ), this.state.overrides), this.state.people), this.state.people, this.state.overrides, investmentIds(this.state.accounts)), this.state.moves, this.state.overrides), this.state.cards, this.state.accounts, this.state.overrides),
        this.state.txnMeta,
        this.state.aliases,
      )));
      this._derivedRev = this.state.revision;
    }
    return this._derived;
  }

  /**
   * Rows hidden from reports, with their categories applied. They are left
   * out of `transactions` everywhere, so without this a hidden row could
   * never be found again to bring back.
   */
  get hiddenTransactions() {
    const meta = this.state.txnMeta || {};
    const ids = new Set(Object.keys(meta).filter((id) => meta[id]?.hidden));
    if (!ids.size) return [];
    const aliases = this.state.aliases || {};
    return applyUserCategories(
      this.state.transactions.filter((t) => ids.has(t.id)),
      compileRules(this.state.rules),
      this.state.overrides,
    ).map((t) => ({
      ...t,
      ...(aliases[t.merchant] ? { merchant: aliases[t.merchant], aliasOf: t.merchant } : {}),
      hidden: true,
      note: meta[t.id].note,
      tags: meta[t.id].tags,
    }));
  }

  // --- settings ------------------------------------------------------------

  updateSettings(patch) {
    const next = { ...this.state.settings };
    for (const [k, v] of Object.entries(patch || {})) {
      if (!(k in DEFAULT_SETTINGS)) continue;
      if (k === 'fixedExpensesOverride') continue; // handled below; its default is null
      if (typeof DEFAULT_SETTINGS[k] === 'number') {
        const n = Number(v);
        if (Number.isFinite(n)) next[k] = n;
      } else if (typeof DEFAULT_SETTINGS[k] === 'boolean') {
        next[k] = !!v;
      } else {
        next[k] = v;
      }
    }
    if ('fixedExpensesOverride' in (patch || {})) {
      const v = patch.fixedExpensesOverride;
      const n = Number(v);
      next.fixedExpensesOverride = v === null || v === '' || v === undefined || !Number.isFinite(n) ? null : n;
    }
    // Changing the display currency must not silently relabel history. A row
    // with no currency of its own was recorded in the currency that was being
    // displayed at the time, so stamp it with that before the setting moves —
    // otherwise two years of dollars quietly become pounds.
    const before = this.state.settings.currency || 'USD';
    if (next.currency && next.currency !== before) {
      for (const t of this.state.transactions) {
        if (!t.currency) t.currency = before;
      }
      for (const a of [...this.state.accounts, ...this.state.manualAccounts]) {
        if (!a.currency) a.currency = before;
      }
    }

    this.state.settings = next;
    this.touch();
    return next;
  }

  // --- transactions --------------------------------------------------------

  /**
   * Ids used to be half as long. A row stored under its short id keeps it, and
   * the same row arriving again answers to it rather than being added twice.
   */
  keepKnownIds(rows) {
    const account = new Map(this.state.transactions.map((t) => [t.id, t.accountId]));
    for (const r of rows) {
      if (r.shortId && !account.has(r.id) && account.get(r.shortId) === r.accountId) r.id = r.shortId;
    }
    return rows;
  }

  /**
   * Add transactions, and *update* ones already present whose content changed.
   *
   * Both sync adapters deliberately re-fetch a week of overlap because banks
   * amend rows after the fact — a tip added to a restaurant charge, a pending
   * amount settling at a different figure, a corrected description. Plaid even
   * returns those rows in a dedicated `modified` list. All of it used to be
   * thrown away, because anything with a known id was skipped: the overlap
   * window was doing real work and then discarding the result.
   *
   * Imported CSV rows are unaffected — their ids are content-addressed, so an
   * amended row is a new id by construction.
   */
  addTransactions(txns, account) {
    this.keepKnownIds(txns);
    const byId = new Map(this.state.transactions.map((t) => [t.id, t]));
    const fresh = [];
    let updated = 0;
    let sorted = 0;

    for (const t of txns) {
      const existing = byId.get(t.id);
      if (!existing) {
        fresh.push(t);
        byId.set(t.id, t);
        continue;
      }
      // The same file again, read better than it was: a shop left in Other, or a
      // refund taken for pay. What you filed yourself is kept apart, and wins.
      if (['Other', 'Income'].includes(existing.category) && t.category !== 'Other' && t.category !== existing.category) {
        existing.category = t.category;
        sorted++;
      }
      if (!transactionChanged(existing, t)) continue;
      // Update in place, keeping the identity. A user's category override is
      // stored separately and keyed by id, so it survives the amendment.
      Object.assign(existing, t);
      updated++;
    }

    this.state.transactions.push(...fresh);
    this.state.transactions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let accountCreated = false;
    if (account && !this.state.accounts.some((a) => a.id === account.id)) {
      this.state.accounts.push(account);
      accountCreated = true;
    }
    this.touch();
    return {
      added: fresh.length,
      updated,
      sorted, // already here, and in a better category than before
      duplicates: txns.length - fresh.length - updated,
      addedIds: fresh.map((t) => t.id),
      accountCreated,
    };
  }

  recordImport(entry) {
    // A sync that changed nothing still belongs in the history, but there is
    // nothing to reverse — and leaving it "undoable" meant Undo targeted an
    // empty no-op instead of the import the user meant.
    const undoable = !!entry.addedIds?.length;
    // `at` is how one is undone. Two accounts from one file can go in within a millisecond.
    let at = Date.now();
    while (this.state.imports.some((i) => i.at === new Date(at).toISOString())) at++;
    this.state.imports.unshift({ at: new Date(at).toISOString(), ...entry, undoable });
    // Only the most recent imports keep their row ids, which is all undo needs.
    this.state.imports = this.state.imports.slice(0, 25).map((imp, i) =>
      (i < UNDOABLE_IMPORTS ? imp : { ...imp, addedIds: undefined, undoable: false }));
    this.touch();
    return this.state.imports[0];
  }

  /** Reverse an import: drop exactly the rows it added, and the account if new. */
  undoImport(at) {
    const idx = at
      ? this.state.imports.findIndex((i) => i.at === at)
      : this.state.imports.findIndex((i) => i.undoable && i.addedIds?.length);
    if (idx === -1) throw Object.assign(new Error('That import is no longer in the history.'), { status: 404 });
    const entry = this.state.imports[idx];
    if (!entry.addedIds?.length) {
      throw Object.assign(new Error('That import is too old to undo — its row ids are no longer kept.'), { status: 409 });
    }
    const drop = new Set(entry.addedIds);
    const before = this.state.transactions.length;
    this.state.transactions = this.state.transactions.filter((t) => !drop.has(t.id));
    if (entry.accountCreated && entry.accountId) {
      const stillUsed = this.state.transactions.some((t) => t.accountId === entry.accountId);
      if (!stillUsed) this.state.accounts = this.state.accounts.filter((a) => a.id !== entry.accountId);
    }
    // Its balance goes with it: undone, the newer file's $900 stayed on an
    // account whose rows came to $940. If another file came after, that one's
    // balance stands, and what it would go back to is what this one had.
    if (entry.before) {
      const newer = this.state.imports.slice(0, idx).filter((i) => i.accountId === entry.accountId && i.before).at(-1);
      const account = this.state.accounts.find((a) => a.id === entry.accountId);
      if (newer) newer.before = entry.before;
      else if (account) {
        // One you typed since is yours, and stays.
        const typed = account.balanceByHand && !entry.before.balanceByHand;
        for (const k of typed ? ['balances'] : BALANCE_KEYS) if (k in entry.before) account[k] = entry.before[k]; else delete account[k];
      }
    }
    this.state.imports.splice(idx, 1);
    this.pruneOverrides();
    this.touch();
    return { removed: before - this.state.transactions.length, filename: entry.filename };
  }

  removeAccount(accountId) {
    const before = this.state.transactions.length;
    this.state.transactions = this.state.transactions.filter((t) => t.accountId !== accountId);
    this.state.accounts = this.state.accounts.filter((a) => a.id !== accountId);
    // Its imports are gone with it; an Undo left behind would remove nothing.
    // A file that filled several accounts (an "All accounts" Fidelity download)
    // stays for the others.
    this.state.imports = this.state.imports.flatMap((i) => {
      if (!i.accountIds) return i.accountId === accountId ? [] : [i];
      const left = i.accountIds.filter((id) => id !== accountId);
      return left.length ? [{ ...i, accountIds: left, accountId: left[0] }] : [];
    });
    this.pruneOverrides();
    this.touch();
    return { removed: before - this.state.transactions.length };
  }

  /** Two accounts that are one. The returned `undo` takes it back. */
  joinAccounts(fromId, intoId) {
    const r = joinAccounts(this.state, fromId, intoId);
    this.touch();
    return r;
  }

  clearAll() {
    const settings = this.state.settings;
    const rules = this.state.rules;
    this.state = { ...emptyState(this.mode), settings, rules };
    this.touch();
  }

  // --- user categorization -------------------------------------------------

  addRule({ match, category, field = 'description' }) {
    const rule = {
      id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      match: String(match || '').trim(),
      field: field === 'merchant' ? 'merchant' : 'description',
      category,
      createdAt: new Date().toISOString(),
    };
    this.state.rules.unshift(rule);
    this.touch();
    return rule;
  }

  removeRule(id) {
    const before = this.state.rules.length;
    this.state.rules = this.state.rules.filter((r) => r.id !== id);
    if (this.state.rules.length === before) {
      throw Object.assign(new Error(`No rule with id ${id}.`), { status: 404 });
    }
    this.touch();
  }

  /**
   * Drop overrides pointing at transactions that no longer exist. Called
   * wherever rows are removed, so a reset or an undone import does not leave
   * corrections attached to nothing.
   */
  pruneOverrides() {
    const ids = new Set(this.state.transactions.map((t) => t.id));
    let dropped = 0;
    for (const id of Object.keys(this.state.overrides)) {
      if (!ids.has(id)) { delete this.state.overrides[id]; dropped++; }
    }
    return dropped;
  }

  /** Recategorize one transaction, overriding every rule for that row alone. */
  setOverride(transactionId, category) {
    if (!this.state.transactions.some((t) => t.id === transactionId)) {
      throw Object.assign(new Error(`No transaction with id ${transactionId}.`), { status: 404 });
    }
    if (category === null) delete this.state.overrides[transactionId];
    else this.state.overrides[transactionId] = category;
    this.touch();
  }

  // --- budgets, goals and manual accounts ----------------------------------

  get budgets() { return this.state.budgets; }
  get goals() { return this.state.goals; }
  get manualAccounts() { return this.state.manualAccounts; }
  get snapshots() { return this.state.snapshots; }
  get aliases() { return this.state.aliases; }
  get costBasis() { return this.state.costBasis || {}; }

  /**
   * What was paid for a holding whose brokerage reports no cost basis, such
   * as shares transferred in. Only ever fills a gap: a reported basis wins.
   */
  setCostBasis(symbol, cost) {
    const key = String(symbol || '').trim().toUpperCase();
    if (!key) throw Object.assign(new Error('Missing ticker.'), { status: 400 });
    this.state.costBasis ||= {};
    if (cost == null || cost === '') delete this.state.costBasis[key];
    else {
      const value = Number(cost);
      if (!Number.isFinite(value) || value < 0) throw Object.assign(new Error('A cost must be zero or more.'), { status: 400 });
      this.state.costBasis[key] = round2(value);
    }
    this.touch();
    return this.state.costBasis[key] ?? null;
  }

  setBudget({ category, amount, rollover = false, from = null }) {
    if (!CATEGORY_NAMES.includes(category)) {
      throw Object.assign(new Error(`Unknown category "${category}".`), { status: 400 });
    }
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 0) {
      throw Object.assign(new Error('A budget must be a positive amount.'), { status: 400 });
    }
    const month = from || today().slice(0, 7);
    // One row per category per effective month, so editing this month's
    // figure never rewrites what was planned in a month already closed.
    const existing = this.state.budgets.find((b) => b.category === category && b.from === month);
    if (existing) Object.assign(existing, { amount: round2(value), rollover: !!rollover });
    else this.state.budgets.push({ category, amount: round2(value), rollover: !!rollover, from: month });
    this.touch();
    return this.state.budgets.filter((b) => b.category === category);
  }

  removeBudget(category) {
    const before = this.state.budgets.length;
    this.state.budgets = this.state.budgets.filter((b) => b.category !== category);
    if (this.state.budgets.length === before) {
      throw Object.assign(new Error(`No budget for ${category}.`), { status: 404 });
    }
    this.touch();
  }

  /**
   * Add a goal, or change one. An update changes only the fields it sends, so
   * entering how much is saved doesn't wipe the target date, and vice versa.
   */
  setGoal(goal) {
    const i = goal.id ? this.state.goals.findIndex((g) => g.id === goal.id) : -1;
    if (goal.id && i < 0) throw Object.assign(new Error('No such goal.'), { status: 404 });
    const prev = i >= 0 ? this.state.goals[i] : {};
    const has = (k) => goal[k] !== undefined;
    const next = {
      id: prev.id || `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: has('name') ? String(goal.name || 'Goal').slice(0, 80) : prev.name || 'Goal',
      target: has('target') ? round2(Math.max(0, Number(goal.target) || 0)) : prev.target || 0,
      saved: has('saved') ? round2(Math.max(0, Number(goal.saved) || 0)) : prev.saved || 0,
      accountId: has('accountId') ? goal.accountId || null : prev.accountId || null,
      targetDate: has('targetDate') ? goal.targetDate || null : prev.targetDate || null,
      createdAt: prev.createdAt || new Date().toISOString(),
    };
    if (i >= 0) this.state.goals[i] = next;
    else this.state.goals.push(next);
    this.touch();
    return next;
  }

  removeGoal(id) {
    const before = this.state.goals.length;
    this.state.goals = this.state.goals.filter((g) => g.id !== id);
    if (this.state.goals.length === before) throw Object.assign(new Error('No such goal.'), { status: 404 });
    this.touch();
  }

  /**
   * Your name or type for an imported or synced account. What you set is kept
   * in `userSet` as well, so the next sync can refresh the balance and
   * holdings without putting the bank's name, or its idea of the type, back.
   * An empty name goes back to the one the account came with.
   */
  updateAccount(accountId, { name, kind } = {}) {
    const account = this.state.accounts.find((a) => a.id === accountId);
    if (!account) throw Object.assign(new Error('No such account.'), { status: 404 });
    const userSet = { ...(account.userSet || {}) };
    if (name !== undefined) {
      const next = String(name ?? '').trim().slice(0, 80);
      if (!account.originalName) account.originalName = account.name;
      if (!next || next === account.originalName) {
        account.name = account.originalName;
        delete userSet.name;
      } else {
        account.name = next;
        userSet.name = next;
      }
    }
    if (kind !== undefined) {
      if (kind) { account.kind = kind; userSet.kind = kind; } else { delete account.kind; delete userSet.kind; }
    }
    account.userSet = userSet;
    this.touch();
    return account;
  }

  /** A sync's fresh copy of an account: new balance and holdings, your name and type kept. */
  refreshAccount(account) {
    const existing = this.state.accounts.find((a) => a.id === account.id);
    if (!existing) return false;
    const mine = existing.userSet || {};
    Object.assign(existing, account, mine, mine.name ? { originalName: account.name } : {});
    return true;
  }

  /** A balance read from an imported file; an older statement never overwrites a newer one. */
  updateAccountBalance(accountId, amount, asOf) {
    const account = this.state.accounts.find((a) => a.id === accountId);
    if (!account || !Number.isFinite(amount)) return false;
    if (account.balanceDate && asOf < account.balanceDate) return false;
    account.balance = round2(amount);
    account.balanceDate = asOf;
    delete account.balanceByHand;
    this.touch();
    return true;
  }

  /** What an account's balance rests on, so that undoing a file can put it back. */
  balanceOf(accountId) {
    const a = this.state.accounts.find((x) => x.id === accountId);
    return a ? structuredClone(Object.fromEntries(BALANCE_KEYS.filter((k) => k in a).map((k) => [k, a[k]]))) : null;
  }

  /** The balances a file gave, day by day, joined to what earlier files gave. */
  keepBalances(accountId, list) {
    const account = this.state.accounts.find((a) => a.id === accountId);
    if (!account) return;
    account.balances = joinBalances(account.balances, list);
    this.touch();
  }

  /**
   * A balance you typed for an imported account whose export carries none
   * (Citi's and Fidelity's card files don't). Dated today, so the next
   * statement that does carry one replaces it.
   */
  setBalanceByHand(accountId, amount) {
    const account = this.state.accounts.find((a) => a.id === accountId);
    if (!account) throw Object.assign(new Error('No such account.'), { status: 404 });
    if (!Number.isFinite(amount)) throw Object.assign(new Error('A balance needs to be a number.'), { status: 400 });
    account.balance = round2(amount);
    account.balanceDate = today();
    account.balanceByHand = true;
    this.touch();
    return account;
  }

  /** An account with no feed: a house, a pension, a loan. */
  setManualAccount(account) {
    const id = account.id || `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const next = {
      id,
      name: String(account.name || 'Account').slice(0, 80),
      kind: account.kind || 'other_asset',
      balance: round2(Number(account.balance) || 0),
      currency: account.currency || this.state.settings.currency || 'USD',
      manual: true,
      excludeFromNetWorth: !!account.excludeFromNetWorth,
      updatedAt: today(),
    };
    const i = this.state.manualAccounts.findIndex((a) => a.id === id);
    if (i >= 0) this.state.manualAccounts[i] = { ...this.state.manualAccounts[i], ...next };
    else this.state.manualAccounts.push(next);
    this.touch();
    return next;
  }

  removeManualAccount(id) {
    const before = this.state.manualAccounts.length;
    this.state.manualAccounts = this.state.manualAccounts.filter((a) => a.id !== id);
    if (this.state.manualAccounts.length === before) {
      throw Object.assign(new Error('No such account.'), { status: 404 });
    }
    this.touch();
  }

  /** At most one net-worth point per day; the latest figure for that day wins. */
  recordSnapshot(snapshot) {
    const i = this.state.snapshots.findIndex((s) => s.date === snapshot.date);
    if (i >= 0) this.state.snapshots[i] = snapshot;
    else this.state.snapshots.push(snapshot);
    this.state.snapshots.sort((a, b) => (a.date < b.date ? -1 : 1));
    // Five years of daily points is plenty and keeps the file small.
    if (this.state.snapshots.length > 1830) {
      this.state.snapshots = this.state.snapshots.slice(-1830);
    }
    this.touch();
    return snapshot;
  }

  // --- per-transaction extras ----------------------------------------------

  /** Notes, tags, splits and hiding, kept beside the row rather than in it. */
  setTransactionMeta(id, patch) {
    if (!this.state.transactions.some((t) => t.id === id)) {
      throw Object.assign(new Error(`No transaction with id ${id}.`), { status: 404 });
    }
    const cur = this.state.txnMeta[id] || {};
    const next = { ...cur };
    if ('note' in patch) next.note = patch.note ? String(patch.note).slice(0, 500) : undefined;
    if ('tags' in patch) {
      next.tags = Array.isArray(patch.tags)
        ? [...new Set(patch.tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean))].slice(0, 12)
        : undefined;
    }
    if ('hidden' in patch) next.hidden = !!patch.hidden || undefined;
    if ('splits' in patch) next.splits = normalizeSplits(patch.splits, this.state.transactions.find((t) => t.id === id));
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    if (Object.keys(next).length) this.state.txnMeta[id] = next;
    else delete this.state.txnMeta[id];
    this.touch();
    return next;
  }

  setAlias(merchant, name) {
    const key = String(merchant || '').toUpperCase();
    if (!key) throw Object.assign(new Error('Missing merchant.'), { status: 400 });
    if (name) this.state.aliases[key] = String(name).slice(0, 80);
    else delete this.state.aliases[key];
    this.touch();
    return this.state.aliases[key] || null;
  }

  /** The bank's names behind a name you gave; the name itself if you gave none. */
  bankNames(merchant) {
    const mine = Object.entries(this.state.aliases || {}).filter(([, v]) => v === merchant).map(([k]) => k);
    const own = this.state.transactions.some((t) => t.merchant === merchant);
    return mine.length ? (own && !mine.includes(merchant) ? [...mine, merchant] : mine) : [merchant];
  }

  /** Mark a file as dealt with, so the Downloads folder doesn't offer it again. */
  markFileSeen(hash) {
    if (!hash) return;
    this.state.seenFiles = [hash, ...(this.state.seenFiles || []).filter((h) => h !== hash)].slice(0, 400);
    this.touch();
  }

  setNotBill(merchant, on) {
    this.state.notBills ||= {};
    if (on) this.state.notBills[merchant] = true; else delete this.state.notBills[merchant];
    this.touch();
  }

  setPerson(key, category) {
    this.state.people ||= {};
    if (category) this.state.people[key] = category; else delete this.state.people[key];
    this.touch();
  }

  setMove(key, moved) {
    this.state.moves ||= {};
    if (moved === null) delete this.state.moves[key]; else this.state.moves[key] = !!moved; // null asks again
    this.touch();
  }

  setCard(merchant, count) {
    this.state.cards ||= {};
    if (count) this.state.cards[merchant] = { with: creditIds(this.state.accounts) }; else delete this.state.cards[merchant];
    this.touch();
  }

  // --- cleanup decisions ---------------------------------------------------
  /**
   * Record a decision about one bloat item. The snapshot matters: once a
   * subscription stops charging it drops out of the active set, and we still
   * need its merchant and cadence to confirm the cancellation actually took.
   */
  setCleanup(id, patch, snapshot) {
    const cur = this.state.cleanup[id] || {};
    const next = {
      ...cur,
      ...(snapshot || {}),
      ...patch,
      decidedAt: patch.decidedAt || new Date().toISOString(),
    };
    this.state.cleanup[id] = next;
    this.touch();
    return next;
  }

  clearCleanup(id) {
    delete this.state.cleanup[id];
    this.touch();
  }

  // --- alert bookkeeping ---------------------------------------------------

  alertMeta(id) {
    return this.state.alertState[id] || null;
  }

  /**
   * First-seen bookkeeping for newly raised alerts. Returns whether anything
   * changed, so a dashboard build that discovers nothing new stays read-only.
   */
  touchAlerts(alerts) {
    const now = new Date().toISOString();
    // Remembered so pruning never drops something currently on screen.
    this.liveAlertIds = new Set(alerts.map((a) => a.id));
    let changed = false;
    for (const a of alerts) {
      if (this.state.alertState[a.id]) continue;
      this.state.alertState[a.id] = { firstSeen: now, lastNotified: null, dismissed: false };
      changed = true;
    }
    if (changed) this.touch();
    return changed;
  }

  /**
   * Alert ids embed dates and amounts, so they churn constantly and the
   * bookkeeping grew without limit — thousands of records a year in a file
   * rewritten on every change. Records the user actually touched (dismissed,
   * or notified recently) are kept; the rest expire.
   */
  pruneAlertState(now = Date.now()) {
    const cutoff = now - ALERT_TTL_DAYS * 86400000;
    let dropped = 0;
    for (const [id, meta] of Object.entries(this.state.alertState)) {
      if (this.liveAlertIds?.has(id)) continue;        // still being raised
      if (meta.dismissed) continue;                     // a decision worth keeping
      const seen = Date.parse(meta.lastNotified || meta.firstSeen || '') || 0;
      if (seen >= cutoff) continue;
      delete this.state.alertState[id];
      dropped++;
    }
    if (dropped) this.touch();
    return dropped;
  }

  dismissAlert(id, dismissed = true) {
    const cur = this.state.alertState[id] || { firstSeen: new Date().toISOString(), lastNotified: null };
    cur.dismissed = dismissed;
    cur.dismissedAt = dismissed ? new Date().toISOString() : null;
    this.state.alertState[id] = cur;
    this.touch();
    return cur;
  }

  markNotified(ids) {
    if (!ids.length) return;
    const now = new Date().toISOString();
    for (const id of ids) {
      const cur = this.state.alertState[id] || { firstSeen: now, dismissed: false };
      cur.lastNotified = now;
      this.state.alertState[id] = cur;
    }
    this.touch();
  }
}
