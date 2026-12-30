// Getting data in and out: reading a bank's file, undoing an import, and
// saving a copy.

import { addsUp, sayProblem } from '../analysis/adds-up.js';
import { withName } from '../analysis/categorize.js';
import { fileHash, findDownloads, readDownload } from '../ingest/downloads.js';
import { buildDashboard } from '../dashboard.js';
import { parseBankExport } from '../ingest/banks.js';
import { accountNameFromFile, parseCSV, sameAccountAsCopy, sniffInstitution } from '../ingest/csv.js';
import { findNearDuplicates } from '../ingest/dedupe.js';
import { fits, nextName, sameNumber, whichAccount } from '../ingest/which.js';
import { goesBy } from '../analysis/join.js';
import { parseMigration } from '../ingest/migrate.js';
import { apartFrom, ofxAccounts, ofxLabel, parseOFX } from '../ingest/ofx.js';
import { diffDays, today } from '../util.js';
import { backupProblem, readBackup } from '../store.js';
import { badRequest, notFound, offerUndo, readJSON, store } from '../context.js';

/**
 * A positions file (Fidelity's "Portfolio Positions") is what you own, not
 * what happened: each account's holdings are replaced by the newer file, the
 * same way a sync refreshes them. Nothing is added to the transaction list, so
 * there is nothing for Undo to reverse — import an older file to go back.
 */
function importHoldings(parsed, filename, hash) {
  if (parsed.errors.length) return { ok: false, errors: parsed.errors, meta: parsed.meta };
  return store.mutate(() => {
    let created = 0;
    const older = [];
    for (const account of parsed.accounts) {
      const existing = store.accounts.find((a) => a.id === account.id);
      if (!existing) { store.addTransactions([], account); created++; continue; }
      // An older download never replaces a newer one's value; a figure you
      // typed in the meantime is a stopgap the file replaces.
      if (existing.balanceDate && account.balanceDate < existing.balanceDate && !existing.balanceByHand) {
        older.push(existing.name);
        continue;
      }
      // As a sync does: your name and type for the account stay. Copying the
      // file over the account had put "Fidelity · ROTH IRA ····7890" back over
      // a rename.
      store.refreshAccount(account);
      delete existing.balanceByHand;
    }
    store.touch();
    store.markFileSeen(hash);
    store.recordImport({
      filename,
      accountId: parsed.accounts[0]?.id || 'holdings',
      added: 0,
      duplicates: 0,
      undoable: false,
      meta: parsed.meta,
    });
    return {
      ok: true,
      added: 0,
      duplicates: 0,
      holdings: {
        asOf: parsed.meta.asOf,
        accountsCreated: created,
        older,
        accounts: parsed.accounts.map((a) => ({
          id: a.id, name: a.name, positions: a.holdings.length, value: a.balance,
        })),
      },
      meta: parsed.meta,
      dashboard: buildDashboard(store),
    };
  });
}

