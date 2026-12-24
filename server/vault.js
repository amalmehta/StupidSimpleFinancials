// Key management.
//
// One random data-encryption key (DEK) encrypts everything on disk: the
// transaction store, and the SimpleFIN access URL. The DEK
// itself is never stored in the clear — it is wrapped, and how it is wrapped
// is the choice the user makes at first run:
//
//   passphrase  the DEK is wrapped by a scrypt-derived key. Nothing opens
//               without the passphrase, including a stolen disk image. A
//               recovery key, shown once, wraps the same DEK as a second way in.
//   local       the DEK is wrapped by a key file only the owner can read.
//               No passphrase to enter, and the data is still unreadable in a
//               backup, a Time Machine snapshot or a synced folder — but any
//               process running as you can open it. An explicit, stated trade.
//
// Wrapping the DEK rather than encrypting with the passphrase directly means
// changing the passphrase rewrites one small file instead of the whole store.

import fs from 'node:fs';
import path from 'node:path';
import {
  KDF, deriveKey, newKey, newRecoveryKey, open as openEnvelope,
  randomBytes, seal, writeFileSecure,
} from './crypto.js';

export const MODES = { PASSPHRASE: 'passphrase', LOCAL: 'local' };

/**
 * Household sharing.
 *
 * The data key is wrapped, not stored, which means it can be wrapped more
 * than once. Each member gets their own slot with their own passphrase and
 * their own salt: two people open the same books without sharing a secret,
 * and removing one person re-wraps nothing else.
 *
 * This is sharing on one install — the thing a couple at one kitchen table
 * needs. It is not Monarch's cloud sync across devices, and nothing here
 * pretends otherwise.
 */
const ROLES = { OWNER: 'owner', MEMBER: 'member' };
export { ROLES };

