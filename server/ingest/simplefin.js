// SimpleFIN adapter — read-only account syncing.
//
// SimpleFIN is a deliberately small protocol built for exactly this situation:
// a personal app that wants to read balances and transactions and nothing else.
// You claim a one-time Setup Token from the Bridge, which hands back an Access
// URL carrying its own credentials. There is no OAuth flow to host, no business
// application, and the protocol has no concept of moving money — it cannot
// initiate a payment even if something asked it to.
//
// Your bank credentials never reach this machine. They sit with the Bridge's
// aggregator; all this app ever holds is the Access URL.
//
// Spec: https://www.simplefin.org/protocol.html

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { categorize } from '../analysis/categorize.js';
import { readSecret, secretExists, writeSecret } from '../secrets.js';
import { round2, setRowId, toISO } from '../util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Resolved per call, not at import, so a test can point it elsewhere after
// loading this module. Demo mode nests, matching store.js: a key claimed
// while poking at sample data must not land where live mode will read it.
const dataDir = () => {
  const base = process.env.SSF_DATA_DIR ? path.resolve(process.env.SSF_DATA_DIR) : path.join(ROOT, '.data');
  return process.env.SSF_MODE === 'demo' ? path.join(base, 'demo') : base;
};
const accessFile = () => path.join(dataDir(), 'simplefin-access');
const FIRST_SYNC_DAYS = 730;  // two years on the initial pull
const OVERLAP_DAYS = 7;       // re-fetch a week each time; banks amend rows late
const TIMEOUT_MS = Number(process.env.SIMPLEFIN_TIMEOUT_MS || 45000);

// --------------------------------------------------------------- credentials

/**
 * The Access URL embeds a username and password. It is kept out of state.json
 * — which is written world-readable and copied around — in its own file with
 * owner-only permissions.
 */
export function readAccessUrl() {
  if (process.env.SIMPLEFIN_ACCESS_URL) return process.env.SIMPLEFIN_ACCESS_URL.trim();
  return readSecret(accessFile());
}

export function writeAccessUrl(url) {
  fs.mkdirSync(dataDir(), { recursive: true });
  writeSecret(accessFile(), url);
}

export function clearAccessUrl() {
  try {
    fs.rmSync(accessFile());
  } catch { /* already gone */ }
}

export function isConfigured() {
  return !!readAccessUrl();
}

/**
 * Where the Access URL came from. An environment variable is deliberate
 * configuration this process cannot revoke, so disconnecting has to say that
 * rather than quietly doing nothing.
 */
export function accessUrlSource() {
  if (process.env.SIMPLEFIN_ACCESS_URL) return 'env';
  return secretExists(accessFile()) ? 'file' : null;
}

/** Never let the password reach a log line, an error body or the UI. */
export function redact(text) {
  return String(text ?? '').replace(/\/\/[^/@\s]*:[^/@\s]*@/g, '//***:***@');
}

