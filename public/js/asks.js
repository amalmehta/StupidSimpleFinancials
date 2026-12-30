// What the Overview asks: a bank file waiting in Downloads, whether you moved some money yourself, whether money sent to someone was spending, and whether money from them is income.
import { $, CATEGORIES, data, dayOf, dt, esc, money } from './base.js';
import { catIcon } from './icons.js';
import { api, apply } from './load.js';
import { currentView, toast } from './notifications.js';
import { sendFile, showImported, startImports } from './accounts.js';

const list = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] || '');

// ------------------------------------------------------------- Downloads
let found = { on: false, files: [] };
let looking = false;

/** Ask the server to look again: when the app opens and each time you come back to it. */
export async function lookInDownloads() {
  if (looking || !data?.settings?.watchDownloads || data.sample || !$('#gate').hidden) {
    if (data && !data.settings?.watchDownloads && found.on) { found = { on: false, files: [] }; renderFound(); }
    return;
  }
  looking = true;
  try {
    const before = JSON.stringify(found);
    found = await api('/api/downloads');
    if (JSON.stringify(found) !== before) renderFound();
  } catch { /* the next look will do */ } finally { looking = false; }
}
window.addEventListener('focus', () => { lookInDownloads(); });

/** Why nothing can be found, or '' when the folder can be read. */
export const downloadsTrouble = () => (!found.on || found.ok !== false ? ''
  : found.reason === 'blocked'
    ? "macOS isn't letting the app see your Downloads folder. Allow it in System Settings, under Privacy & Security, Files and Folders."
    : "There's no Downloads folder where the app expects one.");

