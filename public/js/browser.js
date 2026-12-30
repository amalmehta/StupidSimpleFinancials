// The Transactions screen.
import { $, CATEGORIES, choices, data, dt, esc, money, monthName } from './base.js';
import { dayText } from '../views.js';
import { catIcon } from './icons.js';
import { api, apply } from './load.js';
import { ADD_FIRST, returnNote } from './render.js';
import { toast } from './notifications.js';
import { spendingCategories } from './asks.js';

// ------------------------------------------------- transaction browser
// Twenty recent rows was never a way to find anything. This is search,
// filter, bulk edit, notes, tags, splitting and manual entry.

export const browser = { q: '', category: '', month: '', account: '', limit: 100, offset: 0, rows: [], total: 0, selected: new Set(), picking: false, filtersOpen: false, months: null, showHidden: false, hiddenCount: 0 };

export async function loadBrowser() {
  const p = new URLSearchParams({ limit: String(browser.limit), offset: String(browser.offset) });
  if (browser.q) p.set('q', browser.q);
  if (browser.category) p.set('category', browser.category);
  if (browser.month) p.set('month', browser.month);
  if (browser.account) p.set('account', browser.account);
  if (browser.showHidden) p.set('hidden', '1');
  const res = await api(`/api/transactions?${p}`);
  browser.rows = res.transactions;
  browser.total = res.total;
  browser.hiddenCount = res.hiddenCount || 0;
  // The last hidden row brought back: back to the ordinary list.
  if (browser.showHidden && !browser.hiddenCount) { browser.showHidden = false; return loadBrowser(); }
  browser.sums = res.sums || null;
  if (res.months) {
    const changed = JSON.stringify(res.months) !== JSON.stringify(browser.months);
    browser.months = res.months;
    if (changed) paintMonthOptions();
  }
  paintBrowser();
}

// Months by name, grouped by year, with how many rows each holds.
export function monthOptions() {
  const months = browser.months
    || [...(data.report?.monthly || [])].reverse().map((m) => ({ key: m.key, label: m.labelLong || m.key }));
  const years = new Map();
  for (const m of months) {
    const y = m.key.slice(0, 4);
    if (!years.has(y)) years.set(y, []);
    years.get(y).push(m);
  }
  // A month linked to from elsewhere stays selectable even before the list loads.
  const known = months.some((m) => m.key === browser.month);
  const extra = browser.month && !known ? `<option value="${esc(browser.month)}" selected>${esc(browser.month)}</option>` : '';
  return `<option value="">All months</option>${extra}${[...years].map(([y, ms]) => `<optgroup label="${esc(y)}">${
    ms.map((m) => `<option value="${esc(m.key)}"${m.key === browser.month ? ' selected' : ''}>${esc(m.label.replace(/ \d{4}$/, ''))}${m.count != null ? ` · ${m.count}` : ''}</option>`).join('')
  }</optgroup>`).join('')}`;
}

export function paintMonthOptions() {
  const sel = $('#bmonth');
  if (sel) sel.innerHTML = monthOptions();
}

// Accounts with rows of their own. With one there is nothing to tell apart;
// with a checking account and the card it pays, "Online Payment, Thank You"
// and "Citi Autopay Payment" are the two sides of one transfer, and the list
// said neither which side was which.
export function browsedAccounts() {
  return (data.accounts || []).filter((a) => a.count > 0);
}
export function accountLabel(id) {
  return (data.accounts || []).find((a) => a.id === id)?.name || (id === 'manual' ? 'Added by hand' : '');
}

/**
 * The two rows of one money move, both on screen, as one: "-$1,483.92 Citi
 * Autopay" and "+$1,483.92 Online Payment" read as money out and money in.
 * The outgoing row leads; ticking it ticks both.
 */
export function joinTransfers(rows) {
  const here = new Map(rows.map((t) => [t.id, t]));
  const out = [];
  for (const t of rows) {
    const other = t.pair && here.get(t.pair.id);
    if (!other) out.push(t);
    // At the outgoing row's place, so its date sits in order; the incoming row folds into it.
    else if (t.amount < 0) out.push({ ...t, joined: { toId: other.id, toAccount: other.accountId, fromAccount: t.accountId } });
  }
  return out;
}

