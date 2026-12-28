// Front end. Vanilla ES modules, no build step. This file starts the app;
// each screen and dialog is its own module under js/.
import { viewFromHash } from './views.js';
import { $, data, esc, money, pollTimer, setPollTimer } from './js/base.js';
import { api, apply, load, loadLists } from './js/load.js';
import { authStatus, gate, showSetup, showUnlock, startView } from './js/gate.js';
import { greeting, renderTrend } from './js/overview.js';
import { dropzone } from './js/accounts.js';
import { currentView, poll, setView, showSkeletons, toast, updateNotifyButton } from './js/notifications.js';
import { renderNetWorth } from './js/networth.js';
import { debounce } from './js/browser.js';
import { renderPortfolio, renderProfiles, renderReports } from './js/reports.js';
import { openTransactions } from './js/palette.js';
import './js/render.js';
import './js/settings.js';
import './js/budget.js';

// -------------------------------------------------------------- onboarding
/** Accounts added, and none of them one you spend from: what they come to. */
function whatIsHere() {
  const nw = data.netWorth;
  const known = nw.groups.flatMap((g) => g.accounts);
  const rows = [...known, ...nw.unknown];
  if (!rows.length) return '';
  const counts = new Map(data.accounts.map((a) => [a.id, a.count]));
  const invested = known.length > 0 && !nw.unknown.length && nw.groups.every((g) => g.group === 'Investments');
  return `
    <header class="page-head"><h1>${greeting(new Date().getHours())}.</h1>
      <p class="page-sub">${known.length ? `${invested ? 'Your investments are worth' : nw.unknown.length ? 'What has a value so far comes to' : 'What you have here comes to'} ${money(nw.net)}.` : `${rows.length === 1 ? 'Your account is' : `${rows.length} accounts are`} in.`} Spending shows once a card or bank is added.</p></header>
    <div class="card rows">
      ${rows.map((a) => `<div class="row"><div><div class="name">${esc(a.name)}</div>
        <div class="meta">${known.includes(a) ? esc(a.kindLabel || a.kind) : `${counts.get(a.id) ? `${counts.get(a.id)} transaction${counts.get(a.id) === 1 ? '' : 's'}, ` : ''}no value yet`}</div></div>
        ${known.includes(a) ? `<div class="amt">${money(a.signed, { cents: true })}</div>` : '<button class="btn" data-go-view="networth">Add its value</button>'}</div>`).join('')}
      ${known.length ? `<div class="card-foot">${data.accounts.some((a) => a.holdings?.length) ? '<button class="linkish" data-go-view="investments">See what you hold</button>' : '<button class="linkish" data-go-view="networth">See net worth</button>'}</div>` : ''}
    </div>`;
}

export function renderOnboarding() {
  const el = $('#onboarding');
  if (!el) return;
  // With nothing imported, the Overview below would be a page of $0 and an
  // "All clear" it has no grounds for. The way in is the page until then; with
  // only a brokerage or a house added, what they come to is shown above it.
  el.hidden = data.everyday;
  if (data.everyday) return;
  const have = whatIsHere();
  const fetches = data.simplefin?.connected;
  el.innerHTML = `
    ${have ? have : `<header class="page-head"><h1>Let's get your money in here</h1>
      <p class="page-sub">Two ways to add your accounts, or a look around first. Your data stays on this computer.</p></header>`}
    <div class="card rows">
      ${have ? '<h2>Next, the card or bank you spend from</h2>' : ''}
      <div class="row with-ico"><svg class="line-ico" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.5v8.6M6.6 8.9l3.4 3.4 3.4-3.4M3.8 13.2v2.2a1.4 1.4 0 0 0 1.4 1.4h9.6a1.4 1.4 0 0 0 1.4-1.4v-2.2"/></svg>
        <div><div class="name">Add a download from your bank</div>
          <div class="meta">On your bank's or card's website, download your recent activity (it's often under "Download" or "Export"), then choose that file here. Works right now, no setup.</div></div>
        <button class="btn primary" id="ob-import">Choose a file</button>
      </div>
      ${fetches ? '' : `<div class="row with-ico"><svg class="line-ico" viewBox="0 0 20 20" aria-hidden="true"><path d="M4.6 9.4a5.5 5.5 0 0 1 10-2.9L16 8M16 4.7V8h-3.3M15.4 10.6a5.5 5.5 0 0 1-10 2.9L4 12M4 15.3V12h3.3"/></svg>
        <div><div class="name">Have it update on its own</div>
          <div class="meta">A paid service (SimpleFIN, about $15 a year) fetches new activity for you. You sign in on their site, not here, and it can only look, never move money.</div></div>
        <button class="btn" id="ob-connect">Set it up</button>
      </div>`}
      ${have ? '' : `<div class="row with-ico"><svg class="line-ico" viewBox="0 0 20 20" aria-hidden="true"><path d="M2.6 10S5.2 4.9 10 4.9 17.4 10 17.4 10 14.8 15.1 10 15.1 2.6 10 2.6 10z"/><circle cx="10" cy="10" r="2.3"/></svg>
        <div><div class="name">Look around with sample data first</div>
          <div class="meta">Two years of made-up spending, so you can see what it shows before adding your own. Your own books stay empty and untouched.</div></div>
        <button class="btn" id="ob-demo">Show me</button>
      </div>`}
    </div>`;
  $('#ob-import').onclick = () => { $('#open-data').click(); setTimeout(() => $('#dropzone')?.click(), 150); };
  if ($('#ob-connect')) $('#ob-connect').onclick = () => { $('#open-data').click(); $('#sect-sync').open = true; setTimeout(() => $('#setup-token')?.focus(), 150); };
  if ($('#ob-demo')) $('#ob-demo').onclick = async () => {
    try { apply(await api('/api/sample/open', {})); } catch (err) { toast('warn', 'Could not open the sample', err.message); }
  };
}

