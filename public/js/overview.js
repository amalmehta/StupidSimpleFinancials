// The Overview: the big figures, Worth a look, where it went, what's coming up, the ways to save and the trend. And the Bills screen's list.
import { howOften } from '../views.js';
import { $, data, deltaTag, dt, esc, money, monthName, nameOf, relDate } from './base.js';
import { catIcon } from './icons.js';
import { api, apply } from './load.js';
import { couldKeep, waysToSave } from './save.js';
import { fillSettings } from './settings.js';
import { announce, ask, toast } from './notifications.js';

// ------------------------------------------------------------- the greeting
/** "Good morning": by this computer's clock, since it is said to whoever is at it. */
export function greeting(hour) {
  if (hour < 4) return 'Up late';
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

/**
 * The one line under the greeting: how the month is going, in words. The
 * figures below it say the same with its workings, for anyone who wants them.
 */
export function monthInWords(d) {
  const r = d.report;
  const a = r.affordability;
  const month = String(r.monthLabel).split(' ')[0];
  const days = r.daysRemaining > 0 ? `${r.daysRemaining} day${r.daysRemaining === 1 ? '' : 's'} to go` : 'the last day';
  if (d.dataBehind && d.mode !== 'demo') return `Nothing has been added since ${dt(d.dataBehind.through)}, so ${month} can't be judged yet.`;
  if (a.allowance <= 0 || a.provisional) return `You've spent ${money(r.totals.spendMTD)} so far in ${month}, with ${days}.`;
  if (a.remaining < 0) return `You're ${money(Math.abs(a.remaining))} over ${month}'s spending money, with ${days}.`;
  return `You have ${money(a.remaining)} left to spend in ${month}, with ${days}.`;
}

// ------------------------------------------------------------------ hero
export function renderHero() {
  $('#hello').textContent = `${greeting(new Date().getHours())}.`;
  $('#hello-note').textContent = monthInWords(data);
  // (rendered below; the budget link is wired up after innerHTML is set)
  const r = data.report;
  const a = r.affordability;
  // The bar spans the allowance, or everything spent once that is more, so
  // the part past the allowance shows red instead of being clipped away.
  const span = Math.max(a.allowance, a.discretionaryMTD);
  const spentPct = span > 0 ? (Math.min(a.discretionaryMTD, a.allowance) / span) * 100 : 0;
  const overPct = span > 0 && a.remaining < 0 ? (Math.abs(a.remaining) / span) * 100 : 0;
  const pacePct = span > 0 ? Math.min(100, (a.expectedByNow / span) * 100) : 0;

  const safeState = a.remaining < 0 ? 'danger' : a.runwayDays != null && a.runwayDays < 5 ? 'danger' : 'good';
  // With nothing imported for a week or more, what's left to spend and how
  // the month compares are both read off a month missing its latest weeks:
  // "$309/day" and "−25% on last month" said spend freely on three-week-old
  // data. Not shown until the data catches up.
  const behind = data.mode !== 'demo' ? data.dataBehind : null;

  $('#hero').innerHTML = `
    <div class="stat">
      <div class="label">Spent in ${esc(r.monthLabel)} · day ${r.elapsedDays} of ${r.totalDays}</div>
      <div class="value">${money(r.totals.spendMTD)}</div>
      <div class="sub">
        ${money(a.essentialMTD)} on essentials · ${money(a.discretionaryMTD)} on extras
      </div>
      ${data.dataBehind && data.mode !== 'demo' ? `<div class="sub stale-figure" title="Every figure here counts only what has been imported">nothing imported after ${esc(dt(data.dataBehind.through))}, ${data.dataBehind.days} days ago: <button class="linkish" data-open-accounts>bring it up to date</button></div>` : ''}
      ${a.allowance > 0 ? `
      <div class="meter" title="What you've spent on extras, against your spending money for the month">
        <span class="used" style="width:${spentPct}%"></span>
        <span class="over" style="width:${overPct}%"></span>
        ${pacePct > 0 && pacePct < 100 ? `<span class="pace-marker" style="margin-left:calc(${pacePct}% - ${spentPct + overPct}% - 1px)"></span>` : ''}
      </div>
      <div class="meter-legend">
        <span title="${a.savingsTarget ? `Your spending money: what's left of your income after essentials and ${money(a.savingsTarget)} a month for savings${a.savingsTargetInferred ? ', which is what you already move there' : ''}` : "Your spending money: what's left of your income after essentials"}">${money(a.discretionaryMTD)} of ${money(a.allowance)} spending money</span>
        <span title="The line on the bar: what you'd usually have spent on extras by this day of the month">usually ${money(a.expectedByNow)}</span>
      </div>` : ''}
    </div>

    ${behind ? `
    <div class="stat">
      <div class="label">Safe to spend</div>
      <div class="value sm">—</div>
      <div class="sub">Not worked out on data that stops at ${esc(dt(behind.through))}: anything spent since isn't here.</div>
    </div>` : a.allowance <= 0 || a.provisional ? `
    <div class="stat">
      <div class="label">Safe to spend</div>
      <div class="value sm">${a.allowance > 0 ? money(a.safeToSpendPerDay) : '—'}${a.allowance > 0 ? '<span class="per">/day</span>' : ''}</div>
      <div class="sub">
        ${a.allowance > 0
          ? `Estimated from this month alone — <a href="#" id="hero-budget-link">set your budget</a> for real alerts.`
          : `Not enough history yet. <a href="#" id="hero-budget-link">Set your income and living expenses</a> to get a daily figure.`}
      </div>
    </div>` : `
    <div class="stat ${safeState}">
      <div class="label">Safe to spend</div>
      <div class="value sm">${a.remaining < 0 ? money(0) : money(a.safeToSpendPerDay)}<span class="per">/day</span></div>
      <div class="sub">
        ${a.remaining < 0
          ? r.daysRemaining > 0 ? `Nothing left for the last ${r.daysRemaining === 1 ? 'day' : `${r.daysRemaining} days`} of the month` : 'Nothing left this month'
          : `${money(a.remaining)} left for ${r.daysRemaining} more day${r.daysRemaining === 1 ? '' : 's'}`}
      </div>
    </div>`}

    <div class="stat">
      <div class="label">Month should land near</div>
      <div class="value sm">${behind ? '—' : money(a.projectedSpend)}</div>
      <div class="sub">
        ${behind ? `${money(r.totals.spendLastMonth)} last month; this one can't be judged until it's imported` : `vs ${money(r.totals.spendLastMonth)} last month ${deltaTag(r.totals.spendChangePct)}`}
      </div>
    </div>`;

  animateFigures($('#hero'));

  const link = $('#hero-budget-link');
  if (link) link.onclick = (e) => { e.preventDefault(); fillSettings(); $('#settings-dialog').showModal(); };
}

// Any "bring it up to date" or "Add one" link opens Accounts & data, wherever
// it was drawn.
document.addEventListener('click', (e) => {
  if (e.target.closest?.('[data-open-accounts]')) $('#open-data').click();
});

/**
 * Count the big figures up from zero. Purely decorative, so it is skipped for
 * anyone who has asked for reduced motion, and the final text is always the
 * exact value rather than something rounded by the animation.
 */
export const prefersReducedMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function animateFigures(root) {
  if (!root || prefersReducedMotion()) return;
  for (const el of root.querySelectorAll('.value')) {
    // The figure's own words only: writing over the whole element dropped the
    // small "/day" beside it, which came out as big as the figure.
    const node = [...el.childNodes].find((n) => n.nodeType === 3 && /\d/.test(n.textContent));
    if (!node) continue;
    const finalText = node.textContent;
    const match = finalText.match(/-?[\d,]+(\.\d+)?/);
    if (!match) continue;
    const target = Number(match[0].replace(/,/g, ''));
    if (!Number.isFinite(target) || Math.abs(target) < 10) continue;

    const started = performance.now();
    const DURATION = 420;
    const tick = (now) => {
      const p = Math.min(1, (now - started) / DURATION);
      // easeOutCubic — quick to start, settles gently.
      const eased = 1 - Math.pow(1 - p, 3);
      if (p < 1) {
        const v = Math.round(target * eased);
        node.textContent = finalText.replace(match[0], v.toLocaleString('en-US'));
        requestAnimationFrame(tick);
      } else {
        node.textContent = finalText;
      }
    };
    requestAnimationFrame(tick);
  }
}

/**
 * The "and what do I do about it" half of a flag.
 *
 * Inside the row, which opens on a click: someone scanning eight flags wants
 * eight titles, and someone who has stopped on one wants the arithmetic. Holdings use the word
 * "review" rather than "do", because what to do with a position is not
 * something this app is in a position to tell anyone.
 */
// "How to calm this down" fits spending that ran ahead, not a double charge
// or a name you don't recognise.
export const COACH_HEADINGS = {
  over_budget: 'How to calm this down',
  category_spike: 'How to calm this down',
  subscription_load: 'How to bring this down',
  overspend_pace: 'How to calm this down',
  low_runway: 'How to make it last',
  duplicate_charge: 'How to get it back',
  zombie_charge: 'How to get it back',
  fees_charged: 'How to get these back',
  large_purchase: 'If it wasn\'t meant',
  new_merchant: 'What to check',
  income_missing: 'What to check',
  new_recurring: 'What to decide',
  trial_converted: 'What to decide',
  annual_renewal: 'What to decide',
  price_increase: 'How to get the old price back',
  overlapping_subscriptions: 'Which to keep',
};

// What kind of flag it is, in words: the type id ("over_budget") is for code.
export const FLAG_KIND = {
  over_budget: 'over spending money', overspend_pace: 'spending fast', category_spike: 'more than usual',
  large_purchase: 'big purchase', duplicate_charge: 'charged twice?', zombie_charge: 'billed after cancelling',
  new_merchant: 'somewhere new', new_recurring: 'new regular charge', subscription_load: 'subscriptions',
  price_increase: 'price went up', trial_converted: 'free trial ended', annual_renewal: 'yearly renewal',
  overlapping_subscriptions: 'paying twice for the same thing', fees_charged: 'bank fees', income_missing: 'pay not arrived',
  low_runway: 'cash running low',
};

export function coachBlock(a) {
  const steps = a.coach || a.review;
  if (!steps || !steps.length) return '';
  const heading = a.review ? 'How to think about this' : (COACH_HEADINGS[a.type] || 'What to do');
  const links = (a.evidence?.headlines || []).filter((h) => h.url);

  return `<div class="coach">
    <h3>${heading}</h3>
    <ul>${steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
    ${links.length ? `<div class="coach-sources"><strong>Sources</strong><ul>${links.map((h) => `
      <li><a href="${esc(h.url)}" target="_blank" rel="noopener noreferrer">${esc(h.title)}</a>${h.date ? ` <span class="faint">${esc(dt(h.date))}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
  </div>`;
}

// ----------------------------------------------------------------- flags
export function renderFlags() {
  $('#flags-body').className = '';
  // A flag Cleanup already shows, with what to do, is said once — there.
  const folded = data.alerts.filter((a) => !a.dismissed && a.inCleanup);
  const open = data.alerts.filter((a) => !a.dismissed && !a.inCleanup);
  const dismissed = data.alerts.filter((a) => a.dismissed);
  const counts = open.reduce((m, a) => ({ ...m, [a.severity]: (m[a.severity] || 0) + 1 }), {});
  // Announce only when the picture changes, not on every background refresh.
  const summary = open.length
    ? `${open.length} thing${open.length === 1 ? '' : 's'} to look at${counts.critical ? `, ${counts.critical} urgent` : ''}`
    : 'Nothing needs a look';
  if (summary !== renderFlags.lastSummary) {
    renderFlags.lastSummary = summary;
    announce(summary, !!counts.critical);
  }
  $('#flags-note').textContent = open.length
    ? [counts.critical && `${counts.critical} urgent`, counts.warn && `${counts.warn} to check`, counts.info && `${counts.info} for information`].filter(Boolean).join(' · ')
    : 'nothing needs your attention';

  if (!open.length && !dismissed.length && !folded.length) {
    // With a month or two of history, "all clear" claims checks it couldn't
    // make yet: unusual needs a usual, and a subscription needs repeats.
    const months = data.report?.baseline?.monthsUsed ?? 3;
    $('#flags-body').innerHTML = months >= 3
      ? `<p class="quiet-line"><strong>All clear.</strong> No unusual spending, price rises or stray subscriptions found.</p>`
      : `<div class="empty"><strong>Nothing yet</strong>${months === 0
          ? 'There is no full month to compare against yet.'
          : `With ${months === 1 ? 'one full month' : 'two full months'} to go on, only large and double charges can be spotted.`}
          Unusual spending needs a couple of months to know what usual is, and subscriptions and price rises show up after about three.
          Importing older statements gets there sooner.</div>`;
    return;
  }

  const ICON = {
    critical: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.6 15 14H1L8 1.6Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M8 6v3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="11.8" r=".95" fill="currentColor"/></svg>',
    warn: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.6v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="11.1" r=".95" fill="currentColor"/></svg>',
    info: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 7.4v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="4.9" r=".95" fill="currentColor"/></svg>',
  };
  const card = (a) => `
    <details class="flag ${a.severity}${a.dismissed ? ' dismissed' : ''}" data-key="flag-${esc(a.id)}">
      <summary>
        <span class="flag-icon">${ICON[a.severity] || ICON.info}</span>
        <span class="flag-title">${esc(a.title)}</span>
        <span class="flag-meta">${esc(relDate(a.date))}</span>
      </summary>
      <div class="flag-body">
        <div class="flag-text">${esc(a.body)}</div>
        ${coachBlock(a)}
        <div class="flag-foot">
          <button class="btn tiny" data-dismiss="${esc(a.id)}" data-state="${a.dismissed ? 'restore' : 'dismiss'}">${a.dismissed ? 'Restore' : 'Dismiss'}</button>
          <span>${esc(FLAG_KIND[a.type] || a.type.replace(/_/g, ' '))}</span>
        </div>
      </div>
    </details>`;

  const fold = foldedSummary(folded);
  const foldedLine = folded.length
    ? `<button class="flag-fold linkish" data-go-view="save">${fold.count
          ? `${fold.count === 1 ? 'One more is' : `${fold.count} more are`} under Ways to save: ${esc(fold.text)}`
          : 'Subscriptions worth cutting are under Ways to save'}</button>`
    : '';
  // Eight cards were a wall to scroll before anything else on the page. A
  // line each now, and what to do about one opens under it. The four most
  // pressing show; the rest wait behind one line saying what they are.
  const SHOWN = 4;
  const later = open.slice(SHOWN);
  const laterCounts = later.reduce((m, a) => ({ ...m, [a.severity]: (m[a.severity] || 0) + 1 }), {});
  const laterSaid = [laterCounts.critical && `${laterCounts.critical} urgent`, laterCounts.warn && `${laterCounts.warn} to check`, laterCounts.info && `${laterCounts.info} for information`].filter(Boolean).join(', ');
  const shown = later.length > 1 ? open.slice(0, SHOWN).map(card).join('')
    + `<details class="flag-more" data-key="more-alerts"><summary>${later.length} more: ${esc(laterSaid)}</summary>${later.map(card).join('')}</details>`
    : open.map(card).join('');
  $('#flags-body').innerHTML =
    (open.length ? shown
      : folded.length ? ''
      : `<p class="quiet-line"><strong>All clear.</strong> Everything flagged has been dismissed.</p>`) +
    foldedLine +
    (dismissed.length
      ? `<details class="flag-more quiet" data-key="dismissed-alerts"><summary>${dismissed.length} dismissed</summary>${dismissed.map(card).join('')}</details>`
      : '');

  for (const btn of document.querySelectorAll('[data-dismiss]')) {
    btn.onclick = async () => {
      btn.disabled = true;
      const dismissing = btn.dataset.state === 'dismiss';
      const title = btn.closest('.flag')?.querySelector('.flag-title')?.textContent.trim();
      const res = await api('/api/alerts/dismiss', { id: btn.dataset.dismiss, dismissed: dismissing });
      apply(res);
      if (dismissing) toast('info', 'Dismissed', title ? `“${title}” is off the list.` : 'Off the list.', null, { undo: res.undo });
    };
  }
}

/**
 * "a price rise, a converted trial and 2 overlapping services", from the
 * folded flags. The two that summarise that screen itself aren't named or
 * counted: the line already says where it is.
 */
export function foldedSummary(list) {
  const NAMES = {
    price_increase: ['a price rise', 'price rises'],
    trial_converted: ['a converted trial', 'converted trials'],
    annual_renewal: ['an annual renewal', 'annual renewals'],
    overlapping_subscriptions: ['an overlap', 'overlapping services'],
    fees_charged: ['bank fees', 'bank fees'],
  };
  const counts = new Map();
  for (const a of list) {
    if (!NAMES[a.type]) continue;
    counts.set(a.type, (counts.get(a.type) || 0) + 1);
  }
  const parts = [...counts].map(([type, n]) => (n === 1 ? NAMES[type][0] : `${n} ${NAMES[type][1]}`));
  const count = [...counts.values()].reduce((t, n) => t + n, 0);
  const text = parts.length <= 1 ? (parts[0] || '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return { count, text };
}

// ---------------------------------------------------------- ways to save
/**
 * What could be kept in a year and the three biggest ways to it, with the
 * rest a screen away. Cleanup and habits in full were half of the Overview.
 */
export function renderSaveCard() {
  const annual = couldKeep();
  const top = waysToSave().slice(0, 3);
  if (!(annual > 0) || !top.length) {
    $('#save-body').innerHTML = `<p class="quiet-line"><strong>Nothing to cut.</strong> No unused memberships, price rises or habits adding up. <button class="linkish" data-go-view="save">Have a look</button></p>`;
    return;
  }
  $('#save-body').innerHTML = `
    <div class="big-line"><span class="n">${money(annual)}</span> a year you could keep</div>
    <div class="rows">${top.map((x) => `
      <div class="row with-ico">
        ${catIcon(x.category)}
        <div class="name wrap">${esc(x.title)}</div>
        <div class="amt">${money(x.annual)}</div>
      </div>`).join('')}</div>
    <div class="card-foot"><button class="linkish" data-go-view="save">See every way to save</button></div>`;
}

// ----------------------------------------------------------------- trend
// Charts are drawn at the width they will be shown at. Drawn at 600 and
// scaled to a 313px phone, the month labels came out 5px tall; drawn at the
// real width, they stay 11px and only the bars get narrower.
export function chartWidth(el) {
  const w = el?.clientWidth;
  if (w > 0) return Math.round(w);
  // Not on screen yet (another view is showing): the page's width less a card's padding.
  const main = document.querySelector('main')?.clientWidth || 0;
  return main > 0 ? Math.max(260, main - 40) : 600;
}

/** Every nth label, so labels sit at least `gap` px apart; the last always shows. */
export function labelEvery(count, plotW, gap = 44) {
  return Math.max(1, Math.ceil(count / Math.max(1, Math.floor(plotW / gap))));
}

/**
 * The figures behind a chart, said in a line under it. Every bar or point is
 * a mark with its sentence in data-read; pointing at one, tapping it or
 * tabbing to it says it there. Before, the only figures were tooltips, which
 * a phone never shows and a mouse has to hunt for. The latest mark is said
 * to begin with.
 */
export function wireReadout(el) {
  const out = el?.querySelector('.chart-read');
  const marks = el ? [...el.querySelectorAll('[data-read]')] : [];
  if (!out || !marks.length) return;
  const pick = (m) => {
    // One stop for Tab per chart, on the mark being read; the arrow keys
    // go along it. Every bar was a stop: 25 presses to cross Reports.
    for (const x of marks) { x.classList.toggle('is-read', x === m); x.setAttribute('tabindex', x === m ? '0' : '-1'); }
    out.textContent = m.dataset.read;
  };
  for (const m of marks) {
    m.addEventListener('mouseenter', () => pick(m));
    m.addEventListener('focus', () => pick(m));
    m.addEventListener('click', () => pick(m));
    m.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      marks[Math.min(marks.length - 1, Math.max(0, marks.indexOf(m) + step))].focus();
    });
  }
  pick(marks[marks.length - 1]);
}

/** A mark's attributes: focusable, named, and its sentence for the readout. */
export const markAttrs = (text) => `class="mark" tabindex="-1" role="button" aria-label="${esc(text)}" data-read="${esc(text)}"`;

export function renderTrend() {
  const months = data.report.monthly;
  const peak = Math.max(...months.map((m) => Math.max(m.spend, m.income)), 1);
  const W = chartWidth($('#trend-body')), H = 196, pad = { l: 6, r: 6, t: 22, b: 26 };
  const plotH = H - pad.t - pad.b;
  const slot = (W - pad.l - pad.r) / months.length;
  const barW = Math.min(46, slot * 0.56);

  const y = (v) => pad.t + plotH - (v / peak) * plotH;

  const bars = months.map((m, i) => {
    const cx = pad.l + slot * i + slot / 2;
    const x = cx - barW / 2;
    const essH = (m.essential / peak) * plotH;
    const discH = (m.discretionary / peak) * plotH;
    const isCurrent = i === months.length - 1;
    // The total sits on its bar, unless the income line runs through it.
    let figY = y(m.spend) - 6;
    if (m.income > 0 && Math.abs(figY - 4 - y(m.income)) < 9) figY = y(m.income) - 6;
    figY = Math.max(12, figY);
    const said = `${monthName(m.key)}${isCurrent ? ' so far' : ''}: ${money(m.spend)} spent (${money(m.essential)} on essentials, ${money(m.discretionary)} on extras), ${money(m.income)} came in`;
    return `
      <g ${markAttrs(said)} opacity="${isCurrent ? 1 : 0.92}">
        <rect class="band" x="${pad.l + slot * i + 2}" y="2" width="${slot - 4}" height="${H - 4}" rx="6"/>
        <text class="fig" x="${cx}" y="${figY}" text-anchor="middle">${money(m.spend)}</text>
        <rect x="${x}" y="${y(m.essential)}" width="${barW}" height="${Math.max(0, essH)}" rx="3" fill="var(--essential)"/>
        <rect x="${x}" y="${y(m.spend)}" width="${barW}" height="${Math.max(0, discH)}" rx="3" fill="var(--discretionary)"/>
        ${m.income > 0 ? `<line x1="${x - 4}" x2="${x + barW + 4}" y1="${y(m.income)}" y2="${y(m.income)}" stroke="var(--ok)" stroke-width="2" stroke-dasharray="4 3"/>` : ''}
        <text x="${cx}" y="${H - 9}" text-anchor="middle" font-size="11" fill="var(--muted)">${esc(m.label)}</text>
      </g>`;
  }).join('');

  $('#trend-body').innerHTML = `
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="group"
         aria-label="Monthly spending for the last six months">${bars}</svg>
    <p class="chart-read" aria-live="polite"></p>
    <div class="legend">
      <span><i style="background:var(--essential)"></i>Essentials</span>
      <span><i style="background:var(--discretionary)"></i>Extras</span>
      <span><i class="dash"></i>Income (the dashed line)</span>
    </div>`;
  wireReadout($('#trend-body'));
}

// ------------------------------------------------------------ categories
export function renderCategories() {
  const r = data.report;
  const cats = r.categories;
  // Said as it is: a "3-month norm" from one month of history is last month.
  const used = r.baseline?.monthsUsed ?? 3;
  const month = r.monthLabel.split(' ')[0];
  $('#cat-note').textContent = used >= 3 ? `${month} so far`
    : used === 2 ? `${month} so far; usual is your last 2 months`
    : used === 1 ? `${month} so far; usual is last month alone`
    : `${month} so far`;
  if (!cats.length) {
    $('#cat-body').innerHTML = `<p class="quiet-line">No spending recorded this month yet.</p>`;
    return;
  }
  const max = Math.max(...cats.map((c) => c.amount));
  const row = (c) => {
    const said = againstUsual(c, r.movers.find((m) => m.category === c.category));
    return `
      <a class="row with-ico drill" href="#transactions" data-drill-category="${esc(c.category)}" data-drill-month="${esc(r.currentMonth || '')}" title="See this month's ${esc(c.category)} transactions">
        ${catIcon(c.category)}
        <div style="min-width:0">
          <div class="name">${esc(c.category)}</div>
          <div class="bar-track"><div class="bar-fill ${c.essential ? 'essential' : ''}" style="width:${(c.amount / max) * 100}%"></div></div>
        </div>
        <div class="amt">${money(c.amount)}${said ? `<div class="vs ${said.dir}"${said.title ? ` title="${esc(said.title)}"` : ''}>${esc(said.text)}</div>` : ''}</div>
      </a>`;
  };
  const SHOWN = 6;
  const later = cats.length > SHOWN + 1 ? cats.slice(SHOWN) : [];
  $('#cat-body').innerHTML = `<div class="rows bar-rows">${cats.slice(0, cats.length - later.length).map(row).join('')}</div>${later.length
    ? `<details class="flag-more quiet" data-key="more-categories"><summary>${later.length} more, ${money(later.reduce((n, c) => n + c.amount, 0))} between them</summary><div class="rows bar-rows">${later.map(row).join('')}</div></details>` : ''}`;
}

/**
 * How a category compares with usual, as one phrase in money: "$1,294 more
 * than usual". A tag saying 3.8x, a share of spending and a "usually $471 by
 * now" were three figures to do that sum from. Red is for half as much again
 * or more; $53 on a power bill is said, not shouted.
 */
export function againstUsual(c, mv) {
  if (!mv) return null;
  if (mv.isNew) return { text: 'new this month', dir: '', title: 'Nothing here in the last three months' };
  if (!(mv.expectedByNow > 0)) {
    return mv.baseline > 0 ? { text: 'mostly comes later', dir: '', title: `Usually ${money(mv.baseline)} a month, mostly later in it` } : null;
  }
  const diff = c.amount - mv.expectedByNow;
  const title = `Usually ${money(mv.expectedByNow)} by this day of the month`;
  if (Math.abs(diff) < Math.max(10, mv.expectedByNow * 0.1)) return { text: 'about usual', dir: '', title };
  return { text: `${money(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than usual`, dir: diff <= 0 ? 'less' : diff >= mv.expectedByNow * 0.5 ? 'more' : '', title };
}

// --------------------------------------------------------- subscriptions
/**
 * A 60x18 sparkline of what a charge has actually cost over time. A price step
 * is far easier to see than to read, and the last point is marked so a rise
 * reads at a glance.
 */
export function sparkline(history, flagged) {
  const pts = (history || []).slice(-14).map((h) => h.amount);
  if (pts.length < 2) return '';
  const W = 60, H = 18, pad = 2;
  const lo = Math.min(...pts);
  const hi = Math.max(...pts);
  const span = hi - lo || 1;
  const x = (i) => pad + (i / (pts.length - 1)) * (W - pad * 2);
  const y = (v) => H - pad - ((v - lo) / span) * (H - pad * 2);
  const d = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const stroke = flagged ? 'var(--warn)' : 'var(--accent)';
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true">
      <path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.5"
            stroke-linejoin="round" stroke-linecap="round" opacity=".85"/>
      <circle cx="${x(pts.length - 1).toFixed(1)}" cy="${y(last).toFixed(1)}" r="1.9" fill="${stroke}"/>
    </svg>`;
}

/** What is about to be charged: the next few bills and subscriptions, and a way to all of them. */
export function renderComingUp() {
  const kindOf = new Map((data.activeRecurring || []).map((s) => [s.merchant, s.kind || (!s.essential && !s.variable ? 'subscription' : 'bill')]));
  const fixed = (data.activeRecurring || []).filter((s) => kindOf.get(s.merchant) !== 'regular');
  const monthly = fixed.reduce((t, s) => t + s.monthlyCost, 0);
  const next = (data.upcoming?.items || []).filter((i) => kindOf.has(i.merchant) && kindOf.get(i.merchant) !== 'regular').slice(0, 5);
  $('#coming-note').textContent = fixed.length ? `${money(monthly)} a month in bills and subscriptions` : '';
  if (!fixed.length) {
    $('#coming-body').innerHTML = paydayLine() + '<p class="quiet-line">Nothing that repeats has turned up yet. Bills and subscriptions show here once each has charged twice.</p>';
    return;
  }
  $('#coming-body').innerHTML = `${paydayLine()}
    ${next.length ? `<div class="rows">${next.map(dueRow).join('')}</div>` : '<p class="quiet-line">Nothing due in the next 30 days.</p>'}
    <div class="card-foot"><button class="linkish" data-go-view="bills">${fixed.length === 1 ? 'See it in Bills' : `All ${fixed.length} bills and subscriptions`}</button></div>`;
}

/**
 * Will the money last until payday? What's in checking and savings, less the
 * bills due by then and what you usually spend in as many days. Left out
 * while the downloads are behind: last month's balance can't answer it.
 */
export function paydayLine(d = data) {
  const r = d.runway;
  if (!r || d.dataBehind || d.report.affordability.provisional) return '';
  const day = r.nextIncome ? dt(r.nextIncome) : '';
  if (!r.known) {
    return r.nextIncome ? `<p class="quiet-line payday-ask">Will your money last until payday, ${esc(day)}? <button class="linkish" data-go-view="networth">Add your checking balance</button> and the app can say.</p>` : '';
  }
  const until = r.nextIncome ? 'before payday' : 'in the next 30 days';
  const short = r.shortfall > 0;
  const by = r.nextIncome ? (r.daysToIncome === 0 ? 'payday, today' : `payday, ${day}`) : 'a month from now';
  const uses = [r.billsBefore > 0 && `${money(r.billsBefore)} of bills`, r.variableBefore > 0 && `about ${money(r.variableBefore)} of everyday spending`].filter(Boolean).join(' and ');
  return `<div class="payday${short ? ' short' : ''}">
      <div class="name">${short ? `About ${money(r.shortfall)} short ${until}${day ? `, ${esc(day)}` : ''}` : `About ${money(r.projected)} left by ${esc(by)}`}</div>
      <div class="meta">${money(r.available)} in checking and savings${uses ? `, less ${uses}` : ''}.${r.owedOnCards > 0 ? ` You also owe ${money(r.owedOnCards)} on cards.` : r.cardsUnknown ? ' What you owe on cards comes out of that too.' : ''}</div>
    </div>`;
}

/** One charge that is on its way: what, when, how much. */
function dueRow(i) {
  const when = i.inDays === 0 ? 'today' : i.inDays === 1 ? 'tomorrow' : `in ${i.inDays} days`;
  const category = (data.activeRecurring || []).find((s) => s.merchant === i.merchant)?.category;
  return `
      <div class="row with-ico">
        ${catIcon(category)}
        <div style="min-width:0"><div class="name">${esc(nameOf(i.merchant))}</div>
          <div class="meta">${esc(when)} · ${esc(dt(i.date))}${i.variable ? ' · amount varies' : ''}</div></div>
        <div class="amt">${money(i.amount, { cents: true })}</div>
      </div>`;
}

/** Taking things off the Bills list: every row shows its button instead of its price. */
let tidying = false;

/** "Not a bill": five evenly spaced visits to the dentist aren't one. */
async function notABill(merchant, notBill) {
  const res = await api('/api/bills/not', { merchant, notBill });
  if (!notBill) tidying = false;
  apply(res);
  renderSubs();
  toast('info', notBill ? 'Off your bills' : 'Back on your bills', `${nameOf(merchant)} ${notBill ? "isn't listed, forecast or flagged as one any more." : 'counts as one again.'}`, null, { undo: res.undo });
}

export function renderSubs() {
  const all = data.activeRecurring;
  const kind = (s) => s.kind || (!s.essential && !s.variable ? 'subscription' : 'bill');
  // A monthly charge is its own monthly cost: on a phone the row said
  // "$17.99 each time" beside "$18 a month". It says the price once, on the
  // right, exactly when it's fixed; one that varies says so instead.
  const exactMonthly = (s) => s.cadence === 'monthly' && !s.variable;
  const subs = all.filter((s) => kind(s) === 'subscription');
  const bills = all.filter((s) => kind(s) === 'bill');
  const regular = all.filter((s) => kind(s) === 'regular');
  const total = (list) => list.reduce((t, s) => t + s.monthlyCost, 0);

  $('#subs-note').textContent = all.length
    ? [subs.length && `${money(total(subs))} a month in subscriptions`, bills.length && `${money(total(bills))} a month in bills`]
      .filter(Boolean).join(' · ') || `${regular.length} regular place${regular.length === 1 ? '' : 's'} you spend`
    : 'nothing recurring detected yet';

  const off = data.notBills || [];
  const offList = !off.length ? '' : `<p class="quiet-line">Not bills, because you said so: ${off.map((m) => `${esc(nameOf(m))} <button class="linkish" data-bill-back="${esc(m)}" aria-label="Put ${esc(nameOf(m))} back">Put back</button>`).join(' · ')}</p>`;
  const wire = () => {
    for (const b of document.querySelectorAll('[data-bill-back]')) b.onclick = () => notABill(b.dataset.billBack, false);
    for (const b of document.querySelectorAll('[data-not-bill]')) b.onclick = () => notABill(b.dataset.notBill, true);
    const t = $('#bills-tidy'); if (t) t.onclick = () => { tidying = !tidying; renderSubs(); $('#bills-tidy')?.focus(); };
  };
  if (!all.length) {
    $('#subs-body').innerHTML = `<section class="card"><div class="empty"><strong>No recurring charges found</strong>Three months of history is usually enough to spot them.</div>${offList}</section>`;
    wire();
    return;
  }

  const flagTag = (f) => ({
    price_increase: `<span class="tag warn">+${f.pct}% price rise</span>`,
    price_decrease: `<span class="tag">price drop</span>`,
    trial_converted: `<span class="tag crit">trial ended</span>`,
    new: `<span class="tag new">new</span>`,
    annual_renewal_soon: `<span class="tag warn">renews soon</span>`,
    lapsed: `<span class="tag">stopped</span>`,
  }[f.type] || '');

  // "in 0d" and "1d late" were the only way a date was put.
  const dueText = (d) => d === 0 ? 'today' : d === 1 ? 'tomorrow' : d > 0 ? `in ${d} days` : `${-d} day${d === -1 ? '' : 's'} late`;
  const agoText = (d) => d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
  // One line for each, on every screen size. A six-column table said "every
  // month" seventeen times and the same price twice, under "Each time" and
  // "Per month"; how a price has moved is drawn only where it has.
  const group = (title, note, list, habit = false) => !list.length ? '' : `
    <section class="card bill-group">
      <div class="card-head"><h2>${esc(title)}</h2><p>${esc(note)}</p></div>
      <div class="bill-rows">${list.map((s) => {
        const moved = s.flags.some((f) => f.type === 'price_increase' || f.type === 'trial_converted');
        // Places you go back to are not called bills, so there is nothing to take back.
        const tidy = tidying && !habit;
        const tag = tidy ? 'div' : 'a';
        return `
        <${tag} class="bill-row${tidy ? '' : ' drill'}" ${tidy ? '' : `href="#transactions" data-drill-q="${esc(s.merchant)}" title="See every ${esc(nameOf(s.merchant))} charge${s.firstCharge ? `, since ${esc(dt(s.firstCharge))}` : ''}"`}>
          ${catIcon(s.category)}
          <div class="bill-main">
            <div class="name">${esc(nameOf(s.merchant))} ${s.flags.map(flagTag).join('')}</div>
            <div class="meta">${esc(howOften(s.cadence))}${s.cadence === 'monthly' ? (s.variable ? ' · amount varies' : '') : ` · ${s.variable ? 'about ' : ''}${money(s.typicalAmount, { cents: true })} each time`} · ${habit
              ? `last ${esc(dt(s.lastCharge))}, ${agoText(s.daysSinceLast)}`
              : `next ${esc(dt(s.nextExpected))}, ${dueText(s.daysUntilNext)}`}</div>
          </div>
          ${tidy ? `<button class="btn tiny" data-not-bill="${esc(s.merchant)}" aria-label="${esc(nameOf(s.merchant))} is not a bill">Not a bill</button>` : `${moved ? sparkline(s.history, true) : ''}
          <div class="bill-year">${habit ? '' : `${money(s.annualCost)} a year`}</div>
          <div class="bill-side"><div class="amt">${exactMonthly(s) ? money(s.typicalAmount, { cents: s.typicalAmount % 1 !== 0 }) : money(s.monthlyCost)}</div><div class="meta">a month</div></div>`}
        </${tag}>`;
      }).join('')}</div>
    </section>`;

  // What leaves the account this week, before the whole list: the question
  // someone opens Bills with.
  const fixed = new Set([...subs, ...bills].map((s) => s.merchant));
  const ahead = (data.upcoming?.items || []).filter((i) => fixed.has(i.merchant));
  const week = ahead.filter((i) => i.inDays <= 7);
  const soon = week.length ? week : ahead.slice(0, 1);
  const dueCard = !soon.length ? '' : `
    <section class="card" id="bills-soon">
      <div class="card-head"><h2>${week.length ? 'In the next 7 days' : 'Next up'}</h2>${week.length > 1 ? `<p>${money(week.reduce((n, i) => n + i.amount, 0), { cents: true })} in all</p>` : ''}</div>
      <div class="rows">${soon.map(dueRow).join('')}</div>
    </section>`;

  $('#subs-body').innerHTML = dueCard +
    group('Subscriptions', `${money(total(subs) * 12)} a year`, subs) +
    group('Bills', `${money(total(bills) * 12)} a year`, bills) +
    // Recurring, but a habit rather than a commitment: no per-year total,
    // which read as money already spoken for.
    group('Places you go back to', 'What a usual month costs', regular, true) +
    `<div class="bills-foot"><button class="linkish" id="bills-tidy">${tidying ? 'Done' : "Something here isn't a bill?"}</button>${offList}</div>`;
  wire();
}
