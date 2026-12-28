// The Settings dialog.
import { $, data, esc, money } from './base.js';
import { api, apply } from './load.js';
import { lookInDownloads, renderFound } from './asks.js';
import { toast } from './notifications.js';
import { renderCurrency, renderHousehold, renderProfiles } from './reports.js';

// -------------------------------------------------------------- settings
export const SETTING_FIELDS = ['monthlyIncome', 'fixedExpensesOverride', 'savingsTarget', 'largePurchaseThreshold'];

// Settings where 0 means "work it out for me". They used to show a 0 and a
// line saying zero meant automatic, a code to learn; now the box is empty and the
// figure the app is using sits in it in grey.
export const AUTO_FIELDS = new Set(['monthlyIncome', 'savingsTarget', 'largePurchaseThreshold']);

export function fillSettings() {
  for (const key of SETTING_FIELDS) {
    const el = $(`#${key}`);
    if (!el) continue;
    const v = data.settings[key];
    el.value = AUTO_FIELDS.has(key) && !(v > 0) ? '' : v ?? '';
  }
  {
    const a = data.report.affordability;
    const plain = (n) => (n > 0 ? Math.round(n).toLocaleString('en-US') : '');
    // The figure in use sits in the empty box, in grey; the line beside it says where it comes from.
    $('#monthlyIncome').placeholder = plain(a.income);
    $('#fixedExpensesOverride').placeholder = data.settings.fixedExpensesOverride > 0 ? '' : plain(a.fixedExpenses);
    $('#savingsTarget').placeholder = a.savingsTargetInferred ? plain(a.savingsTarget) : '';
    $('#largePurchaseThreshold').placeholder = plain(data.report.largePurchaseThreshold);
  }
  $('#alertsEnabled').checked = !!data.settings.alertsEnabled;
  sayAlerts();
  $('#alertsEnabled').onchange = sayAlerts;
  $('#notifyDesktop').checked = data.settings.notifyChannel === 'desktop';
  $('#notify-test-note').textContent = '';
  const a = data.report.affordability;
  $('#large-hint').textContent = data.settings.largePurchaseThreshold > 0
    ? 'Set by you. Empty it to go back to 5% of monthly income, at least $150.'
    : 'Leave it empty for 5% of monthly income, at least $150.';
  // Follows the savings box as it is typed in: after "Hold back $500" the
  // note still read "$3,392, with the $500 you usually save counted as
  // spendable" until Save, saying the opposite of what was just chosen.
  const note = () => {
    const typed = Number($('#savingsTarget').value) || 0;
    const auto = Math.round((a.observedSavings || 0) / 10) * 10;
    const held = typed > 0 ? typed : auto;
    const changed = held !== (a.savingsTarget || 0);
    const next = Math.max(0, (a.income || 0) - (a.fixedExpenses || 0) - held);
    const allowance = changed
      ? `Left for extras after that: ${money(next)} a month${held ? `, with ${money(held)} put aside` : ''}.`
      : `Left for extras: ${money(a.allowance)} a month${a.savingsTarget ? `, with ${money(a.savingsTarget)} put aside for savings` : ''}.`;
    $('#settings-note').textContent = a.provisional
      ? `Only ${a.historyMonths} full month${a.historyMonths === 1 ? '' : 's'} of history so far. Setting these makes the alerts more accurate.`
      : a.incomeInferred
        ? `Going by your history: about ${money(a.income)} coming in and ${money(a.fixedExpenses)} on essentials a month. ${allowance}`
        : allowance;
  };
  note();
  $('#savingsTarget').oninput = note;
  settingsBaseline = settingsPatch();
}

export function openSettings() {
  fillSettings();
  renderTold();
  $('#settings-dialog').showModal();
}
$('#open-settings').onclick = openSettings;

// ---------------------------------------------------- what you've told it
/** How each kind of answer is taken back, and what happens then. */
const FORGET = {
  rule: (t) => ['/api/rules/remove', { id: t.key }, `${t.what} is filed the way it was before you said.`],
  person: (t) => ['/api/people/answer', { key: t.key, category: null }, `${t.what}: you'll be asked again on the Overview.`],
  check: (t) => ['/api/people/answer', { key: t.key, category: null }, `${t.what}: you'll be asked again on the Overview.`],
  move: (t) => ['/api/moves/answer', { key: t.key, moved: null }, `${t.what}: you'll be asked again on the Overview.`],
  card: (t) => ['/api/cards/answer', { merchant: t.key, count: null }, `${t.what}: its bill no longer counts as spending.`],
  bill: (t) => ['/api/bills/not', { merchant: t.key, notBill: false }, `${t.what} can show under Bills again.`],
  name: (t) => ['/api/merchants/alias', { merchant: t.key, name: '' }, `${t.what} goes by the bank's name again.`],
};