/** "Paid Citi Custom Cash" for a card or loan, "Moved to Fidelity ····5678" for anything else. */
export function transferName(t) {
  const to = (data.accounts || []).find((a) => a.id === t.joined.toAccount);
  const name = to?.name || accountLabel(t.joined.toAccount) || 'another account';
  return /credit|loan|card|mortgage/i.test(`${to?.type || ''} ${to?.kind || ''}`) ? `Paid ${name}` : `Moved to ${name}`;
}

/** For one leg whose partner is off screen: where it went, or came from. */
export function pairNote(t) {
  if (!t.pair || t.joined) return '';
  const other = accountLabel(t.pair.accountId);
  return other ? ` · ${t.amount < 0 ? 'to' : 'from'} ${esc(other)}` : '';
}

export function renderBrowser() {
  const accounts = browsedAccounts();
  if (browser.account && !accounts.some((a) => a.id === browser.account)) browser.account = '';
  // On a phone the three filters and Add took four rows above the first
  // transaction; they wait behind Filter there, and stay open while one is on.
  const on = [browser.category, browser.month, browser.account].filter(Boolean).length;
  const filtersOpen = browser.filtersOpen || on > 0;
  $('#browser-controls').innerHTML = `
    <div class="browser-controls">
      <input type="search" id="bq" placeholder="Name or amount" value="${esc(browser.q)}" aria-label="Search transactions by name, note or amount" title="Searches names, notes and amounts">
      <button class="btn" id="bfilter" aria-controls="bfilters" aria-expanded="${filtersOpen}">Filter${on ? ` · ${on}` : ''}</button>
      <div class="bfilters${filtersOpen ? ' open' : ''}" id="bfilters">
      <select id="bcat" aria-label="Filter by category">
        <option value="">All categories</option>
        ${choices(browser.category).map((c) => `<option value="${esc(c)}"${c === browser.category ? ' selected' : ''}>${esc(c)}</option>`).join('')}
      </select>
      <select id="bmonth" aria-label="Filter by month">${monthOptions()}</select>
      ${accounts.length > 1 ? `<select id="bacct" aria-label="Filter by account">
        <option value="">All accounts</option>
        ${accounts.map((a) => `<option value="${esc(a.id)}"${a.id === browser.account ? ' selected' : ''}>${esc(a.name)} · ${a.count}</option>`).join('')}
      </select>` : ''}
      </div>
      <button class="btn" id="badd" aria-expanded="false" aria-controls="add-form"><span class="add-long">Add transaction</span><span class="add-short" aria-hidden="true">+ Add</span></button>
    </div>
    <form id="add-form" class="add-panel labelled-form" hidden>
      <h3>Add a transaction by hand</h3>
      <label class="field wide"><span>What it was</span><input type="text" id="a-desc" placeholder="e.g. cash at the farmers market" required></label>
      <label class="field"><span>Date</span><input type="date" id="a-date" required></label>
      <label class="field"><span>Money</span><select id="a-dir"><option value="out">Spent</option><option value="in">Received</option></select></label>
      <label class="field"><span>Amount</span><span class="cur-field"><input type="number" id="a-amt" step="0.01" min="0.01" required></span></label>
      <label class="field"><span>Category</span><select id="a-cat">${(CATEGORIES || []).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></label>
      <div class="form-actions"><button class="btn" type="button" id="a-cancel">Cancel</button><button class="btn primary" type="submit">Add it</button></div>
    </form>`;

  $('#bfilter').onclick = () => {
    browser.filtersOpen = !$('#bfilters').classList.contains('open');
    $('#bfilters').classList.toggle('open', browser.filtersOpen);
    $('#bfilter').setAttribute('aria-expanded', String(browser.filtersOpen));
  };
  $('#bq').oninput = debounce(() => { browser.q = $('#bq').value; browser.offset = 0; loadBrowser(); }, 250);
  $('#bcat').onchange = () => { browser.category = $('#bcat').value; browser.offset = 0; loadBrowser(); };
  $('#bmonth').onchange = () => { browser.month = $('#bmonth').value; browser.offset = 0; loadBrowser(); };
  const acct = $('#bacct');
  if (acct) acct.onchange = () => { browser.account = acct.value; browser.offset = 0; loadBrowser(); };
  // Adding by hand sat behind Filter on a phone, where nobody looks for it.
  const showAdd = (open) => {
    const f = $('#add-form');
    f.hidden = !open;
    $('#badd').setAttribute('aria-expanded', String(open));
    if (open) { $('#a-date').value = data.asOf; $('#a-dir').value = 'out'; $('#a-cat').value = 'Other'; $('#a-desc').focus(); } else $('#badd').focus();
  };
  $('#badd').onclick = () => showAdd($('#add-form').hidden);
  $('#a-cancel').onclick = () => showAdd(false);
  // The category follows the direction: the list starts at Income, which a
  // purchase was being filed under unless changed.
  $('#a-dir').onchange = () => {
    const into = $('#a-dir').value === 'in';
    if (into) $('#a-cat').value = 'Income';
    else if ($('#a-cat').value === 'Income') $('#a-cat').value = 'Other';
  };
  $('#add-form').onsubmit = async (e) => {
    e.preventDefault();
    // Read before saving: the save redraws the page, and the toast used to
    // read the emptied box and say "Added · recorded." about nothing.
    const description = $('#a-desc').value.trim();
    const res = await api('/api/transactions/add', {
      date: $('#a-date').value,
      description,
      amount: Math.abs(Number($('#a-amt').value)) * ($('#a-dir').value === 'in' ? 1 : -1),
      category: $('#a-cat').value,
    });
    apply(res);
    $('#add-form').hidden = true;
    toast('info', 'Added', `${description} is in your transactions.`);
    loadBrowser();
  };

  loadBrowser();
}

