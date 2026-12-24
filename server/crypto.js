// Encryption primitives. Node's own crypto only — the zero-dependency
// property is the best security feature this codebase has, and a cryptography
// package is exactly the dependency you least want to take on trust.
//
// Everything on disk is an authenticated AES-256-GCM envelope, stored as JSON
// so the format stays inspectable and the existing atomic write-and-rename
// still works unchanged.

import crypto from 'node:crypto';
import fs from 'node:fs';

export const ENVELOPE_ALG = 'aes-256-gcm';

// scrypt parameters. ~100ms on a modern laptop, which is the point: it makes
// guessing a passphrase expensive. Stored alongside the salt so they can be
// raised later without locking anyone out of an older vault.
export const KDF = { N: 32768, r: 8, p: 1, keylen: 32 };

export function randomBytes(n) {
  return crypto.randomBytes(n);
}

/** A new random data-encryption key. */
export function newKey() {
  return crypto.randomBytes(32);
}

/** Derive a key from a passphrase. Deliberately slow. */
export function deriveKey(passphrase, salt, params = KDF) {
  return crypto.scryptSync(
    Buffer.from(String(passphrase), 'utf8'),
    Buffer.from(salt, 'base64'),
    params.keylen,
    { N: params.N, r: params.r, p: params.p, maxmem: 256 * 1024 * 1024 },
  );
}

/**
 * Encrypt to a JSON envelope. GCM authenticates the ciphertext, so tampering
 * is detected on decrypt rather than silently producing garbage.
 */
export function seal(plaintext, key, aad = '') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ENVELOPE_ALG, key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  return JSON.stringify({
    ssf: 1,
    alg: ENVELOPE_ALG,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
    ...(aad ? { aad } : {}),
  });
}

/** @throws if the key is wrong or the ciphertext was altered. */
export function open(envelopeText, key) {
  const env = typeof envelopeText === 'string' ? JSON.parse(envelopeText) : envelopeText;
  if (!isEnvelope(env)) throw new Error('Not an encrypted envelope.');
  const decipher = crypto.createDecipheriv(ENVELOPE_ALG, key, Buffer.from(env.iv, 'base64'));
  if (env.aad) decipher.setAAD(Buffer.from(env.aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(env.ct, 'base64')), decipher.final()]).toString('utf8');
}

/**
 * Is this an envelope, or legacy plaintext? Stores written before encryption
 * must still open, so every reader sniffs the format and the writer upgrades
 * them on the next save.
 */
export function isEnvelope(value) {
  const o = typeof value === 'string' ? safeParse(value) : value;
  return !!(o && o.ssf === 1 && o.alg === ENVELOPE_ALG && o.ct && o.iv && o.tag);
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Constant-time comparison, for anything an attacker could probe repeatedly. */
export function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Write a file only the owner can read, atomically.
 *
 * mode on writeFileSync applies only when creating the file, so an existing
 * file keeps whatever permissions it already had — hence the explicit chmod.
 */
export function writeFileSecure(file, contents) {
  const tmp = `${file}.${process.pid}.tmp`;
  // On the disk before the rename: without the flush, a power cut could leave
  // the new name pointing at a file whose contents never arrived.
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, contents);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch { /* some filesystems refuse chmod; the rename already carried it */ }
}

/** A recovery key, shown once at setup. Grouped for transcription by hand. */
export function newRecoveryKey() {
  const raw = crypto.randomBytes(20).toString('base64url').replace(/[-_]/g, '').toUpperCase();
  return (raw + 'ABCDEFGHJKMNPQRS').slice(0, 24).match(/.{1,4}/g).join('-');
}
