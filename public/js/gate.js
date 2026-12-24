// The lock screen: first run, the passphrase, the recovery key.
import { viewFromHash } from '../views.js';
import { $, data, esc, money, setData } from './base.js';
import { api, load } from './load.js';
import { dockBadge } from './render.js';
import { setView, toast } from './notifications.js';
import { renderProfiles } from './reports.js';

// ------------------------------------------------------------------- gate
// The app will not show a number until the vault is open. Everything below
// runs only after auth/status says we are through.
export const gate = {
  el: () => $('#gate'),
  show(title, text) {
    $('#gate-title').textContent = title;
    $('#gate-text').textContent = text;
    $('#gate-error').textContent = '';
    gate.el().hidden = false;
  },
  hide() { gate.el().hidden = true; },
  error(msg) { $('#gate-error').textContent = msg; },
};

export async function authStatus() {
  const res = await fetch('/api/auth/status');
  const status = await res.json();
  // The Lock control only makes sense once a passphrase exists, and that can
  // happen after boot, so this is refreshed on every status read.
  $('#lock-now').hidden = status.mode !== 'passphrase';
  return status;
}

/**
 * Past the lock screen, open where the link points or where you were last.
 * Only a start with no lock screen did this: unlocking always landed on the
 * Overview, under an address still reading #reports.
 */
export async function openApp() {
  await load();
  setView(startView());
  renderProfiles();
}

/** The section a link names, or the one you were last on. */
export function startView() {
  let start = viewFromHash(location.hash);
  if (!start) {
    try { start = localStorage.getItem('ssf-view') || 'dashboard'; } catch { start = 'dashboard'; }
  }
  return start;
}

export function showSetup() {
  gate.show('Keep your money private', 'Your bank and card activity is kept here, on this computer, and nowhere else. Choose how it is locked. You can change this later.');
  $('#gate-choices').hidden = false;
  $('#gate-form').hidden = true;
  $('#gate-recovery').hidden = true;

  $('#choose-local').onclick = async () => {
    try {
      await api('/api/auth/setup', { mode: 'local' });
      gate.hide();
      await openApp();
      toast('info', 'All set', 'Your data is locked to this computer. Add a passphrase any time in Accounts & data.');
    } catch (err) { gate.error(err.message); }
  };

  $('#choose-passphrase').onclick = () => {
    gate.show('Choose a passphrase', 'You will type it each time you open the app. Without it, nobody can see your data, even with a copy of the file.');
    $('#gate-choices').hidden = true;
    $('#gate-form').hidden = false;
    $('#gate-pass2').hidden = false;
    $('#gate-submit').textContent = 'Set passphrase';
    $('#gate-pass').autocomplete = 'new-password';
    $('#gate-pass').focus();
    $('#gate-form').onsubmit = async (e) => {
      e.preventDefault();
      const a = $('#gate-pass').value;
      const b = $('#gate-pass2').value;
      if (a !== b) return gate.error('Those two do not match.');
      try {
        const res = await api('/api/auth/setup', { mode: 'passphrase', passphrase: a });
        showRecoveryKey(res.recoveryKey);
      } catch (err) { gate.error(err.message); }
    };
  };
}

export function showRecoveryKey(key) {
  $('#gate-form').hidden = true;
  $('#gate-title').textContent = 'Write this down';
  $('#gate-text').textContent = 'This recovery key is the only way back in if you forget your passphrase. It is shown once, now, and kept nowhere else.';
  const box = $('#gate-recovery');
  box.hidden = false;
  box.className = 'gate-recovery';
  box.innerHTML = `<code>${esc(key)}</code>
    <button class="btn primary" id="recovery-done" style="width:100%">I have written it down</button>`;
  $('#recovery-done').onclick = async () => { gate.hide(); await authStatus(); await openApp(); };
}

export function showUnlock(message) {
  gate.show('Locked', message || 'Enter your passphrase to continue. Your recovery key also works.');
  $('#gate-choices').hidden = true;
  $('#gate-recovery').hidden = true;
  $('#gate-form').hidden = false;
  $('#gate-pass2').hidden = true;
  $('#gate-submit').textContent = 'Unlock';
  $('#gate-pass').autocomplete = 'current-password';
  $('#gate-pass').value = '';
  $('#gate-pass').focus();
  $('#gate-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/unlock', { passphrase: $('#gate-pass').value });
      gate.hide();
      await authStatus();
      await openApp();
    } catch (err) { gate.error(err.message); }
  };
}

$('#lock-now').onclick = async () => {
  await api('/api/auth/lock', {});
  setData(null);
  dockBadge(0);
  showUnlock('Locked. Enter your passphrase to continue.');
};