/**
 * "61 matching · $812.40 out · $25.00 in": which rows, and once anything is
 * filtered, what they add up to across every page. Unfiltered, a two-year
 * total of everything is a number nobody asked for, so it is left off.
 * Where a refund or a return changes what was spent, it leads with spending
 * as the Overview counts it, so December's Shopping opens on the $435.51 the
 * Overview showed: "$435.51 spent, after $45.20 back · $899.99 back for what
 * was bought in November, counted there".
 */
export function browserNote({ total, offset, rows, sums, q, category, month, account }) {
  // Unfiltered, "161 matching" asked "matching what?".
  const filtered = !!(q || category || month || account);
  if (!total) return filtered ? 'nothing matching' : 'none yet';
  const parts = [filtered ? `${total.toLocaleString()} matching` : `${total.toLocaleString()} transaction${total === 1 ? '' : 's'}`];
  if (rows.length < total) parts.push(`showing ${(offset + 1).toLocaleString()}–${(offset + rows.length).toLocaleString()}`);
  const sp = sums?.spending;
  const netted = sp && (sp.back || sp.returnedLater || sp.earlierReturns);
  if (netted && (q || category || month || account)) {
    const year = String(month || '').slice(0, 4);
    const said = (keys) => keys.map((k) => (k.slice(0, 4) === year ? monthName(k).split(' ')[0] : monthName(k))).join(' and ');
    const after = [];
    if (sp.back) after.push(`${money(sp.back, { cents: true })} back`);
    if (sp.returnedLater) after.push(`${money(sp.returnedLater, { cents: true })} returned in ${said(sp.laterMonths)}`);
    parts.push(`${money(sp.spent, { cents: true })} spent${after.length ? `, after ${after.join(' and ')}` : ''}`);
    if (sp.earlierReturns) parts.push(`${money(sp.earlierReturns, { cents: true })} back for what was bought in ${said(sp.earlierMonths)}, counted there`);
    // Pay and transfers among the rows still get their own figures.
    if (sp.only) return parts.join(' · ');
  }
  if (sums && (q || category || month || account) && sums.counted) {
    if (sums.out) parts.push(`${money(sums.out, { cents: true })} out`);
    if (sums.in) parts.push(`${money(sums.in, { cents: true })} in`);
    // What the total leaves out, said where the total is.
    if (sums.otherCurrency) parts.push(`${sums.otherCurrency} in another currency not counted`);
  }
  return parts.join(' · ');
}