/** Split credentials out of the Access URL so they go in a header, not a URL. */
function splitAccessUrl(accessUrl) {
  const u = new URL(accessUrl);
  const auth = u.username ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}` : null;
  u.username = '';
  u.password = '';
  return { base: u.toString().replace(/\/$/, ''), auth };
}

// ------------------------------------------------------------------- claiming

/**
 * Exchange a Setup Token for an Access URL. The token is a base64-encoded
 * claim URL and is single-use: once claimed it is dead, so the result is
 * written to disk immediately by the caller.
 */
export async function claimSetupToken(setupToken, { fetchImpl = globalThis.fetch } = {}) {
  const token = String(setupToken || '').trim();
  if (!token) throw new Error('Paste the Setup Token from your SimpleFIN Bridge account.');

  let claimUrl;
  try {
    claimUrl = Buffer.from(token, 'base64').toString('utf8').trim();
  } catch {
    throw new Error('That does not look like a SimpleFIN Setup Token.');
  }
  // https everywhere, with one exception: a loopback address, which is how a
  // self-hosted SimpleFIN server or a local test harness is reached. Allowing
  // plain http anywhere else would let a token downgrade the connection.
  if (!isAcceptableClaimUrl(claimUrl)) {
    throw new Error('That token did not decode to an https claim URL — check you copied all of it.');
  }

  let res;
  try {
    res = await fetchImpl(claimUrl, {
      method: 'POST',
      headers: { 'content-length': '0' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(err.name === 'TimeoutError'
      ? `The Bridge did not answer within ${Math.round(TIMEOUT_MS / 1000)}s while claiming that token.`
      : `Could not reach the SimpleFIN Bridge: ${redact(err.message)}`);
  }
  const body = (await res.text()).trim();

  if (res.status === 403) {
    throw new Error('The Bridge rejected that token (403). Setup Tokens are single-use — generate a fresh one.');
  }
  if (!res.ok) {
    throw new Error(`The Bridge returned ${res.status} claiming that token: ${redact(body).slice(0, 200)}`);
  }
  if (!isAcceptableClaimUrl(body)) {
    throw new Error(`Expected an Access URL back, got: ${redact(body).slice(0, 120)}`);
  }
  return body;
}

function isAcceptableClaimUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol === 'https:') return true;
  if (u.protocol !== 'http:') return false;
  return ['localhost', '127.0.0.1', '::1'].includes(u.hostname.replace(/^\[|\]$/g, ''));
}

// -------------------------------------------------------------------- fetching

/**
 * GET /accounts. Returns the raw payload, normalized across protocol v1 and
 * v2 — v1 hangs an `org` off each account and reports `errors`, v2 moves that
 * to a top-level `connections` list and reports `errlist`.
 */
export async function fetchAccounts({
  accessUrl = readAccessUrl(),
  startDate,
  endDate,
  pending = false,
  balancesOnly = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!accessUrl) throw new Error('SimpleFIN is not connected yet.');
  const { base, auth } = splitAccessUrl(accessUrl);

  const params = new URLSearchParams({ version: '2' });
  if (startDate) params.set('start-date', String(Math.floor(startDate)));
  if (endDate) params.set('end-date', String(Math.floor(endDate)));
  if (pending) params.set('pending', '1');
  if (balancesOnly) params.set('balances-only', '1');

  const url = `${base}/accounts?${params}`;
  const headers = { accept: 'application/json' };
  if (auth) headers.authorization = `Basic ${Buffer.from(auth).toString('base64')}`;

  let res;
  try {
    // Without a deadline a stalled Bridge hangs the sync — and the button that
    // started it — indefinitely.
    res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw new Error(err.name === 'TimeoutError'
      ? `The SimpleFIN Bridge did not respond within ${Math.round(TIMEOUT_MS / 1000)}s. It refreshes on its own schedule; try again shortly.`
      : `Could not reach the SimpleFIN Bridge: ${redact(err.message)}`);
  }

  const text = await res.text();
  if (res.status === 401 || res.status === 403) {
    throw new Error('The Bridge refused those credentials. Reconnect with a fresh Setup Token.');
  }
  if (!res.ok) throw new Error(`SimpleFIN returned ${res.status}: ${redact(text).slice(0, 200)}`);

  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`SimpleFIN returned something that was not JSON: ${redact(text).slice(0, 120)}`);
  }

  // v1 reports `errors` (plain strings), v2 reports `errlist` (objects).
  const errors = [
    ...(payload.errlist || []).map((e) => ({
      code: e.code || 'unknown',
      message: e.msg || String(e),
      connectionId: e.conn_id || null,
      accountId: e.account_id || null,
    })),
    ...(payload.errors || []).map((e) => (typeof e === 'string'
      ? { code: 'legacy', message: e, connectionId: null, accountId: null }
      : { code: e.code || 'unknown', message: e.msg || '', connectionId: e.conn_id || null, accountId: e.account_id || null })),
  ];

  const connections = payload.connections || [];
  return { accounts: payload.accounts || [], connections, errors, raw: payload };
}

// --------------------------------------------------------------------- mapping

/**
 * Unix seconds to a calendar date.
 *
 * Servers encode a post *date* two different ways: some as midnight UTC, some
 * as a real local timestamp. Converting a UTC-midnight value into local time
 * west of Greenwich moves it to the previous day, which quietly shifts a
 * transaction into the wrong month. A value sitting exactly on UTC midnight is
 * therefore read as a date, and anything else as a moment in local time.
 */
export function isoFromEpoch(seconds) {
  const d = new Date(Number(seconds) * 1000);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) {
    return d.toISOString().slice(0, 10);
  }
  return toISO(d);
}

/**
 * A stable account id.
 *
 * The spec is explicit that an Account `id` is "unique within Connection" —
 * not globally. Two institutions can both call an account "1", and keying on
 * the bare id merged them into one account, silently mixing two banks'
 * transactions together. The connection is therefore part of the identity.
 *
 * It is still based on SimpleFIN's own ids, so renaming an account at the bank
 * does not fragment its history.
 */
export function accountIdFor(sfinAccount, connections = []) {
  const scope = connectionScopeFor(sfinAccount, connections);
  const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const account = slug(sfinAccount.id) || 'account';
  return `sfin-${[slug(scope), account].filter(Boolean).join('-').slice(0, 48)}`;
}

/**
 * What scopes this account's id. v2 gives a conn_id; v1 only hangs an `org`
 * off the account, whose domain is the nearest stable equivalent.
 */
function connectionScopeFor(sfinAccount, connections = []) {
  if (sfinAccount.conn_id) return sfinAccount.conn_id;
  const org = sfinAccount.org;
  if (org?.id || org?.domain || org?.name) return org.id || org.domain || org.name;
  const conn = connections.find((c) => c.conn_id && c.conn_id === sfinAccount.conn_id);
  return conn?.conn_id || conn?.org_id || '';
}

function organizationFor(sfinAccount, connections) {
  // v1: account.org. v2: look the connection up by conn_id.
  if (sfinAccount.org?.name || sfinAccount.org?.domain) {
    return sfinAccount.org.name || sfinAccount.org.domain;
  }
  const conn = connections.find((c) => c.conn_id && c.conn_id === sfinAccount.conn_id);
  return conn?.name || conn?.org_url || null;
}

/**
 * Buying a fund is not spending — it is your own money changing form. Left
 * alone, a $5,000 purchase in a brokerage account lands in the spend total and
 * trips the large-purchase alert. Dividends and interest earned inside the
 * brokerage stay invested too, rather than counting as income you can spend.
 *
 * These patterns are only applied to accounts that actually hold securities,
 * because words like "PURCHASE" and "SOLD" are far too common in ordinary card
 * descriptors to key on globally.
 */
const SECURITIES_ACTIVITY =
  /\b(BOUGHT|SOLD|BUY|SELL|PURCHASE[DS]?|REINVEST(MENT)?|DIV(IDEND)? REINVEST|CONTRIBUTION|ROLLOVER|EXCHANGE (IN|OUT)|SHARE[S]? (IN|OUT)|CASH MERGER|STOCK SPLIT|TRANSFER (IN|OUT)|DIVIDENDS?|INTEREST (EARNED|PAID|CREDIT)|CAP(ITAL)? GAINS?|RETURN OF CAPITAL)\b/i;

export function holdsSecurities(sfinAccount) {
  return Array.isArray(sfinAccount.holdings) && sfinAccount.holdings.length > 0;
}

/**
 * SimpleFIN signs money *into* the account positive, which is already this
 * app's convention, so nothing needs inverting here.
 */
export function toTransaction(sfinAccount, txn, accountId, connections = []) {
  // A Transaction `id` is "unique within Account" per the spec, so it is only
  // meaningful alongside the account's own scoped identity. Without an id at
  // all, every such row would hash to the same thing and collapse into one.
  if (txn.id === undefined || txn.id === null || txn.id === '') return null;

  const amount = round2(Number(txn.amount));
  if (!Number.isFinite(amount)) return null;

  // `posted` is 0 while a transaction is pending; fall back to when it happened.
  const stamp = Number(txn.posted) > 0 ? txn.posted : (txn.transacted_at || txn.posted);
  const date = isoFromEpoch(stamp);
  if (!date) return null;

  const description = [txn.description, txn.payee, txn.memo]
    .filter(Boolean)
    .filter((v, i, arr) => arr.indexOf(v) === i)[0] || 'UNKNOWN';

  // Securities activity inside a brokerage is a transfer, not spending.
  const hint = holdsSecurities(sfinAccount) && SECURITIES_ACTIVITY.test(description)
    ? 'Savings'
    : undefined;
  const { category, merchant } = categorize(description, amount, hint);
  // Scoped by connection, then account, then the bank's own transaction id.
  return setRowId({
    id: null,
    accountId,
    currency: sfinAccount.currency || 'USD',
    date,
    description: String(description).slice(0, 200),
    amount,
    category,
    merchant,
    pending: !!txn.pending,
    source: 'simplefin',
  }, 'simplefin', connectionScopeFor(sfinAccount, connections), sfinAccount.id, txn.id);
}

/**
 * Holdings are NOT part of the SimpleFIN spec. Brokerages come through as an
 * ordinary account that happens to carry an undocumented `holdings` array, and
 * SimpleFIN's own developers say the shape may still change. Read it if it is
 * there, never depend on it, and never fail a sync over it.
 */
export function toHoldings(sfinAccount) {
  const raw = Array.isArray(sfinAccount.holdings) ? sfinAccount.holdings : [];
  return raw.map((h) => ({
    id: h.id ?? null,
    symbol: h.symbol || h.ticker || null,
    description: h.description || null,
    shares: Number(h.shares) || null,
    marketValue: Number(h.market_value) || null,
    costBasis: Number(h.cost_basis) || null,
    currency: h.currency || sfinAccount.currency || 'USD',
  })).filter((h) => h.symbol || h.description);
}

export function toAccount(sfinAccount, connections = []) {
  const org = organizationFor(sfinAccount, connections);
  const name = [org, sfinAccount.name].filter(Boolean).join(' · ') || sfinAccount.id;
  const balance = Number(sfinAccount.balance);
  const holdings = toHoldings(sfinAccount);
  return {
    id: accountIdFor(sfinAccount, connections),
    name,
    type: holdings.length ? 'investment' : 'simplefin',
    balance: Number.isFinite(balance) ? round2(balance) : null,
    currency: sfinAccount.currency || 'USD',
    balanceDate: isoFromEpoch(sfinAccount['balance-date']),
    organization: org,
    sfinId: sfinAccount.id,
    connectionId: sfinAccount.conn_id || null,
    holdings,
    holdingsValue: holdings.length
      ? round2(holdings.reduce((t, h) => t + (h.marketValue || 0), 0))
      : null,
  };
}

// ----------------------------------------------------------------------- sync

/**
 * Pull everything since the last sync (with a week of overlap, because banks
 * amend and backdate), map it into the app's shape, and hand it back. Writing
 * it to the store is the caller's job.
 *
 * @param {string|null} since  ISO date of the last successful sync
 */
export async function syncFromSimpleFIN({
  since = null,
  pending = false,
  accessUrl = readAccessUrl(),
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  displayCurrency = 'USD',
} = {}) {
  const nowSec = Math.floor(now / 1000);
  const startSec = since
    ? Math.floor(Date.parse(`${since}T00:00:00Z`) / 1000) - OVERLAP_DAYS * 86400
    : nowSec - FIRST_SYNC_DAYS * 86400;

  const { accounts: raw, connections, errors } = await fetchAccounts({
    accessUrl,
    startDate: startSec,
    pending,
    fetchImpl,
  });

  const accounts = [];
  const transactions = [];
  const warnings = [];
  const currencies = new Set();

  for (const sfinAccount of raw) {
    const account = toAccount(sfinAccount, connections);
    accounts.push(account);
    currencies.add(account.currency);
    for (const txn of sfinAccount.transactions || []) {
      const mapped = toTransaction(sfinAccount, txn, account.id, connections);
      if (mapped) transactions.push(mapped);
    }
  }
  transactions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  // Every total in this app adds bare numbers. An account in another currency
  // would be summed into them as though a euro were a dollar, so say so
  // loudly rather than quietly producing a wrong budget.
  const foreign = [...currencies].filter((c) => c && c !== displayCurrency);
  if (foreign.length) {
    warnings.push({
      code: 'currency.mixed',
      message: `${foreign.join(', ')} account${foreign.length === 1 ? '' : 's'} synced, but totals are calculated in ${displayCurrency}. Amounts are not converted, so the budget figures will be wrong until those accounts are removed.`,
      accounts: accounts.filter((a) => a.currency !== displayCurrency).map((a) => a.name),
    });
  }

  // A connection is healthy when nothing was reported against it.
  const connectionList = connections.map((c) => ({
    id: c.conn_id,
    name: c.name || c.org_url || 'Connection',
    organization: c.org_url || null,
    healthy: !errors.some((e) => e.connectionId === c.conn_id),
  }));

  return {
    accounts,
    transactions,
    connections: connectionList,
    errors,
    warnings,
    window: { from: isoFromEpoch(startSec), to: isoFromEpoch(nowSec) },
  };
}