// ----------------------------------------------------------------- start
showSkeletons();
updateNotifyButton();

export async function boot() {
  const status = await authStatus();
  $('#lock-now').hidden = status.mode !== 'passphrase';
  if (status.needsSetup) { showSetup(); return false; }
  if (status.locked) { showUnlock(); return false; }
  gate.hide();
  return true;
}

boot()
  .then((open) => (open
    ? loadLists()
    : null))
  .then(() => (gate.el().hidden ? load() : null))
  .then(() => {
    // Open where the link points, or where you were last.
    if (gate.el().hidden) { setView(startView()); renderProfiles(); }
    poll();
    setPollTimer(setInterval(poll, 60_000));
    setInterval(() => load({ background: true }), 5 * 60_000);
  })
  .catch((err) => {
    $('#hero').innerHTML = `<div class="stat"><div class="label">Error</div><div class="value sm">Couldn't load</div><div class="sub">${esc(err.message)}</div></div>`;
  });

window.addEventListener('beforeunload', () => clearInterval(pollTimer));

// On a phone the buttons beside Search fold into a menu (⋯). Choosing one, a
// tap elsewhere or Escape closes it.
{
  // The ⋯ beside Search on a small window, the More tab on a phone: one menu.
  const openers = [document.getElementById('more-actions'), document.getElementById('more-tab')];
  const menu = document.getElementById('topbar-more');
  const show = (open) => { menu.classList.toggle('open', open); for (const b of openers) b.setAttribute('aria-expanded', String(open)); };
  for (const b of openers) b.addEventListener('click', (e) => { e.stopPropagation(); show(!menu.classList.contains('open')); });
  menu.addEventListener('click', (e) => { if (e.target.closest('button')) show(false); });
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) show(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu.classList.contains('open')) { show(false); openers.find((b) => b.offsetWidth)?.focus(); }
  });
}

// The highlight under the open section slides to the next one rather than
// jumping. One element, measured from the button it sits under, so it is the
// same code in the sidebar, the top bar and the phone's tabs.
{
  const nav = document.getElementById('viewnav');
  const pill = nav.querySelector('.navpill');
  const place = (slide) => {
    // A section that isn't one of a phone's tabs is under More.
    const more = nav.querySelector('#more-tab');
    const open = nav.querySelector('.btn.nav[aria-current="page"]');
    const under = !!open && !open.offsetWidth && !!more.offsetWidth;
    more.classList.toggle('on', under);
    const on = under ? more : open;
    pill.classList.toggle('still', !slide);
    pill.style.opacity = on && on.offsetWidth ? '1' : '0';
    if (!on) return;
    pill.style.width = `${on.offsetWidth}px`;
    pill.style.height = `${on.offsetHeight}px`;
    pill.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
  };
  place(false);
  new MutationObserver(() => place(true)).observe(nav, { subtree: true, attributes: true, attributeFilter: ['aria-current', 'hidden'] });
  if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(() => place(false))).observe(nav);
  document.fonts?.ready.then(() => place(false));
}

// The fade on the tab row's edge goes once there is nothing more to scroll to.
{
  const nav = document.getElementById('viewnav');
  const edge = () => nav.classList.toggle('at-end', nav.scrollLeft + nav.clientWidth >= nav.scrollWidth - 2);
  nav?.addEventListener('scroll', edge, { passive: true });
  window.addEventListener('resize', edge);
  edge();
}

// A phone turned sideways, or a window made much wider: redraw the charts at
// the new width rather than stretching ones drawn for the old one.
{
  let drawnAt = window.innerWidth;
  window.addEventListener('resize', debounce(() => {
    if (!data || Math.abs(window.innerWidth - drawnAt) / drawnAt < 0.15) return;
    drawnAt = window.innerWidth;
    if (currentView === 'dashboard') renderTrend();
    if (currentView === 'networth') renderNetWorth();
    if (currentView === 'investments') renderPortfolio();
    if (currentView === 'reports') renderReports();
  }, 250));
}

// A view link pasted into the address bar, or Back after following one,
// should change the view without a reload.
window.addEventListener('hashchange', () => {
  const v = viewFromHash(location.hash);
  if (data && v && v !== currentView) setView(v);
});

// "Where it went" and "Where it goes" open the transactions behind a number.
document.addEventListener('click', (e) => {
  const link = e.target.closest?.('a.drill');
  if (!link || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  openTransactions({ q: link.dataset.drillQ, category: link.dataset.drillCategory, month: link.dataset.drillMonth });
});
