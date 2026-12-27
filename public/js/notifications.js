// Notifications, toasts, the ask() dialog, and switching screens.
import { renderSave } from './save.js';
import { hashFor } from '../views.js';
import { $, data, esc, money } from './base.js';
import { api, apply, load } from './load.js';
import { gate } from './gate.js';
import { renderBudget } from './budget.js';
import { renderNetWorth } from './networth.js';
import { browser, loadBrowser, renderBrowser } from './browser.js';
import { renderPortfolio, renderReports } from './reports.js';
import { overviewIfBehind } from './render.js';
import { renderSubs } from './overview.js';

// --------------------------------------------------------- notifications
/** Screen readers get the same information the toast conveys visually. */
export function announce(message, urgent = false) {
  const el = $(urgent ? '#urgent-announcer' : '#announcer');
  if (!el) return;
  // Re-setting identical text does not re-announce, so clear first.
  el.textContent = '';
  requestAnimationFrame(() => { el.textContent = message; });
}

/**
 * Ask before something that can't be taken back, with buttons that say what
 * they do. The browser's confirm() said OK and Cancel, and for SimpleFIN
 * OK meant "delete the synced transactions" while Cancel meant "keep them
 * but disconnect anyway": there was no way to back out.
 * Resolves to the chosen value, or null if the person backed out.
 *
 * With a field it asks for something typed instead (a balance, a note), as
 * the browser's prompt() did in a grey box of its own; a figure that isn't
 * one is said in the dialog, which stays open with what was typed, rather
 * than closing and throwing it away. Resolves to the text, or null.
 */
export function ask({ title, text, choices, cancel = 'Cancel', field = null }) {
  const dlg = $('#ask-dialog');
  $('#ask-title').textContent = title;
  $('#ask-text').textContent = text || '';
  $('#ask-text').hidden = !text;
  const err = $('#ask-error');
  err.hidden = true;
  const slot = $('#ask-field');
  slot.hidden = !field;
  slot.innerHTML = '';
  let input = null;
  if (field) {
    input = document.createElement(field.long ? 'textarea' : 'input');
    if (!field.long) input.type = 'text';
    if (field.money) input.inputMode = 'decimal';
    input.value = field.value ?? '';
    input.placeholder = field.placeholder || '';
    input.maxLength = field.maxLength || 500;
    input.setAttribute('aria-label', field.label || title);
    input.autocomplete = 'off';
    if (field.money) {
      const wrap = document.createElement('span');
      wrap.className = 'cur-field';
      wrap.append(input);
      slot.append(wrap);
    } else slot.append(input);
  }
  const box = $('#ask-choices');
  box.innerHTML = '';
  return new Promise((resolve) => {
    let answer = null;
    const add = (label, cls, value) => {
      const b = document.createElement('button');
      b.className = `btn ${cls}`.trim();
      b.textContent = label;
      b.onclick = () => {
        if (input && value !== null) {
          const problem = field.check?.(input.value) || '';
          if (problem) { err.textContent = problem; err.hidden = false; input.focus(); return; }
          answer = input.value;
        } else answer = value;
        dlg.close();
        resolve(answer);
      };
      box.append(b);
      return b;
    };
    const back = add(cancel, '', null);
    let last = null;
    for (const c of choices) last = add(c.label, c.danger ? 'danger' : c.primary ? 'primary' : '', c.value ?? true);
    if (input && !field.long) input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); last.click(); } };
    // For Escape. The event comes a frame after closing, so one from the last
    // question can arrive while this one is open: that isn't an answer to it.
    dlg.onclose = () => { if (!dlg.open) resolve(answer); };
    dlg.showModal();
    // Focus lands on backing out, so Return or Space never deletes anything;
    // when something is to be typed, on the box.
    if (input) { input.focus(); input.select?.(); } else back.focus();
  });
}

/** "$1,200", "1200.50" or "-40" as a number; NaN for anything else. */
export const typedAmount = (s) => (String(s).trim() === '' ? NaN : Number(String(s).replace(/[$£€,\s]/g, '').replace('\u2212', '-')));

export function toast(severity, title, body, open, { undo } = {}) {
  announce(`${title}. ${body}`, severity === 'critical');
  const el = document.createElement('div');
  el.className = `toast ${severity}`;
  // A popup used to stay nine seconds with no way to close it, over the
  // bottom of a phone screen. A tap anywhere on it, or its ×, closes it now.
  // One about something worth a look also takes you to it.
  // A change also carries Undo: a category changed, rows hidden, a flag
  // dismissed or a budget line removed used to be a toast and no way back.
  el.innerHTML = `<button class="toast-x" aria-label="Close"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button><strong>${esc(title)}</strong><p>${esc(body)}</p>${open ? '<button class="linkish toast-go">See it</button>' : ''}${undo ? '<button class="linkish toast-undo">Undo</button>' : ''}`;
  el.onclick = (e) => {
    el.remove();
    if (undo && e.target.closest('.toast-undo')) { undoChange(undo); return; }
    if (open && !e.target.closest('.toast-x')) open();
  };
  // With a window open, everything outside it is blurred and can't be pressed,
  // Undo included. The messages go inside it, and back out when it closes.
  const over = [...document.querySelectorAll('dialog[open]')].at(-1);
  const box = $('#toasts');
  if (box.parentElement !== (over || document.body)) (over || document.body).append(box);
  over?.addEventListener('close', () => { if (over.contains(box)) document.body.append(box); }, { once: true });
  box.append(el);
  // Long enough to notice a slip and reach for Undo.
  setTimeout(() => el.remove(), undo ? 15000 : 9000);
}

