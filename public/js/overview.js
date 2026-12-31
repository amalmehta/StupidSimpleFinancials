// The Overview: the month's one figure, Worth a look, where it went and what's coming up, then the ways to save and the trend for whoever asks. And the Bills screen's list.
import { howOften } from '../views.js';
import { $, data, dt, esc, money, monthName, nameOf, relDate, rest } from './base.js';
import { catIcon } from './icons.js';
import { api, apply } from './load.js';
import { couldKeep, waysToSave } from './save.js';
import { openSettings } from './settings.js';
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
  const days = r.daysLeft > 1 ? `, with ${r.daysLeft} days to go, counting today` : '. Today is the last day';
  if (d.dataBehind && d.mode !== 'demo') return `Nothing has been added since ${dt(d.dataBehind.through)}, so ${month} can't be judged yet.`;
  if (a.allowance <= 0 || a.provisional || cardGap(d) || (d.people?.unsaid && a.remaining >= 0)) return `You've spent ${cardGap(d) || d.people?.unsaid ? 'at least ' : ''}${money(r.totals.spendMTD)} so far in ${month}${days}.`;
  const { left } = extras(a);
  if (a.remaining < 0) return `You're ${money(-left)} over what you had for extras in ${month}${days}.`;
  return `You have ${money(left)} left for extras in ${month}${days}.`;
}

/** What there is for extras this month, what has gone on them, and what is left: three figures that add up as shown. */
export function extras(a) {
  const had = Math.round(a.allowance);
  return { had, used: Math.round(a.discretionaryMTD), left: rest(had, a.discretionaryMTD) };
}

// ------------------------------------------------------------- early days
/** Under three full months, "nothing to cut" would claim checks not yet possible. */
export const tooSoon = () => (data.report?.baseline?.monthsUsed ?? 3) < 3;
export const TOO_SOON = '<strong>Too early to tell.</strong> Unused memberships, price rises and habits take about three months of history to show.';
export const OLDER = '<button class="linkish" data-open-accounts>Add older statements</button> to get there sooner.';

// ------------------------------------------------------------------ hero
/** A card is paid from here and isn't here, so its spending is missing. */
const cardsMissing = (d) => (d.alerts || []).filter((a) => a.type === 'card_missing');
export const cardGap = (d = data) => cardsMissing(d).length > 0;

/** Past what the month had for extras, on figures good enough to say so. */
const isOver = (d) => {
  const a = d.report.affordability;
  return a.allowance > 0 && !a.provisional && a.remaining < 0 && !(d.dataBehind && d.mode !== 'demo');
};

/**
 * With pay stopped and what still comes in short of the essentials, the one
 * figure worth having is how long what you have would last.
 * @returns {{short: number, have: number, owed: number, months: number}|null}
 */
export function lastsFor(d) {
  const a = d.report.affordability;
  if (!a.payStopped?.length || a.allowance > 0 || a.provisional || !d.runway?.known || d.runway.cardsUnknown || (d.dataBehind && d.mode !== 'demo') || cardGap(d)) return null;
  const short = a.fixedExpenses - a.income;
  const owed = Math.round((d.cardPayments || []).reduce((n, c) => n + c.amount, 0) + (d.runway.owedOnCards || 0));
  const have = Math.round(d.runway.available);
  return short > 0 ? { short, have, owed, months: Math.max(0, have - owed) / short } : null;
}
/** Rounded down: a month too many is the wrong way to be wrong. */
export const monthsSaid = (n) => (n < 1 ? 'under a month' : n >= 24 ? 'over 2 years' : `about ${Math.floor(n)} month${Math.floor(n) === 1 ? '' : 's'}`);

/**
 * One figure, and the bar it comes from. Three boxes of figures said the
 * month three ways before anything else on the page; over the limit, all
 * three were red. The line above says how it is going, this says what to do
 * with today, and the workings open for anyone who wants them.
 */
