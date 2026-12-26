// First run, unlocking, locking, and changing the passphrase.

import { vault, store, HttpError, badRequest, conflict, readJSON, undos } from '../context.js';
import { resetDashboardCache } from '../dashboard.js';
import { MODES } from '../vault.js';
import {
  authState, clearSessionCookie, createSession, ensureCsrf, limiter, sessions, setSessionCookie,
} from '../session.js';

export default {
  'GET /api/auth/status': async (req, _url, res) => {
    const csrf = ensureCsrf(req, res);
    return { ...authState(req), csrf };
  },

  'POST /api/auth/setup': async (req, _url, res) => {
    if (vault.exists()) throw conflict('This vault is already set up.');
    const { mode, passphrase } = await readJSON(req);
    let result;
    try {
      result = vault.initialize({
        mode: mode === MODES.PASSPHRASE ? MODES.PASSPHRASE : MODES.LOCAL,
        passphrase,
      });
    } catch (err) {
      throw badRequest(err.message);
    }
    store.load(); // the vault is open now, so the store can finally be read
    if (result.mode === MODES.PASSPHRASE) setSessionCookie(res, createSession());
    ensureCsrf(req, res);
    // The recovery key is returned exactly once and never stored readably.
    return { ok: true, mode: result.mode, recoveryKey: result.recoveryKey };
  },

  'POST /api/auth/unlock': async (req, _url, res) => {
    if (!vault.exists()) throw conflict('No vault has been set up yet.');
    const { passphrase } = await readJSON(req);
    try {
      vault.unlock(passphrase);
    } catch (err) {
      // Deliberately slow and vague: this is the one endpoint worth guessing at.
      await new Promise((r) => setTimeout(r, 400));
      throw new HttpError(401, err.message);
    }
    store.load();
    limiter.clear(`unlock:${req.socket.remoteAddress || 'local'}`);
    setSessionCookie(res, createSession());
    ensureCsrf(req, res);
    return { ok: true, ...authState({ headers: {} }) };
  },

  'POST /api/auth/lock': async (req, _url, res) => {
    sessions.clear();
    undos.clear(); // the books are closed; nothing kept for them should outlive that
    if (vault.mode() === MODES.PASSPHRASE) {
      store.flush();
      vault.lock();
      store.close();
      resetDashboardCache();
    }
    clearSessionCookie(res);
    return { ok: true };
  },

  'POST /api/auth/passphrase': async (req, _url, res) => {
    const { current, next } = await readJSON(req);

    // A vault with no passphrase is being given one, which is a different
    // thing from changing one: there is no `current` to check, a recovery
    // key has to be minted, and the session rules change underneath the
    // caller. It also gets a new data key, so everything is re-encrypted;
    // changing a passphrase later only re-wraps that key.
    //
    // Local mode has no login, so this needs no credential. That is not a
    // new weakness: anything running as you could already read these files,
    // and could already delete them.
    if (vault.mode() === MODES.LOCAL) {
      let result;
      try {
        result = vault.setPassphrase(next);
      } catch (err) {
        throw badRequest(err.message);
      }
      // Local mode needed no session; passphrase mode does. Without this the
      // caller is locked out of the app the instant it finishes securing it.
      sessions.clear();
      setSessionCookie(res, createSession());
      return { ok: true, mode: result.mode, recoveryKey: result.recoveryKey };
    }

    try {
      vault.changePassphrase(current, next);
    } catch (err) {
      throw badRequest(err.message);
    }
    sessions.clear();
    return { ok: true };
  },
};
