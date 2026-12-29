// Bank files waiting in your Downloads folder.
//
// The weekly routine was: download, find the file, drop it on the app. This
// does the finding. It looks only when you have turned it on, only at the
// top of that one folder, and only offers a file whose contents read as a
// bank's. Nothing is added until you say so.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ofxAccounts } from './ofx.js';
import { parseBankExport } from './banks.js';
import { sniffInstitution } from './csv.js';

const EXTENSIONS = new Set(['.csv', '.ofx', '.qfx']);
const MAX_BYTES = 20_000_000;
const MAX_FILES = 40;          // newest first; nobody is behind by more
export const RECENT_DAYS = 30;

/** SSF_DOWNLOADS_DIR points it elsewhere: the tests, or a browser set to save in another folder. */
export const downloadsDir = () => process.env.SSF_DOWNLOADS_DIR || path.join(os.homedir(), 'Downloads');

export const fileHash = (content) => crypto.createHash('sha256').update(content).digest('hex').slice(0, 24);

/** Whose file it is, or null for a CSV that isn't a bank's. */
export function bankFile(content, filename) {
  try {
    const quicken = /\.(ofx|qfx)$/i.test(filename) && ofxAccounts(content);
    if (quicken) return quicken[0].institution || 'your bank';
    const own = parseBankExport(content, { accountId: 'x', filename, accountName: 'x' });
    if (own && !own.errors?.length) return own.summary?.formatName?.split(' ')[0] || 'Fidelity';
    return sniffInstitution(content)?.institution || sniffInstitution(content)?.name || null;
  } catch {
    return null;
  }
}

// What each file turned out to be, so a poll doesn't read forty files again.
const read = new Map();

/**
 * @param {Iterable<string>} seen  hashes already added, or turned down
 * @returns {Promise<{ok: boolean, reason?: string, files: Array<{name, bank, modified, hash}>}>}
 */
export async function findDownloads(seen = [], { dir = downloadsDir(), now = Date.now() } = {}) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    // macOS answers EPERM when the person, or a past "Don't Allow", said no.
    return { ok: false, reason: err.code === 'EPERM' || err.code === 'EACCES' ? 'blocked' : 'missing', files: [] };
  }
  const known = new Set(seen);
  const recent = [];
  for (const name of names) {
    if (name.startsWith('.') || !EXTENSIONS.has(path.extname(name).toLowerCase())) continue;
    try {
      // lstat: a link planted in Downloads is not followed anywhere else.
      const stat = await fs.lstat(path.join(dir, name));
      if (!stat.isFile() || stat.size > MAX_BYTES || now - stat.mtimeMs > RECENT_DAYS * 86400000) continue;
      recent.push({ name, stat });
    } catch { /* gone between the listing and the look */ }
  }
  recent.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  const files = [];
  for (const { name, stat } of recent.slice(0, MAX_FILES)) {
    const key = `${path.join(dir, name)}|${stat.mtimeMs}|${stat.size}`;
    let found = read.get(key);
    if (!found) {
      try {
        const content = await fs.readFile(path.join(dir, name), 'utf8');
        found = { hash: fileHash(content), bank: bankFile(content, name) };
      } catch { continue; }
      if (read.size > 500) read.clear();
      read.set(key, found);
    }
    // "statement (1).csv" with the same contents is one file, offered once.
    if (!found.bank || known.has(found.hash) || files.some((f) => f.hash === found.hash)) continue;
    files.push({ name, bank: found.bank, modified: new Date(stat.mtimeMs).toISOString(), hash: found.hash });
  }
  return { ok: true, files };
}

/** The contents of one offered file, by hash, so a name can't point elsewhere. */
export async function readDownload(hash, opts = {}) {
  const { files } = await findDownloads([], opts);
  const file = files.find((f) => f.hash === hash);
  if (!file) return null;
  return { filename: file.name, content: await fs.readFile(path.join(opts.dir || downloadsDir(), file.name), 'utf8') };
}
