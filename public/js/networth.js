// The Net worth screen.
import { $, ACCOUNT_KINDS, ageText, data, dt, esc, money, monthName, nameOf, rest } from './base.js';
import { api, apply } from './load.js';
import { cardGap, chartWidth, labelEvery, markAttrs, wireReadout } from './overview.js';
import { ADD_FIRST } from './render.js';
import { ask, toast, typedAmount } from './notifications.js';

// -------------------------------------------------------------- net worth
/** The two sides of the figure, in a sentence: what is owned, and what is owed. */
function ownOwe(nw, uncounted, partial) {
  const owed = nw.debts ? money(nw.debts) : '';
  // Money sent on a rhythm to an account that isn't here is missing from this.
  const places = [...new Set((data.regularMoves || []).filter((m) => m.away).map((m) => nameOf(m.merchant).replace(/^Transfer to /, '')))];
  const elsewhere = places.length ? ` This leaves out what you've moved to ${esc(places.length < 3 ? places.join(' and ') : `${places.length} other accounts`)}, because ${places.length > 1 ? "those accounts aren't" : "that account isn't"} here. <button class="linkish" data-open-accounts>Add ${places.length > 1 ? 'them' : 'it'}</button>` : '';
  // "Owe nothing" is only what these accounts say: a card paid from one of
  // them may not be here.
  if (!partial && (cardGap() || data.cardsCounted)) return `You own ${money(nw.assets)}${owed ? ` and owe ${owed}` : ''}, without what you owe on a card that isn't here.${elsewhere}`;
  if (!partial) return `You own ${money(nw.assets)} and owe ${owed || 'nothing'}.${elsewhere}`;
  const unknown = uncounted.length ? ` What you owe on ${esc(uncounted.length === 1 ? uncounted[0] : `${uncounted.length} accounts`)} isn't known yet.` : '';
  return `Counted so far: ${money(nw.assets)} owned${owed ? ` and ${owed} owed` : ''}.${unknown}${elsewhere}`;
}