export function renderFound() {
  const el = $('#found-card');
  const said = $('#downloads-said');
  if (said) said.textContent = downloadsTrouble() || said.dataset.usual;
  const files = data.settings.watchDownloads && !data.sample ? found.files : [];
  el.hidden = !files.length;
  if (!files.length) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <div class="card-head"><h2>${files.length === 1 ? 'A new bank file' : `${files.length} new bank files`} in your Downloads</h2></div>
    <div class="rows">${files.slice(0, 5).map((f) => `
      <div class="row ask-row">
        <div style="min-width:0"><div class="name" title="${esc(f.name)}">${esc(f.name)}</div>
          <div class="meta">from ${esc(f.bank)} · downloaded ${esc(dt(dayOf(f.modified)))}</div></div>
        <div class="ask-acts">
          <button class="btn tiny primary" data-found-add="${esc(f.hash)}" aria-label="Add ${esc(f.name)}">Add it</button>
          <button class="btn tiny" data-found-skip="${esc(f.hash)}" aria-label="Don't add ${esc(f.name)}">Not this one</button>
        </div>
      </div>`).join('')}</div>
    ${files.length > 5 ? `<p class="quiet-line">And ${files.length - 5} more after these.</p>` : ''}`;
  for (const btn of el.querySelectorAll('[data-found-add]')) {
    btn.onclick = async () => {
      btn.disabled = true;
      const { foundAdd: hash } = btn.dataset;
      const file = files.find((f) => f.hash === hash);
      try {
        const send = (more) => api('/api/downloads/add', { hash, ...more });
        const res = await sendFile(file.name, send);
        if (!res) { btn.disabled = false; return; }
        found = { ...found, files: found.files.filter((f) => f.hash !== hash) };
        apply(res);
        renderFound();
        startImports();
        showImported(file.name, res, send);
      } catch (err) {
        btn.disabled = false;
        toast('warn', "Couldn't add that file", err.message);
      }
    };
  }
  for (const btn of el.querySelectorAll('[data-found-skip]')) {
    btn.onclick = async () => {
      const { foundSkip: hash } = btn.dataset;
      await api('/api/downloads/skip', { hash });
      found = { ...found, files: found.files.filter((f) => f.hash !== hash) };
      renderFound();
    };
  }
}

// ------------------------------------------------- your own money moving
export function renderMoves() {
  const el = $('#moves-card');
  const ask = data.moves || [];
  el.hidden = !ask.length;
  if (!ask.length) { el.innerHTML = ''; return; }
  const account = (id) => data.accounts.find((a) => a.id === id)?.name || 'an account since removed';
  const row = (m, i) => `
      <div class="row with-ico ask-row">
        ${catIcon('Transfer')}
        <div style="min-width:0"><div class="name">${money(m.total, { cents: true })} from ${esc(account(m.from))} to ${esc(account(m.to))}</div>
          <div class="meta">${m.count > 1 ? `${m.count === 2 ? 'Twice' : `${m.count} times`}, last ` : ''}“${esc(m.out)}” ${esc(dt(m.last))}, then “${esc(m.in)}” ${esc(dt(m.arrived))}</div></div>
        <div class="ask-acts">
          <button class="btn tiny primary" data-move-yes="${i}">Yes, I moved it</button>
          <button class="btn tiny" data-move-no="${i}">No</button>
        </div>
      </div>`;
  el.innerHTML = `
    <summary><span class="flag-dot"></span><span class="flag-title">Did you move this money yourself?</span><span class="flag-meta">${ask.length === 1 ? 'one question' : `${ask.length} questions`}</span></summary>
    <div class="flag-body">
    <p class="lead">The same amount left one of your accounts and reached another. Right now that counts as money spent, money earned, or both. If it was yours all along, it should be neither.</p>
    <div class="rows">${ask.slice(0, 3).map(row).join('')}</div>
    ${ask.length > 3 ? `<details class="flag-more" data-key="moves-more"><summary>${ask.length - 3} more</summary><div class="rows">${ask.slice(3, 40).map((m, i) => row(m, i + 3)).join('')}</div></details>` : ''}
    </div>`;
  const send = async (m, moved) => {
    try {
      const res = await api('/api/moves/answer', { key: m.key, moved });
      apply(res);
      toast('info', moved ? 'Counted as moved, not spent or earned' : 'Left as it was',
        moved ? `${money(m.total, { cents: true })} from ${account(m.from)} to ${account(m.to)}, and any like it from now on.` : "You won't be asked about that one again.", null, { undo: res.undo });
    } catch (err) { toast('warn', "Couldn't save that", err.message); }
  };
  for (const b of el.querySelectorAll('[data-move-yes]')) b.onclick = () => send(ask[b.dataset.moveYes], true);
  for (const b of el.querySelectorAll('[data-move-no]')) b.onclick = () => send(ask[b.dataset.moveNo], false);
}

// ------------------------------------ the same check, or a big bill, every month
export function renderChecks() {
  const el = $('#checks-card');
  const ask = data.checks || [];
  el.hidden = !ask.length;
  if (!ask.length) { el.innerHTML = ''; return; }
  const sum = (c) => money(c.amount, { cents: c.amount % 1 !== 0 });
  const row = (c, i) => `
      <div class="row with-ico ask-row">
        ${catIcon('Housing')}
        <div style="min-width:0"><div class="name">${sum(c)} ${c.to ? `to ${esc(c.to)}` : 'by check'}</div>
          <div class="meta">${c.count} times · last ${esc(dt(c.last))}</div></div>
        <div class="ask-acts">
          <button class="btn tiny primary" data-check-yes="${i}">Yes, housing</button>
          <select data-check="${i}" aria-label="What is ${c.to ? `the ${money(c.amount)} to ${esc(c.to)}` : `the ${money(c.amount)} check`} for?">
            <option value="">No, it's…</option>
            ${spendingCategories().filter((x) => x !== 'Housing').map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join('')}
            ${c.to ? '<option value="Savings">Savings or investing</option><option value="Transfer">My own money, moved</option>' : ''}
          </select>
        </div>
      </div>`;
  const one = ask.length === 1 && ask[0];
  const named = ask.some((c) => c.to);
  el.innerHTML = `
    <summary><span class="flag-dot"></span><span class="flag-title">Is ${one ? (one.to ? `the ${money(one.amount)} a month to ${esc(one.to)}` : `your ${money(one.amount)} check each month`) : named ? 'a big payment you make each month' : 'a check you write each month'} rent or a mortgage?</span><span class="flag-meta">${ask.length === 1 ? 'one question' : `${ask.length} questions`}</span></summary>
    <div class="flag-body">
    <p class="lead">${named ? "The app doesn't know what this is for" : "The bank doesn't say who a check is to"}. Until you answer, ${ask.length === 1 ? "it's" : "they're"} counted as Housing.</p>
    <div class="rows">${ask.slice(0, 5).map(row).join('')}</div>
    </div>`;
  const send = async (c, category) => {
    try {
      const res = await api('/api/people/answer', { key: c.key, category });
      apply(res);
      toast('info', category === 'Transfer' ? 'Not counted as spending' : `Counted as ${category}`, `Every ${c.to ? `payment to ${c.to}` : `check for ${sum(c)}`}, so far and from now on.`, null, { undo: res.undo });
    } catch (err) { toast('warn', "Couldn't save that", err.message); }
  };
  for (const b of el.querySelectorAll('[data-check-yes]')) b.onclick = () => send(ask[b.dataset.checkYes], 'Housing');
  for (const s of el.querySelectorAll('[data-check]')) s.onchange = () => { if (s.value) send(ask[s.dataset.check], s.value); };
}

// ------------------------------------------------- Venmo, Zelle, Cash App
/** What money sent to a person can be spending on: everything but the categories that aren't spending. */
export const spendingCategories = () => (CATEGORIES || []).filter((c) => !['Transfer', 'Savings', 'Income'].includes(c));

/** Say whether payments to one person are spending, and on what. */
export async function answerPerson(key, name, category) {
  const res = await api('/api/people/answer', { key, category });
  apply(res);
  toast('info', category === 'Transfer' ? 'Not counted as spending' : `Counted as ${category}`,
    `Everything you send ${name || 'this way'}, so far and from now on.`, null, { undo: res.undo });
}

export function renderPeople() {
  const el = $('#people-card');
  const { ask = [], thisMonth = 0 } = data.people || {};
  el.hidden = !ask.length;
  if (!ask.length) { el.innerHTML = ''; return; }
  const apps = [...new Set(ask.flatMap((p) => (/ or /.test(p.app) ? ['Venmo', 'Zelle', 'Cash App'] : [p.app])))];
  const row = (p) => `
      <div class="row with-ico ask-row">
        ${catIcon('Transfer')}
        <div style="min-width:0"><div class="name">${esc(p.name || `${p.app} payments`)}</div>
          <div class="meta">${money(p.total)} in ${p.count} payment${p.count === 1 ? '' : 's'}${p.name ? ` by ${esc(p.app)}` : ', and the bank doesn\'t say to whom'} · last ${esc(dt(p.last))}</div></div>
        <div class="ask-acts">
          <select data-person="${esc(p.key)}" aria-label="What were payments to ${esc(p.name || p.app)} for?">
            <option value="">Yes, it was…</option>
            ${spendingCategories().map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
          </select>
          <button class="btn tiny" data-person-no="${esc(p.key)}" aria-label="Payments to ${esc(p.name || p.app)} weren't spending">No</button>
        </div>
      </div>`;
  el.innerHTML = `
    <summary><span class="flag-dot"></span><span class="flag-title">Was money you sent ${ask.length === 1 && ask[0].name ? esc(ask[0].name) : 'to people'} spending?</span><span class="flag-meta">${ask.length === 1 ? 'one question' : `${ask.length} questions`}</span></summary>
    <div class="flag-body">
    <p class="lead">${esc(list(apps))} payments could be dinner with a friend or your own money moving, and the bank doesn't say which. Until you answer, they aren't counted as spending${thisMonth > 0 ? `: ${money(thisMonth)} so far this month` : ''}.</p>
    <div class="rows">${ask.slice(0, 3).map(row).join('')}</div>
    ${ask.length > 3 ? `<details class="flag-more" data-key="people-more"><summary>${ask.length - 3} more</summary><div class="rows">${ask.slice(3, 40).map(row).join('')}</div></details>` : ''}
    </div>`;
  const who = (key) => ask.find((p) => p.key === key)?.name || '';
  const send = async (key, category) => {
    try { await answerPerson(key, who(key), category); } catch (err) { toast('warn', "Couldn't save that", err.message); }
  };
  for (const sel of el.querySelectorAll('[data-person]')) sel.onchange = () => { if (sel.value) send(sel.dataset.person, sel.value); };
  for (const b of el.querySelectorAll('[data-person-no]')) b.onclick = () => send(b.dataset.personNo, 'Transfer');
}

/** A client paying by Zelle looks like a friend paying you back, so ask. */
export function renderFrom() {
  const el = $('#from-card');
  const ask = data.people?.from || [];
  el.hidden = !ask.length;
  if (!ask.length) { el.innerHTML = ''; return; }
  const row = (p) => `
      <div class="row with-ico ask-row">
        ${catIcon('Income')}
        <div style="min-width:0"><div class="name">${esc(p.name)}</div>
          <div class="meta">${money(p.total)} in ${p.count} payment${p.count === 1 ? '' : 's'}${p.app ? ` by ${esc(p.app)}` : ''} · last ${esc(dt(p.last))}</div></div>
        <div class="ask-acts">
          <button class="btn tiny${p.holder ? ' primary' : ''}" data-from-yes="${esc(p.key)}" aria-label="Money from ${esc(p.name)} is income">Yes, it's income</button>
          ${p.holder ? '' : `<select data-from-back="${esc(p.key)}" aria-label="What does money from ${esc(p.name)} pay you back for?">
            <option value="">Paying me back…</option>
            ${spendingCategories().map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
          </select>`}
          <button class="btn tiny" data-from-no="${esc(p.key)}" aria-label="Money from ${esc(p.name)} isn't income">${p.holder ? 'No' : 'Neither'}</button>
        </div>
      </div>`;
  el.innerHTML = `
    <summary><span class="flag-dot"></span><span class="flag-title">Is money ${ask.length === 1 ? `from ${esc(ask[0].name)}` : 'sent to you'} income?</span><span class="flag-meta">${ask.length === 1 ? 'one question' : `${ask.length} questions`}</span></summary>
    <div class="flag-body">
    <p class="lead">${ask.every((p) => p.holder) ? 'It could be money you live on, like a pension or an IRA, or savings you moved back' : 'It could be pay, or someone paying you back, like a flatmate for the rent'}, and the bank doesn't say which. Until you answer, it isn't counted${ask.every((p) => p.holder) ? ' as income' : ". What's paid back comes off what you spent"}.</p>
    <div class="rows">${ask.slice(0, 3).map(row).join('')}</div>
    ${ask.length > 3 ? `<details class="flag-more" data-key="from-more"><summary>${ask.length - 3} more</summary><div class="rows">${ask.slice(3, 40).map(row).join('')}</div></details>` : ''}
    </div>`;
  const send = async (key, category) => {
    try {
      const res = await api('/api/people/answer', { key, category });
      apply(res);
      toast('info', category === 'Income' ? 'Counted as income' : category === 'Transfer' ? 'Not counted as income' : `Taken off ${category}`,
        `Everything from ${ask.find((p) => p.key === key).name}, so far and from now on.`, null, { undo: res.undo });
    } catch (err) { toast('warn', "Couldn't save that", err.message); }
  };
  for (const b of el.querySelectorAll('[data-from-yes]')) b.onclick = () => send(b.dataset.fromYes, 'Income');
  for (const s of el.querySelectorAll('[data-from-back]')) s.onchange = () => { if (s.value) send(s.dataset.fromBack, s.value); };
  for (const b of el.querySelectorAll('[data-from-no]')) b.onclick = () => send(b.dataset.fromNo, 'Transfer');
}

export function renderAsks() {
  renderFound();
  renderMoves();
  renderChecks();
  renderFrom();
  renderPeople();
  if (currentView === 'dashboard') lookInDownloads();
}