export function renderHero() {
  $('#hello').textContent = `${greeting(new Date().getHours())}.`;
  $('#hello-note').textContent = monthInWords(data);
  const r = data.report;
  const a = r.affordability;
  const month = r.monthLabel.split(' ')[0];
  // The bar spans the allowance, or everything spent once that is more, so
  // the part past the allowance shows red instead of being clipped away.
  const span = Math.max(a.allowance, a.discretionaryMTD);
  const spentPct = span > 0 ? (Math.min(a.discretionaryMTD, a.allowance) / span) * 100 : 0;
  const overPct = span > 0 && a.remaining < 0 ? (Math.abs(a.remaining) / span) * 100 : 0;

  // With nothing imported for a week or more, what's left to spend and how
  // the month compares are both read off a month missing its latest weeks:
  // "$309/day" said spend freely on three-week-old data.
  const behind = data.mode !== 'demo' ? data.dataBehind : null;
  const unsure = a.allowance <= 0 || a.provisional;
  const over = isOver(data);
  const gap = !behind && !over && cardGap(data);
  const sent = !behind && !over && !gap ? data.people?.unsaid : null;
  const daily = !behind && !unsure && !over && !gap && !sent;
  // On the last day, all that's left is today's: the same figure as the line above.
  const x = extras(a);
  const safe = money(r.daysLeft > 1 ? a.safeToSpendPerDay : Math.max(0, x.left));

  const lasts = lastsFor(data);
  const stopped = (a.payStopped || []).map((s) => esc(payer(s.merchant))).join(' and ');
  const budget = (words) => `<a href="#" id="hero-budget-link">${words}</a>`;
  const note = behind
    ? `Nothing imported after ${esc(dt(behind.through))}, ${behind.days} days ago. <button class="linkish" data-open-accounts>Bring it up to date</button> to see what's safe to spend.`
    : gap
      ? `You've spent more than this: a card you pay isn't here. <button class="linkish" data-open-accounts>Add the card</button>${cardsMissing(data).length === 1 ? ` or <button class="linkish" data-count-card="${esc(cardsMissing(data)[0].evidence.card)}">count its bill instead</button>` : ''} to see what's safe to spend.`
    : sent
      ? `${sent.now ? `${money(sent.sum)} you sent to people this month` : `The ${money(sent.sum)} or so you send people each month`} isn't counted yet. <button class="linkish" data-open-people>Say if it was spending</button> to see what's safe to spend.`
    : lasts
      ? `Pay from ${stopped} seems to have stopped. ${a.income > 0 ? `About ${money(a.income)} a month still comes in` : 'Nothing regular comes in now'}, and ${money(a.fixedExpenses)} goes on essentials. ${budget('Change these')} if that isn't right.`
    // Pay by Zelle counts as nothing until you say, which makes this too low.
    : data.people?.from?.length
      ? `${money(data.people.from.reduce((n, p) => n + p.total, 0))} ${data.people.from.length === 1 ? `from ${esc(data.people.from[0].name)}` : 'sent to you'} isn't counted as income. <button class="linkish" data-open-from>Say if it is</button>.`
    : unsure
      ? a.allowance > 0
        ? `About ${safe} ${r.daysLeft > 1 ? 'a day' : 'more'} looks safe, going by this month alone. ${budget('Set your budget')} for a surer figure.`
        // Income is known, and it's all spoken for: asking for it again was no answer.
        : a.income > 0 && !a.provisional ? `Nothing is left over for extras in a usual month. About ${money(a.income)} comes in and ${money(a.fixedExpenses)} goes on essentials${a.savingsTarget > 0 ? `, with ${money(a.savingsTarget)} put aside for savings` : ''}. ${budget('Change these')} if that isn't right.`
        : `${budget('Set your income and living expenses')} to see what's safe to spend each day.`
    // Payments to people count as nothing until you say, which makes this too high.
    : daily && data.people?.thisMonth > 0
      ? `${money(data.people.thisMonth)} you sent to people this month isn't counted yet. <button class="linkish" data-open-people>Say if it was spending</button>.`
    : daily && stopped ? `Pay from ${stopped} seems to have stopped, so this goes by what still comes in.`
      : '';

  const change = a.projectedSpend - r.totals.spendLastMonth;
  const against = !(r.totals.spendLastMonth > 0) ? ''
    : Math.abs(change) < Math.max(20, r.totals.spendLastMonth * 0.02) ? ', about the same as last month'
    : `, ${money(Math.abs(change))} ${change > 0 ? 'more' : 'less'} than last month`;
  // The whole sum, a step to a line, so anyone can check it.
  const known = a.allowance > 0 && !behind && !gap && !sent;
  const essentials = rest(r.totals.spendMTD, a.discretionaryMTD);
  const workings = [
    known && `About ${money(a.income)} comes in each month. ${money(a.fixedExpenses - (a.setAside || 0))} goes on essentials, ${data.cardsCounted ? 'like housing, groceries and the card bills you pay' : 'like housing, groceries, bills and getting around'}${a.setAside ? `. ${money(a.setAside)} is held back for bills that don't come every month, like ${a.setAsideFor.slice(0, 2).map(nameOf).join(' and ')}` : ''}${a.savingsTarget ? `, and ${money(a.savingsTarget)} is put aside for savings${a.savingsTargetInferred ? ', as you usually do' : ''}` : ''}. That leaves ${money(x.had)} for everything else: your extras.`,
    known && a.payChange && Math.abs(a.payChange.now - a.payChange.was) >= 5 && `Your pay is counted at ${money(a.payChange.now)} a month, what ${payer(a.payChange.merchant)} pays now, not the ${money(a.payChange.was)} ${a.payChange.from === a.payChange.merchant ? 'it was before' : `${payer(a.payChange.from)} did`}.`,
    known && a.homeChange && `Your home is counted at ${money(a.homeChange.amount)} a month, what you pay ${nameOf(a.homeChange.name)} now, not the ${money(a.homeChange.was)} it was before.`,
    known && (x.left < 0 ? `You've spent ${money(x.used)} on extras so far, ${money(-x.left)} more than that.`
      : `You've spent ${money(x.used)} on extras so far, so ${money(x.left)} is left${r.daysLeft > 1 ? `: ${money(a.safeToSpendPerDay)} a day for ${r.daysLeft} days, counting today` : ' for today, the last day'}.`),
    lasts && `${lasts.have > 0 ? `You have ${money(lasts.have)} in checking and savings here${lasts.owed ? `, less ${money(lasts.owed)} owed on cards` : ''}` : 'There is nothing in checking and savings here'}. Essentials take ${money(lasts.short)} a month more than comes in, so it would last ${monthsSaid(lasts.months)}. Anything you spend beyond essentials makes that shorter.`,
    r.totals.spendMTD > 0 && `${money(r.totals.spendMTD)} has been spent in all: ${money(essentials)} on essentials and ${money(x.used)} on extras.`,
    !behind && !gap && !sent && `${month} should come to about ${money(a.projectedSpend)}${against}.`,
  ].filter(Boolean);
  // Being over is said above, so what would help is here rather than in an
  // alert that says it a second time.
  const help = over ? data.alerts.find((x) => x.type === 'over_budget' && !x.dismissed) : null;

  // Nothing of this month is in: "$0" was the biggest thing on the page, for
  // a month nobody has added. How far it goes, and what to fetch, instead.
  if (behind && !(r.totals.spendMTD > 0)) {
    const list = data.accountsBehind || [];
    $('#hero').innerHTML = `
    <div class="stat">
      <div class="label">Up to date through</div>
      <div class="value">${esc(dt(behind.through))}</div>
      <div class="sub">${list.length ? `Download what's new since then from ${list.length === 1 ? 'your bank' : 'each'}, and ${esc(month)} fills in. An overlap is fine: nothing is counted twice.` : `Add what's new since then and ${esc(month)} fills in.`}</div>
      ${list.length ? `<div class="rows catch-up">${list.map((a) => `<div class="row"><div class="name">${esc(a.name)}</div><div class="amt">from ${esc(dt(a.through))}</div></div>`).join('')}</div>` : ''}
      <button class="btn primary" data-open-accounts>Add downloads</button>
    </div>`;
    return;
  }
  // One account up to date and another not: the month looks whole and isn't.
  const short = !behind && data.mode !== 'demo' ? data.accountsBehind || [] : [];
  const missing = short.length ? `${short.length === 1 ? `${esc(short[0].name)} is only here up to ${esc(dt(short[0].through))}` : `${short.length} accounts are missing their latest weeks`}. <button class="linkish" data-open-accounts>Add what's new</button>, or this month may be short.` : '';

  // Money the bank says left this month and nothing here shows: the figure is too kind.
  const unlisted = behind ? [] : data.alerts.filter((x) => x.type === 'missing_rows' && !x.dismissed && x.evidence.outThisMonth > 0);
  const gone = unlisted.length ? `${money(unlisted.reduce((s, x) => s + x.evidence.outThisMonth, 0), { cents: true })} more left ${unlisted.length === 1 ? esc(unlisted[0].evidence.name) : 'your accounts'} than is listed here, so ${daily ? 'less may be safe to spend' : 'you may have spent more'} than this says. <button class="linkish" data-open-accounts>Add what's missing</button>.` : '';

  $('#hero').innerHTML = `
    <div class="stat">
      <div class="label">${lasts ? 'On essentials alone, your money would last' : daily ? 'Safe to spend' : over ? `Spent on extras in ${esc(month)}` : `Spent in ${esc(month)}`}</div>
      <div class="value">${lasts ? monthsSaid(lasts.months).replace(/^./, (c) => c.toUpperCase()) : daily ? `${safe}<span class="per"> ${r.daysLeft > 1 ? 'a day' : 'today'}</span>` : money(over ? x.used : r.totals.spendMTD)}</div>
      ${note ? `<div class="sub${behind ? ' stale-figure' : ''}">${note}</div>` : ''}
      ${missing ? `<div class="sub stale-figure">${missing}</div>` : ''}
      ${gone ? `<div class="sub stale-figure">${gone}</div>` : ''}
      ${known ? `
      <div class="meter"><span class="used" style="width:${spentPct}%"></span><span class="over" style="width:${overPct}%"></span></div>
      <div class="meter-legend">${over
        ? `${money(-x.left)} more than the ${money(x.had)} you had. Extras are anything but housing, groceries, bills and getting around.`
        : `${money(x.used)} spent of the ${money(x.had)} you have for extras this month`}</div>` : ''}
      <details class="flag-more quiet" data-key="month-workings">
        <summary>${help ? 'What would help' : 'How this is worked out'}</summary>
        ${help ? `${coachBlock(help)}<p><strong>How this is worked out</strong></p>` : ''}
        ${workings.map((t) => `<p>${esc(t)}</p>`).join('')}
      </details>
    </div>`;

  const link = $('#hero-budget-link');
  if (link) link.onclick = (e) => { e.preventDefault(); openSettings(); };
}