export function paintBrowser() {
  const note = browser.showHidden ? `${browser.total.toLocaleString()} hidden from reports` : browserNote(browser);
  const toggle = browser.showHidden
    ? ' · <button class="linkish" id="bhidden">back to all</button>'
    : browser.hiddenCount ? ` · <button class="linkish" id="bhidden">${browser.hiddenCount} hidden</button>` : '';
  const choose = browser.rows.length && !browser.picking && !browser.selected.size ? ' · <button class="linkish" id="bselect">Select</button>' : '';
  // A bill, a shop or a category opens this list already narrowed to it; the
  // way back to everything stands beside the count.
  const filtered = !browser.showHidden && (browser.q || browser.category || browser.month || browser.account);
  const all = filtered && browser.total ? ' · <button class="linkish" id="bshowall">Show everything</button>' : '';
  $('#browser-note').innerHTML = esc(note) + toggle + choose + all;
  const bs = $('#bselect'); if (bs) bs.onclick = () => { browser.picking = true; paintBrowser(); $('#browser-body input[type=checkbox]')?.focus(); };
  const ht = $('#bhidden'); if (ht) ht.onclick = () => {
    browser.showHidden = !browser.showHidden; browser.offset = 0; browser.selected.clear(); loadBrowser();
  };
  const sel = browser.selected;

  // Ticking rows is for changing several at once, so the boxes wait for
  // Select: thirty empty checkboxes down the left were the loudest thing in
  // the list.
  const picking = browser.picking || sel.size > 0;
  const bulk = picking ? `
    <div class="bulkbar">
      <strong>${sel.size ? `${sel.size} selected` : 'Tick the ones to change'}</strong>
      <select id="bulk-cat" aria-label="Recategorize selected"${sel.size ? '' : ' disabled'}>
        <option value="">Recategorize to…</option>
        ${(CATEGORIES || []).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
      </select>
      ${browser.showHidden
        ? `<button class="btn tiny" id="bulk-unhide"${sel.size ? '' : ' disabled'}>Count in reports again</button>`
        : `<button class="btn tiny" id="bulk-hide"${sel.size ? '' : ' disabled'}>Hide from reports</button>`}
      <button class="btn tiny" id="bulk-clear">Done</button>
    </div>` : '';

  const showAccount = browsedAccounts().length > 1 && !browser.account;
  const box = (t, also, label) => (picking
    ? `<input type="checkbox" data-pick="${esc(t.id)}"${also ? ` data-pick-also="${esc(also)}"` : ''}${sel.has(t.id) ? ' checked' : ''} aria-label="Select ${esc(label)}, ${esc(dt(t.date))}">`
    : catIcon(t.joined ? 'Transfer' : t.category));
  // The name is the way to a row's note: tap it, or anywhere on the row.
  const nameButton = (t, label) => `<button class="name" data-note="${esc(t.id)}" title="Rename it or add a note" aria-label="${esc(label)}, ${esc(dt(t.date))}. Rename it or add a note">${esc(label)}</button>`;
  const noteLine = (t) => (t.note ? `<div class="txnote">${esc(t.note)}</div>` : '');
  // What the app has worked out about a shop is asked on its newest row here,
  // where the shop is, rather than in a list of its own above everything.
  const asked = new Set();
  const guessLine = (t) => {
    const g = t.guess;
    if (!g || picking || browser.showHidden || asked.has(g.merchant)) return '';
    asked.add(g.merchant);
    const said = g.moved
      ? `You've moved ${esc(t.name)} to ${esc(g.category)} ${g.moved === 2 ? 'twice' : `${g.moved} times`}. Always do that?`
      : `Looks like ${esc(g.category)}. Is it?`;
    return `<div class="guess">${said} <button class="btn tiny primary" data-guess-yes="${esc(g.merchant)}" data-cat="${esc(g.category)}" data-said="${esc(t.name)}">Yes${g.moved ? ', always' : ''}</button><button class="btn tiny" data-guess-no="${esc(g.merchant)}">No</button></div>`;
  };
  const row = (t) => (t.joined ? `
      <div class="txrow is-transfer${picking ? ' picking' : ''}${t.hidden ? ' is-hidden' : ''}">
        ${box(t, t.joined.toId, transferName(t))}
        <div class="txmain">
          <div class="nameline">${nameButton(t, transferName(t))}</div>
          <div class="meta">from ${esc(accountLabel(t.joined.fromAccount))} · <button class="linkish" data-recat="${esc(t.id)}" title="Change the category">${esc(t.category)}</button></div>
          ${noteLine(t)}
        </div>
        <span class="amt transfer" title="Between your own accounts: not spending, not income">${money(Math.abs(t.amount), { cents: true })}</span>
      </div>` : `
      <div class="txrow${picking ? ' picking' : ''}${t.hidden ? ' is-hidden' : ''}">
        ${box(t, '', t.name || t.description)}
        <div class="txmain">
          <div class="nameline" title="${esc(t.description)}">${nameButton(t, t.name || t.description)}${t.splitOf ? '<span class="tagchip">split</span>' : ''}${(t.tags || []).map((g) => `<span class="tagchip">${esc(g)}</span>`).join('')}</div>
          <div class="meta">${showAccount ? `<span class="acct">${esc(accountLabel(t.accountId))}</span> · ` : ''}${t.splitOf ? esc(t.category) : `<button class="linkish" data-recat="${esc(t.id)}" title="Change the category">${esc(t.category)}</button>`}${returnNote(t)}${pairNote(t)}</div>
          ${noteLine(t)}${guessLine(t)}
        </div>
        <span class="amt" style="color:${t.amount > 0 ? 'var(--ok)' : 'inherit'}">${t.amount > 0 ? '+' : ''}${money(t.amount, { cents: true, noSign: t.amount > 0 })}</span>
      </div>`);
  // One heading a day, with what went out and came in that day. Transfers
  // between your own accounts are neither.
  const days = [];
  for (const t of joinTransfers(browser.rows)) {
    const last = days[days.length - 1];
    if (last && last.date === t.date) last.rows.push(t); else days.push({ date: t.date, rows: [t] });
  }
  const counts = (t) => !t.joined && !t.hidden && !['Transfer', 'Savings'].includes(t.category);
  const dayHead = (d) => {
    const outs = d.rows.filter((t) => counts(t) && t.amount < 0);
    const ins = d.rows.filter((t) => counts(t) && t.amount > 0);
    const out = outs.reduce((n, t) => n - t.amount, 0);
    const got = ins.reduce((n, t) => n + t.amount, 0);
    // A total of one is the row under it said twice ("$116.45 out" over
    // "-$116.45"), so a day sums a side only when there are two to add.
    const bits = [];
    if (outs.length > 1 && out > 0.004) bits.push(`${money(out, { cents: true })} out`);
    if (ins.length > 1 && got > 0.004) bits.push(`+${money(got, { cents: true })} in`);
    return `<h3 class="day-head"><span>${esc(dayText(d.date, data?.asOf))}</span><span class="day-total">${bits.join(' · ')}</span></h3>`;
  };
  $('#browser-body').innerHTML = bulk + (browser.rows.length ? `
    <div>${days.map((d) => `<section class="day">${dayHead(d)}${d.rows.map(row).join('')}</section>`).join('')}</div>
    ${browser.total > browser.limit ? `<div style="display:flex;gap:8px;justify-content:center;margin-top:14px">
      <button class="btn" id="bprev"${browser.offset === 0 ? ' disabled' : ''}>Previous</button>
      <button class="btn" id="bnext"${browser.offset + browser.limit >= browser.total ? ' disabled' : ''}>Next</button>
    </div>` : ''}` : browser.q || browser.category || browser.month || browser.account
      ? '<div class="empty">Nothing matches that. <button class="linkish" id="bclear">Show everything</button></div>'
      : `<div class="empty"><strong>No transactions yet</strong>${ADD_FIRST}, or add one by hand with Add transaction.</div>`);
  for (const clear of document.querySelectorAll('#bclear, #bshowall')) clear.onclick = () => {
    Object.assign(browser, { q: '', category: '', month: '', account: '', offset: 0 });
    for (const id of ['#bq', '#bcat', '#bmonth', '#bacct']) { const el = $(id); if (el) el.value = ''; }
    loadBrowser();
  };

  for (const cb of document.querySelectorAll('[data-pick]')) {
    cb.onchange = () => {
      for (const id of [cb.dataset.pick, cb.dataset.pickAlso].filter(Boolean)) {
        if (cb.checked) sel.add(id); else sel.delete(id);
      }
      paintBrowser();
    };
  }
  for (const btn of document.querySelectorAll('[data-note]')) {
    btn.onclick = () => openRow(browser.rows.find((t) => t.id === btn.dataset.note));
  }
  for (const btn of document.querySelectorAll('[data-guess-yes]')) {
    btn.onclick = async () => {
      btn.disabled = true;
      const res = await api('/api/learning/accept', { merchant: btn.dataset.guessYes, category: btn.dataset.cat });
      apply(res);
      toast('info', `${btn.dataset.said} is ${btn.dataset.cat}`, 'Every one so far, and from now on.', null, { undo: res.undo });
      loadBrowser();
    };
  }
  for (const btn of document.querySelectorAll('[data-guess-no]')) {
    btn.onclick = async () => { await api('/api/learning/dismiss', { merchant: btn.dataset.guessNo }); loadBrowser(); };
  }
  // One row's category, in place: no need to tick it and use the bulk bar.
  for (const btn of document.querySelectorAll('[data-recat]')) {
    btn.onclick = () => {
      const row = browser.rows.find((t) => t.id === btn.dataset.recat);
      const pick = document.createElement('select');
      pick.setAttribute('aria-label', `Category for ${row.description}`);
      pick.innerHTML = choices(row.category).map((c) => `<option value="${esc(c)}"${c === row.category ? ' selected' : ''}>${esc(c)}</option>`).join('');
      btn.replaceWith(pick);
      pick.focus();
      pick.onblur = () => paintBrowser();
      pick.onchange = async () => {
        pick.onblur = null;
        if (pick.value === row.category) return paintBrowser();
        const res = await api('/api/transactions/categorize', { id: row.id, category: pick.value });
        apply(res);
        toast('info', 'Recategorized', `${row.name || row.description} is now ${pick.value}.`, null, { undo: res.undo });
        loadBrowser();
      };
    };
  }
  const prev = $('#bprev'); if (prev) prev.onclick = () => { browser.offset = Math.max(0, browser.offset - browser.limit); loadBrowser(); };
  const next = $('#bnext'); if (next) next.onclick = () => { browser.offset += browser.limit; loadBrowser(); };
  const bc = $('#bulk-cat'); if (bc) bc.onchange = async () => {
    const res = await api('/api/transactions/bulk', { ids: [...sel], category: bc.value });
    sel.clear(); browser.picking = false; apply(res); toast('info', 'Updated', `${res.changed} transaction${res.changed === 1 ? '' : 's'} recategorized.`, null, { undo: res.undo }); loadBrowser();
  };
  const bh = $('#bulk-hide'); if (bh) bh.onclick = async () => {
    const res = await api('/api/transactions/bulk', { ids: [...sel], hidden: true });
    sel.clear(); browser.picking = false; apply(res); toast('info', 'Hidden', `${res.changed} transaction${res.changed === 1 ? '' : 's'} left out of reports. Find ${res.changed === 1 ? 'it' : 'them'} again under "hidden" above the list.`, null, { undo: res.undo }); loadBrowser();
  };
  const bu = $('#bulk-unhide'); if (bu) bu.onclick = async () => {
    const res = await api('/api/transactions/bulk', { ids: [...sel], hidden: false });
    sel.clear(); browser.picking = false; apply(res); toast('info', 'Back in reports', `${res.changed} transaction${res.changed === 1 ? '' : 's'} counted again.`, null, { undo: res.undo }); loadBrowser();
  };
  const bcl = $('#bulk-clear'); if (bcl) bcl.onclick = () => { sel.clear(); browser.picking = false; paintBrowser(); };
  // Anywhere on a row that isn't a control opens its note, as the name does.
  for (const r of document.querySelectorAll('#browser-body .txrow')) {
    r.onclick = (e) => {
      if (e.target.closest('button, select, input, a, label')) return;
      if (picking) { const cb = r.querySelector('[data-pick]'); if (cb) { cb.checked = !cb.checked; cb.onchange(); } return; }
      r.querySelector('[data-note]')?.click();
    };
  }
}