/** Your rules and answers, each with a way to take it back. Drawn again when anything changes while Settings is open. */
export async function renderTold() {
  const { told } = await api('/api/told').catch(() => ({ told: [] }));
  $('#sect-told').hidden = !told.length;
  $('#told-said').textContent = told.length === 1 ? '1 thing' : `${told.length} things`;
  $('#told-body').innerHTML = told.map((t, i) => `
      <div class="row">
        <div style="min-width:0"><div class="name wrap">${esc(t.what)}</div>
          <div class="meta">${esc(t.said)}${t.count ? ` · ${t.count.toLocaleString()} transaction${t.count === 1 ? '' : 's'}` : ''}</div></div>
        <button type="button" class="btn tiny" data-forget="${i}" aria-label="Forget that ${esc(t.what)} is ${esc(t.said)}">Forget</button>
      </div>`).join('');
  for (const b of $('#told-body').querySelectorAll('[data-forget]')) {
    b.onclick = async () => {
      const t = told[b.dataset.forget];
      const [path, body, then] = FORGET[t.kind](t);
      b.disabled = true;
      try {
        const res = await api(path, body);
        apply(res);
        toast('info', 'Forgotten', then, null, { undo: res.undo });
      } catch (err) { b.disabled = false; toast('warn', "Couldn't forget that", err.message); }
    };
  }
}
$('#open-data').onclick = () => {
  $('#data-dialog').showModal();
  // Fetched when the dialog opens rather than on every dashboard refresh.
  renderProfiles();
  renderHousehold();
  renderCurrency();
  $('#watchDownloads').checked = !!data.settings.watchDownloads;
  renderFound();
};
$('#watchDownloads').onchange = async () => {
  const on = $('#watchDownloads').checked;
  apply(await api('/api/settings', { watchDownloads: on }));
  await lookInDownloads();
};

$('#notify-test').onclick = async () => {
  const note = $('#notify-test-note');
  note.textContent = 'Sending…';
  try {
    const res = await api('/api/notify/test', {});
    note.textContent = res.ok ? "Sent. If you didn't see it, allow notifications for Script Editor in System Settings." : `It didn't go: ${res.error}`;
  } catch (err) {
    note.textContent = `It didn't go: ${err.message}`;
  }
};

/** Everything the Settings dialog holds, read off the form. */
export function settingsPatch() {
  const patch = {
    alertsEnabled: $('#alertsEnabled').checked,
    notifyChannel: $('#notifyDesktop').checked ? 'desktop' : 'off',
  };
  for (const key of SETTING_FIELDS) {
    const raw = $(`#${key}`).value;
    patch[key] = key === 'fixedExpensesOverride' && raw === '' ? null : Number(raw || 0);
  }
  return patch;
}

// The form as it was when the dialog opened. Save used to say "Budget
// updated" whatever happened, even when nothing had been touched; now it says what changed, or nothing at all.
export let settingsBaseline = {};

export const SETTING_NAMES = {
  monthlyIncome: 'monthly income', fixedExpensesOverride: 'fixed living expenses', savingsTarget: 'savings target',
  largePurchaseThreshold: 'large purchase amount', alertsEnabled: 'alerts', notifyChannel: 'notifications from this computer',
};
export const BUDGET_SETTINGS = new Set(['monthlyIncome', 'fixedExpensesOverride', 'savingsTarget']);

$('#save-settings').onclick = async (e) => {
  e.preventDefault();
  const patch = settingsPatch();
  const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify(settingsBaseline[k]));
  if (!changed.length) {
    $('#settings-dialog').close();
    return;
  }
  apply(await api('/api/settings', patch));
  $('#settings-dialog').close();
  const names = [...new Set(changed.map((k) => SETTING_NAMES[k] || k))];
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  const budget = changed.some((k) => BUDGET_SETTINGS.has(k));
  toast('info', budget ? 'Budget updated' : 'Settings saved',
    `Changed ${list}.${budget ? ' What you have for extras, and alerts, now go by the new figures.' : ''}`);
};

// The line under the switch said "Off, nothing pops up or is sent" with the
// box ticked: it described off whichever way the box stood.
function sayAlerts() {
  const on = $('#alertsEnabled').checked;
  $('#alerts-said').textContent = on
    ? 'On: it pops up while you have the app open.'
    : 'Off: nothing pops up. Things still show under Worth a look.';
  for (const el of ['#notifyDesktop', '#notify-test']) $(el).disabled = !on;
}
