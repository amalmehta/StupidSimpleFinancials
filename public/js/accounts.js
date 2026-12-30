// Accounts & data: the account list, importing files, undoing an import.
import { $, ACCOUNT_KINDS, data, dayOf, dt, esc, money, pendingFiles } from './base.js';
import { api, apply } from './load.js';
import { gate } from './gate.js';
import { ask, setView, toast, typedAmount } from './notifications.js';
import { openTransactions } from './palette.js';

// ------------------------------------------------------------- accounts
/** "445 transactions · last 2026-12-17", or "balance only, as of …" for an account that reports no rows. */
export function accountActivity(a) {
  if (!a.count) return a.balanceDate ? `balance only, as of ${esc(dt(a.balanceDate))}` : 'balance only';
  // The count opens that account's rows: the one place to see a single
  // account on its own.
  return `<button class="linkish" data-account-rows="${esc(a.id)}" title="See this account's transactions">${a.count.toLocaleString()} transaction${a.count === 1 ? '' : 's'}</button> · last ${esc(dt(a.lastActivity))}`;
}

/** "Credit card" for a type you chose, else the bank's own word for it. */
export function accountTypeLabel(a) {
  const label = (id) => id && ACCOUNT_KINDS.find((k) => k.id === id)?.label;
  const own = String(a.type || 'account');
  return label(a.kind) || label(a.type) || own.charAt(0).toUpperCase() + own.slice(1);
}

/**
 * The last few imports and syncs, each with Undo while its row ids are still
 * kept. Before, an import could only be undone from the note shown straight
 * after it: close the dialog or reload, and there was no way back.
 */
