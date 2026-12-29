// The Budget screen and goals.
import { $, CATEGORIES, data, esc, money, monthName, rest } from './base.js';
import { catIcon } from './icons.js';
import { api, apply } from './load.js';
import { ADD_FIRST, goalMonths } from './render.js';
import { toast } from './notifications.js';

// ----------------------------------------------------------------- budget
export function renderBudget() {
  const b = data.budget;
  const note = $('#budget-note');
  const body = $('#budget-body');

  if (!b.configured) {
    note.textContent = 'Decide what each part of your spending gets, and see how it is going.';
    const sug = data.budgetSuggestions || [];
    // With nothing to suggest it still said "start from what you actually
    // spend" over an empty list and a "Use these as my budget" button that
    // budgeted nothing.
    if (!sug.length) {
      body.innerHTML = `<div class="empty"><strong>No budget yet</strong>
        Once a month or so of spending is in, figures to start from appear here, taken from what you actually spend. ${ADD_FIRST}</div>`;
      renderGoals();
      return;
    }
    body.innerHTML = `
      <div class="card-head"><h2>Start from what you usually spend</h2></div>
      <p class="lead">Each figure is a usual month of yours. Change any of them, or untick what you'd rather leave out.</p>
      <div class="rows sug-rows">
        ${sug.map((x) => `<div class="row">
          <label class="name sug-pick"><input type="checkbox" checked data-sug="${esc(x.category)}"> ${catIcon(x.category)} ${esc(x.category)}</label>
          <span class="cur-field"><input class="sug-amt" type="number" min="0" step="any" value="${x.amount}" data-sug-amt="${esc(x.category)}" aria-label="Budget for ${esc(x.category)}"></span>
        </div>`).join('')}
        <div id="sug-total">${sug.length ? suggestionTotal(sug) : ''}</div>
      </div>
      <button class="btn primary" id="adopt-budget">Use these as my budget</button>
      ${sug.some((x) => x.rollover) ? `<p class="chart-note">What's left of ${esc(listed(sug.filter((x) => x.rollover).map((x) => x.category)))} at the end of a month carries into the next.</p>` : ''}`;
    // What is ticked, at the figures shown.
    const picked = () => sug
      .filter((x) => $(`[data-sug="${CSS.escape(x.category)}"]`)?.checked)
      .map((x) => {
        const v = $(`[data-sug-amt="${CSS.escape(x.category)}"]`)?.value;
        return { ...x, amount: v === '' || !(Number(v) >= 0) ? x.amount : Number(v) };
      });
    const repaint = () => {
      const p = picked();
      $('#sug-total').innerHTML = p.length ? suggestionTotal(p) : '';
      const adopt = $('#adopt-budget');
      adopt.disabled = !p.length;
      adopt.textContent = p.length === sug.length ? 'Use these as my budget' : `Budget these ${p.length}`;
    };
    for (const el of body.querySelectorAll('[data-sug], [data-sug-amt]')) el.oninput = repaint;
    const adopt = $('#adopt-budget');
    if (adopt) adopt.onclick = async () => {
      const p = picked();
      if (!p.length) return;
      adopt.disabled = true;
      apply(await api('/api/budget/adopt', {
        categories: p.map((x) => x.category),
        amounts: Object.fromEntries(p.map((x) => [x.category, x.amount])),
      }));
      toast('info', 'Budget created', `${p.length} categor${p.length === 1 ? 'y' : 'ies'}, carrying leftovers forward where it makes sense.`);
    };
    renderGoals();
    return;
  }

  const t = b.totals;
  const month = monthName(data.report.currentMonth).split(' ')[0];
  note.textContent = `${t.daysLeft > 1 ? `${t.daysLeft} days left in ${month}, counting today` : `The last day of ${month}`}${data.dataBehind && data.mode !== 'demo' ? ` · nothing imported after ${data.dataBehind.through}` : ''}`;

  // One answer and one line, where four tiles stood: "$3,200 available
  // this month" sat beside "$3,453 spent", which read as money still there.
  const over = t.remaining < 0;
  const used = t.available > 0 ? Math.min(100, (t.spent / t.available) * 100) : (t.spent > 0 ? 100 : 0);
  body.innerHTML = `
    <div class="budget-sum${over ? ' over' : ''}">
      <div class="budget-sum-top">
        <div><div class="n">${money(Math.abs(rest(t.available, t.spent)))} ${over ? 'over' : 'left'}</div>
          <div class="k">${money(t.spent)} spent of the ${money(t.available)} planned${t.overspentCategories ? ` · ${t.overspentCategories} categor${t.overspentCategories === 1 ? 'y' : 'ies'} over` : ''}</div></div>
        <button class="btn tiny" id="budget-edit" aria-pressed="${budgetEditing}">${budgetEditing ? 'Done' : 'Change amounts'}</button>
      </div>
      <div class="env-track"><div class="env-fill ${over ? 'over' : used > 90 ? 'tight' : 'ok'}" style="width:${used}%"></div></div>
    </div>
    <div class="${budgetEditing ? 'budget-editing' : ''}">${b.envelopes.map(envelopeRow).join('')}</div>
    ${b.unbudgeted.length ? `
      <details class="flag-more quiet" data-key="unbudgeted">
        <summary>
          ${money(b.unbudgetedTotal)} spent outside the budget, in ${b.unbudgeted.length === 1 ? esc(b.unbudgeted[0].category) : `${b.unbudgeted.length} categories`}
        </summary>
        <div class="rows">
          ${b.unbudgeted.map((u) => `
            <div class="row with-ico">
              ${catIcon(u.category)}
              <div class="name">${esc(u.category)}</div>
              <div style="display:flex;gap:8px;align-items:center">
                <span class="amt">${money(u.amount)}</span>
                <button class="btn tiny" data-budget-add="${esc(u.category)}" data-amount="${u.amount}">Budget it</button>
              </div>
            </div>`).join('')}
        </div>
      </details>` : ''}
    ${budgetEditing ? addCategoryForm(b) : ''}`;

  $('#budget-edit').onclick = () => {
    budgetEditing = !budgetEditing;
    renderBudget();
    (budgetEditing ? $('[data-budget-for]') : $('#budget-edit'))?.focus();
  };
  wireBudget();
}