// Below the fold of the page: closed until asked for, and left the way it was
// last put. A chart takes the width of its card, so it is drawn on opening.
{
  const more = $('#overview-more');
  try { more.open = localStorage.getItem('ssf-overview-more') === '1'; } catch { /* fine */ }
  more.addEventListener('toggle', () => {
    try { localStorage.setItem('ssf-overview-more', more.open ? '1' : ''); } catch { /* fine */ }
    if (more.open && data?.transactionCount) renderTrend();
  });
}

// Any "bring it up to date" or "Add one" link opens Accounts & data, wherever
// it was drawn.
document.addEventListener('click', (e) => {
  if (e.target.closest?.('[data-open-accounts]')) $('#open-data').click();
  const which = e.target.closest?.('[data-open-people]') ? '#people-card' : e.target.closest?.('[data-open-from]') ? '#from-card' : '';
  if (which) {
    $(which).open = true;
    $(which).scrollIntoView({ block: 'center' });
    $(`${which} summary`).focus({ preventScroll: true });
  }
  const card = e.target.closest?.('[data-count-card]');
  if (card) countCard(card);
});

/** A card that won't be added: its bill counts as spending, whole, so the month isn't short by it. */
async function countCard(btn) {
  btn.disabled = true;
  try {
    const res = await api('/api/cards/answer', { merchant: btn.dataset.countCard, count: true });
    apply(res);
    toast('info', 'Counted as spending', "Each bill you pay on that card, so far and from now on. Add the card later and its purchases count instead.", null, { undo: res.undo });
  } catch (err) { btn.disabled = false; toast('warn', "Couldn't save that", err.message); }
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
  interest_charged: 'How to pay less of it',
  large_purchase: 'If it wasn\'t meant',
  new_merchant: 'What to check',
  income_missing: 'What to check',
  income_stopped: 'What to do now',
  income_changed: 'What to do now',
  new_recurring: 'What to decide',
  trial_converted: 'What to decide',
  annual_renewal: 'What to decide',
  price_increase: 'How to get the old price back',
  overlapping_subscriptions: 'Which to keep',
};

