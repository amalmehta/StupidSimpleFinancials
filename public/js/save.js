// Ways to save: what to cancel, habits worth trimming, and anything you'd like to keep an eye on.
import { howOften } from '../views.js';
import { $, data, dt, esc, money, nameOf } from './base.js';
import { catIcon } from './icons.js';
import { api, apply } from './load.js';
import { toast } from './notifications.js';
import { OLDER, TOO_SOON, tooSoon } from './overview.js';

// Everything in the first list is yours to decide, and says so once, in its
// heading. "Clear case" and "likely" on every row were tags that told nobody
// what to do; only the ones the app has no opinion on carry one.
export const CONF_LABEL = { low: 'your call' };
const CONF_SAID = { low: 'Only you can tell whether this is worth keeping' };


/**
 * The biggest ways to save, for the Overview's card: a year's saving each,
 * largest first, out of what is worth cancelling and the habits.
 */
export function waysToSave(d = data) {
  const cancel = (d.bloat?.items || []).filter((i) => ['open', 'queued'].includes(i.status))
    .map((i) => ({ title: i.title, category: iconOf(i), annual: i.annualSaving }));
  const habits = [...(d.leakage?.habits || []), ...(d.leakage?.delivery ? [d.leakage.delivery] : [])]
    .map((l) => ({ title: l.key === 'delivery' ? 'Delivery, half of it picked up instead' : `${splitTitle(l)[0]}, a third less often`, category: habitIcon(l), annual: l.saving }));
  return [...cancel, ...habits].filter((x) => x.annual > 0).sort((a, b) => b.annual - a.annual);
}

/** What could be kept in a year, over cancelling and habits together. */
export const couldKeep = (d = data) => d.leakage?.totals?.annual ?? d.bloat?.totals?.identifiedAnnual ?? 0;

const HABIT_ICONS = { coffee: 'Coffee', short_rides: 'Transport', app_purchases: 'Entertainment', small_orders: 'Shopping', convenience: 'Groceries' };
const habitIcon = (l) => HABIT_ICONS[l.key] || l.category || 'Dining';
const iconOf = (item) => (item.kind === 'fee_waste' ? 'Fees' : item.category || 'Subscriptions');

export function renderSave() {
  const t = data.leakage?.totals || {};
  const annual = couldKeep();
  // What is left of the rounded total, so the two said beside it add up to it.
  const cut = (t.habits || 0) + (t.delivery || 0) + (t.watchlist || 0) > 0 ? Math.round(annual) - Math.round(t.subscriptions || 0) : 0;
  // A fee isn't cancelled: it's asked for back.
  const open = (data.bloat?.items || []).filter((i) => ['open', 'queued'].includes(i.status) && i.annualSaving > 0);
  const fees = open.filter((i) => i.kind === 'fee_waste').length;
  const how = !fees ? 'by cancelling' : fees === open.length ? 'in fees' : 'in subscriptions and fees';
  $('#save-note').textContent = annual > 0
    ? `You could keep about ${money(annual)} a year${t.subscriptions > 0 && cut > 0
      ? `: ${money(t.subscriptions)} ${how} and ${money(cut)} by cutting back`
      : cut > 0 ? ' by cutting back' : ` ${how}`}.`
    : `${tooSoon() ? '' : 'Nothing stands out right now. '}Anything worth cancelling or cutting back shows here.`;
  renderCleanup();
  renderLeaks();
}