export function renderNetWorth() {
  const nw = data.netWorth;
  const away = data.mode !== 'demo' && data.dataBehind;
  // Pay goes to an account whose balance isn't known, so money moved there from
  // another looks lost: $22,051 falling to $0, for someone who changed banks.
  const needs = data.runway?.needs;
  $('#nw-note').textContent = away && nw.groups.length ? `as of ${dt(away.through)}` : needs ? `needs what's in ${needs}` : nw.change
    ? `${Math.round(Math.abs(nw.change.amount)) ? `${nw.change.amount >= 0 ? 'up' : 'down'} ${money(Math.abs(nw.change.amount))}` : 'no change'} since ${nw.change.since}${nw.change.estimated ? ', estimated' : ''}`
    : nw.groups.length ? 'tracking from today' : (nw.unknown || []).length ? 'needs a balance to start from' : 'nothing yet';

  // A card with no balance is not a card with nothing owed on it.
  const uncounted = nw.uncountedDebts || [];
  // The headline names everything it leaves out, owned or owed.
  const leftOut = [...uncounted, ...(nw.uncountedAssets || [])];
  const allWithout = leftOut.length <= 2 ? leftOut.join(' and ') : `${leftOut.length} accounts`;
  // Which way the missing figures would move it: a card's balance can only
  // take it down, savings only up. "$20,874 net worth" with a card left out
  // read as the answer; it is the most it can be.
  const owedMissing = uncounted.length > 0, ownedMissing = (nw.uncountedAssets || []).length > 0;
  const bound = owedMissing && ownedMissing ? 'counted so far' : owedMissing ? 'at most' : ownedMissing ? 'at least' : '';
  // What isn't counted, as a list to work down, each with a box for its figure.
  const missing = nw.unknown || [];
  const checklist = missing.length ? `
    <div class="nw-missing">
      <div class="nw-missing-head">${missing.length === 1 ? 'One balance' : `${missing.length} balances`} to add for the whole picture</div>
      ${missing.map((u) => `
        <div class="nw-missing-row">
          <div class="nw-missing-what">
            <div class="name">${esc(u.name)}</div>
            <div class="meta">${u.fromPositions
              ? "Its activity download carries no value. Drop Fidelity's Positions download (Positions, then the download icon) on Accounts &amp; data, or type it here"
              : u.canSet ? `${u.liability ? 'Card downloads often carry no balance' : 'Its download carries no balance'}: type ${u.liability ? 'what you owe' : 'it'} from the bank's site or app`
              : esc(u.reason)}</div>
          </div>
          ${u.canSet ? `<form class="nw-fill" data-fill="${esc(u.id)}" data-liability="${u.liability ? 1 : ''}" data-name="${esc(u.name)}" novalidate>
            <label class="cur-box"><span aria-hidden="true">${esc(money(0).replace(/[\d.,\s]/g, '') || '$')}</span><input inputmode="decimal" autocomplete="off" aria-label="${u.liability ? `What you owe on ${esc(u.name)}` : `Balance of ${esc(u.name)}`}" placeholder="${u.liability ? 'owed' : 'balance'}"></label>
            <button class="btn tiny primary">Add</button>
            <span class="nw-fill-err" role="alert"></span>
          </form>` : '<span class="meta">unknown</span>'}
        </div>`).join('')}
    </div>` : '';
  // With no account at all, "$0 net worth · $0 assets · $0 debts" read as a
  // verdict on a person the app knows nothing about.
  const none = !nw.groups.length && !nw.unknown.length;
  // Accounts, and no balance for any: "at most $0" over a chart falling to
  // it was drawn from nothing. Only the boxes to fill in are shown.
  const blind = nw.unknown.length > 0 && (!nw.groups.length || (!!needs && !nw.assets && !nw.debts));
  $('#nw-body').innerHTML = none ? `<div class="empty"><strong>Nothing to add up yet</strong>${ADD_FIRST} and its balance shows here, or add something by hand below: a house, a pension, a loan.</div>` : `
    ${blind ? '' : `<div class="nw-head">
      <div class="nw-stat"><div class="n">${bound ? `<span class="bound">${bound}</span>` : ''}${money(rest(nw.assets, nw.debts))}</div><div class="k">net worth${leftOut.length ? `, without ${esc(allWithout)}` : ''}</div></div>
      <p class="nw-said">${ownOwe(nw, uncounted, leftOut.length)}</p>
    </div>`}
    ${checklist}
    ${blind || needs ? '' : `<div id="nw-chart">${netWorthChart(nw.history, chartWidth($('#nw-body')), nw.noPay)}</div>`}
    ${nw.groups.map((g) => `
      <div class="nw-group">
        <div class="table-title">${esc(g.group)}${g.accounts.length > 1 ? `<span class="amt">${money(g.total, { cents: true })}</span>` : ''}</div>
        <div class="rows">
          ${g.accounts.map((a) => `
            <div class="row">
              <div><div class="name">${esc(a.name)}</div>
                <div class="meta">${esc(a.kindLabel || a.kind)}${a.manual ? ' · tracked by hand' : ''}${a.inCredit ? ' · in credit: the card owes you' : ''}${a.byHand
                  ? ` · <span class="${a.stale ? 'stale-figure' : ''}">${a.typed ? `${money(a.typed.amount)} you entered on ${esc(dt(a.typed.on))}, with ${a.typed.rows} transaction${a.typed.rows === 1 ? '' : 's'} since` : `you entered it ${esc(ageText(a.ageDays))}`}</span> · <button class="linkish" data-set-balance="${esc(a.id)}" data-liability="${a.liability ? 1 : ''}" data-name="${esc(a.name)}">change</button>`
                  : a.updatedAt ? ` · ${a.stale ? `<span class="stale-figure" title="A figure typed in by hand; update it below if it has moved">set ${esc(ageText(a.ageDays))}</span>` : esc(dt(a.updatedAt))}` : ''}</div></div>
              <div class="amt">${money(a.signed, { cents: true })}</div>
            </div>`).join('')}
        </div>
      </div>`).join('')}
    ${nw.staleManual?.length ? `<p class="chart-note" style="margin-top:12px">
      ${nw.staleManual.length === 1
        ? `${esc(nw.staleManual[0].name)}'s ${money(Math.abs(nw.staleManual[0].signed))} was typed in ${esc(ageText(nw.staleManual[0].ageDays))}`
        : `${nw.staleManual.length} figures you typed in are out of date`}, and net worth counts ${nw.staleManual.length === 1 ? 'it' : 'them'} as today's. ${nw.staleManual.every((a) => a.byHand) ? `Use "change" beside ${nw.staleManual.length === 1 ? 'it' : 'them'}` : 'Update them under Accounts or with "change"'} if ${nw.staleManual.length === 1 ? 'it has' : 'they have'} moved.</p>` : ''}
    ${data.debtPayoff?.length ? `
      <div class="nw-group">
        <div class="table-title">When debts clear</div>
        <div class="rows">${data.debtPayoff.map((d) => `
          <div class="row">
            <div><div class="name">${esc(d.name)}</div>
              <div class="meta">${d.monthsToClear ? `clear around ${esc(dt(d.payoffDate))} at ${money(d.monthlyPayoff)} a month`
                : d.paidInFull ? 'paid in full each month: this is this month\'s bill, not debt to clear'
                : 'no repayment observed yet'}</div></div>
            <div class="amt">${money(d.balance, { cents: true })}</div>
          </div>`).join('')}</div>
      </div>` : ''}`;
  wireReadout($('#nw-chart'));

  renderManualAccounts();
}

export function netWorthChart(history, W = 600, noPay = false) {
  if (!history || history.length < 2) {
    return `<p style="font-size:12.5px;color:var(--faint)">${noPay ? 'Add the account your pay goes into and the months so far appear here as a line. Without it, only spending shows.' : 'A line appears here once there are a few months of history. A point is recorded each day you open the app.'}</p>`;
  }
  const H = 150, pad = 24;
  const every = labelEvery(history.length, W - pad * 2, 64);
  const values = history.map((h) => h.net);
  // Scaled to the range it moved in, not from zero: an $8,000 rise on
  // $100,000 drawn from zero is a flat line. The top and bottom are labelled,
  // so the scale is never hidden.
  const vMin = Math.min(...values), vMax = Math.max(...values);
  const room = Math.max((vMax - vMin) * 0.15, Math.abs(vMax) * 0.005, 1);
  // An end figure goes on the side the line leaves from: above the first
  // point of a line that then climbs, the figure ran along the line. One
  // under the line needs room above the month names.
  const endBelow = (i) => {
    const next = i === 0 ? 1 : i === values.length - 1 ? values.length - 2 : -1;
    return next >= 0 && next < values.length && next !== i && values[next] > values[i];
  };
  const anyBelow = values.length > 1 && (endBelow(0) || endBelow(values.length - 1));
  const lo = vMin - room * (anyBelow ? 2.5 : 1);
  const hi = vMax + room;
  const span = hi - lo || 1;
  const x = (i) => pad + (i / (history.length - 1)) * (W - pad * 2);
  const y = (v) => H - pad - ((v - lo) / span) * (H - pad * 2);
  const pt = (i) => `${x(i).toFixed(1)} ${y(history[i].net).toFixed(1)}`;
  // The figures sit on the line: where it starts, where it is now, and its
  // high and low if those fall between. A scale at the right edge put the
  // top figure on the last point and left the bottom one floating alone.
  const last = history.length - 1;
  const hiAt = values.indexOf(vMax), loAt = values.indexOf(vMin);
  const labelled = [...new Set([0, last, hiAt, loAt])].filter((i) => i === 0 || i === last || (Math.abs(i - 0) > 1 && Math.abs(i - last) > 1));
  const scale = labelled.map((i) => {
    const below = i === 0 || i === last ? endBelow(i) : i === loAt;
    const anchor = i === 0 ? 'start' : i === last ? 'end' : 'middle';
    return `<text class="fig" x="${x(i).toFixed(1)}" y="${(y(values[i]) + (below ? 16 : -8)).toFixed(1)}" text-anchor="${anchor}">${money(values[i])}</text>`;
  }).join('');
  const d = history.map((h, i) => `${i ? 'L' : 'M'}${pt(i)}`).join(' ');
  const area = `${d} L${x(history.length - 1).toFixed(1)} ${H - pad} L${pad} ${H - pad} Z`;
  // Estimated months are dashed up to the first real point, so the line
  // shows where the guesswork ends.
  const lastEst = history.map((h) => !!h.estimated).lastIndexOf(true);
  const dashed = lastEst >= 0 ? history.slice(0, lastEst + 2).map((h, i) => `${i ? 'L' : 'M'}${pt(i)}`).join(' ') : '';
  const solid = history.slice(Math.max(0, lastEst + 1)).map((h, i) => `${i ? 'L' : 'M'}${pt(i + Math.max(0, lastEst + 1))}`).join(' ');
  const firstReal = history.find((h) => !h.estimated);
  return `
    <svg viewBox="0 0 ${W} ${H}" class="chart" style="height:150px" role="group" aria-label="Net worth over time${lastEst >= 0 ? ', earlier months estimated' : ''}">
      <path d="${area}" fill="var(--accent)" opacity=".12"/>
      ${scale}
      ${dashed ? `<path d="${dashed}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-dasharray="5 4" stroke-linejoin="round" opacity=".8"/>` : ''}
      ${solid.includes('L') ? `<path d="${solid}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>` : ''}
      <circle cx="${x(history.length - 1).toFixed(1)}" cy="${y(values.at(-1)).toFixed(1)}" r="3.5" fill="var(--accent)"/>
      ${history.map((h, i) => (i % every === 0
        ? `<text x="${x(i).toFixed(1)}" y="${H - 6}" font-size="11" fill="var(--muted)" text-anchor="${i === 0 ? 'start' : 'middle'}">${esc(h.label)}</text>` : '')).join('')}
      ${history.map((h, i) => {
        const prev = history[i - 1];
        const change = prev ? h.net - prev.net : 0;
        const said = `${monthName(h.month)}: ${money(h.net)}${h.estimated ? ' (estimated)' : ''}${prev && Math.round(change) ? `, ${change > 0 ? 'up' : 'down'} ${money(Math.abs(change))} since ${esc(prev.label)}` : ''}`;
        return `<g ${markAttrs(said)}><circle class="hit" cx="${x(i).toFixed(1)}" cy="${y(h.net).toFixed(1)}" r="11"/><circle class="dot" cx="${x(i).toFixed(1)}" cy="${y(h.net).toFixed(1)}" r="4.5"/></g>`;
      }).join('')}
    </svg>
    <p class="chart-read" aria-live="polite"></p>
    ${lastEst >= 0 ? `<p class="chart-note">Dashed is an estimate, from what came in and went out; it leaves out market moves. ${
      firstReal && firstReal !== history.at(-1) ? `Solid from ${esc(firstReal.label)}, when the app began recording real balances.` : 'Each month turns solid as the app records real balances.'}</p>` : ''}`;
}

export function renderManualAccounts() {
  const manual = data.manualAccounts || [];
  $('#nw-accounts').innerHTML = `
    ${manual.length ? `<div class="rows" style="margin-bottom:14px">${manual.map((a) => `
      <div class="row">
        <div><div class="name">${esc(a.name)}</div><div class="meta">${esc(ACCOUNT_KINDS.find((k) => k.id === a.kind)?.label || a.kind)}${a.updatedAt ? ` · updated ${esc(dt(a.updatedAt))}` : ''}</div></div>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="cur-field"><input type="number" step="any" value="${a.balance}" data-manual-balance="${esc(a.id)}" aria-label="${ACCOUNT_KINDS.find((k) => k.id === a.kind)?.liability ? 'Owed on' : 'Worth of'} ${esc(a.name)}"></span>
          <button class="btn tiny" data-manual-remove="${esc(a.id)}">Remove</button>
        </div>
      </div>`).join('')}</div>` : ''}
    <details class="add-fold" data-key="manual-add"><summary class="btn">Add something</summary>
    <form id="manual-form" class="labelled-form">
      <label class="field wide"><span>What it is</span><input type="text" id="manual-name" placeholder="e.g. our house, the car loan" required maxlength="80"></label>
      <label class="field"><span>Kind</span><select id="manual-kind"></select></label>
      <label class="field"><span id="manual-balance-said">Worth</span><span class="cur-field"><input type="number" id="manual-balance" step="any" min="0" required></span></label>
      <div class="form-actions"><button class="btn primary" type="submit">Add it</button></div>
    </form></details>`;

  const kindSel = $('#manual-kind');
  if (kindSel) {
    kindSel.innerHTML = (ACCOUNT_KINDS || []).map((k) => `<option value="${esc(k.id)}">${esc(k.label)}</option>`).join('');
    // A debt is typed as what's owed, and the label says so: "Enter a debt as
    // a positive amount owed" was a rule to remember under a box saying "Balance".
    if (ACCOUNT_KINDS.some((k) => k.id === 'property')) kindSel.value = 'property';
    const said = () => { $('#manual-balance-said').textContent = ACCOUNT_KINDS.find((k) => k.id === kindSel.value)?.liability ? 'Owed' : 'Worth'; };
    kindSel.onchange = said;
    said();
  }
  for (const input of document.querySelectorAll('[data-manual-balance]')) {
    input.onchange = async () => {
      const a = manual.find((x) => x.id === input.dataset.manualBalance);
      // An emptied box is not a balance of $0: put the old figure back.
      if (input.value.trim() === '' || !Number.isFinite(Number(input.value))) { input.value = a.balance; return; }
      apply(await api('/api/accounts/manual', { ...a, balance: Number(input.value) }));
      toast('info', 'Balance updated', `${a.name} is now ${money(Number(input.value))}, as of today.`);
    };
  }
  for (const form of document.querySelectorAll('form.nw-fill')) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const input = form.querySelector('input');
      const err = form.querySelector('.nw-fill-err');
      const n = typedAmount(input.value);
      if (!Number.isFinite(n)) {
        err.textContent = 'Type an amount, like 1,250.00.';
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      const owed = !!form.dataset.liability;
      try {
        apply(await api('/api/accounts/balance', { id: form.dataset.fill, balance: owed ? Math.abs(n) : n }));
        toast('info', 'Balance added', `${form.dataset.name}: ${money(Math.abs(n))}${owed ? ' owed' : ''}, as of today. The next download that carries a balance replaces it.`);
      } catch (x) {
        err.textContent = x.message;
      }
    };
  }
  for (const btn of document.querySelectorAll('[data-set-balance]')) {
    btn.onclick = async () => {
      const owed = !!btn.dataset.liability;
      const said = await ask({
        title: owed ? `How much is owed on ${btn.dataset.name}?` : `What's in ${btn.dataset.name}?`,
        text: "From the bank's site or app, as it stands today. The next download that carries a balance replaces it.",
        field: { money: true, placeholder: owed ? 'what you owe' : 'the balance', check: (v) => (Number.isFinite(typedAmount(v)) ? '' : 'Type an amount, like 1,250.00.') },
        choices: [{ label: 'Save', primary: true }],
      });
      if (said === null) return;
      const n = typedAmount(said);
      try {
        apply(await api('/api/accounts/balance', { id: btn.dataset.setBalance, balance: owed ? Math.abs(n) : n }));
        toast('info', 'Balance added', `${btn.dataset.name}: ${money(Math.abs(n))}${owed ? ' owed' : ''}, as of today.`);
      } catch (err) {
        toast('warn', "Couldn't save it", err.message);
      }
    };
  }
  for (const btn of document.querySelectorAll('[data-manual-remove]')) {
    btn.onclick = async () => {
      const a = manual.find((x) => x.id === btn.dataset.manualRemove);
      // A house is one click from leaving net worth; ask once.
      if (!await ask({ title: `Remove ${a?.name || 'this account'}?`, text: `Its ${money(a?.balance || 0)} comes out of your net worth.`, choices: [{ label: 'Remove it', danger: true }] })) return;
      apply(await api('/api/accounts/manual/remove', { id: btn.dataset.manualRemove }));
    };
  }
  const form = $('#manual-form');
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    apply(await api('/api/accounts/manual', {
      name: $('#manual-name').value,
      kind: $('#manual-kind').value,
      balance: Number($('#manual-balance').value),
    }));
  };
}