export function renderImportHistory() {
  const el = $('#import-history');
  if (!el) return;
  // An import that added nothing has nothing to undo or show: re-dropping a
  // file to check it filled this list with "0 added" rows and Undo buttons.
  const recent = (data.imports || []).filter((i) => i.added > 0).slice(0, 5);
  if (!recent.length) { el.innerHTML = ''; return; }
  const accountName = (id) => data.accounts.find((a) => a.id === id)?.name;
  // In local time: the stored stamp is UTC, and 18:51 for an import made at
  // ten to eleven in the morning reads as someone else's.
  const when = (iso) => {
    const d = new Date(iso);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return day === data.asOf ? `today, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : day;
  };
  el.innerHTML = `
    <h3 class="part">Recent imports</h3>
    <div class="rows">${recent.map((i) => `
      <div class="row">
        <div style="min-width:0"><div class="name">${esc(i.filename || 'Import')}</div>
          <div class="meta">${esc(when(i.at))}${(() => { const names = [...new Set((i.accountIds || [i.accountId]).map(accountName).filter(Boolean))]; return names.length ? ` · ${esc(names.join(', '))}` : ''; })()} · ${i.added.toLocaleString()} added${i.duplicates ? `, ${i.duplicates.toLocaleString()} already here` : ''}</div></div>
        ${i.undoable ? `<button class="btn tiny" data-undo-import="${esc(i.at)}">Undo</button>` : '<span class="meta" title="Only the last five imports keep what they added">too old to undo</span>'}
      </div>`).join('')}</div>`;
  for (const btn of el.querySelectorAll('[data-undo-import]')) {
    btn.onclick = async () => {
      const entry = recent.find((i) => i.at === btn.dataset.undoImport);
      if (!await ask({ title: `Undo this import?`, text: `The ${entry.added.toLocaleString()} transaction${entry.added === 1 ? '' : 's'} that "${entry.filename}" added come out again. Everything else stays.`, choices: [{ label: 'Undo the import', danger: true }] })) return;
      btn.disabled = true;
      const res = await api('/api/import/undo', { importId: entry.at });
      apply(res);
      toast('info', 'Import undone', `${res.removed.toLocaleString()} transactions removed.`);
    };
  }
}

/** Whether the rows move the bank's own balance the way it says, where its files gave one. */
function addsUpLine(a) {
  if (!a.addsUp) return '';
  if (a.addsUp.ok) return " · adds up to the bank's balance";
  const [one, more] = a.addsUp.problems;
  return more ? " · <strong>doesn't add up to the bank's balance</strong>"
    : ` · <strong>something missing</strong> between ${esc(dt(one.from))} and ${esc(dt(one.to))}`;
}

/** Two accounts with one number: the one with less in it asks, not both. */
function asksToJoin(a, list) {
  const other = a.sameAs && list.find((x) => x.id === a.sameAs);
  if (!other) return false;
  return other.sameAs !== a.id || a.count < other.count || (a.count === other.count && list.indexOf(a) > list.indexOf(other));
}

/** Close an account's form if one is open. The list waits while it is, so nothing typed is lost. */
function closeEdit() {
  const form = $('#accounts-list .account-edit');
  if (!form) return;
  form.classList.remove('account-edit');
  renderAccounts();
}
// Left open when the window closed, it kept the list from ever showing a new account.
// The news of closing comes late: opened again by then, the form is a new one.
$('#data-dialog').addEventListener('close', () => { if (!$('#data-dialog').open) closeEdit(); });

export function renderAccounts() {
  const list = data.accounts;
  $('#accounts-list').innerHTML = list.length
    ? `<div class="rows">${list.map((a) => `
        <div class="row" data-account-row="${esc(a.id)}">
          <div style="min-width:0">
            <div class="name">${esc(a.name)}</div>
            <div class="meta">${esc(accountTypeLabel(a))}${a.originalName ? ` · was ${esc(a.originalName)}` : ''} · ${accountActivity(a)}${a.stale ? ' · <span title="Nothing new from this account in over a week">not updated lately</span>' : ''}${
              asksToJoin(a, list) ? ` · <button class="linkish" data-join="${esc(a.id)}">same as ${esc(list.find((x) => x.id === a.sameAs)?.name || 'another')}?</button>` : ''}${
              a.holdingsValue ? ` · ${a.holdings.length} holdings worth ${money(a.holdingsValue)}` : ''}${addsUpLine(a)}${a.check ? ` · ${checkedLine(a.check)}` : ''}</div>
          </div>
          <div class="acct-side">
            ${a.balance != null
              ? `<span class="amt" title="Account balance">${money(a.balance, { cents: true })}</span>`
              : `<span class="meta" title="The file carried no balance. Add one under Net worth${/^fidelity-/.test(a.id) ? ', or drop Fidelity\'s Positions download' : ''}.">balance not known</span>`}
            <button class="btn tiny" data-edit-account="${esc(a.id)}" aria-label="Rename, check or remove ${esc(a.name)}">Edit</button>
          </div>
        </div>`).join('')}</div>`
    : `<div class="empty">No accounts yet. Add a download from your bank below.</div>`;

  for (const btn of document.querySelectorAll('[data-account-rows]')) {
    btn.onclick = () => { $('#data-dialog').close(); openTransactions({ account: btn.dataset.accountRows }); };
  }
  for (const btn of document.querySelectorAll('[data-join]')) {
    const a = list.find((x) => x.id === btn.dataset.join);
    btn.onclick = () => joinAccount(a, a.sameAs);
  }
  for (const btn of document.querySelectorAll('[data-edit-account]')) {
    btn.onclick = () => editAccount(list.find((a) => a.id === btn.dataset.editAccount));
  }
}

/** Two accounts that are one: the rows of this one go into the other, once each. */
async function joinAccount(a, into) {
  const name = (id) => data.accounts.find((x) => x.id === id)?.name || 'the other';
  const could = (into ? [into] : a.couldJoin || []).filter((id) => data.accounts.some((x) => x.id === id));
  const picked = await ask({
    title: into ? `Is ${a.name} the same as ${name(into)}?` : `Which account is ${a.name} the same as?`,
    text: `Its ${a.count.toLocaleString()} transaction${a.count === 1 ? '' : 's'} move${a.count === 1 ? 's' : ''} there, with your categories and notes. Any in both are counted once. ${a.name} goes from the list.`,
    choices: could.map((id) => ({ label: into ? 'Yes, join them' : name(id), value: id, primary: !!into })),
  });
  if (!picked) return;
  try {
    const res = await api('/api/accounts/join', { accountId: a.id, into: picked });
    const to = name(picked);
    $('#accounts-list .account-edit')?.classList.remove('account-edit');
    apply(res);
    toast('info', 'Joined into one account', `${res.moved.toLocaleString()} transaction${res.moved === 1 ? '' : 's'} moved to ${to}.${res.twice ? ` ${res.twice.toLocaleString()} ${res.twice === 1 ? 'was' : 'were'} there already.` : ''}`, null, { undo: res.undo });
  } catch (err) { toast('warn', "Couldn't join them", err.message); }
}

async function removeAccount(a) {
  // A card's payments stay behind in checking as transfers, so the
  // spending they paid for would vanish from every total.
  const paid = a.paidFrom;
  const warn = paid && paid.total > 0
    ? `\n\nThe ${money(paid.total)} paid into it from ${paid.from.join(' and ')} stays there, counted as transfers, not spending. Once this account is gone, what that money paid for won't be counted anywhere.`
    : '';
  if (!await ask({ title: `Remove ${a.name}?`, text: `It goes, with all of its transactions. This can't be undone.${warn}`, choices: [{ label: `Remove ${a.name}`, danger: true }] })) return;
  const res = await api('/api/accounts/remove', { accountId: a.id });
  $('#accounts-list .account-edit')?.classList.remove('account-edit');
  apply(res);
  toast('info', 'Account removed', `${res.removed} transactions deleted.`);
}

/**
 * Rename an account, or say what it is. Imports name accounts from the file
 * ("Chase ··1234"), and the type is read from the bank's wording, which can
 * be wrong: a card read as checking counts what you owe as money you have.
 * The next sync keeps both.
 */
export function editAccount(a) {
  if (!a) return;
  const row = document.querySelector(`[data-account-row="${CSS.escape(a.id)}"]`);
  if (!row) return;
  // An investment account's rows aren't a statement's money out, so there is nothing to compare.
  const canCheck = a.count && !a.holdings?.length && !/invest|brokerage|retire/i.test(`${a.kind || ''} ${a.type || ''}`);
  const guessed = a.kind ? '' : ` (${esc(a.type || 'not known')})`;
  row.innerHTML = `
    <form class="account-edit labelled-form">
      <label class="field"><span>Name</span><input type="text" name="name" value="${esc(a.name)}" maxlength="80" placeholder="${esc(a.originalName || a.name)}"></label>
      <label class="field"><span>What it is</span><select name="kind">
        <option value="">As the bank says${guessed}</option>
        ${ACCOUNT_KINDS.map((k) => `<option value="${esc(k.id)}"${k.id === a.kind ? ' selected' : ''}>${esc(k.label)}</option>`).join('')}
      </select></label>
      ${a.originalName ? `<span class="meta">Clear the name to go back to "${esc(a.originalName)}".</span>` : ''}
      ${canCheck || a.couldJoin?.length ? `<p class="account-more">
        ${canCheck ? `<button class="linkish" type="button" data-check-account="${esc(a.id)}">Check against a statement</button>` : ''}
        ${a.couldJoin?.length ? '<button class="linkish" type="button" data-join-this>Same as another account…</button>' : ''}</p>` : ''}
      <div class="form-actions">
        <button class="btn bare risky" type="button" data-remove="${esc(a.id)}">Remove</button>
        <span class="gap"></span>
        <button class="btn" type="button" data-cancel>Cancel</button>
        <button class="btn primary" type="submit">Save</button>
      </div>
    </form>`;
  const form = row.querySelector('form');
  form.elements.name.focus();
  form.querySelector('[data-cancel]').onclick = () => { form.classList.remove('account-edit'); renderAccounts(); };
  if (canCheck) form.querySelector('[data-check-account]').onclick = () => checkAccount(a);
  if (a.couldJoin?.length) form.querySelector('[data-join-this]').onclick = () => joinAccount(a);
  form.querySelector('[data-remove]').onclick = () => removeAccount(a);
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      apply(await api('/api/accounts/update', {
        accountId: a.id,
        name: form.elements.name.value,
        kind: form.elements.kind.value || null,
      }));
      toast('info', 'Account updated', 'Syncs and imports keep this name and type.');
    } catch (err) {
      toast('warn', "Couldn't update the account", err.message);
    }
  };
}

