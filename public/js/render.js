// Recent activity and the redraw of the whole page.
import { $, choices, CURRENCY, LOCALE, data, dt, esc, money, moneyFormatters, monthName, setCurrency, setLocale } from './base.js';
import { api, apply, captureUiState, restoreUiState } from './load.js';
import { renderCategories, renderFlags, renderHero, renderComingUp, renderSaveCard, renderTrend } from './overview.js';
import { renderAsks } from './asks.js';
import { catIcon } from './icons.js';
import { fillSettings, renderTold } from './settings.js';
import { renderAccounts, renderImportHistory, renderSync } from './accounts.js';
import { announce, currentView, renderView, toast } from './notifications.js';
import { accountLabel, browsedAccounts, joinTransfers, pairNote, transferName } from './browser.js';
import { updateInvestNav } from './reports.js';
import { renderOnboarding } from '../app.js';

// ---------------------------------------------------------- transactions


/** A purchase given back, or the credit that gave it back (matchReturns). */
export const returnNote = (t) => (t.returnedOn
  ? ` · <span title="The same amount came back from this merchant, so it isn't counted as spending">returned ${esc(dt(t.returnedOn))}</span>`
  : t.returnOf
    ? ` · <span title="Counted against the purchase it gives back, in that purchase's month">return of the ${esc(dt(t.returnOf.date))} purchase</span>`
    : t.paidFor && t.paidFor.slice(0, 7) !== t.date.slice(0, 7)
      ? ` · <span title="Comes off what you spent in the month of the trip it pays you back for">counted in ${esc(monthName(t.paidFor.slice(0, 7)))}</span>`
      : '');

export function renderTxns() {
  // Twenty rows (1,280px) repeated the Transactions screen; the latest six, then the way there.
  const rows = joinTransfers(data.recentTransactions).slice(0, 6);
  $('#txn-note').textContent = data.dateRange
    ? `up to ${dt(data.dateRange.to)}`
    : 'no data yet';

  if (!rows.length) {
    $('#txn-body').innerHTML = `<div class="empty"><strong>No transactions yet</strong>Open “Accounts &amp; data” to import a statement.</div>`;
    return;
  }

  // The category is editable in place: rules will always miss some merchant,
  // and the fix belongs here rather than in a source file.
  const picker = (t) => `
    <select class="cat-pick" data-txn="${esc(t.id)}" aria-label="Category for ${esc(t.description)}">
      ${choices(t.category).map((c) =>
        `<option value="${esc(c)}"${c === t.category ? ' selected' : ''}>${esc(c)}</option>`).join('')}
    </select>`;

  $('#txn-body').innerHTML = `<div class="rows">${rows.map((t) => t.joined ? `
    <div class="row with-ico is-transfer">
      ${catIcon('Transfer')}
      <div style="min-width:0">
        <div class="name">${esc(transferName(t))}</div>
        <div class="meta">${esc(dt(t.date))} · from ${esc(accountLabel(t.joined.fromAccount))} · Transfer</div>
      </div>
      <div class="amt transfer" title="Between your own accounts: not spending, not income">${money(Math.abs(t.amount), { cents: true })}</div>
    </div>` : `
    <div class="row with-ico">
      ${catIcon(t.category)}
      <div style="min-width:0">
        <div class="name" title="${esc(t.description)}">${esc(t.name || t.description)}</div>
        <div class="meta">${esc(dt(t.date))} · ${browsedAccounts().length > 1 && accountLabel(t.accountId) ? `<span class="acct">${esc(accountLabel(t.accountId))} · </span>` : ''}${picker(t)}${t.categorySource ? '<span class="tag" style="margin-left:4px">yours</span>' : ''}${returnNote(t)}${pairNote(t)}</div>
      </div>
      <div class="amt" style="color:${t.amount > 0 ? 'var(--ok)' : 'inherit'}">
        ${t.amount > 0 ? '+' : ''}${money(t.amount, { cents: true, noSign: t.amount > 0 })}
      </div>
    </div>`).join('')}</div>
    <div class="card-foot"><button class="linkish" data-go-view="transactions">See all ${data.transactionCount.toLocaleString()} transactions</button></div>`;

  for (const sel of document.querySelectorAll('.cat-pick')) {
    sel.onchange = async () => {
      const id = sel.dataset.txn;
      const category = sel.value;
      sel.disabled = true;
      try {
        const res = await api('/api/transactions/categorize', { id, category });
        apply(res);
        toast('info', 'Recategorized', `Moved to ${category}. Use a rule to apply it to every match.`, null, { undo: res.undo });
      } catch (err) {
        toast('warn', "Couldn't recategorize", err.message);
        sel.disabled = false;
      }
    };
  }
}

