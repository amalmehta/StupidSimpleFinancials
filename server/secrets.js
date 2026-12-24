// Encrypted credential files for the sync adapters.
//
// The adapters deliberately own their own files rather than living in the
// store, and that stays true — this only changes how those files are written.
// A provider token is as sensitive as the transactions it fetches, so it gets
// the same key, the same envelope and the same owner-only permissions.
//
// Files written before encryption are read as plaintext and re-sealed the
// next time they are written, so an existing install upgrades itself.

import fs from 'node:fs';
import { isEnvelope, open as openEnvelope, seal, writeFileSecure } from './crypto.js';

let vaultRef = null;

/** Called once at startup. Without it, secrets fall back to plaintext. */
export function useVault(vault) {
  vaultRef = vault;
}

function key() {
  return vaultRef?.unlocked ? vaultRef.key() : null;
}

export function readSecret(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  if (!isEnvelope(raw)) return raw.trim() || null; // legacy plaintext
  const k = key();
  if (!k) return null; // encrypted but locked: absent, not broken
  try {
    return openEnvelope(raw, k).trim() || null;
  } catch {
    console.error(`[secrets] ${file} could not be decrypted — it may belong to a different vault.`);
    return null;
  }
}

export function writeSecret(file, text) {
  const k = key();
  if (!k && vaultRef?.exists()) throw new Error('The app is locked, so this was not saved. Unlock it and try again.');
  writeFileSecure(file, k ? seal(String(text), k, 'secret') : `${text}\n`);
}

/** True when the file exists at all, locked or not — for "is this configured?". */
export function secretExists(file) {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}