const listed = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

// The amount boxes and Remove wait for "Change amounts": a box and a button on
// every category made each one three lines on a phone, for something done
// once a month at most.
let budgetEditing = false;

/**
 * A budget for a category with nothing spent in it yet: a trip, presents.
 * "Budget it" only reached categories already spent in, so planning ahead
 * had no way in.
 */
export function addCategoryForm(b) {
  const have = new Set([...b.envelopes.map((e) => e.category), ...b.unbudgeted.map((u) => u.category)]);
  const free = (CATEGORIES || []).filter((c) => !have.has(c) && !['Income', 'Transfer', 'Savings'].includes(c));
  if (!free.length) return '';
  return `
    <form id="budget-add-form" class="budget-add">
      <select id="budget-add-cat" aria-label="Category to budget">${free.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
      <span class="cur-field"><input type="number" id="budget-add-amt" min="0" step="any" placeholder="a month" required aria-label="Monthly amount"></span>
      <button class="btn tiny" type="submit">Add a category</button>
    </form>`;
}

/**
 * What is left in an envelope. "$0 left · $0/day" says nothing twice: a used-up
 * envelope says so, and a per-day figure only appears once it is a dollar or
 * more, which is when it can steer a choice.
 */
/** "January", the month after the one on screen. */
export function nextMonthName() {
  const [y, m] = String(data.report?.currentMonth || '').split('-').map(Number);
  if (!y || !m) return 'next month';
  return new Date(y, m, 1).toLocaleString('en-US', { month: 'long' });
}

export function envelopeLeft(e, over) {
  // A rolling envelope's overspend is next month's problem, and the page
  // said only "$371 over" while January's $110 quietly became -$261.
  if (over && e.rollover) {
    const short = Math.round((-e.remaining - e.budgeted) * 100) / 100;
    return short > 0
      ? `${money(-e.remaining)} over: ${nextMonthName()} starts ${money(short)} short`
      : `${money(-e.remaining)} over, taken from ${nextMonthName()}'s ${money(e.budgeted)}`;
  }
  if (over) return `${money(-e.remaining)} over`;
  if (e.remaining < 0.5) return e.available > 0 ? 'all used' : 'nothing set aside';
  return `${money(e.remaining)} left${e.safePerDay >= 1 && data.budget.totals.daysLeft > 1 ? ` · ${money(e.safePerDay)}/day` : ''}${e.rollover ? `, the rest carries into ${nextMonthName()}` : ''}`;
}

/** What last month left behind, said as what happened: "-$362 carried in" was a ledger's way to put it. */
function carriedIn(e) {
  const n = Math.round(e.broughtForward || 0);
  if (!n) return '';
  const last = monthName(data.report.lastMonth.key).split(' ')[0];
  return n > 0 ? ` · includes ${money(n)} left from ${last}` : ` · ${money(e.budgeted)} less the ${money(-n)} ${last} went over`;
}