export function coachBlock(a) {
  const steps = a.coach || a.review;
  if (!steps || !steps.length) return '';
  const heading = a.review ? 'How to think about this' : ((a.category !== 'Housing' && COACH_HEADINGS[a.type]) || 'What to do');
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
  // Being over for the month is said at the top, with what would help.
  const saidAbove = (a) => a.type === 'over_budget' && isOver(data);
  const open = data.alerts.filter((a) => !a.dismissed && !a.inCleanup && !saidAbove(a));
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
    ? counts.critical ? `${counts.critical} to see to first` : 'no rush'
    : '';

  if (!open.length && !dismissed.length && !folded.length) {
    // With a month or two of history, "all clear" claims checks it couldn't
    // make yet: unusual needs a usual, and a subscription needs repeats.
    const months = data.report?.baseline?.monthsUsed ?? 3;
    $('#flags-body').innerHTML = months >= 3
      ? `<p class="quiet-line"><strong>All clear${data.dataBehind && data.mode !== 'demo' ? ` up to ${esc(dt(data.dataBehind.through))}` : ''}.</strong> No unusual spending, price rises or stray subscriptions found.</p>`
      : `<p class="quiet-line"><strong>Early days.</strong> ${months === 0
          ? 'With no full month yet, only large and double charges can be spotted.'
          : `With ${months === 1 ? 'one full month' : 'two full months'}, only large and double charges can be spotted.`}
          Unusual spending, subscriptions and price rises show up after about three. ${OLDER}</p>`;
    return;
  }

  const card = (a) => `
    <details class="flag ${a.severity}${a.dismissed ? ' dismissed' : ''}" data-key="flag-${esc(a.id)}">
      <summary>
        <span class="flag-dot"></span>
        <span class="flag-title">${a.severity === 'critical' ? '<span class="visually-hidden">See to this first: </span>' : ''}${esc(a.title)}</span>
        <span class="flag-meta">${esc(relDate(a.date))}</span>
      </summary>
      <div class="flag-body">
        <div class="flag-text">${esc(a.body)}</div>
        ${coachBlock(a)}
        <div class="flag-foot">${a.type === 'card_missing' ? `
          <button class="btn tiny primary" data-open-accounts>Add the card</button>
          <button class="btn tiny" data-count-card="${esc(a.evidence.card)}">Count its bill instead</button>` : `
          ${a.type === 'missing_rows' ? '<button class="btn tiny primary" data-open-accounts>Add those days</button>' : ''}
          <button class="btn tiny" data-dismiss="${esc(a.id)}" data-state="${a.dismissed ? 'restore' : 'dismiss'}">${a.dismissed ? 'Restore' : 'Dismiss'}</button>`}
        </div>
      </div>
    </details>`;

  const keep = couldKeep();
  const foldedLine = folded.length
    ? `<button class="flag-fold linkish" data-go-view="save">${keep > 0 ? `See how to keep about ${money(keep)} a year` : 'See what could be cut'}</button>`
    : '';
  // A line each, and what to do about one opens under it. The three most
  // pressing show; the rest wait behind one line.
  const SHOWN = 3;
  const later = open.length > SHOWN + 1 ? open.slice(SHOWN) : [];
  const first = later.filter((a) => a.severity === 'critical').length;
  const shown = open.slice(0, open.length - later.length).map(card).join('') + (later.length
    ? `<details class="flag-more quiet" data-key="more-alerts"><summary>${later.length} more${first ? `, ${first} to see to first` : ', no rush'}</summary>${later.map(card).join('')}</details>` : '');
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

// ---------------------------------------------------------- ways to save
/**
 * What could be kept in a year and the three biggest ways to it, with the
 * rest a screen away. Cleanup and habits in full were half of the Overview.
 */
export function renderSaveCard() {
  const annual = couldKeep();
  const top = waysToSave().slice(0, 3);
  if (!(annual > 0) || !top.length) {
    $('#save-body').innerHTML = tooSoon() ? `<p class="quiet-line">${TOO_SOON} ${OLDER}</p>`
      : `<p class="quiet-line"><strong>Nothing to cut.</strong> No unused memberships, price rises or habits adding up. <button class="linkish" data-go-view="save">Have a look</button></p>`;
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
export function wireReadout(el, at) {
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
  pick(marks[at] || marks[marks.length - 1]);
}

/** A mark's attributes: focusable, named, and its sentence for the readout. */
export const markAttrs = (text) => `class="mark" tabindex="-1" role="button" aria-label="${esc(text)}" data-read="${esc(text)}"`;

/** This month, with nothing of it added yet: not a month of $0. */
export const notInYet = (month, anything) => !anything && !!data.dataBehind && data.mode !== 'demo' && month === data.report.currentMonth;

export function renderTrend() {
  // Months before your history starts aren't months of spending nothing.
  const { monthly, since } = data.report;
  const months = monthly.filter((m) => (!since || m.key >= since.slice(0, 7)) && !notInYet(m.key, m.spend || m.income));
  const anyIncome = months.some((m) => m.income > 0);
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
    const isCurrent = m.key === data.report.currentMonth;
    // The total sits on its bar, unless the income line runs through it.
    let figY = y(m.spend) - 6;
    if (m.income > 0 && Math.abs(figY - 4 - y(m.income)) < 9) figY = y(m.income) - 6;
    figY = Math.max(12, figY);
    const said = `${monthName(m.key)}${isCurrent ? ' so far' : ''}: ${money(m.spend)} spent (${money(rest(m.spend, m.discretionary))} on essentials, ${money(m.discretionary)} on extras)${anyIncome ? `, ${money(m.income)} came in` : ''}`;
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
         aria-label="Spending by month">${bars}</svg>
    <p class="chart-read" aria-live="polite"></p>
    <div class="legend">
      <span><i style="background:var(--essential)"></i>Essentials</span>
      <span><i style="background:var(--discretionary)"></i>Extras</span>
      ${anyIncome ? '<span><i class="dash"></i>Income (the dashed line)</span>' : ''}
    </div>`;
  // A month with nothing in it yet has nothing to say: the one before is read out.
  wireReadout($('#trend-body'), months.findLastIndex((m) => m.spend || m.income));
}

// ------------------------------------------------------------ categories
export function renderCategories() {
  const r = data.report;
  const cats = r.categories;
  // Said as it is: a "3-month norm" from one month of history is last month.
  const used = r.baseline?.monthsUsed ?? 3;
  const month = r.monthLabel.split(' ')[0];
  $('#cat-note').textContent = `${money(r.totals.spendMTD)} so far in ${month}${used === 2 ? '; usual is your last 2 months' : used === 1 ? '; usual is last month alone' : ''}`;
  $('#categories').hidden = !cats.length && notInYet(r.currentMonth, 0);
  if (!cats.length) {
    $('#cat-body').innerHTML = `<p class="quiet-line">No spending recorded this month yet.</p>${lastMonthLine()}`;
    return;
  }
  const max = Math.max(...cats.map((c) => c.amount));
  const row = (c) => {
    const said = c.back >= 100 && c.back >= c.amount * 0.25 ? { dir: '', text: `after ${money(c.back)} came back` } : againstUsual(c, r.movers.find((m) => m.category === c.category));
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
  const SHOWN = 5;
  const later = cats.length > SHOWN + 1 ? cats.slice(SHOWN) : [];
  $('#cat-body').innerHTML = `<div class="rows bar-rows">${cats.slice(0, cats.length - later.length).map(row).join('')}</div>${later.length
    ? `<details class="flag-more quiet" data-key="more-categories"><summary>${later.length} more, ${money(later.reduce((n, c) => n + c.amount, 0))} between them</summary><div class="rows bar-rows">${later.map(row).join('')}</div></details>` : ''}${paidBackLine(r)}${lastMonthLine()}`;
}

/** The categories come to more than the month when a trip's repayment is more than its fares. */
export function paidBackLine(r) {
  const [[what, sum] = [], ...more] = Object.entries(r.thisMonth?.back || {}).filter(([, n]) => n >= 1);
  const all = more.reduce((n, [, x]) => n + x, sum || 0);
  return what ? `<p class="quiet-line">Less ${money(all)} more paid back than you spent${more.length ? '' : ` on ${esc(what)}`}, so ${money(r.totals.spendMTD)} in all.</p>` : '';
}

/** The first week of a month, when the one just finished is still the one worth looking at. */
export const newMonth = (d = data) => Number(String(d.asOf).slice(8, 10)) <= 7;

/**
 * How last month ended, for the first week of this one: on the 1st, every
 * figure starts again at nothing and the month just lived was nowhere.
 */
export function lastMonthLine(d = data) {
  const r = d.report;
  const m = r.lastMonth;
  if (!newMonth(d) || d.dataBehind || !(r.totals.spendLastMonth > 0)) return '';
  const name = monthName(m.key).split(' ')[0];
  // The last charges of a month post in the first days of the next.
  const soFar = String(d.dateRange?.to || '').slice(0, 7) <= m.key || (d.accountsBehind || []).length > 0;
  const kept = !(m.income > 0) || cardGap(d) ? '' : m.net >= 0 ? ` and ${money(m.net)} kept` : `, ${money(-m.net)} more than came in`;
  const year = m.key.endsWith('-12') ? m.key.slice(0, 4) : '';
  return `<p class="card-foot last-month">${name}: ${money(m.spend)} spent${kept}${soFar ? ' so far' : ''}. ${year
    ? `<button class="linkish" data-go-view="reports">Look back on ${year}</button>`
    : `<a class="drill" href="#transactions" data-drill-month="${esc(m.key)}">See ${name}</a>`}</p>`;
}

/**
 * How a category compares with usual, as one phrase in money: "$1,294 more
 * than usual". A tag saying 3.8x, a share of spending and a "usually $471 by
 * now" were three figures to do that sum from. About usual says nothing, so
 * what is said stands out; colour is for half as much again or more.
 */
export function againstUsual(c, mv) {
  if (!mv) return null;
  if (mv.isNew) return { text: 'new this month', dir: '', title: 'Nothing here in the months before' };
  if (!(mv.expectedByNow > 0)) {
    return mv.baseline > 0 ? { text: 'mostly comes later', dir: '', title: `Usually ${money(mv.baseline)} a month, mostly later in it` } : null;
  }
  const diff = c.amount - mv.expectedByNow;
  const title = `Usually ${money(mv.expectedByNow)} by this day of the month`;
  if (Math.abs(diff) < Math.max(10, mv.expectedByNow * 0.1)) return null;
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

/** The next payment to each card, as rows for the lists of what's coming. */
const cardsDue = () => (data.cardPayments || []).map((c) => ({ ...c, card: true, name: cardName(c) }));
const cardName = (c, d = data) => (d.accounts || []).find((a) => a.id === c.accountId)?.name || `${nameOf(c.merchant).replace(/( (autopay|payment|e-?pay(ment)?|pmt|card|online))+$/i, '')} card`;
/** Money you regularly move out of checking or savings, in the same lists. */
const owedDue = () => data.advances || [];
const movesDue = () => (data.regularMoves || []).map((m) => ({ ...m, move: true }));
const byDay = (a, b) => a.inDays - b.inDays;

/** What is about to be charged: the next few bills and subscriptions, and a way to all of them. */
export function renderComingUp() {
  const kindOf = new Map((data.activeRecurring || []).map((s) => [s.merchant, s.kind || (!s.essential && !s.variable ? 'subscription' : 'bill')]));
  const fixed = (data.activeRecurring || []).filter((s) => kindOf.get(s.merchant) !== 'regular');
  const next = (data.upcoming?.items || []).filter((i) => kindOf.has(i.merchant) && kindOf.get(i.merchant) !== 'regular')
    .concat(cardsDue(), movesDue(), owedDue()).sort(byDay).slice(0, 3);
  if (!fixed.length && !next.length) {
    $('#coming-body').innerHTML = paydayLine() + '<p class="quiet-line">Nothing that repeats has turned up yet. Bills and subscriptions show here once each has charged twice.</p>';
    return;
  }
  const all = fixed.length + cardsDue().length + movesDue().length + owedDue().length; // everything the Bills screen lists
  $('#coming-body').innerHTML = `${paydayLine()}
    ${next.length ? `<div class="rows">${next.map(dueRow).join('')}</div>` : '<p class="quiet-line">Nothing due in the next 30 days.</p>'}
    <div class="card-foot"><button class="linkish" data-go-view="bills">${all < 2 ? 'See it in Bills' : all === 2 ? 'See both in Bills' : `See all ${all} in Bills`}</button></div>`;
}

/**
 * Will the money last until payday? What's in checking and savings, less the
 * bills, card payments and regular transfers due by then and what you usually
 * spend in as many days. A card payment after payday is said too, since it's coming. Left out
 * while the downloads are behind: last month's balance can't answer it.
 */
export function paydayLine(d = data) {
  const r = d.runway;
  if (!r || d.dataBehind || d.report.affordability.provisional) return '';
  const day = r.nextIncome ? dt(r.nextIncome) : '';
  if (!r.known) {
    return r.nextIncome ? `<p class="quiet-line payday-ask">Will your money last until payday, ${esc(day)}? <button class="linkish" data-go-view="networth">${r.needs ? `Add what's in ${esc(r.needs)}` : 'Add your checking balance'}</button> and the app can say.</p>` : '';
  }
  const until = r.nextIncome ? 'before payday' : 'in the next 30 days';
  const short = r.shortfall > 0;
  const by = r.nextIncome ? `payday, ${day}` : 'a month from now';
  const cards = d.cardPayments || [];
  const before = cards.filter((c) => c.inDays <= (r.daysToIncome ?? 30));
  const after = cards.filter((c) => !before.includes(c));
  const payment = (c) => `your ${esc(cardName(c, d))} payment`;
  const uses = [r.billsBefore > 0 && `${money(r.billsBefore)} of bills`,
    before.length > 0 && `about ${money(r.cardsBefore)} for ${before.length === 1 ? payment(before[0]) : `${before.length} card payments`}`,
    r.owedBefore > 0 && `${money(r.owedBefore)} to pay back to ${(d.advances || []).filter((a) => a.inDays <= (r.daysToIncome ?? 30)).map((a) => esc(a.name)).join(' and ')}`,
    r.movesBefore > 0 && `${money(r.movesBefore)} of regular transfers`,
    r.variableBefore > 0 && `about ${money(r.variableBefore)} of everyday spending`].filter(Boolean);
  const later = after.length === 1 ? ` ${payment(after[0]).replace(/^y/, 'Y')}, about ${money(after[0].amount)}, comes after that, around ${esc(dt(after[0].date))}.`
    : after.length ? ` ${after.length} card payments, about ${money(after.reduce((n, c) => n + c.amount, 0))} in all, come after that.` : '';
  const back = r.paidBack > 0 ? ` What people pay you back, about ${money(r.paidBack)} a month, isn't counted until it's in.` : '';
  // Bills on the card are listed below and aren't in this sum: say why.
  const onCard = cards.some((c) => c.accountId) ? ` What goes on ${cards.length === 1 ? 'the card' : 'your cards'} isn't taken off until it's paid.` : '';
  return `<div class="payday${short ? ' short' : ''}">
      <div class="name">${short ? `About ${money(r.shortfall)} short ${until}${day ? `, ${esc(day)}` : ''}` : `About ${money(r.projected)} left by ${esc(by)}`}</div>
      <div class="meta">${money(r.available)} in checking and savings${r.incomeToday > 0 ? ` and ${money(r.incomeToday)} of pay due today` : ''}${r.incomeSince > 0 ? ` and ${money(r.incomeSince)} of pay due since your last download` : ''}${uses.length ? `, less ${uses.length < 3 ? uses.join(' and ') : `${uses.slice(0, -1).join(', ')} and ${uses[uses.length - 1]}`}` : ''}.${later}${back}${onCard}${r.owedOnCards > 0 ? ` You also owe ${money(r.owedOnCards)} on cards.` : r.cardsUnknown ? ' What you owe on cards comes out of that too.' : ''}</div>
    </div>`;
}

/** Who pays you, without the bank's word for pay. */
const payer = (merchant) => nameOf(merchant).replace(/ (Payroll|Salary|Paycheck|Dir(ect)?( Dep(osit)?)?)$/i, '');

/** One charge that is on its way: what, when, how much. */
function dueRow(i) {
  const when = i.inDays < 0 ? `due ${dt(i.date)}` : i.inDays === 0 ? 'today' : i.inDays === 1 ? 'tomorrow' : `in ${i.inDays} days`;
  const category = i.card || i.owed ? 'Debt' : i.move ? i.category : (data.activeRecurring || []).find((s) => s.merchant === i.merchant)?.category;
  return `
      <div class="row with-ico">
        ${catIcon(category)}
        <div style="min-width:0"><div class="name">${i.card ? `${esc(i.name)} payment` : i.owed ? `Pay back ${esc(i.name)}` : esc(nameOf(i.merchant))}</div>
          <div class="meta">${esc(when)} · ${i.inDays < 0 ? 'not in yet' : esc(dt(i.date))}${i.variable ? ' · amount varies' : ''}${i.card ? (i.from === 'bought' ? ' · already spent' : ' · your usual amount') : i.move ? ' · moved, not spent' : i.owed ? ' · borrowed, not spent' : ''}</div></div>
        <div class="amt">${i.card ? `about ${money(i.amount)}` : money(i.amount, { cents: true })}</div>
      </div>`;
}

const daysBefore = (date, n) => new Date(Date.parse(date) - n * 864e5).toISOString().slice(0, 10);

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
      .filter(Boolean).join(' · ') + (bills.length && data.runway?.paidBack > 0 ? `, and people pay you back about ${money(data.runway.paidBack)}` : '') || `${regular.length} regular place${regular.length === 1 ? '' : 's'} you spend`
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
    trial_converted: `<span class="tag warn">trial ended</span>`,
    new: `<span class="tag new">new</span>`,
    annual_renewal_soon: `<span class="tag warn">renews soon</span>`,
    lapsed: `<span class="tag">stopped</span>`,
  }[f.type] || '');

  // "in 0d" and "1d late" were the only way a date was put.
  const dueText = (d) => d === 0 ? 'today' : d === 1 ? 'tomorrow' : d > 0 ? `in ${d} days` : `${-d} day${d === -1 ? '' : 's'} late`;
  const agoText = (d) => d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
  // One line for each, on every screen size, saying only what differs: most
  // are monthly, so only the ones that aren't say how often. A price's year is
  // on hover, and how it has moved is drawn only where it has. Six show,
  // anything new or changed among them and then the dearest; the rest wait
  // behind a line saying what they come to.
  const SHOWN = 6;
  const folded = (list, row, title) => {
    const first = new Set([...list].sort((a, b) => !!b.flags.length - !!a.flags.length).slice(0, tidying || list.length <= SHOWN + 1 ? list.length : SHOWN));
    const later = list.filter((s) => !first.has(s));
    return `<div class="bill-rows">${list.filter((s) => first.has(s)).map(row).join('')}</div>${later.length
      ? `<details class="flag-more quiet" data-key="bills-${esc(title)}"><summary>${later.length} more, ${money(total(later))} a month between them</summary><div class="bill-rows">${later.map(row).join('')}</div></details>` : ''}`;
  };
  const group = (title, note, list, habit = false) => !list.length ? '' : `
    <section class="card bill-group">
      <div class="card-head"><h2>${esc(title)}</h2><p>${esc(note)}</p></div>
      ${folded(list, (s) => {
        const moved = s.flags.some((f) => f.type === 'price_increase' || f.type === 'trial_converted');
        // Places you go back to are not called bills, so there is nothing to take back.
        const tidy = tidying && !habit;
        const tag = tidy ? 'div' : 'a';
        return `
        <${tag} class="bill-row${tidy ? '' : ' drill'}" ${tidy ? '' : `href="#transactions" data-drill-q="${esc(s.merchant)}" title="${habit ? '' : `${money(s.annualCost)} a year. `}See every ${esc(nameOf(s.merchant))} charge${s.firstCharge ? `, since ${esc(dt(s.firstCharge))}` : ''}"`}>
          ${catIcon(s.category)}
          <div class="bill-main">
            <div class="name">${esc(nameOf(s.merchant))} ${s.flags.map(flagTag).join('')}</div>
            <div class="meta">${s.cadence === 'monthly' ? '' : `${esc(howOften(s.cadence))}, ${s.variable ? 'about ' : ''}${money(s.typicalAmount, { cents: true })} each time · `}${habit
              ? `last ${esc(dt(s.lastCharge))}, ${agoText(s.daysSinceLast)}`
              : s.notIn ? `due ${esc(dt(s.nextExpected))}, not added yet`
              : `next ${esc(dt(s.nextExpected))}${s.daysUntilNext <= 7 ? `, ${dueText(s.daysUntilNext)}` : ''}`}${s.paymentsLeft ? ` · ${s.paymentsLeft} payment${s.paymentsLeft === 1 ? '' : 's'} left` : ''}${s.cadence === 'monthly' && s.variable ? ' · amount varies' : ''}</div>
          </div>
          ${tidy ? `<button class="btn tiny" data-not-bill="${esc(s.merchant)}" aria-label="${esc(nameOf(s.merchant))} is not a bill">Not a bill</button>` : `${moved ? sparkline(s.history, true) : ''}
          <div class="bill-side"><span class="amt">${s.paymentsLeft ? money(s.annualCost) : exactMonthly(s) ? money(s.typicalAmount, { cents: true }) : money(s.monthlyCost)}</span><span class="per">${s.paymentsLeft ? ' to go' : ' a month'}</span></div>`}
        </${tag}>`;
      }, title)}
    </section>`;

  // Gone from the lists above, so said here: what you cancelled, or what now
  // goes on a card that isn't in the app.
  const stopped = (data.recurring || []).filter((s) => kind(s) !== 'regular' && s.category !== 'Housing' && !s.paymentsLeft && s.flags.some((f) => f.type === 'lapsed') && s.lastCharge >= daysBefore(data.asOf, s.cadence === 'annual' ? 460 : 150));
  const stoppedList = !stopped.length ? '' : `
    <section class="card" id="bills-stopped">
      <div class="card-head"><h2>No longer charging you</h2><p>${money(total(stopped) * 12)} a year less</p></div>
      <div class="bill-rows">${stopped.map((s) => `
          <a class="bill-row drill" href="#transactions" data-drill-q="${esc(s.merchant)}" title="See every ${esc(nameOf(s.merchant))} charge">
            ${catIcon(s.category)}
            <div class="bill-main"><div class="name">${esc(nameOf(s.merchant))}</div><div class="meta">${s.flags.map((f) => f.cancelledOn ? `you cancelled it ${esc(dt(f.cancelledOn))} · ` : '').join('')}last charged ${esc(dt(s.lastCharge))}</div></div>
            <div class="bill-side"><span class="amt">${money(s.monthlyCost, { cents: exactMonthly(s) })}</span><span class="per"> a month</span></div>
          </a>`).join('')}</div>
      ${stopped.every((s) => s.flags.some((f) => f.cancelledOn)) ? '' : `<p class="chart-note">Still paying for ${stopped.length === 1 ? 'it' : 'one of these'}? It may be on a card that isn't here.</p>`}
    </section>`;

  // What leaves the account this week, before the whole list: the question
  // someone opens Bills with.
  const fixed = new Set([...subs, ...bills].map((s) => s.merchant));
  const toCards = cardsDue();
  const moves = movesDue();
  const ahead = (data.upcoming?.items || []).filter((i) => fixed.has(i.merchant)).concat(toCards, moves, owedDue()).sort(byDay);
  const week = ahead.filter((i) => i.inDays <= 7);
  const soon = week.length ? week : ahead.slice(0, 1);
  const dueCard = !soon.length ? '' : `
    <section class="card" id="bills-soon">
      <div class="card-head"><h2>${week.length ? 'In the next 7 days' : 'Next up'}</h2>${week.length > 1 ? `<p>${week.some((i) => i.card) ? 'about ' : ''}${money(week.reduce((n, i) => n + i.amount, 0), { cents: !week.some((i) => i.card) })} in all</p>` : ''}</div>
      <div class="rows">${soon.map(dueRow).join('')}</div>
    </section>`;

  $('#subs-body').innerHTML = dueCard +
    group('Subscriptions', `${money(total(subs) * 12)} a year`, subs) +
    group('Bills', `${money(total(bills) * 12)} a year`, bills) +
    // Not in the totals above: each purchase was counted when it was made.
    (toCards.length ? `
    <section class="card" id="bills-cards">
      <div class="card-head"><h2>Card payments</h2><p>${toCards.length === 1 ? 'Pays' : 'Pay'} for things already counted</p></div>
      <div class="rows">${toCards.map(dueRow).join('')}</div>
    </section>` : '') +
    (owedDue().length ? `
    <section class="card" id="bills-owed">
      <div class="card-head"><h2>Advances to pay back</h2><p>Borrowed until payday, so not counted as pay</p></div>
      <div class="rows">${owedDue().map(dueRow).join('')}</div>
    </section>` : '') +
    (moves.length ? `
    <section class="card" id="bills-moves">
      <div class="card-head"><h2>Regular transfers</h2><p>Yours to move, so not counted as spending</p></div>
      <div class="rows">${moves.map(dueRow).join('')}</div>
    </section>` : '') +
    // Recurring, but a habit rather than a commitment: no per-year total,
    // which read as money already spoken for.
    group('Places you go back to', 'What a usual month costs', regular, true) +
    stoppedList +
    `<div class="bills-foot"><button class="linkish" id="bills-tidy">${tidying ? 'Done' : "Something here isn't a bill?"}</button>${offList}</div>`;
  wire();
}