// --------------------------------------------------------------- what to cancel
/** A link that says whose site it opens, not the whole address. */
const siteLink = (url) => (url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open ${esc(new URL(url).hostname.split('.').slice(-2).join('.'))}</a>` : '');

/** How to do it, folded behind its own question. */
export function routeBlock(action, key = '') {
  if (!action) return '';
  const one = (r, name) => `
    <li>${name ? `<strong>${esc(name)}</strong>: ` : ''}${esc(r.note || '')}
      ${siteLink(r.url)}</li>`;

  if (action.members?.length) {
    return `<details class="coach route" data-key="route-${esc(key)}"><summary>How to cancel</summary><ul>${action.members.map((m) => one(m, nameOf(m.merchant))).join('')}</ul></details>`;
  }
  const heading = action.intent === 'downgrade' ? 'How to pay less for it'
    : action.intent === 'plan' ? 'How to bring the rate down'
    : action.intent === 'call_bank' ? 'How to get these back'
    : 'How to cancel';
  return `<details class="coach route" data-key="route-${esc(key)}">
    <summary>${heading}${action.via ? ` (billed through ${esc(action.via)})` : ''}</summary>
    <p>${esc(action.note || '')}
    ${siteLink(action.url)}</p>
  </details>`;
}

export function bloatCard(item) {
  // "I cancelled it" makes no sense for bank fees or a price rise.
  const doneLabel = {
    downgrade: 'Done',
    plan: 'Done',
    call_bank: 'Done',
    consolidate: 'Cancelled them',
    review: 'Cancelled them',
  }[item.action?.intent] || 'I cancelled it';

  const keepLabel = item.kind === 'fee_waste' ? 'Leave it' : 'Keep it';

  const actions = {
    open: `<button class="btn tiny primary" data-cleanup="${esc(item.id)}" data-status="queued">Add to my list</button>
           ${item.kind === 'self_reported_unused'
             ? `<button class="btn tiny" data-judge="${esc(item.merchant)}" data-verdict="">I do use it</button>`
             : `<button class="btn tiny" data-cleanup="${esc(item.id)}" data-status="kept">${keepLabel}</button>`}`,
    queued: `<button class="btn tiny primary" data-cleanup="${esc(item.id)}" data-status="cancelled">${esc(doneLabel)}</button>
             <button class="btn tiny" data-cleanup="${esc(item.id)}" data-status="kept">${keepLabel}</button>`,
    kept: `<button class="btn tiny" data-cleanup="${esc(item.id)}" data-status="open">Reconsider</button>`,
  }[item.status] || '';

  // A line each: what it is and what it comes to. Why, how, and what to do
  // about it open under it. Eight of them open at once was a page of homework.
  return `
    <details class="bloat fold ${esc(item.status)}" data-key="save-${esc(item.id)}">
      <summary>
        ${catIcon(iconOf(item))}
        <span class="bloat-title">${esc(item.title)}${CONF_LABEL[item.confidence]
          ? ` <span class="tag conf" title="${esc(CONF_SAID[item.confidence])}">${CONF_LABEL[item.confidence]}</span>` : ''}</span>
        <span class="bloat-amount">${money(item.annualSaving)}<span> a year</span></span>
      </summary>
      <div class="bloat-more">
        <div class="bloat-reason">${esc(item.reason)}</div>
        ${['open', 'queued'].includes(item.status) ? routeBlock(item.action, item.id) : ''}
        <div class="bloat-actions">${actions}</div>
      </div>
    </details>`;
}

export function renderCleanup() {
  const b = data.bloat;
  const t = b.totals;
  $('#cleanup-body').className = '';
  const of = (...status) => b.items.filter((i) => status.includes(i.status));
  const open = of('open'), queued = of('queued'), kept = of('kept'), done = b.done || [];
  const yearly = (items) => `${money(items.reduce((n, i) => n + Math.round(i.annualSaving), 0))} a year`;
  $('#cleanup-note').textContent = t.realizedAnnual > 0 ? `${money(t.realizedAnnual)} a year already saved by what you cancelled` : '';

  // The first few, as in Worth a look, and the rest behind one line saying
  // what they come to.
  const SHOWN = 3;
  const cards = (items, key) => {
    const later = items.length > SHOWN + 1 ? items.slice(SHOWN) : [];
    return items.slice(0, items.length - later.length).map(bloatCard).join('') + (later.length
      ? `<details class="flag-more" data-key="${key}"><summary>${later.length} more, ${yearly(later)} between them</summary>${later.map(bloatCard).join('')}</details>` : '');
  };
  // One heading per stage, in the order they happen: decide, cancel, make
  // sure it stopped. A "queued" stamp on every row said it row by row.
  const group = (key, title, note, body) => `
    <section class="save-group" data-group="${key}">
      <div class="table-title">${esc(title)}<span>${esc(note)}</span></div>
      ${body}
    </section>`;

  const zombies = b.zombies.length ? group('still-charging', 'Charged you again', '', b.zombies.map((z) => `
      <div class="bloat still_billing">
        <div class="bloat-main">
          <div class="bloat-title">${esc(z.title)}</div>
          <div class="bloat-reason">
            ${esc(z.reason)}
          </div>
        </div>
        <div class="bloat-side">
          <div class="bloat-amount">${money(z.chargedSince, { cents: true })}<span> taken</span></div>
          <div class="bloat-actions">
            <button class="btn tiny" data-cleanup="${esc(z.id)}" data-status="cancelled">It's sorted</button>
            <button class="btn tiny" data-cleanup="${esc(z.id)}" data-status="kept">${z.cancelled ? "I'm keeping it" : 'Leave it'}</button>
          </div>
        </div>
      </div>`).join('')) : '';

  const deciding = open.length ? group('open', 'To decide', yearly(open), cards(open, 'cleanup-more') + (open.length > 1 ? `
      <div class="save-all">
        <button class="btn" id="sweep-all">Add all ${open.length} to my list</button>
        <span>It's only a list. Nothing is cancelled and no one is contacted.</span>
      </div>` : '')) : '';
  const todo = queued.length ? group('queued', 'On your list', `${yearly(queued)} · see to each one, then say so here`, cards(queued, 'cleanup-queued')) : '';
  // What came of each: stopped, still to be seen, or no newer file to tell from.
  const doneRow = (x) => `
          <div class="row with-ico judged">
            ${catIcon(x.category || 'Subscriptions')}
            <div style="min-width:0">
              <div class="name">${esc(x.merchants.length ? x.merchants.map(nameOf).join(' and ') : x.merchant)}</div>
              <div class="meta">${money(x.annualCost)} a year · ${x.cancelled ? 'cancelled' : 'done'} ${esc(dt(x.cancelledOn))} · ${x.status === 'verified' ? (x.cancelled ? 'no charge since' : 'none since')
                : x.behind ? 'add your latest file to check' : `checking until ${esc(dt(x.nextCheck))}`}</div>
            </div>
            <div class="judge">${x.status === 'verified' ? '' : `<button class="btn tiny" data-cleanup="${esc(x.id)}" data-status="queued" aria-label="Undo: ${esc(x.merchants.map(nameOf).join(' and ') || x.merchant)}">Undo</button>`}</div>
          </div>`;
  const older = done.length > SHOWN + 1 ? done.slice(SHOWN) : [];
  const watched = done.length ? group('done', done.every((x) => x.cancelled) ? 'Cancelled' : 'Done', "you'll be told if one charges again", `
      <div class="rows">${done.slice(0, done.length - older.length).map(doneRow).join('')}</div>${older.length
        ? `<details class="flag-more quiet" data-key="cleanup-done"><summary>${older.length} more</summary><div class="rows">${older.map(doneRow).join('')}</div></details>` : ''}`) : '';

  const nothing = open.length || queued.length || done.length || b.zombies.length ? '' : `
    <p class="quiet-line">${tooSoon() ? `${TOO_SOON} ${OLDER}` : '<strong>Nothing to cut.</strong> No unused memberships, free trials now charging, price rises or services doing the same job.'}</p>`;

  const review = b.review;
  const reviewList = review.length ? `
    <details class="flag-more quiet" data-key="cleanup-review">
      <summary>${review.length} subscription${review.length === 1 ? '' : 's'} only you can judge, ${money(review.reduce((n, r) => n + Math.round(r.annualCost), 0))} a year</summary>
      <p class="chart-note">A bank statement can't show whether you watch, listen or read. Haven't opened one in a month? Say so, and it joins the list above.</p>
      <div class="rows">
        ${review.map((r) => `
          <div class="row with-ico judged">
            ${catIcon(r.category)}
            <div style="min-width:0">
              <div class="name" title="${esc(r.merchant)}">${esc(nameOf(r.merchant))}</div>
              <div class="meta">${money(r.annualCost)} a year · ${esc(howOften(r.cadence))} · last ${esc(dt(r.lastCharge))}</div>
            </div>
            <div class="judge">
              ${r.judged === 'used'
                ? `<span class="tag">you use it</span><button class="btn tiny" data-judge="${esc(r.merchant)}" data-verdict="">Undo</button>`
                : `<button class="btn tiny" data-judge="${esc(r.merchant)}" data-verdict="unused">Don't use it</button>
                   <button class="btn tiny" data-judge="${esc(r.merchant)}" data-verdict="used">I use it</button>`}
            </div>
          </div>`).join('')}
      </div>
    </details>` : '';

  const keptList = kept.length ? `
    <details class="flag-more quiet" data-key="cleanup-kept">
      <summary>${kept.length} you decided to keep</summary>
      ${kept.map(bloatCard).join('')}
    </details>` : '';

  $('#cleanup-body').innerHTML = nothing + zombies + deciding + todo + watched + reviewList + keptList;

  for (const btn of document.querySelectorAll('[data-cleanup]')) {
    btn.onclick = async () => {
      btn.disabled = true;
      const status = btn.dataset.status;
      // Decided, so it is a line again wherever it lands.
      const row = btn.closest('details.bloat');
      if (row) row.open = false;
      apply(await api('/api/cleanup/decide', { id: btn.dataset.cleanup, status }));
      if (status === 'cancelled') {
        toast('info', 'Watching that charge', "If it charges you again you'll be told, which is when your bank can reverse it.");
      }
    };
  }

  for (const btn of document.querySelectorAll('[data-judge]')) {
    btn.onclick = async () => {
      btn.disabled = true;
      apply(await api('/api/cleanup/judge', { merchant: btn.dataset.judge, verdict: btn.dataset.verdict || null }));
    };
  }

  const sweepBtn = $('#sweep-all');
  if (sweepBtn) sweepBtn.onclick = async () => {
    sweepBtn.disabled = true;
    const res = await api('/api/cleanup/sweep', { confidence: 'all' });
    apply(res);
    toast('info', `${res.queued} added to your list`, `${money(res.annual)} a year between them. Each one says how to cancel.`);
  };
}

// ----------------------------------------------------------------- habits
// The habits half of waste. Each line is this person's own spending, sized to
// a year, with what trimming a third of it is worth: never a verdict.
export const TREND_WORD = { up: 'rising', down: 'easing', steady: 'steady' };

/** "Coffee runs: about 9 times a month, $2,755 a year" as its name and the rest. */
function splitTitle(l) {
  const at = l.label && l.title.startsWith(`${l.label}: `) ? l.label.length : l.title.indexOf(': ');
  return at > 0 ? [l.title.slice(0, at), l.title.slice(at + 2)] : [l.title, ''];
}

export function leakCard(l, { estimate = false, why = false } = {}) {
  const dir = l.trend?.direction || 'steady';
  const [name, often] = splitTitle(l);
  // "about 9 times a month, $2,895 a year": how often is on the line, what it
  // comes to is inside.
  const [, times = often, cost = ''] = often.match(/^(.*?), (\$[\d,]+ a year)$/) || [];
  // The first sentence is the suggestion; what followed it was a pep talk.
  const suggestion = String(l.suggestion).match(/^.*?\.(?=\s|$)/)?.[0] || l.suggestion;
  return `
    <details class="bloat fold" data-key="habit-${esc(l.key)}">
      <summary>
        ${catIcon(habitIcon(l))}
        <span class="bloat-title">${esc(name)}${dir === 'up' ? ` <span class="tag trend-up">${esc(TREND_WORD.up)} lately</span>` : ''}${estimate ? ' <span class="tag">estimate</span>' : ''}<span class="bloat-sub">${esc(times)}</span></span>
        <span class="bloat-amount">${money(l.saving)}<span> a year</span></span>
      </summary>
      <div class="bloat-more">
        <div class="bloat-reason">${esc(cost ? `You spend ${cost} on this. ` : '')}${esc(why ? `${l.reason} ${suggestion}` : suggestion)}${dir === 'down' ? ' It has been easing lately.' : ''}</div>
      </div>
    </details>`;
}

export function renderLeaks() {
  const lk = data.leakage;
  const body = $('#leaks-body');
  body.className = '';
  if (!lk) { body.innerHTML = ''; return; }
  $('#leaks-note').textContent = lk.habits.length || lk.delivery ? 'What cutting back a little would keep' : '';

  const cards = [...lk.habits.map((h) => leakCard(h)), ...(lk.delivery ? [leakCard(lk.delivery, { estimate: !!lk.delivery.estimate, why: true })] : [])];
  const later = cards.length > 5 ? cards.slice(4) : [];
  const habits = cards.length
    ? cards.slice(0, cards.length - later.length).join('') + (later.length
      ? `<details class="flag-more" data-key="habits-more"><summary>${later.length} more</summary>${later.join('')}</details>` : '')
    : `<p class="quiet-line">${tooSoon() ? 'Small things bought often show here, with what they add up to in a year.'
      : `<strong>No small habits adding up.</strong> Nothing bought often enough in the last ${lk.window} days to be worth a line.`}</p>`;

  const chosen = new Set(data.settings.avoidGroups || []);
  const chips = lk.avoidOptions.map((o) => `
    <button class="watch-chip" data-watch="${esc(o.key)}" aria-pressed="${chosen.has(o.key)}">${esc(o.label)}</button>`).join('');
  const lines = lk.avoid.length ? `<div class="rows">${lk.avoid.map((a) => `
      <div class="row">
        <div style="min-width:0">
          <div class="name">${esc(a.label)}</div>
          <div class="meta">${esc(a.line)}</div>
        </div>
        ${a.saving > 0 ? `<div class="amt">${money(a.saving)}<span class="per"> a year</span></div>` : ''}
      </div>`).join('')}</div>` : '';

  body.innerHTML = `${habits}
    <details class="flag-more quiet" data-key="want-less"${chosen.size ? ' open' : ''}>
      <summary>Want less of something?</summary>
      <p class="chart-note">Pick anything you'd like to keep an eye on. It stays on this computer.</p>
      <div class="watch-chips" role="group" aria-label="Watch list">${chips}</div>
      ${lines}
    </details>`;

  for (const chip of body.querySelectorAll('[data-watch]')) {
    chip.onclick = async () => {
      const key = chip.dataset.watch;
      const next = new Set(data.settings.avoidGroups || []);
      if (next.has(key)) next.delete(key); else next.add(key);
      chip.disabled = true;
      apply(await api('/api/settings', { avoidGroups: [...next] }));
    };
  }
}