export function envelopeRow(e) {
  const pct = e.available > 0 ? Math.min(100, (e.spent / e.available) * 100) : (e.spent > 0 ? 100 : 0);
  const over = e.remaining < 0;
  return `
    <div class="env with-ico" data-category="${esc(e.category)}">
      ${catIcon(e.category)}
      <div class="env-name">${esc(e.category)}${!over && e.status === 'ahead' ? ' <span class="tag warn" title="More than usual gone by this day of the month">going fast</span>' : ''}</div>
      <div class="env-amt">${money(e.spent)} <span class="of">of ${money(e.available)}</span></div>
      <div class="env-track"><div class="env-fill ${e.status}" style="width:${pct}%"></div></div>
      <div class="env-meta">
        <span${over ? ' class="over"' : ''}>
          ${envelopeLeft(e, over)}
          ${carriedIn(e)}
        </span>
        <span class="env-edit">
          <span class="cur-field"><input type="number" step="any" min="0" value="${e.budgeted}" data-budget-for="${esc(e.category)}" aria-label="Budget for ${esc(e.category)}"></span>
          <button class="btn tiny" data-budget-remove="${esc(e.category)}">Remove</button>
        </span>
      </div>
    </div>`;
}

export function wireBudget() {
  for (const input of document.querySelectorAll('[data-budget-for]')) {
    input.onchange = async () => {
      const category = input.dataset.budgetFor;
      const env = data.budget.envelopes.find((e) => e.category === category);
      // An emptied box is not a budget of $0: put the figure back.
      if (input.value.trim() === '' || !(Number(input.value) >= 0)) { input.value = env?.budgeted ?? ''; return; }
      apply(await api('/api/budget/set', { category, amount: Number(input.value), rollover: env?.rollover }));
    };
  }
  for (const btn of document.querySelectorAll('[data-budget-remove]')) {
    btn.onclick = async () => {
      const category = btn.dataset.budgetRemove;
      const env = data.budget.envelopes.find((e) => e.category === category);
      const res = await api('/api/budget/remove', { category });
      apply(res);
      toast('info', 'Removed from the budget', `${category} (${money(env?.budgeted || 0)} a month) is no longer budgeted.`, null, { undo: res.undo });
    };
  }
  const addForm = $('#budget-add-form');
  if (addForm) addForm.onsubmit = async (e) => {
    e.preventDefault();
    // Read before saving: the save redraws the form, emptying the box.
    const category = $('#budget-add-cat').value;
    const amount = Number($('#budget-add-amt').value);
    const res = await api('/api/budget/set', { category, amount, rollover: true });
    apply(res);
    toast('info', 'Added to the budget', `${category}, ${money(amount)} a month, rolling over.`, null, { undo: res.undo });
  };
  for (const btn of document.querySelectorAll('[data-budget-add]')) {
    btn.onclick = async () => apply(await api('/api/budget/set', {
      category: btn.dataset.budgetAdd,
      amount: Math.ceil(Number(btn.dataset.amount) / 5) * 5,
      rollover: true,
    }));
  }
  renderGoals();
}

/**
 * The suggested budget in all, against what comes in: the one comparison
 * worth seeing before adopting it.
 */
export function suggestionTotal(sug) {
  const total = sug.reduce((t, x) => t + x.amount, 0);
  const income = data.report?.affordability?.income || 0;
  const gap = income - total;
  const saving = data.report?.affordability?.observedSavings || 0;
  const against = income <= 0 ? ''
    : gap >= 0 ? `against about ${money(income)} coming in, leaving ${money(gap)} to save or spend elsewhere${saving >= 1 && saving <= gap
      ? `, about ${money(saving)} of it already going to savings each month` : ''}`
    : `${money(-gap)} more than the ${money(income)} or so coming in`;
  return `
    <div class="row total-row">
      <div class="name">In all<div class="meta">${esc(against)}</div></div>
      <div class="amt">${money(total)}</div>
    </div>`;
}