/** "1 thing to look at" in the header: "1 flag" was the app's word, not yours. */
/** The next five years of months for a goal's "by when": ["2027-01", "Jan 2027"]. */
export function goalMonths(asOf) {
  const [y, m] = String(asOf || new Date().toISOString()).slice(0, 7).split('-').map(Number);
  const out = [];
  for (let i = 1; i <= 60; i++) {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    const v = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    out.push([v, d.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })]);
  }
  return out;
}

/**
 * In the Mac app, the things to look at as a number on the Dock icon, the way
 * Mail shows unread mail; cleared when locked. Anywhere else, nothing.
 */
export function dockBadge(n) {
  window.webkit?.messageHandlers?.ssf?.postMessage({ type: 'badge', count: n });
}

export function flagCount(n) {
  return n ? `${n} thing${n === 1 ? '' : 's'} to look at` : 'nothing to look at';
}

/** Nothing imported and no account added by hand: a first run. */
export const nothingYet = () => !data.transactionCount && data.mode !== 'demo' && !data.accounts.length;
export const ADD_FIRST = '<button class="linkish" data-open-accounts>Add a download from your bank</button>';

export function renderSubtitle() {
  const r = data.report;
  // Before anything is imported, "0 accounts · December to date · nothing
  // flagged" describes a month the app has seen none of.
  if (nothingYet()) {
    $('#subtitle').textContent = 'nothing imported yet';
    $('#subtitle').title = '';
    dockBadge(0);
    return;
  }
  const toLookAt = data.alerts.filter((a) => !a.dismissed && !a.inCleanup).length;
  // Made-up books never put a number on the Dock.
  dockBadge(data.mode === 'demo' || data.sample ? 0 : toLookAt);
  const parts = [
    data.mode === 'demo' ? 'demo data' : `${data.accounts.length} account${data.accounts.length === 1 ? '' : 's'}`,
    `${r.monthLabel} to date`,
    flagCount(toLookAt),
    data.bloat.totals.identifiedAnnual > 0 ? `${money(data.bloat.totals.identifiedAnnual)}/yr to cut` : null,
  ].filter(Boolean);
  // Under the name, only whose books these are: the month and what to look at
  // are said on the page. The rest is there on hover.
  $('#subtitle').textContent = parts[0];
  $('#subtitle').title = parts.join(' · ');
}

let sampleShown;
/** Made-up books are said to be made up, on every page, with the way out. */
export function renderSampleBanner() {
  const el = $('#sample-banner');
  // Into the sample or out of it, the picker of whose books are open follows:
  // it went on saying "Sample data" over your own.
  if (sampleShown !== undefined && sampleShown !== !!data.sample) import('./reports.js').then((m) => m.renderProfiles());
  sampleShown = !!data.sample;
  if (!data.sample) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `
    <p><strong>You're looking at sample data.</strong> Your own books are untouched.</p>
    <button class="btn" id="sample-close">Back to my own</button>`;
  $('#sample-close').onclick = async () => {
    try { apply(await api('/api/sample/close', {})); } catch (err) { toast('warn', 'Could not switch back', err.message); }
  };
}