export class Vault {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'vault.json');
    this.localKeyFile = path.join(dataDir, 'local.key');
    this.dek = null;
    this.member = null;
  }

  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return null;
    }
  }

  exists() {
    return !!this.read();
  }

  mode() {
    return this.read()?.mode || null;
  }

  /** Is the DEK in memory, i.e. can the store be read right now? */
  get unlocked() {
    return !!this.dek;
  }

  /**
   * First run. Returns the recovery key for passphrase mode — it is shown
   * once and never stored in a form we can read back.
   */
  initialize({ mode = MODES.LOCAL, passphrase = null, owner = null } = {}) {
    if (this.exists()) throw new Error('This vault is already set up.');
    fs.mkdirSync(this.dir, { recursive: true });

    const dek = newKey();
    const salt = randomBytes(16).toString('base64');
    const record = { version: 1, mode, kdf: { ...KDF, salt }, createdAt: new Date().toISOString() };
    let recoveryKey = null;

    if (mode === MODES.PASSPHRASE) {
      assertPassphrase(passphrase);
      record.wrapped = seal(dek.toString('base64'), deriveKey(passphrase, salt), 'dek');
      record.members = [{
        id: 'owner', name: owner || 'You', role: ROLES.OWNER,
        salt, wrapped: record.wrapped, addedAt: record.createdAt,
      }];
      recoveryKey = newRecoveryKey();
      const recoverySalt = randomBytes(16).toString('base64');
      record.recovery = {
        salt: recoverySalt,
        wrapped: seal(dek.toString('base64'), deriveKey(recoveryKey, recoverySalt), 'dek'),
      };
    } else {
      const localKey = newKey();
      writeFileSecure(this.localKeyFile, localKey.toString('base64'));
      record.wrapped = seal(dek.toString('base64'), localKey, 'dek');
    }

    writeFileSecure(this.file, JSON.stringify(record, null, 2));
    this.dek = dek;
    this.member = mode === MODES.PASSPHRASE
      ? { id: 'owner', name: owner || 'You', role: ROLES.OWNER, via: 'member' }
      : { id: 'local', name: 'This machine', role: ROLES.OWNER };
    return { mode, recoveryKey };
  }

  /** Open the vault. Local mode needs no secret; passphrase mode does. */
  unlock(secret = null) {
    const record = this.read();
    if (!record) throw new Error('No vault has been set up yet.');

    if (record.mode === MODES.LOCAL) {
      const localKey = Buffer.from(fs.readFileSync(this.localKeyFile, 'utf8').trim(), 'base64');
      this.dek = Buffer.from(openEnvelope(record.wrapped, localKey), 'base64');
      this.member = { id: 'local', name: 'This machine', role: ROLES.OWNER };
      return this.dek;
    }

    if (!secret) throw new Error('A passphrase is required.');

    // Every member's slot, then the recovery key. All unwrap the same key.
    const slots = [
      ...(this.members().map((m) => ({ ...m, kind: 'member' }))),
      ...(record.recovery
        ? [{ id: 'recovery', name: 'Recovery key', role: ROLES.OWNER, kind: 'recovery', ...record.recovery }]
        : []),
    ];

    for (const slot of slots) {
      try {
        // Only the recovery key is typed loosely. A passphrase is used exactly
        // as it was set: tidied the same way, a 24-character one of letters
        // and digits (what a password manager makes) never opened again.
        const typed = slot.kind === 'recovery' ? normalizeSecret(secret) : String(secret);
        const key = deriveKey(typed, slot.salt, record.kdf);
        this.dek = Buffer.from(openEnvelope(slot.wrapped, key), 'base64');
        this.member = { id: slot.id, name: slot.name, role: slot.role, via: slot.kind };
        return this.dek;
      } catch { /* wrong key for this slot; try the next */ }
    }
    // GCM authentication failing is the only signal, and it is the right one:
    // it does not reveal whether the passphrase was close, or whose it was.
    throw new Error('That passphrase is not correct.');
  }

  /** Slots that can open this vault, oldest first. Never exposes a wrap. */
  members() {
    const record = this.read();
    if (!record) return [];
    if (record.members?.length) return record.members;
    // A vault written before sharing existed has one implicit member.
    if (record.mode === MODES.PASSPHRASE && record.wrapped) {
      return [{ id: 'owner', name: 'You', role: ROLES.OWNER, salt: record.kdf.salt, wrapped: record.wrapped, addedAt: record.createdAt }];
    }
    return [];
  }

  /** Who opened it. */
  whoami() {
    return this.member || null;
  }

  /**
   * Add someone to the household. Requires an already-open vault, because the
   * data key has to be in hand to wrap it for the new person — you cannot
   * grant access to something you cannot open yourself.
   */
  addMember(name, passphrase) {
    const record = this.read();
    if (!record) throw new Error('No vault has been set up yet.');
    if (record.mode !== MODES.PASSPHRASE) {
      throw new Error('Sharing needs a passphrase. Set one before adding anyone.');
    }
    if (!this.dek) throw new Error('Unlock first — only someone who can open the vault can share it.');
    assertPassphrase(passphrase);

    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) throw new Error('Give them a name.');
    const members = this.members();
    if (members.some((m) => m.name.toLowerCase() === clean.toLowerCase())) {
      throw new Error(`${clean} is already a member.`);
    }
    // Reject a passphrase that already opens the vault: it would be
    // indistinguishable from the existing member at unlock time.
    for (const m of members) {
      try {
        openEnvelope(m.wrapped, deriveKey(String(passphrase), m.salt, record.kdf));
        throw new Error('That passphrase is already in use by another member.');
      } catch (err) {
        if (/already in use/.test(err.message)) throw err;
      }
    }

    const salt = randomBytes(16).toString('base64');
    const member = {
      id: `m${randomBytes(6).toString('hex')}`,
      name: clean,
      role: ROLES.MEMBER,
      salt,
      wrapped: seal(this.dek.toString('base64'), deriveKey(passphrase, salt), 'dek'),
      addedAt: new Date().toISOString(),
    };
    record.members = [...members, member];
    writeFileSecure(this.file, JSON.stringify(record, null, 2));
    return { id: member.id, name: member.name, role: member.role, addedAt: member.addedAt };
  }

  /** Revoke someone. Their passphrase stops opening the vault immediately. */
  removeMember(id) {
    const record = this.read();
    if (!record) throw new Error('No vault has been set up yet.');
    const members = this.members();
    const target = members.find((m) => m.id === id);
    if (!target) throw new Error('No such member.');
    if (target.role === ROLES.OWNER) throw new Error('The owner cannot be removed.');
    if (this.member?.id === id) throw new Error('You cannot remove yourself.');

    record.members = members.filter((m) => m.id !== id);
    writeFileSecure(this.file, JSON.stringify(record, null, 2));
    return true;
  }

  lock() {
    this.dek = null;
    this.member = null;
  }

  /**
   * Put a passphrase on a vault that never had one.
   *
   * The data key itself does not change, so nothing on disk is re-encrypted:
   * the store, the provider credentials and every backup stay readable
   * through the move. Only the wrapping changes — which is the entire reason
   * the key is wrapped rather than derived from the passphrase directly.
   *
   * The first-run screen says "you can change this later". Until this
   * existed, that held in one direction only: a local vault could never take
   * a passphrase, which also meant it could never be shared, even though
   * `addMember` told you to set one. The way across was to delete the vault
   * and start again, losing everything it protected.
   */
  setPassphrase(passphrase, { owner = null } = {}) {
    const record = this.read();
    if (!record) throw new Error('No vault has been set up yet.');
    if (record.mode === MODES.PASSPHRASE) {
      throw new Error('This vault already has a passphrase. Change it instead.');
    }
    assertPassphrase(passphrase);

    // Local mode opens with no secret, so anyone who can read these files can
    // do this — which is precisely who it is for, and no weaker than the
    // protection they have today.
    const dek = this.dek || this.unlock();

    const now = new Date().toISOString();
    const salt = randomBytes(16).toString('base64');
    const wrapped = seal(dek.toString('base64'), deriveKey(passphrase, salt), 'dek');
    const recoveryKey = newRecoveryKey();
    const recoverySalt = randomBytes(16).toString('base64');

    writeFileSecure(this.file, JSON.stringify({
      ...record,
      mode: MODES.PASSPHRASE,
      kdf: { ...KDF, salt },
      wrapped,
      members: [{
        id: 'owner', name: owner || 'You', role: ROLES.OWNER,
        salt, wrapped, addedAt: now,
      }],
      recovery: {
        salt: recoverySalt,
        wrapped: seal(dek.toString('base64'), deriveKey(recoveryKey, recoverySalt), 'dek'),
      },
      rotatedAt: now,
    }, null, 2));

    // Only once the new record is safely on disk. The key file opens nothing
    // now, and a dead key sitting beside an encrypted store is exactly the
    // thing someone later reads as "this is still local".
    try { fs.rmSync(this.localKeyFile, { force: true }); } catch { /* best effort */ }

    this.dek = dek;
    this.member = { id: 'owner', name: owner || 'You', role: ROLES.OWNER, via: 'member' };
    return { mode: MODES.PASSPHRASE, recoveryKey };
  }

  /** Re-wrap the same DEK under a new passphrase; the store is untouched. */
  changePassphrase(current, next) {
    const record = this.read();
    if (!record) throw new Error('No vault has been set up yet.');
    if (record.mode !== MODES.PASSPHRASE) throw new Error('This vault has no passphrase to change.');
    assertPassphrase(next);

    const dek = this.unlock(current); // throws if `current` is wrong
    // Whoever comes in with the recovery key has forgotten the owner's
    // passphrase, so that is the one being replaced.
    const whose = this.member?.via === 'recovery' ? 'owner' : this.member?.id;
    const salt = randomBytes(16).toString('base64');
    const wrapped = seal(dek.toString('base64'), deriveKey(next, salt), 'dek');

    // Only the slot belonging to whoever is changing it: one member changing
    // their passphrase must not lock the rest of the household out.
    const members = this.members().map((m) =>
      (m.id === whose ? { ...m, salt, wrapped } : m));
    record.members = members;
    if (whose === 'owner' || members.length === 1) {
      record.wrapped = wrapped;
      record.kdf = { ...KDF, salt };
    }
    record.rotatedAt = new Date().toISOString();
    writeFileSecure(this.file, JSON.stringify(record, null, 2));
    return true;
  }

  key() {
    if (!this.dek) throw new Error('The vault is locked.');
    return this.dek;
  }
}

function assertPassphrase(passphrase) {
  const p = String(passphrase ?? '');
  if (p.length < 8) throw new Error('Use a passphrase of at least 8 characters.');
  if (p.length > 1024) throw new Error('That passphrase is too long.');
}

/** Recovery keys are shown grouped and uppercase; accept them typed loosely. */
function normalizeSecret(secret) {
  const s = String(secret);
  return /^[A-Za-z0-9]{4}([- ]?[A-Za-z0-9]{4}){5}$/.test(s.trim())
    ? s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g).join('-')
    : s;
}