// ------------------------------------------------- against the statement
const cents = (n) => money(Math.abs(n), { cents: true });

/** How the last check came out, on the account's line. */
export const checkedLine = (c) => (c.verdict === 'match' ? `matched your statement to ${esc(dt(c.to))}`
  : `${cents(c.diff)} ${c.diff > 0 ? 'over' : 'short of'} your statement to ${esc(dt(c.to))}`);

/** Why the app and the statement might differ, most likely first, each with what to do. */
export function checkReason(r) {
  const one = `${esc(r.description)}, ${cents(r.amount || 0)}${r.date ? ` on ${esc(dt(r.date))}` : ''}`;
  switch (r.kind) {
    case 'fees': return 'The fees and interest here come to exactly that. Statements often list them on a line of their own, so add that line to the total.';
    case 'transfers': return 'Transfers out come to exactly that. If the statement lists them apart from other withdrawals, it matches.';
    case 'twice': return `${one}, is here twice. If the statement has it once, hide the other under Transactions.`;
    case 'extra': return `${one}, is exactly the difference. Look for it on the statement.`;
    case 'first-day': return `What's dated ${esc(dt(r.date))} comes to exactly that, and may be on the statement before.`;
    case 'last-day': return `What's dated ${esc(dt(r.date))} comes to exactly that, and may be on the next statement.`;
    case 'just-outside': return `${one}, is exactly the difference. The app has it just outside these dates, so nothing is missing.`;
    case 'starts-late': return r.date ? `The first transaction here is ${esc(dt(r.date))}, after the statement starts. Download the days before it and add that file.` : 'There is nothing here from this account yet.';
    case 'ends-early': return `The last transaction here is ${esc(dt(r.date))}, before the statement ends. Download the days after it and add that file.`;
    default: return '';
  }
}

/**
 * Check one account against its statement: the money out between two dates,
 * typed from the page the bank sends. Every figure in the app rests on the
 * downloads being complete, and nothing said whether they were.
 */