/** Put a change back, then redraw what shows it. */
export async function undoChange(tokens) {
  try {
    for (const token of [tokens].flat()) apply(await api('/api/undo', { token }));
    toast('info', 'Undone', "It's back the way it was.");
    if (currentView === 'transactions') loadBrowser();
  } catch (err) {
    toast('warn', "Couldn't undo that", err.message);
  }
}

export function updateNotifyButton() {
  const btn = $('#notify-toggle');
  const granted = 'Notification' in window && Notification.permission === 'granted';
  const enabled = granted && localStorage.getItem('ssf-notify') !== 'off';
  // "Alerts off" read as if nothing would be flagged, while Worth a look went
  // on flagging. The button is only about pop-ups, so it says that.
  btn.textContent = enabled ? 'Turn off' : 'Turn on';
  btn.setAttribute('aria-label', `${btn.textContent} notifications while the app is open`);
  $('#notify-row').hidden = !('Notification' in window);
  return enabled;
}

$('#notify-toggle').onclick = async () => {
  if (localStorage.getItem('ssf-notify') !== 'off' && Notification.permission === 'granted') {
    localStorage.setItem('ssf-notify', 'off');
  } else {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      toast('warn', 'Alerts stay in the app', "The browser said no to pop-ups. They still show under Worth a look.");
      updateNotifyButton();
      return;
    }
    localStorage.setItem('ssf-notify', 'on');
  }
  updateNotifyButton();
};

export async function poll() {
  if (!$('#gate').hidden) return;
  try {
    const res = await api('/api/notifications/poll', {}, { background: true });
    const canNotify = updateNotifyButton();
    // On a first run everything is new at once. System notifications show the
    // most serious few and summarise the rest, since they reach someone who
    // is not looking at the app.
    const MAX_POPUPS = 3;
    const shown = res.due.slice(0, MAX_POPUPS);
    const rest = res.due.length - shown.length;
    // On the Overview the same thing is drawn under Worth a look as it
    // arrives; a popup on top of it said it twice and, on a phone, covered
    // the bottom of the screen. Elsewhere it pops up and "See it" goes there.
    const inSight = currentView === 'dashboard' && document.visibilityState === 'visible';
    const seeIt = () => { setView('dashboard'); $('#flags-heading')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
    // In the app one popup is plenty: the thing itself when there is one, and
    // a count naming the most serious when there are several. Four stacked
    // popups covered the page they were pointing at.
    if (!inSight && res.due.length === 1) {
      const [a] = res.due;
      toast(a.severity, a.title, a.body, seeIt);
    } else if (!inSight && res.due.length > 1) {
      const [first] = res.due; // the server sends the most serious first
      toast(first.severity, `${res.due.length} new things to look at`, `${first.title}, and ${res.due.length - 1} more.`, seeIt);
    }
    if (canNotify) {
      for (const a of shown) new Notification(a.title, { body: a.body, tag: a.id });
      if (rest > 0) {
        const summary = `${rest} more thing${rest === 1 ? '' : 's'} to look at`;
        new Notification(summary, { body: res.digest, tag: 'ssf-summary' });
      }
    }
    if (res.due.length) await load();
  } catch {
    /* the server may be restarting; the next tick will catch up */
  }
}

/** Shaped placeholders during the first load, instead of an ellipsis. */
export function showSkeletons() {
  const bar = (w) => `<span class="sk" style="width:${w}"></span>`;
  $('#hero').innerHTML = `
    <div class="stat">${bar('22%')}<div style="height:10px"></div>${bar('36%')}
      <div style="height:8px"></div>${bar('82%')}</div>`;
  $('#flags-body').className = '';
  $('#flags-body').innerHTML = Array.from({ length: 3 }, () => `
    <div style="padding:9px 0">${bar('60%')}</div>`).join('');
  for (const id of ['#cat-body', '#trend-body', '#coming-body', '#save-body', '#txn-body']) {
    $(id).innerHTML = Array.from({ length: 4 }, () => `<div style="padding:9px 0">${bar('100%')}</div>`).join('');
  }
}


// ============================================================== views
// One page per job, the way every product in this category works: an
// overview you glance at, a budget you tend, transactions you dig through,
// net worth you check monthly, reports you read occasionally.

export let currentView = 'dashboard';

export function setView(view) {
  currentView = view;
  for (const el of document.querySelectorAll('.view')) {
    el.hidden = el.id !== `view-${view}`;
  }
  for (const b of document.querySelectorAll('.btn.nav')) {
    if (b.dataset.view === view) {
      b.setAttribute('aria-current', 'page');
      // On a phone the tabs scroll sideways; keep the current one in sight.
      b.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    } else b.removeAttribute('aria-current');
  }
  try { localStorage.setItem('ssf-view', view); } catch { /* fine */ }
  if (location.hash.slice(1) !== hashFor(view)) history.replaceState(null, '', `#${hashFor(view)}`);
  renderView();
  window.scrollTo({ top: 0 });
}

document.addEventListener('click', (e) => {
  const go = e.target.closest?.('[data-go-view]');
  if (go) setView(go.dataset.goView);
});

export function renderView() {
  if (!data) return;
  if (currentView === 'dashboard') overviewIfBehind();
  if (currentView === 'budget') renderBudget();
  if (currentView === 'bills') renderSubs();
  if (currentView === 'save') renderSave();
  if (currentView === 'networth') renderNetWorth();
  if (currentView === 'transactions') renderBrowser();
  if (currentView === 'investments') renderPortfolio();
  if (currentView === 'reports') renderReports();
}

// More is a tab that names no section: it opens the menu and leaves the page be.
for (const b of document.querySelectorAll('.btn.nav[data-view]')) {
  b.onclick = () => setView(b.dataset.view);
}
