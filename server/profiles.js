// Profiles: more than one set of books.
//
// Personal and business money should not share a budget, and neither should
// two households using one machine. Each profile is its own store file with
// its own transactions, budgets, accounts and rules — but they share the
// vault, so switching does not mean typing a passphrase again.
//
// Deliberately not: a profile per person. People who share money should
// share a profile and have their own passphrase (see the vault's members);
// a profile is a separate set of books, not a separate login.

import fs from 'node:fs';
import path from 'node:path';

const FILE = 'profiles.json';
export const DEFAULT_PROFILE = { id: 'default', name: 'Personal' };

export class Profiles {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, FILE);
  }

  read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return {
        active: parsed.active || DEFAULT_PROFILE.id,
        list: parsed.list?.length ? parsed.list : [DEFAULT_PROFILE],
      };
    } catch {
      return { active: DEFAULT_PROFILE.id, list: [DEFAULT_PROFILE] };
    }
  }

  write(state) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(state, null, 2), { mode: 0o600 });
    try { fs.chmodSync(this.file, 0o600); } catch { /* best effort */ }
  }

  list() {
    const { list, active } = this.read();
    return list.map((p) => ({ ...p, active: p.id === active }));
  }

  active() {
    const { active, list } = this.read();
    return list.find((p) => p.id === active) || DEFAULT_PROFILE;
  }

  /** The store file for a profile. The default keeps its original name so an
   *  existing install carries on working without being migrated. */
  fileFor(profileId, mode) {
    const base = mode === 'demo' ? 'demo' : 'state';
    return profileId === DEFAULT_PROFILE.id ? `${base}.json` : `${base}-${profileId}.json`;
  }

  create(name) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) throw Object.assign(new Error('A profile needs a name.'), { status: 400 });
    const state = this.read();
    const id = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || `p${Date.now().toString(36)}`;
    if (state.list.some((p) => p.id === id)) {
      throw Object.assign(new Error(`A profile called "${clean}" already exists.`), { status: 409 });
    }
    const profile = { id, name: clean, createdAt: new Date().toISOString() };
    state.list.push(profile);
    this.write(state);
    return profile;
  }

  switchTo(id) {
    const state = this.read();
    if (!state.list.some((p) => p.id === id)) {
      throw Object.assign(new Error('No such profile.'), { status: 404 });
    }
    state.active = id;
    this.write(state);
    return state.list.find((p) => p.id === id);
  }

  remove(id, mode) {
    if (id === DEFAULT_PROFILE.id) {
      throw Object.assign(new Error('The first profile cannot be removed.'), { status: 400 });
    }
    const state = this.read();
    if (!state.list.some((p) => p.id === id)) {
      throw Object.assign(new Error('No such profile.'), { status: 404 });
    }
    state.list = state.list.filter((p) => p.id !== id);
    if (state.active === id) state.active = DEFAULT_PROFILE.id;
    this.write(state);
    // The data file is left on disk. Removing a profile should not be a way
    // to destroy years of records by mistyping a name.
    const orphan = path.join(this.dir, this.fileFor(id, mode));
    return { removed: id, dataKeptAt: fs.existsSync(orphan) ? path.basename(orphan) : null };
  }
}