export function renderRecovery() {
  const el = $('#recovery-banner');
  const r = data.recovery;
  const foreign = data.report?.excludedForeign;
  if (!r && foreign) {
    el.hidden = false;
    el.innerHTML = `
      <div class="card-head"><h2>${foreign.count} transaction${foreign.count === 1 ? '' : 's'} left out of the totals</h2></div>
      <p style="margin:0;font-size:13.5px;color:var(--muted)">
        ${esc(foreign.currencies.join(', '))} ${foreign.currencies.length === 1 ? 'is' : 'are'} not
        ${esc(data.report.currency)}, and amounts are not converted. Counting them would make every
        figure on this page wrong, so they are excluded rather than mixed in.
      </p>`;
    return;
  }
  if (!r) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `
    <div class="card-head"><h2>Your data file was damaged</h2></div>
    <p style="margin:0;font-size:13.5px;color:var(--muted)">
      ${esc(r.reason)}.
      ${r.restoredFrom
        ? `Restored ${r.transactionsRecovered.toLocaleString()} transactions from the most recent backup.`
        : 'No usable backup was found, so the app started empty.'}
      The damaged file was kept at <code>${esc(String(r.quarantined).split('/').pop())}</code>. Nothing was deleted.
    </p>`;
}

/**
 * A throw inside any render function used to leave the last good markup on
 * screen with no sign that anything had failed — the numbers simply stopped
 * being true. Now it says so.
 */
export function showFailure(what, err) {
  console.error(what, err);
  const banner = $('#failure-banner');
  if (!banner) return;
  banner.hidden = false;
  banner.innerHTML = `
    <div class="card-head"><h2>Something stopped working</h2></div>
    <p style="margin:0 0 10px;font-size:13.5px;color:var(--muted)">
      ${esc(what)}: ${esc(err?.message || String(err))}.
      What is on screen may be out of date.
    </p>
    <button class="btn primary" id="failure-reload">Reload</button>`;
  const reload = $('#failure-reload');
  if (reload) reload.onclick = () => location.reload();
  announce('Something stopped working. The page may be out of date.', true);
}

window.addEventListener('error', (e) => {
  // The browser's note that a size it was watching changed twice in one frame,
  // as when a window is dragged wider. Nothing failed and nothing is out of date.
  if (/^ResizeObserver loop/.test(e.message || '')) return;
  showFailure('Unexpected error', e.error || e);
});
window.addEventListener('unhandledrejection', (e) => showFailure('Unexpected error', e.reason));

export function renderAll() {
  try {
    renderAllInner();
  } catch (err) {
    showFailure('The page could not be redrawn', err);
  }
}

let overviewBehind = false;

/** The Overview's cards, drawn now. */
export function renderOverview() {
  overviewBehind = false;
  renderHero();
  renderAsks();
  renderFlags();
  renderCategories();
  renderComingUp();
  renderSaveCard();
  renderTrend();
  renderTxns();
}

/** Opening the Overview after a refresh elsewhere: draw what changed meanwhile. */
export function overviewIfBehind() {
  if (overviewBehind && data) renderOverview();
}

export function renderAllInner() {
  const ui = captureUiState();
  if (data.settings?.currency) setCurrency(data.settings.currency);
  if (data.settings?.locale) setLocale(data.settings.locale);
  moneyFormatters.clear();
  // The sign shown at the start of every money box, so "2400" reads as $2,400.
  const sign = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: CURRENCY }).formatToParts(1).find((p) => p.type === 'currency')?.value || CURRENCY;
  document.documentElement.style.setProperty('--cur', JSON.stringify(sign));
  renderSampleBanner();
  renderRecovery();
  renderSubtitle();
  // Shown before it is drawn: a chart takes the width of its card, and the
  // first download's was drawn while the card was still hidden, so its labels
  // came out too small to read until the window changed.
  document.body.classList.toggle('no-data', !data.everyday);
  // Every refresh (a sync, the 5-minute poll, any change) used to rebuild all
  // nine Overview cards even while you were on Budget or Transactions. Now
  // only the screen in view is drawn; the Overview catches up when you open it.
  if (currentView === 'dashboard') renderOverview();
  else overviewBehind = true;
  // A refresh in the background (a sync, a poll) must not overwrite what
  // someone is typing: Settings fills when it opens, and an account being
  // renamed keeps its form until saved or cancelled.
  if (!$('#settings-dialog').open) fillSettings(); else renderTold();
  if (!document.querySelector('.account-edit')) renderAccounts();
  renderImportHistory();
  renderSync();
  renderOnboarding();
  updateInvestNav();
  renderView();
  restoreUiState(ui);
}
