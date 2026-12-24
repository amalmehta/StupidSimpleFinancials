// The Settings dialog.
import { $, data, money } from './base.js';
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
    const plain = (n) => Math.round(n || 0).toLocaleString('en-US');
    $('#monthlyIncome').placeholder = a.income > 0 ? `${plain(a.income)}, from your deposits` : 'from your deposits';
    $('#fixedExpensesOverride').placeholder = a.fixedExpenses > 0 && !(data.settings.fixedExpensesOverride > 0) ? `${plain(a.fixedExpenses)}, your 3-month average` : 'your 3-month average';
    $('#savingsTarget').placeholder = a.savingsTargetInferred ? `${plain(a.savingsTarget)}, what you already save` : 'what you already save';
    $('#largePurchaseThreshold').placeholder = `${plain(data.report.largePurchaseThreshold)}, worked out for you`;
  }
  $('#alertsEnabled').checked = !!data.settings.alertsEnabled;
  sayAlerts();
  $('#alertsEnabled').onchange = sayAlerts;
  $('#notifyDesktop').checked = data.settings.notifyChannel === 'desktop';
  $('#notify-test-note').textContent = '';
  const a = data.report.affordability;
  // With no target set, what already goes to savings is held back; say how
  // much, and that 0 means this rather than nothing.
  const seenEl = $('#savings-seen');
  seenEl.hidden = false;
  seenEl.textContent = a.savingsTargetInferred
    ? `Left empty, ${money(a.savingsTarget)} is held back: what you've moved into savings in a typical recent month.`
    : data.settings.savingsTarget > 0 ? 'Set by you. Empty it to go back to what you already move into savings.'
    : 'Left empty, it holds back what you already move into savings each month: none so far.';
  $('#large-hint').textContent = data.settings.largePurchaseThreshold > 0
    ? `Set by you. Empty it to go back to 5% of monthly income, at least $150.`
    : `Left empty, it's ${money(data.report.largePurchaseThreshold)} now: 5% of monthly income, at least $150.`;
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
      ? `Spending money after that: ${money(next)} a month${held ? `, with ${money(held)} put aside` : ''}.`
      : `Spending money: ${money(a.allowance)} a month${a.savingsTarget ? `, with ${money(a.savingsTarget)} put aside for savings` : ''}.`;
    $('#settings-note').textContent = a.provisional
      ? `Only ${a.historyMonths} full month${a.historyMonths === 1 ? '' : 's'} of history — set these for accurate alerts.`
      : a.incomeInferred
        ? `Going by your history: about ${money(a.income)} coming in and ${money(a.fixedExpenses)} on essentials a month. ${allowance}`
        : allowance;
  };
  note();
  $('#savingsTarget').oninput = note;
  settingsBaseline = settingsPatch();
}

$('#open-settings').onclick = () => { fillSettings(); $('#settings-dialog').showModal(); };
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
    `Changed ${list}.${budget ? ' Spending money and alerts now go by the new figures.' : ''}`);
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
