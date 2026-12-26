// The lock screen: first run, the passphrase, the recovery key.
import { viewFromHash } from '../views.js';
import { $, data, esc, setData } from './base.js';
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
  $('#trust-said').textContent = status.mode === 'passphrase' ? 'Locked with a passphrase' : 'Encrypted, no passphrase';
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
  gate.show('Keep your money private', 'Your bank and card activity is encrypted and kept on this computer. Choose how it opens. You can add a passphrase later.');
  $('#gate-choices').hidden = false;
  $('#gate-form').hidden = true;
  $('#gate-recovery').hidden = true;

  $('#choose-local').onclick = async () => {
    try {
      await api('/api/auth/setup', { mode: 'local' });
      gate.hide();
      await openApp();
      toast('info', 'All set', 'Your data is encrypted on this computer. Add a passphrase any time in Accounts & data.');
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

// ------------------------------------------------------------ protection
const line = (paths) => `<svg class="line-ico" viewBox="0 0 20 20" aria-hidden="true">${paths}</svg>`;

/**
 * How the data here is protected, as it stands for these books: never "locked"
 * when it opens without a passphrase, or "not connected" once a bank is.
 */
$('#open-protection').onclick = async () => {
  const { mode, lockMinutes, olderCopiesOpen } = await authStatus();
  const locked = mode === 'passphrase';
  const synced = data?.simplefin?.connected;
  const rows = [
    ['', '<path d="M10 2.8 4.2 4.9v4.7c0 3.7 2.4 6.2 5.8 7.6 3.4-1.4 5.8-3.9 5.8-7.6V4.9z"/><path d="m7.4 9.9 1.9 1.9 3.4-3.6"/>', 'Encrypted, on this computer',
      'Your accounts and spending are scrambled before they are saved here. There is no account to make, and nobody who made this app can see them.'],
    [locked ? '' : 'open', '<rect x="4" y="8.8" width="12" height="8" rx="2"/><path d="M6.8 8.8V6.4a3.2 3.2 0 0 1 6.4 0v2.4"/>', locked ? 'Locked with your passphrase' : 'Opens without a passphrase',
      locked ? `It opens only with a passphrase or the recovery key, even for someone with a copy of the files.${olderCopiesOpen ? ' One exception: a backup of this computer from before you added your passphrase can still open it.' : ''}${lockMinutes ? ` It locks itself after ${lockMinutes} minutes without use.` : ''}`
        : 'Anyone signed in to this computer as you can open it, and so can someone with a copy of its whole folder, such as a backup of this computer. A passphrase stops both. A backup made before you add one still opens what was in it then.'],
    ['', '<path d="M4 7.4h11.5M12.7 4.6l2.8 2.8-2.8 2.8M16 12.6H4.5M7.3 9.8l-2.8 2.8 2.8 2.8"/>', synced ? 'Connected to SimpleFIN, to read only' : 'Not connected to any bank',
      synced ? 'It fetches new activity for you. Your bank password is never asked for here, and this app can\'t move money.'
        : `It reads only the files you add${data?.settings?.watchDownloads ? ', and looks for bank files in Downloads' : ''}. Your bank password is never asked for here, and this app can't move money.`],
    ['', '<path d="M5 3h6.8L15 6.2V17H5z"/><path d="M8 10.5h4.5M8 13.5h4.5"/>', 'What you save out is yours to look after',
      'A spreadsheet or a full backup is an ordinary file that anyone who has it can read.'],
  ];
  $('#protection-body').innerHTML = rows.map(([kind, art, title, text], i) => `<div class="safe-row ${kind}">${line(art)}<div><h3>${title}</h3><p>${text}</p>${
    i === 1 && !locked ? '<button class="btn primary" id="add-passphrase">Add a passphrase</button>' : ''}</div></div>`).join('');
  if (!locked) {
    $('#add-passphrase').onclick = () => {
      $('#protection-dialog').close();
      $('#open-data').click();
      $('#sect-passphrase').open = true;
      $('#sect-passphrase').scrollIntoView({ block: 'nearest' });
    };
  }
  $('#protection-dialog').showModal();
};