export function checkAccount(a) {
  const row = document.querySelector(`[data-account-row="${CSS.escape(a?.id || '')}"]`);
  if (!row) return;
  const card = /credit|card/i.test(`${a.kind || ''} ${a.type || ''}`);
  // The last full month, or the one after the last check.
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const [y, m] = data.asOf.split('-').map(Number);
  let from = iso(new Date(y, m - 2, 1));
  let to = iso(new Date(y, m - 1, 0));
  if (a.check) {
    const [cy, cm, cd] = a.check.to.split('-').map(Number);
    if (iso(new Date(cy, cm, cd)) <= data.asOf) { from = iso(new Date(cy, cm - 1, cd + 1)); to = iso(new Date(cy, cm, cd)); }
  }
  row.innerHTML = `
    <form class="account-edit labelled-form check-form">
      <div class="check-head"><strong>Check ${esc(a.name)} against a statement</strong>
        <span class="meta">${card ? 'Its first page has the dates and the totals. Add up purchases, fees and interest, and leave payments out.' : 'Its first page has the dates and the total of withdrawals, or money out.'}</span></div>
      <label class="field"><span>Statement starts</span><input type="date" name="from" value="${from}" required></label>
      <label class="field"><span>Statement ends</span><input type="date" name="to" value="${to}" required></label>
      <label class="field"><span>${card ? 'Purchases, fees and interest' : 'Money out'}</span><span class="cur-field"><input type="text" inputmode="decimal" name="total" required autocomplete="off" placeholder="0.00"></span></label>
      <div class="form-actions"><button class="btn" type="button" data-cancel>Close</button><button class="btn primary" type="submit">Check</button></div>
      <div class="check-result" role="status"></div>
    </form>`;
  const form = row.querySelector('form');
  const out = form.querySelector('.check-result');
  form.elements.total.focus();
  form.querySelector('[data-cancel]').onclick = () => { form.classList.remove('account-edit'); renderAccounts(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const total = typedAmount(form.elements.total.value);
    if (!(total >= 0)) { out.innerHTML = '<div class="note err">Type the total as a figure, like 1,240.50.</div>'; return; }
    try {
      const res = await api('/api/accounts/check', { accountId: a.id, from: form.elements.from.value, to: form.elements.to.value, total });
      apply(res);
      const days = `${esc(dt(form.elements.from.value))} to ${esc(dt(form.elements.to.value))}`;
      const n = `${res.count.toLocaleString()} transaction${res.count === 1 ? '' : 's'}`;
      out.innerHTML = res.verdict === 'match'
        ? `<div class="note ok"><strong>It matches, to the cent.</strong> ${cents(res.have)} out in ${n}, ${days}. Nothing is missing.</div>`
        : `<div class="note"><strong>The app has ${cents(res.diff)} ${res.diff > 0 ? 'more' : 'less'} than the statement.</strong> ${cents(res.have)} here in ${n}, ${cents(total)} there.${
          res.verdict === 'close' ? ' That is under $50, too small to change how the month looks.' : ''}
          <ul>${res.reasons.length ? res.reasons.map((r) => `<li>${checkReason(r)}</li>`).join('')
            : res.diff > 0 ? '<li>No one charge explains it. Check that the dates are the statement\'s own, and that the total takes in every line of money out.</li>'
              : `<li>No one charge explains it. Download ${days} from the bank again and add the file: what's missing goes in, and what's already here is skipped.</li>`}</ul></div>`;
    } catch (err) {
      out.innerHTML = `<div class="note err">${esc(err.message)}</div>`;
    }
  };
}

// ---------------------------------------------------------------- import
export const dropzone = $('#dropzone');
export const fileInput = $('#file-input');

dropzone.onclick = () => fileInput.click();
// A <button> already handles Enter and Space, so no key handler is needed.
dropzone.ondragover = (e) => { e.preventDefault(); dropzone.classList.add('over'); };
dropzone.ondragleave = () => dropzone.classList.remove('over');
dropzone.ondrop = (e) => {
  e.preventDefault();
  dropzone.classList.remove('over');
  importFiles(e.dataTransfer.files);
};
fileInput.onchange = () => importFiles(fileInput.files);

// A bank file dropped anywhere on the page, not just on the drop zone. Before,
// a file let go of outside that box made the browser open the file itself and
// leave the app (in the Mac app, it opened the CSV in Numbers). Now the whole
// window says "Drop it to add it", and the result shows in Accounts & data.

export let dragDepth = 0;
export const carriesFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
export const endDrag = () => { dragDepth = 0; document.body.classList.remove('dropping'); };
window.addEventListener('dragenter', (e) => {
  if (!carriesFiles(e)) return;
  dragDepth++;
  document.body.classList.add('dropping');
});
window.addEventListener('dragleave', (e) => {
  if (carriesFiles(e) && --dragDepth <= 0) endDrag();
});
window.addEventListener('dragover', (e) => { if (carriesFiles(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return;
  endDrag();
  if (e.defaultPrevented) return;          // the drop zone took it
  e.preventDefault();
  addFilesFromOutside([...e.dataTransfer.files]);
});

export function addFilesFromOutside(files) {
  if (!files.length) return;
  if (!$('#gate').hidden || !data) {
    pendingFiles.push(...files);
    if (!$('#gate').hidden) toast('info', 'Unlock first', `${files.length === 1 ? files[0].name : `${files.length} files`} will be added once you're in.`);
    return;
  }
  if (!$('#data-dialog').open) $('#open-data').click();
  // The result is written under the drop zone, below the fold of the dialog.
  importFiles(files).then(() => $('#import-note').scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}

// The Mac app hands over files opened from Finder or dropped on its Dock icon,
// as base64 so a file in any encoding arrives byte for byte.
window.ssfOpenFiles = (list) => {
  addFilesFromOutside(list.map(({ name, b64 }) => new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name)));
};

/** Undo, "import them anyway" and "a different card", on the note about one file. */
function wireImportActions(el, res, name, again) {
  const undo = el.querySelector('[data-undo-file]');
  if (undo) undo.onclick = async () => {
    undo.disabled = true;
    const back = await api('/api/import/undo', { importId: res.importId });
    apply(back);
    el.innerHTML = `<div class="note">Undone: ${back.removed} transactions from ${esc(name)} removed.</div>`;
    toast('info', 'Import undone', `${back.removed} transactions removed.`);
  };
  const compare = el.querySelector('[data-check-new]');
  if (compare) compare.onclick = () => {
    closeEdit();
    checkAccount(data.accounts.find((a) => a.id === res.account.id));
    document.querySelector('.check-form')?.scrollIntoView({ block: 'center' });
  };
  const force = el.querySelector('[data-force-import]');
  if (force) force.onclick = async () => {
    force.disabled = true;
    const more = await again({ allowDuplicates: true, ...(res.account ? { into: res.account.id } : {}) });
    apply(more);
    el.innerHTML = `<div class="note ok">${more.added} previously held-back rows imported.</div>`;
  };
  const other = el.querySelector('[data-other-account]');
  if (other) other.onclick = async () => {
    const { kind, suggested } = res.elsewhere;
    const newAccount = await askNewName(kind, suggested);
    if (!newAccount) return;
    other.disabled = true;
    try {
      await api('/api/import/undo', { importId: res.importId });
      const moved = await again({ newAccount });
      apply(moved);
      el.remove();
      showImported(name, moved, again);
    } catch (err) {
      apply(await api('/api/dashboard'));
      el.innerHTML = `<div class="note err"><strong>${esc(name)}</strong><br>${esc(err.message)} Nothing from it is here now: add the file again.</div>`;
    }
  };
}

/** The name for a card or account that isn't here yet, or null. */
async function askNewName(kind, suggested) {
  const name = await ask({
    title: `What should this ${kind} be called?`,
    text: 'A name you\'ll recognise. You can change it later.',
    field: {
      value: suggested,
      label: 'Name',
      maxLength: 80,
      check: (v) => (!v.trim() ? 'Type a name.' : data.accounts.some((a) => a.name.toLowerCase() === v.trim().toLowerCase()) ? 'You already have one with that name.' : ''),
    },
    choices: [{ label: 'Add it', primary: true }],
  });
  return name && name.trim();
}

/**
 * Add one file, asking which account it's from when neither its name nor its
 * rows say. Resolves to the result, or null when the person backed out.
 * @param {(more: object) => Promise} send
 */
export async function sendFile(name, send) {
  const res = await send({});
  if (!res.which) return res;
  const { kind, bank, other, accounts, suggested, shops } = res.which;
  const one = accounts.length === 1 ? accounts[0].name : null;
  const pick = await ask({
    title: other ? `Is this a different ${kind}?` : `Which ${kind} is this from?`,
    // The shops are what a person knows a card by; "Since Dec 1, 2026.CSV" isn't.
    text: `“${name}” doesn't say which${bank ? ` ${bank}` : ''} ${kind} it's from.${shops.length ? ` In it: ${shops.join(', ')}.` : ''}${other
      ? `\n\n${one ? `“${one}”` : 'Each one here'} has other transactions on the same days, so this looks like a different ${kind}.` : ''}`,
    choices: [
      ...accounts.slice(0, 6).map((a) => ({ label: a.name, value: { into: a.id } })),
      { label: other ? `A different ${kind}` : `A new ${kind}`, value: 'new', primary: other },
    ],
  });
  if (!pick) return null;
  if (pick !== 'new') return send(pick);
  const newAccount = await askNewName(kind, suggested);
  return newAccount ? send({ newAccount }) : null;
}

/** A full backup isn't added to what's here, it replaces it, so it asks first. */
async function loadBackup(name, content, res) {
  const { backup, here } = res;
  const n = (k, word) => `${k.toLocaleString()} ${word}${k === 1 ? '' : 's'}`;
  const yes = await ask({
    title: 'Load this backup?',
    text: `${backup.savedAt ? `Saved ${dt(dayOf(backup.savedAt))}, with` : 'It has'} ${n(backup.transactions, 'transaction')} in ${n(backup.accounts, 'account')}.${here.transactions || here.accounts
      ? `\n\nIt takes the place of everything here now: ${n(here.transactions, 'transaction')} in ${n(here.accounts, 'account')}, with their notes, budgets and settings.` : ''}`,
    choices: [{ label: here.transactions ? 'Replace what\'s here' : 'Load it', danger: !!here.transactions, primary: !here.transactions }],
  });
  if (!yes) return;
  const done = await api('/api/backup/restore', { content });
  apply(done);
  importSlot(`<div class="note ok"><strong>${esc(name)}</strong><br>Loaded: ${n(done.transactions, 'transaction')} in ${n(done.accounts, 'account')}, with your notes, budgets, goals and settings.</div>`);
  toast('info', 'Backup loaded', `${n(done.transactions, 'transaction')} are back.`, null, { undo: done.undo });
}

/** A fresh list of results: what the last files added is no longer the news. */
export const startImports = () => { $('#import-note').innerHTML = ''; };

/** One file's own place under the drop zone, so several added at once each keep their result. */
function importSlot(html) {
  const el = document.createElement('div');
  el.innerHTML = html;
  $('#import-note').append(el);
  return el;
}

export async function importFiles(files) {
  startImports();
  for (const file of files) {
    const reading = importSlot(`<div class="note">Reading ${esc(file.name)}…</div>`);
    try {
      const content = await file.text();
      // The server names the account from the file, without the download
      // date a bank stamps into it, so next month's export joins this one.
      const body = { filename: file.name, content, signHint: $('#signHint').value };
      // The app takes 30 files a minute, so that nothing can fill the disk.
      // Three years of statements dropped at once wait their turn; every one
      // after the 30th used to fail with "Too many requests".
      const send = async (more) => {
        for (;;) {
          try { return await api('/api/import', { ...body, ...more }); } catch (err) {
            if (!err.retryAfter) throw err;
            reading.innerHTML = `<div class="note">Taking a short break before ${esc(file.name)}. The rest carry on by themselves.</div>`;
            await new Promise((r) => { setTimeout(r, err.retryAfter * 1000); });
          }
        }
      };
      const res = await sendFile(file.name, send);
      reading.remove();
      if (!res) { importSlot(`<div class="note">${esc(file.name)} wasn't added.</div>`); continue; }
      if (res.backup) { await loadBackup(file.name, content, res); continue; }
      apply(res);
      showImported(file.name, res, send);
    } catch (err) {
      reading.remove();
      importSlot(`<div class="note err"><strong>${esc(file.name)}</strong><br>${esc(err.message)}</div>`);
    }
  }
}

/**
 * What one file added, under the drop zone. A file taken from Downloads on
 * the Overview says it in a toast; one with something to settle (rows held
 * back, a gap, a file cut short) opens Accounts & data at the note.
 * @param {(more: object) => Promise} again  the same file once more, with other options
 */
export function showImported(name, res, again) {
  // A file with several accounts in it: each has its own result, and its own Undo.
  if (res.parts) {
    res.parts.forEach((p, part) => showImported(name, p, (more) => again({ ...more, part })));
    return;
  }
  const note = importSlot('');
  const outside = !$('#data-dialog').open;
  const show = () => { if (!$('#data-dialog').open) $('#open-data').click(); note.scrollIntoView({ block: 'nearest' }); };
  if (!res.ok) {
    note.innerHTML = `<div class="note err"><strong>${esc(name)}</strong><br>${res.errors.map(esc).join('<br>')}</div>`;
    if (outside) show();
    return;
  }
  if (res.holdings) {
    // A positions file: what's owned, not what happened. Nothing to undo.
    const h = res.holdings;
    note.innerHTML = `<div class="note ok"><strong>${esc(name)}</strong><br>
      Read as <strong>Fidelity positions</strong> as of ${esc(dt(h.asOf))}:
      <ul style="margin:4px 0 0;padding-left:18px">
        ${h.accounts.map((a) => `<li>${esc(a.name)}: ${a.positions} position${a.positions === 1 ? '' : 's'}, ${money(a.value)}</li>`).join('')}
      </ul>
      ${h.older?.length ? `<div class="hint" style="margin-top:6px"><strong>Left as they were:</strong> ${esc(h.older.join(', '))}, which already had a newer download.</div>` : ''}
      <div class="hint" style="margin-top:6px">Shown under Investments and Net worth. Import a newer positions file to refresh them.</div>
    </div>`;
    toast('info', 'Holdings imported', `${h.accounts.length} account${h.accounts.length === 1 ? '' : 's'} from ${name}.`, outside ? () => setView('investments') : null);
    return;
  }
  const dupeNote = res.nearDuplicateCount
    ? `<br><strong>${res.nearDuplicateCount} row${res.nearDuplicateCount === 1 ? '' : 's'} held back</strong> as already present from another source:
       <ul style="margin:4px 0 0;padding-left:18px">
         ${res.nearDuplicates.slice(0, 3).map((d) => `<li>${esc(dt(d.date))} ${esc(d.description)} ${money(d.amount, { cents: true })}</li>`).join('')}
       </ul>
       <button class="btn tiny" data-force-import="${esc(name)}">Import them anyway</button>`
    : '';
  const m = res.migration;
  // Say what was carried across, because the whole point of recognising
  // the format is that it keeps work a plain CSV import would discard.
  const migrationNote = m
    ? `<br>Read as a <strong>${esc(m.formatName)}</strong> export${
        m.categoriesMapped ? ` · ${m.categoriesMapped} categories kept` : ''}${
        m.categoriesKeptAsTags.length ? ` · ${m.categoriesKeptAsTags.length} of their categories kept as tags (${m.categoriesKeptAsTags.slice(0, 3).map((c) => esc(c.name)).join(', ')})` : ''}${
        m.accounts.length > 1 ? ` · split across ${m.accounts.length} accounts` : ''}`
    : '';
  // An account in the file that had nothing happen in it, only a balance.
  const quiet = !res.added && !res.duplicates && !res.nearDuplicateCount && res.account;
  note.innerHTML = `<div class="note${res.adds?.ok === false ? '' : ' ok'}"><strong>${esc(name)}</strong><br>
    ${quiet ? `No transactions for ${res.account.created ? 'a new account, ' : ''}<strong>${esc(res.account.name)}</strong> in this file, only its balance.` : !res.added && res.duplicates
      ? `Nothing new: all ${res.duplicates} row${res.duplicates === 1 ? ' was' : 's were'} already here${res.account ? ` in <strong>${esc(res.account.name)}</strong>` : ''}.`
      : `${res.added} added${res.account ? ` to ${res.account.created ? 'a new account, ' : ''}<strong>${esc(res.account.name)}</strong>` : ''}${res.duplicates ? `, ${res.duplicates} already here` : ''}.`}
    ${res.sorted ? `<br>${res.sorted} of those already here ${res.sorted === 1 ? 'is' : 'are'} now in a better category.` : ''}
    ${res.elsewhere ? `<button class="linkish" data-other-account>From a different ${res.elsewhere.kind}?</button>` : ''}
    ${res.capped ? `<br><strong>Exactly ${res.capped.rows.toLocaleString()} rows</strong>, the most Chase and Citi put in one download, so anything before ${esc(dt(res.capped.earliest))} was probably left out. Download the dates before it separately and drop that file here too.` : ''}
    ${res.gap ? `<br><strong>Nothing between ${esc(dt(res.gap.from))} and ${esc(dt(res.gap.to))}</strong>${res.gap.account ? ` in ${esc(res.gap.account)}` : ''}, ${res.gap.days} days, longer than this account has gone quiet before. To fill it, download ${esc(dt(res.gap.from))} to ${esc(dt(res.gap.to))} from the bank and drop it here; rows already here are skipped.` : ''}
    ${res.adds?.ok ? `<br><strong>It all adds up.</strong> ${res.adds.count === 1 ? 'The transaction matches' : `All ${res.adds.count.toLocaleString()} transactions match`} the bank's own balance, to the cent: ${money(res.adds.balance, { cents: true })} on ${esc(dt(res.adds.to))}.`
      : res.adds ? `<br><strong>Something is missing.</strong> ${res.adds.said.map(esc).join(' ')} Download those days again and drop the file here. What's already here isn't counted twice.`
      : res.account?.created && res.meta.delimiter && !res.meta.balance ? `<br>This file gives no balance, so the app can't check it by itself. <button class="linkish" data-check-new>Compare it with a statement</button>`
      : res.meta.balance ? `<br>${res.meta.accountType === 'credit' ? `You owed ${money(Math.abs(res.meta.balance.amount), { cents: true })}` : `Balance ${money(res.meta.balance.amount, { cents: true })}`} on ${esc(dt(res.meta.balance.asOf))}, by the bank's own figure.` : ''}
    ${migrationNote}
    ${res.meta.signNote ? esc(res.meta.signNote) : ''}
    ${res.meta.headerless ? '<br>The file has no header row, so its columns were read by what they hold: the date, the amount, and the longest text as the description.' : ''}
    ${res.meta.skipped ? `<br>${res.meta.skipped} row${res.meta.skipped === 1 ? '' : 's'} left out: the date or amount couldn't be read.` : ''}
    ${res.meta.pending ? `<br>${res.meta.pending} pending charge${res.meta.pending === 1 ? '' : 's'} left for your next export, once settled.` : ''}
    ${dupeNote}
    ${res.added ? '<div style="margin-top:8px"><button class="btn tiny" data-undo-file>Undo this import</button></div>' : ''}
  </div>`;
  wireImportActions(note, res, name, again);
  const to = res.account ? ` added to ${res.account.name}` : ` added from ${name}`;
  if (outside && (res.nearDuplicateCount || res.gap || res.capped || res.adds?.ok === false)) show();
  else toast('info', res.added ? `${res.added.toLocaleString()} transaction${res.added === 1 ? '' : 's'}${to}` : quiet ? `Balance updated for ${res.account.name}` : res.sorted ? `${res.sorted} transaction${res.sorted === 1 ? '' : 's'} better sorted` : 'Nothing new in it', res.adds?.ok ? "They add up to the bank's own balance, to the cent." : res.added || quiet ? `From ${name}.` : `Everything in ${name} was already here.`, outside ? show : null);
}

export function renderSync() {
  const sf = data.simplefin || { connected: false };
  const panel = $('#simplefin-panel');
  const help = $('#sync-help');
  // Said on the closed line, so a bank that stopped updating isn't hidden in it.
  const broken = sf.errors?.length || sf.connections?.some((c) => c.healthy === false);
  $('#sync-said').textContent = !sf.connected ? 'optional' : broken ? 'needs a look' : 'on';
  if (broken) $('#sect-sync').open = true;

  if (!sf.connected) {
    help.hidden = false;
    panel.innerHTML = `
      <div class="field" style="margin-bottom:8px">
        <label for="setup-token">SimpleFIN setup code</label>
        <div class="hint">The long code SimpleFIN gives you, which its site calls a Setup Token. It's used once and not kept.</div>
        <input type="text" id="setup-token" placeholder="aHR0cHM6Ly9iZXRhLWJyaWRnZS5zaW1wbGVmaW4ub3Jn..." autocomplete="off" spellcheck="false">
      </div>
      <button class="btn primary" id="sf-connect">Connect</button>
      <span class="hint" id="sf-note" style="margin-left:8px"></span>`;
  } else {
    help.hidden = true;
    const errs = sf.errors || [];
    panel.innerHTML = `
      <div class="note ok" style="margin-top:0">
        <strong>Connected${sf.connections?.length ? ` to ${sf.connections.map((c) => `${esc(c.name)}${c.healthy === false ? ' ⚠' : ''}`).join(', ')}` : ''}</strong><br>
        ${sf.lastSync ? `Last synced ${esc(dt(sf.lastSync))}.` : 'Not synced yet.'}
      </div>
      ${errs.length ? `<div class="note err" style="margin-top:8px">
        <strong>${errs.length} connection problem${errs.length === 1 ? '' : 's'}</strong>
        <ul style="margin:4px 0 0;padding-left:18px">
          ${errs.map((e) => `<li>${esc(e.message)}</li>`).join('')}
        </ul>
        These come from the Bridge — a bank usually needs re-authenticating there.
      </div>` : ''}
      <div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap">
        <button class="btn primary" id="sf-sync">Sync now</button>
        <button class="btn" id="sf-sync-full">Full resync</button>
        <button class="btn" id="sf-disconnect">Disconnect</button>
        <span class="hint" id="sf-note"></span>
      </div>`;
  }
  wireSimpleFin();
}

export function wireSimpleFin() {
  const note = (msg, cls = '') => {
    const el = $('#sf-note');
    if (el) { el.textContent = msg; el.className = `hint ${cls}`; }
  };

  const connect = $('#sf-connect');
  if (connect) connect.onclick = async () => {
    const token = $('#setup-token').value.trim();
    if (!token) return note('Paste the token first.');
    connect.disabled = true;
    note('Claiming token…');
    try {
      await api('/api/simplefin/claim', { setupToken: token });
      note('Connected. Pulling accounts…');
      const res = await api('/api/simplefin/sync', { full: true });
      apply(res);
      toast('info', 'Accounts connected', `${res.added} transactions from ${res.accounts.length} accounts.`);
    } catch (err) {
      note(err.message, 'err');
      connect.disabled = false;
    }
  };

  const runSync = async (btn, full) => {
    btn.disabled = true;
    note(full ? 'Resyncing everything…' : 'Syncing…');
    try {
      const res = await api('/api/simplefin/sync', { full });
      apply(res);
      const bits = [`${res.added} new of ${res.seen} seen`];
      if (res.updated) bits.push(`${res.updated} amended`);
      if (res.nearDuplicateCount) bits.push(`${res.nearDuplicateCount} already imported`);
      const holdings = res.accounts.filter((a) => a.holdings > 0);
      if (holdings.length) bits.push(`${holdings.length} with holdings`);
      note(`${bits.join(', ')}.`, (res.warnings || []).length ? 'err' : '');
      for (const w of res.warnings || []) toast('warn', 'Check this', w.message);
      toast('info', 'Synced', `${res.added} new${res.updated ? `, ${res.updated} amended` : ''} across ${res.accounts.length} accounts.`);
    } catch (err) {
      note(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };
  const sync = $('#sf-sync');
  if (sync) sync.onclick = () => runSync(sync, false);
  const full = $('#sf-sync-full');
  if (full) full.onclick = () => runSync(full, true);

  const disconnect = $('#sf-disconnect');
  if (disconnect) disconnect.onclick = async () => {
    const choice = await ask({
      title: 'Disconnect SimpleFIN?',
      text: 'New activity stops arriving. What it has already brought in can stay, or go with it.',
      choices: [{ label: 'Disconnect, keep what it brought in', value: 'keep', primary: true }, { label: 'Disconnect and delete it', value: 'delete', danger: true }],
    });
    if (!choice) return;
    const removeData = choice === 'delete';
    apply(await api('/api/simplefin/disconnect', { removeData }));
    toast('info', 'Disconnected', removeData ? 'Synced data removed.' : 'Synced data kept.');
  };
}

export async function exportData(format) {
  const res = await api(`/api/export?format=${format}`);
  const blob = new Blob([res.content], { type: format === 'csv' ? 'text/csv' : 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = res.filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('info', format === 'csv' ? 'Spreadsheet ready' : 'Backup ready', `${res.rows.toLocaleString()} transactions, as ${format === 'csv' ? 'a CSV file' : 'a JSON file'}.`);
}

$('#export-csv').onclick = () => exportData('csv');
$('#export-json').onclick = () => exportData('json');

$('#reset-data').onclick = async () => {
  const n = (data?.transactionCount || 0).toLocaleString();
  const a = data?.accounts?.length || 0;
  if (!await ask({ title: 'Start over?', text: `All ${n} transactions and ${a} account${a === 1 ? '' : 's'} are deleted. Your settings are kept. This can't be undone, so use "Save a full backup" first if you might want them back: adding that file here brings everything back.`, choices: [{ label: 'Delete everything and start over', danger: true }] })) return;
  apply(await api('/api/reset', {}));
  $('#data-note').textContent = 'Data reset.';
};