export function renderGoals() {
  const goals = data.goals || [];
  // Somewhere the money can actually sit: not a card or a loan.
  const accounts = (data.netWorth?.groups || []).flatMap((g) => g.accounts).filter((a) => !a.liability && a.id);
  $('#goals-note').textContent = goals.length ? `${goals.length} in progress` : '';
  $('#goals-body').innerHTML = `
    ${goals.length ? '' : `
      <p class="lead">Saving for something? Say what it is and how much it takes, and this shows how close you are.</p>`}
    ${goals.map((g) => {
      const label = g.complete ? 'done'
        : g.onTrack === false ? `needs ${money(g.requiredMonthly)} a month; ${g.observedMonthly < 0 ? `it's falling ${money(-g.observedMonthly)}` : `you're saving ${money(g.observedMonthly)}`}`
        : g.onTrack ? `on track at ${money(g.observedMonthly)} a month`
        : g.projectedMonths ? `about ${g.projectedMonths} months at the current rate`
        : 'no savings observed yet';
      const source = g.account
        ? `<span class="goal-source">follows ${esc(g.account.name)}</span>`
        : `<label class="goal-source">${g.accountMissing ? 'account gone · ' : ''}saved
            <span class="cur-field"><input type="number" class="goal-saved" data-goal-saved="${esc(g.id)}" value="${esc(String(g.saved))}" min="0" step="any" aria-label="Amount saved toward ${esc(g.name)}"></span>
          </label>`;
      return `
        <div class="env">
          <div class="env-name" ${g.sharesWith?.length ? `title="The same ${money(g.saved)} in ${esc(g.account.name)} counts toward ${esc(g.sharesWith.join(' and '))} too"` : ''}>${esc(g.name)} ${g.complete ? '<span class="tag">reached</span>' : g.onTrack === false ? '<span class="tag warn">behind</span>' : ''}</div>
          <div class="env-amt">${money(g.saved)} <span class="of">of ${money(g.target)}</span></div>
          <div class="env-track"><div class="env-fill ${g.complete ? 'ok' : g.onTrack === false ? 'tight' : 'ok'}" style="width:${g.pct}%"></div></div>
          <div class="env-meta goal-meta">
            <span>${esc(label)}${g.targetDate ? ` · by ${esc(monthName(g.targetDate))}` : ''}${g.sharesWith?.length
              ? ` · <span class="stale-figure">the same ${money(g.saved)} also counts toward ${esc(g.sharesWith.join(' and '))}</span>` : ''}</span>
            <span class="goal-actions">${source}<button class="btn tiny" data-goal-remove="${esc(g.id)}">Remove</button></span>
          </div>
        </div>`;
    }).join('')}
    <details class="add-fold" data-key="goal-add"><summary class="btn">Add a goal</summary>
    <form id="goal-form" class="goal-form labelled-form">
      <label class="field wide"><span>Saving for</span><input type="text" id="goal-name" placeholder="e.g. a trip to Japan" required maxlength="80"></label>
      <label class="field"><span>How much</span><span class="cur-field"><input type="number" id="goal-target" min="1" step="any" required></span></label>
      <label class="field"><span>By when</span><select id="goal-date">
        <option value="">No date</option>
        ${goalMonths(data?.asOf).map(([v, label]) => `<option value="${v}">By ${label}</option>`).join('')}
      </select></label>
      <label class="field wide"><span>Where the money is</span><select id="goal-account">
        <option value="">I'll enter what's saved</option>
        ${accounts.map((a) => `<option value="${esc(a.id)}">Follow ${esc(a.name)} (${money(a.signed)})</option>`).join('')}
      </select></label>
      <label class="field"><span>Saved so far</span><span class="cur-field"><input type="number" id="goal-saved" min="0" step="any"></span></label>
      <div class="form-actions"><button class="btn primary" type="submit">Add goal</button></div>
    </form></details>`;

  for (const btn of document.querySelectorAll('[data-goal-remove]')) {
    btn.onclick = async () => apply(await api('/api/goals/remove', { id: btn.dataset.goalRemove }));
  }
  for (const input of document.querySelectorAll('[data-goal-saved]')) {
    input.onchange = async () => {
      const saved = Number(input.value);
      if (!Number.isFinite(saved) || saved < 0) { input.value = ''; return; }
      input.disabled = true;
      try {
        apply(await api('/api/goals/set', { id: input.dataset.goalSaved, saved }));
      } catch (err) {
        toast('warn', "Couldn't update the goal", err.message);
        input.disabled = false;
      }
    };
  }
  const pick = $('#goal-account');
  const savedField = $('#goal-saved');
  // Following an account fills itself in, so "Saved so far" goes, label and all.
  if (pick) pick.onchange = () => { savedField.closest('.field').hidden = !!pick.value; };
  const form = $('#goal-form');
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      apply(await api('/api/goals/set', {
        name: $('#goal-name').value.trim(),
        target: Number($('#goal-target').value),
        targetDate: $('#goal-date').value || null,
        accountId: pick.value || null,
        saved: pick.value ? 0 : Number(savedField.value) || 0,
      }));
    } catch (err) {
      toast('warn', "Couldn't add the goal", err.message);
    }
  };
}