/**
 * One transaction, opened: what the shop is called, a note, and for money sent
 * to a person, whether that counts as spending. Only what changed is saved.
 */
export function openRow(row) {
  const dlg = $('#row-dialog');
  const name = row.name || row.description;
  const answer = row.person && (data.people?.answered || []).find((p) => p.key === row.person)?.answer;
  const several = row.merchant && !row.joined;
  const received = row.person?.startsWith('from:');
  $('#row-title').textContent = name;
  $('#row-text').textContent = `${dt(row.date)}, ${money(Math.abs(row.amount), { cents: true })} ${row.amount < 0 ? 'out' : 'in'}.${
    name.toUpperCase() !== row.description.toUpperCase() ? ` Your statement calls it "${row.description}".` : ''}`;
  $('#row-fields').innerHTML = `
    ${several ? `<div class="field"><label for="row-name">Call it</label>
      <input type="text" id="row-name" maxlength="80" autocomplete="off" value="${esc(name)}">
      <div class="hint" style="margin:5px 0 0">Every one like it gets the same name.${row.aliasOf ? ' Empty it to go back to the bank\'s name.' : ''}</div></div>` : ''}
    ${row.person ? `<div class="field"><label for="row-person">${received ? 'Money from them is' : 'The money you send here is'}</label>
      <select id="row-person">
        <option value="">not decided yet</option>
        <option value="Transfer"${answer === 'Transfer' ? ' selected' : ''}>${received ? 'not income' : 'not spending'}</option>
        ${received ? `<option value="Income"${answer === 'Income' ? ' selected' : ''}>income</option>` : spendingCategories().map((c) => `<option value="${esc(c)}"${answer === c ? ' selected' : ''}>spending, on ${esc(c)}</option>`).join('')}
      </select></div>` : ''}
    <div class="field"><label for="row-note">Note</label>
      <textarea id="row-note" maxlength="500" placeholder="e.g. split with Sam, birthday present">${esc(row.note || '')}</textarea></div>`;
  $('#row-error').hidden = true;
  $('#row-cancel').onclick = () => dlg.close();
  $('#row-form').onsubmit = async (e) => {
    e.preventDefault();
    const note = $('#row-note').value;
    const called = $('#row-name')?.value.trim();
    const person = $('#row-person')?.value;
    const said = [];
    const undo = [];
    const send = async (path, body, words) => { const res = await api(path, body); apply(res); undo.push(res.undo); said.push(words(res)); };
    try {
      if (note.trim() !== (row.note || '')) await send('/api/transactions/meta', { id: row.splitOf || row.id, note }, () => (note.trim() ? 'The note is saved.' : 'The note is gone.'));
      if (row.person && person !== (answer || '')) {
        await send('/api/people/answer', { key: row.person, category: person || null },
          () => (received ? (person === 'Transfer' ? "Money from them isn't counted as income." : person ? 'Money from them counts as income.' : 'You can decide about money from them later.')
            : person === 'Transfer' ? "Money sent here isn't counted as spending." : person ? `Money sent here counts as ${person}.` : 'You can decide about the money sent here later.'));
      }
      if (several && called !== name && (called || row.aliasOf)) {
        await send('/api/merchants/alias', { merchant: row.merchant, name: called },
          (res) => (!called ? "Back to the bank's name." : res.joined ? `Now counted together with ${called}.` : `Every one from this shop is ${called} now.`));
      }
    } catch (err) {
      $('#row-error').textContent = err.message;
      $('#row-error').hidden = false;
      return;
    }
    dlg.close();
    if (!said.length) return;
    toast('info', 'Saved', said.join(' '), null, { undo: undo.reverse() });
    loadBrowser();
  };
  dlg.showModal();
  $('#row-note').focus();
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
