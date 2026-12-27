// Talking to the server: the dashboard, the lists behind it, and keeping a redraw from losing your place.
import { $, data, pendingFiles, setAccountKinds, setCategories, setData, setPendingFiles } from './base.js';
import { gate, showUnlock } from './gate.js';
import { renderAll } from './render.js';
import { addFilesFromOutside } from './accounts.js';

// ------------------------------------------------------------------ fetch
// Three things fetch data: the user's own actions, a 60s notification poll and
// a 5min refresh. Responses can land out of order, and an older dashboard
// arriving late used to overwrite a newer one — so every payload carries the
// sequence number of the request that asked for it, and stale ones are dropped.
export let requestSeq = 0;
export let appliedSeq = -1;
export let inflightLoad = null;

/** The CSRF token the server handed us, echoed back on every mutation. */
export function csrfToken() {
  const match = document.cookie.split(';').map((c) => c.trim()).find((c) => c.startsWith('ssf_csrf='));
  return match ? match.slice('ssf_csrf='.length) : '';
}

export async function api(path, body, { background = false } = {}) {
  const quietly = background ? { 'x-ssf-background': '1' } : {};
  const res = await fetch(path, body
    ? {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken(), ...quietly },
        body: JSON.stringify(body),
      }
    : { headers: quietly });
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error(`Server returned ${res.status} with an unreadable body.`);
  }
  if (res.status === 401 && payload.locked) {
    showUnlock('That session expired. Enter your passphrase to continue.');
    throw new Error('Locked');
  }
  if (!res.ok) throw Object.assign(new Error(payload.error || `Request failed (${res.status})`), { retryAfter: payload.retryAfter });
  return payload;
}

/** Accept a dashboard only if nothing newer has already been applied. */
export function acceptDashboard(dashboard, seq) {
  if (!dashboard) return false;
  if (seq < appliedSeq) return false;
  // The server stamps a revision; an identical one means nothing to redraw.
  if (data && dashboard.revision === data.revision && seq !== 0) {
    appliedSeq = seq;
    return false;
  }
  appliedSeq = seq;
  setData(dashboard);
  renderAll();
  // A file dropped (or opened from Finder) while locked is added once unlocked.
  if (pendingFiles.length) { const files = pendingFiles; setPendingFiles([]); setTimeout(() => addFilesFromOutside(files)); }
  return true;
}

/**
 * The category and account-type lists, fetched once the app is open. They
 * were fetched at startup only when no lock screen showed, so after unlocking
 * with a passphrase, or after choosing how to lock on a first run, they never
 * arrived: the category pickers were empty and a card read "Credit" instead
 * of "Credit card".
 */
export let listsLoaded = null;
export function loadLists() {
  if (!listsLoaded) {
    listsLoaded = Promise.all([
      api('/api/categories').then((r) => { setCategories(r.categories); }),
      api('/api/accounts/kinds').then((r) => { setAccountKinds(r.kinds); }),
    ]).catch(() => { listsLoaded = null; });
  }
  return listsLoaded;
}

/** `background`: a timer asked, so it doesn't count as someone using the app. */
export async function load({ background = false } = {}) {
  // Nothing is fetched while the lock screen is up; the timers keep running
  // so the app resumes on its own the moment it is unlocked.
  if (!$('#gate').hidden) return null;
  // A background refresh should never queue behind another background refresh.
  if (inflightLoad) return inflightLoad;
  const seq = ++requestSeq;
  inflightLoad = loadLists()
    .then(() => api('/api/dashboard', null, { background }))
    .then((d) => { acceptDashboard(d, seq); })
    .finally(() => { inflightLoad = null; });
  return inflightLoad;
}

export function apply(payload) {
  acceptDashboard(payload.dashboard, ++requestSeq);
}

// --------------------------------------------------- render-state retention
// renderAll replaces whole sections of markup. Without this, every background
// refresh collapsed any open disclosure and threw away the scroll position.
export function captureUiState() {
  const open = [...document.querySelectorAll('details')]
    .map((d, i) => (d.open ? (d.dataset.key || `d${i}`) : null))
    .filter(Boolean);
  return { open: new Set(open), scrollY: window.scrollY, focus: document.activeElement?.id || null };
}

export function restoreUiState(snapshot) {
  [...document.querySelectorAll('details')].forEach((d, i) => {
    if (snapshot.open.has(d.dataset.key || `d${i}`)) d.open = true;
  });
  if (snapshot.scrollY && Math.abs(window.scrollY - snapshot.scrollY) > 2) {
    window.scrollTo({ top: snapshot.scrollY });
  }
  if (snapshot.focus) document.getElementById(snapshot.focus)?.focus();
}