/** Quote a CSV field, and neutralise anything a spreadsheet would execute. */
function csvCell(value) {
  let v = String(value ?? '');
  // A leading =, +, - or @ makes Excel and Sheets treat the cell as a formula.
  // A plain number is not one: escaped, every amount spent ("'-2400") opened
  // as text that a spreadsheet would not add up.
  if (/^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * Whether a statement leaves days out between it and what the account
 * already holds. Banks start a download wherever you tell them to, so a
 * January file picked "from the 20th" after one that ended on the 9th lost
 * ten days without a word. A quiet stretch is normal (a checking account can
 * go two weeks between paydays), so a gap counts only when it is longer than
 * any the account has gone before, and longer than a week.
 */
export function importGap(existing, incoming) {
  if (!existing.length || !incoming.length) return null;
  const days = [...new Set(existing.map((t) => t.date))].sort();
  const fresh = incoming.map((t) => t.date).sort();
  let quietest = 0;
  for (let i = 1; i < days.length; i++) quietest = Math.max(quietest, diffDays(days[i], days[i - 1]));
  const limit = Math.max(7, quietest);
  const later = diffDays(fresh[0], days[days.length - 1]);
  if (later > limit) return { from: days[days.length - 1], to: fresh[0], days: later - 1 };
  const earlier = diffDays(days[0], fresh[fresh.length - 1]);
  if (earlier > limit) return { from: fresh[fresh.length - 1], to: days[0], days: earlier - 1 };
  return null;
}

/**
 * Chase and Citi put at most 1,000 transactions in one download, and drop
 * the oldest past that without saying so. A file of exactly that many rows
 * has very likely been cut, and its earliest date is where it was cut.
 */
export const DOWNLOAD_CAP = 1000;
export function cappedDownload(meta = {}, transactions = []) {
  const rows = (meta.parsed ?? transactions.length) + (meta.pending || 0) + (meta.skipped || 0);
  if (rows !== DOWNLOAD_CAP || !transactions.length) return null;
  return { rows, earliest: transactions.map((t) => t.date).sort()[0] };
}

/** The balances through a file are kept on its account, not in the history as well. */
const forHistory = (meta) => { if (!meta) return meta; const { balances, ...rest } = meta; return rest; };

const slug = (s, fallback) =>
  String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || fallback;

/** Three places the file has purchases at, the ones a person would know it by. */
function someShops(transactions) {
  const spent = transactions.filter((t) => t.amount < 0 && t.category !== 'Transfer').sort((a, b) => a.amount - b.amount);
  return [...new Set(spent.map((t) => withName(t).name))].slice(0, 3);
}

/** A new account under this name, or this name and a number when it's taken. */
function newAccountId(wanted) {
  const name = store.accounts.some((a) => a.name === wanted) ? nextName(wanted, store.accounts) : wanted;
  let id = slug(name, 'imported');
  for (let n = 2; store.accounts.some((a) => a.id === id); n++) id = `${slug(name, 'imported')}-${n}`;
  return { id, name };
}

/**
 * The account an OFX or QFX file's rows belong to. It gives the bank's own
 * number for it, which settles it from then on; before that, the last four
 * digits or the rows do.
 */
function ofxAccount(part, { filename, alone, rows, keys }) {
  // Another account in the same file is never this one, whatever it's called.
  const accounts = store.accounts.filter((a) => !a.ofx?.some((k) => k !== part.key && keys.includes(k)));
  const sniffed = { institution: part.institution, accountType: part.accountType };
  const label = ofxLabel(part);
  // A name you gave the file, when it's about one account.
  const own = alone ? accountNameFromFile(filename) : 'Imported';
  const name = /[a-z]{3}/i.test(own) && own !== 'Imported' ? own : label;
  const found = accounts.find((a) => a.ofx?.includes(part.key))
    || accounts.find((a) => [name, label].some((n) => goesBy(a, n) || [a.name, a.originalName].includes(n)))
    || sameNumber(name, sniffed, accounts) || sameNumber(label, sniffed, accounts)
    // Added from a file that gave no number: a Citi CSV, or one of these
    // before the number was read.
    || accounts.find((a) => (a.type === part.accountType || (alone && a.type === 'imported')) && !a.ofx && !/\d{4}$/.test(a.name) && rows.length
      && fits(store.rawTransactions.filter((t) => t.accountId === a.id), rows) === 'same');
  return found ? { id: found.id, name: found.name, sure: !!found.ofx?.includes(part.key) } : newAccountId(name);
}

/**
 * Add one file's contents. A Quicken file can hold several accounts: each is
 * added on its own, so each can be undone on its own.
 */
async function importContent(given) {
  const accounts = typeof given.content === 'string' ? ofxAccounts(given.content) : null;
  const keys = accounts?.map((a) => a.key);
  if (!accounts || accounts.length < 2) return importOne(given, accounts?.[0], keys);
  if (given.part != null) {
    if (!accounts[given.part]) throw badRequest('That account is not in the file.');
    return importOne(given, accounts[given.part], keys);
  }
  const parts = [];
  for (const account of accounts) parts.push(await importOne({ ...given, accountName: undefined }, account, keys));
  const { dashboard } = parts.findLast((p) => p.ok) || {};
  return { ok: !!dashboard, parts: parts.map(({ dashboard: _, ...p }) => p), errors: dashboard ? [] : parts[0].errors, dashboard };
}

/** Add one account's worth of a file. Dropped, chosen or found in Downloads, it comes through here. */
async function importOne({ filename = 'upload.csv', content = '', accountName, signHint, dayFirst, allowDuplicates, into: chosen, newAccount }, ofx, keys = []) {
  const alone = keys.length < 2;
  if (typeof content !== 'string' || !content.trim()) throw badRequest('No file content received.');
  // One of the app's own full backups replaces what is here, so it isn't
  // added like a statement: the page is told what it holds, and asks.
  const backup = readBackup(content);
  if (backup) {
    const problem = backupProblem(backup);
    if (problem) return { ok: false, errors: [problem] };
    return {
      ok: false,
      errors: ['This is a full backup.'],
      backup: { savedAt: backup.exportedAt || null, transactions: backup.transactions.length, accounts: backup.accounts.length },
      here: { transactions: store.rawTransactions.length, accounts: store.accounts.length },
    };
  }
  // Named for the account, not the download: the date a bank stamps into the
  // filename would otherwise make every month's export a new account.
  const sniffed = ofx ? { institution: ofx.institution, accountType: ofx.accountType } : sniffInstitution(content);
  const known = store.state.accounts.flatMap((a) => [a.name, a.originalName].filter(Boolean));
  // The period used to stay in the name. The same file again goes to
  // the account it made then, or every row in it would be counted twice.
  const before = accountNameFromFile(filename, sniffed, { periods: false });
  let accountLabel = accountName || (known.includes(before) ? before
    : sameAccountAsCopy(accountNameFromFile(filename, sniffed), known));
  let accountId = slug(accountLabel, 'imported');
  const numbered = !accountName && !known.includes(accountLabel)
    && (store.accounts.find((a) => goesBy(a, accountLabel) || goesBy(a, before)) || sameNumber(accountLabel, sniffed, store.accounts));
  if (numbered) { accountLabel = numbered.name; accountId = numbered.id; }
  let sure = false;
  if (ofx?.key && !accountName) {
    const account = ofxAccount(ofx, { filename, alone, keys, rows: parseOFX(content, { key: ofx.key }).transactions });
    accountLabel = account.name; accountId = account.id; sure = account.sure;
  }

  // An export from another budgeting app carries categories, notes and tags
  // worth keeping; only fall back to the generic parser when it is not one.
  // Then exports from banks the generic parser reads wrongly (Fidelity).
  const migrated = parseMigration(content, { accountId }) || parseBankExport(content, { accountId, filename, accountName: accountLabel });
  if (migrated?.holdings) return importHoldings(migrated, filename, fileHash(content));
  const read = () => (ofx ? parseOFX(content, { accountId, key: ofx.key }) : parseCSV(content, { accountId, signHint, dayFirst }));
  let parsed = migrated || read();
  // Savings can go a month without a transaction: beside the checking in the
  // same file, or for an account already here, its balance is still worth having.
  const quiet = (!alone || sure) && !parsed.transactions.length && !!parsed.meta?.balance;
  if (parsed.errors?.length && !quiet) return { ok: false, errors: parsed.errors.map((e) => (alone ? e : `${accountLabel}: ${e}`)), meta: parsed.meta };
  if (!parsed.transactions.length && !quiet) {
    return { ok: false, errors: ['No usable transactions were found in that file.'], meta: parsed.meta };
  }

  // A file whose name doesn't say which account it's from. `into` and
  // `newAccount` are the person's answer to being asked.
  // Only the bank's name: "Citi card", or Discover's own "Discover-Statement".
  const bankLabel = accountLabel;
  const unnamed = !migrated && !accountName && !ofx?.key && [accountNameFromFile('', sniffed), sniffed.institution].includes(accountLabel);
  let unsure = false;
  let settled = !!(chosen || newAccount || sure);
  if (!migrated && (chosen || newAccount || unnamed)) {
    let account = null;
    if (chosen) {
      account = store.accounts.find((a) => a.id === chosen);
      if (!account) throw notFound('That account is no longer here.');
    } else if (newAccount) {
      const name = String(newAccount).trim().slice(0, 80);
      if (!name) throw badRequest('Give the account a name.');
      if (store.accounts.some((a) => a.name.toLowerCase() === name.toLowerCase())) throw badRequest(`You already have an account called ${name}.`);
      account = newAccountId(name);
    } else {
      const which = whichAccount({ label: bankLabel, sniffed, accounts: store.accounts, transactions: store.rawTransactions, incoming: parsed.transactions });
      if (which.ask) return { ok: false, errors: [`${filename} doesn't say which account it's from.`], which: { ...which.ask, shops: someShops(parsed.transactions) } };
      account = which.account || null;
      unsure = !!which.unsure;
      settled = !!account && !unsure;
    }
    if (account) {
      accountLabel = account.name;
      if (account.id !== accountId) { accountId = account.id; parsed = read(); }
    }
  }

  return store.mutate(() => {
    const before = store.balanceOf(accountId);
    if (ofx) apartFrom(store.rawTransactions, parsed.transactions);
    // In another currency than the app's, every row says so.
    const currency = parsed.meta?.currency;
    const foreign = currency && currency !== (store.settings.currency || 'USD') ? { currency } : {};
    if (foreign.currency) for (const t of parsed.transactions) t.currency = currency;
    store.keepKnownIds(parsed.transactions);
    // Per account the file fills: Fidelity gives about 90 days at a time, so
    // its downloads are where a hole between files is likeliest, and a
    // Fidelity file names its own accounts rather than the one guessed from
    // the filename.
    const gapIn = (id, name) => {
      const g = importGap(store.rawTransactions.filter((t) => t.accountId === id), parsed.transactions.filter((t) => t.accountId === id));
      return g && { ...g, account: name };
    };
    const gap = migrated
      ? migrated.summary.accounts.map((a) => gapIn(a.id, store.accounts.find((x) => x.id === a.id)?.name || a.name)).find(Boolean) || null
      : importGap(store.rawTransactions.filter((t) => t.accountId === accountId), parsed.transactions);
    // Once it's known to be another card, the same fare on both on one day is
    // two fares: only another kind of file can bring the same row twice.
    const { duplicates, unique } = findNearDuplicates(store.rawTransactions, parsed.transactions, { crossSourceOnly: settled });
    const toAdd = allowDuplicates ? parsed.transactions : unique;

    // A migration can carry several source accounts; each is registered
    // under the name it had in the other app, or the rows would belong to
    // an account that does not exist.
    const groups = migrated
      ? migrated.summary.accounts.map((a) => ({
          account: { id: a.id, name: a.name, type: a.type || 'imported' },
          rows: toAdd.filter((t) => t.accountId === a.id),
        }))
      : [{
          account: {
            id: accountId,
            name: accountLabel,
            type: parsed.meta?.accountType || sniffed.accountType || 'imported',
            // So the next file that doesn't say can be matched to it, whatever
            // it is called by then.
            ...(unnamed ? { bank: bankLabel } : {}),
            ...foreign,
            ...(parsed.meta?.balance ? { balance: parsed.meta.balance.amount, balanceDate: parsed.meta.balance.asOf } : {}),
          },
          rows: toAdd,
        }];

    const result = groups.reduce((acc, g) => {
      const r = store.addTransactions(g.rows, g.account);
      return {
        added: acc.added + r.added,
        updated: acc.updated + r.updated,
        sorted: acc.sorted + r.sorted,
        duplicates: acc.duplicates + r.duplicates,
        addedIds: [...acc.addedIds, ...r.addedIds],
        accountCreated: acc.accountCreated || r.accountCreated,
      };
    }, { added: 0, updated: 0, sorted: 0, duplicates: 0, addedIds: [], accountCreated: false });
    // A file with a running balance keeps the account's balance current,
    // unless an older statement is being imported after a newer one.
    const bal = !migrated && parsed.meta?.balance;
    if (bal) store.updateAccountBalance(accountId, bal.amount, bal.asOf);
    // And the balances through the file say whether anything is missing, here
    // or between it and the files before it.
    const held = store.accounts.find((a) => a.id === accountId);
    if (ofx?.key && held) {
      // One account each: moved out of the wrong one, the next file follows it.
      for (const a of store.accounts) if (a !== held && a.ofx) a.ofx = a.ofx.filter((k) => k !== ofx.key);
      held.ofx = [...new Set([...(held.ofx || []), ofx.key])];
      if (held.type === 'imported' && ofx.accountType) held.type = ofx.accountType;
    }
    const shown = !migrated && parsed.meta?.balances;
    // Going up as money goes out is right for a card and nothing else.
    const onCard = /credit|card/i.test(`${held?.kind || ''} ${held?.type || ''}`);
    if (shown && (!shown.owed || onCard)) store.keepBalances(accountId, shown.list);
    const adds = shown && held?.balances ? addsUp(store.rawTransactions.filter((t) => t.accountId === accountId), held.balances) : null;
    // The balance knows; the dates only guess.
    const known = adds && gap && held.balances[0].from <= gap.from;
    // Under the accounts the rows went to: a Fidelity or Mint file names its
    // own, and logged under the file's name it was listed nowhere and
    // couldn't be undone from Recent imports.
    const into = migrated ? migrated.summary.accounts.map((a) => a.id) : [accountId];
    store.markFileSeen(fileHash(content));
    const entry = store.recordImport({
      filename,
      accountId: into[0] || accountId,
      ...(migrated ? { accountIds: into } : {}),
      added: result.added,
      duplicates: result.duplicates,
      nearDuplicates: duplicates.length,
      addedIds: result.addedIds,
      accountCreated: result.accountCreated,
      undoable: true,
      ...(parsed.meta?.balance && before ? { before } : {}),
      meta: forHistory(parsed.meta),
    });
    // Carry across whatever the other app knew about these rows.
    if (migrated?.txnMeta) {
      for (const [id, meta] of Object.entries(migrated.txnMeta)) {
        try { store.setTransactionMeta(id, meta); } catch { /* row not added */ }
      }
    }
    return {
      ok: true,
      migration: migrated?.summary || null,
      // The name it goes by now: renamed "Joint checking", the next Chase
      // file still reported "1 added to Chase ··1234".
      account: migrated ? null : { id: accountId, name: store.accounts.find((a) => a.id === accountId)?.name || accountLabel, created: result.accountCreated },
      // Nothing in the rows confirms it, so the page offers to move it out.
      elsewhere: unsure && result.added ? { kind: sniffed.accountType === 'credit' ? 'card' : 'account', suggested: nextName(bankLabel, store.accounts) } : null,
      added: result.added,
      duplicates: result.duplicates,
      sorted: result.sorted,
      nearDuplicates: duplicates.slice(0, 20).map((d) => ({
        date: d.incoming.date,
        description: d.incoming.description,
        amount: d.incoming.amount,
        reason: d.reason,
      })),
      nearDuplicateCount: duplicates.length,
      gap: known ? null : gap,
      adds: adds && { ...adds, said: adds.problems.slice(0, 3).map((p) => sayProblem(p, today())) },
      capped: migrated ? null : cappedDownload(parsed.meta, parsed.transactions),
      importId: entry.at,
      meta: forHistory(parsed.meta),
      dashboard: buildDashboard(store),
    };
  });
}

export default {
  'POST /api/import': async (req) => importContent(await readJSON(req)),

  /** A full backup in place of everything here, with Undo in case it was the wrong one. */
  'POST /api/backup/restore': async (req) => {
    const { content = '' } = await readJSON(req);
    const backup = readBackup(String(content));
    if (!backup) throw badRequest("That isn't one of this app's full backups.");
    if (store.state.sample) throw badRequest('Go back to your own books first: this is the sample.');
    return store.mutate(() => {
      const before = structuredClone(store.state);
      const s = store;
      const result = store.restoreBackup(backup);
      const undo = offerUndo(() => { const { revision } = s.state; s.state = before; s.state.revision = revision; });
      return { ok: true, ...result, undo, dashboard: buildDashboard(store) };
    });
  },

  // --- the Downloads folder ------------------------------------------------
  'GET /api/downloads': async () => {
    if (!store.settings.watchDownloads || store.state.sample) return { on: false, files: [] };
    return { on: true, ...await findDownloads(store.state.seenFiles || []) };
  },

  'POST /api/downloads/add': async (req) => {
    if (!store.settings.watchDownloads) throw badRequest('Looking in Downloads is turned off.');
    const { hash, allowDuplicates, into, newAccount, part } = await readJSON(req);
    const file = await readDownload(hash);
    if (!file) throw notFound('That file is no longer in your Downloads folder.');
    return { ...await importContent({ ...file, allowDuplicates, into, newAccount, part }), filename: file.filename };
  },

  /** "Not this one": it stays where it is and isn't offered again. */
  'POST /api/downloads/skip': async (req) => {
    const { hash } = await readJSON(req);
    if (typeof hash !== 'string' || !/^[0-9a-f]{24}$/.test(hash)) throw badRequest('Missing file.');
    return store.mutate(() => { store.markFileSeen(hash); return { ok: true }; });
  },

  'POST /api/import/undo': async (req) => {
    const { importId } = await readJSON(req);
    return store.mutate(() => {
      // With no id, undoImport picks the most recent *reversible* entry.
      if (!importId && !store.state.imports.some((i) => i.undoable && i.addedIds?.length)) {
        throw notFound('There is no import to undo.');
      }
      const result = store.undoImport(importId || null);
      return { ok: true, ...result, dashboard: buildDashboard(store) };
    });
  },

  /**
   * Export.
   *
   * The app's whole claim is that the data is yours and stays on your
   * machine. Without a way to get it out, that claim only goes one way.
   */
  'GET /api/export': async (_req, url) => {
    const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';
    const rows = store.transactions;
    if (format === 'csv') {
      const header = ['date', 'account', 'description', 'merchant', 'category', 'amount', 'currency', 'source', 'pending'];
      const accounts = new Map(store.accounts.map((a) => [a.id, a.name]));
      // The merchant as the app shows it (your name for it, or "Amazon"),
      // not the key it groups by ("AMAZON COM AMZN").
      const body = rows.map(withName).map((t) => [
        t.date, accounts.get(t.accountId) || t.accountId, t.description, t.name || t.merchant,
        t.category, Number(t.amount).toFixed(2), t.currency || store.settings.currency || 'USD',
        t.source || '', t.pending ? 'yes' : '',
      ].map(csvCell).join(','));
      return { format, filename: `transactions-${today()}.csv`, content: [header.join(','), ...body].join('\n'), rows: rows.length };
    }
    return {
      format,
      filename: `stupid-simple-financials-${today()}.json`,
      content: JSON.stringify(store.toBackup(), null, 2),
      rows: store.rawTransactions.length,
    };
  },
};
