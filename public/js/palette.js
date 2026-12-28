// The theme switch, Search, and keyboard shortcuts.
import { $, CATEGORIES, data, dt, esc, money } from './base.js';
import { exportData } from './accounts.js';
import { announce, currentView, renderView, setView, toast } from './notifications.js';
import { browser } from './browser.js';
import { portfolio } from './reports.js';

// ------------------------------------------------------------------ theme
// The page has always followed the system. Some people want to choose.
export const THEMES = ['system', 'light', 'dark'];
export let theme = 'system';
try { theme = localStorage.getItem('ssf-theme') || 'system'; } catch { /* fine */ }

export function applyTheme() {
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
  $('#theme-pick').value = theme;
  try { localStorage.setItem('ssf-theme', theme); } catch { /* fine */ }
}

export function setTheme(to) {
  theme = THEMES.includes(to) ? to : 'system';
  applyTheme();
  announce(`Theme set to ${theme}`);
}
$('#theme-pick').onchange = () => setTheme($('#theme-pick').value);
applyTheme();

// -------------------------------------------------------- command palette
// The header stays pinned and wraps to two or three rows on a narrow window;
// "See it", a search result, or Tab landed a card's heading underneath it.
// Its height becomes the room the page leaves when it scrolls to something.
{
  const bar = document.querySelector('header.topbar');
  // On a phone it scrolls away with the page, so there is nothing to clear.
  const room = () => document.documentElement.style.setProperty('--topbar-h', `${getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0}px`);
  room();
  if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(room)).observe(bar);
}

/** A section, then the card in it, in view. */
export const showCard = (view, sel) => { setView(view); $(sel)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };

// `words` are what someone types who doesn't know the label: "dark", not
// "Switch theme"; "export", not "Save as a spreadsheet". They found nothing.
export const PALETTE_ACTIONS = [
  { label: 'Overview', kind: 'Go to', run: () => setView('dashboard'), words: ['home', 'dashboard', 'summary', 'safe to spend', 'this month'] },
  { label: 'Budget', kind: 'Go to', run: () => setView('budget'), words: ['plan', 'limits', 'extras', 'spending money'] },
  { label: 'Bills and subscriptions', kind: 'Go to', run: () => setView('bills'), words: ['recurring', 'rent', 'monthly', 'netflix', 'spotify', 'coming up', 'due'] },
  { label: 'Goals', kind: 'Go to', run: () => showCard('budget', '#goals-body'), words: ['saving', 'savings', 'target', 'emergency fund', 'vacation'] },
  { label: 'Transactions', kind: 'Go to', run: () => setView('transactions'), words: ['purchases', 'payments', 'charges', 'history', 'activity'] },
  { label: 'Net worth', kind: 'Go to', run: () => setView('networth'), words: ['balances', 'house', 'home value', 'car', 'mortgage', 'loan', 'debt', 'assets'] },
  { label: 'Investments', kind: 'Go to', run: () => setView('investments'), when: () => !$('#nav-investments').hidden, words: ['stocks', 'shares', 'portfolio', 'retirement', '401k', 'ira', 'brokerage'] },
  { label: 'Reports', kind: 'Go to', run: () => setView('reports'), words: ['charts', 'trends', 'year', 'compare', 'last month'] },
  { label: 'Worth a look', kind: 'Go to', run: () => showCard('dashboard', '#flags-heading'), words: ['alerts', 'warnings', 'flags', 'notifications'] },
  { label: 'Ways to save', kind: 'Go to', run: () => setView('save'), words: ['cancel', 'subscriptions', 'waste', 'save money', 'unused', 'trials', 'fees', 'cleanup', 'habits', 'coffee', 'cut back', 'leaks'] },
  { label: 'Accounts & data', kind: 'Open', run: () => $('#open-data').click(), words: ['import', 'upload', 'add a file', 'statement', 'csv file', 'bank', 'connect', 'link', 'sync', 'undo import'] },
  { label: 'Settings', kind: 'Open', run: () => $('#open-settings').click(), words: ['income', 'salary', 'preferences', 'options', 'alerts', 'notifications', 'quiet hours'] },
  { label: "What you've told it", kind: 'Open', run: () => { $('#open-settings').click(); $('#sect-told').open = true; setTimeout(() => $('#sect-told').scrollIntoView({ block: 'nearest' }), 300); }, words: ['rules', 'rule', 'always', 'categories', 'answers', 'forget', 'change my mind', 'renamed'] },
  { label: 'Passphrase, sharing and separate books', kind: 'Open', run: () => { $('#open-data').click(); for (const id of ['#sect-books', '#sect-passphrase']) $(id).open = true; $('#sect-books').scrollIntoView({ block: 'nearest' }); }, words: ['password', 'lock', 'security', 'privacy', 'share', 'partner', 'spouse', 'family', 'profile'] },
  { label: 'Save as a spreadsheet (CSV)', kind: 'Do', run: () => exportData('csv'), words: ['export', 'download', 'excel', 'numbers', 'sheets'] },
  { label: 'Save a full backup (JSON)', kind: 'Do', run: () => exportData('json'), words: ['export', 'download', 'copy', 'keep safe'] },
  // click() returns nothing, so "click() || toast()" always toasted "Not
  // connected", even mid-sync. Ask for the button, then press it.
  { label: 'Sync now', kind: 'Do', words: ['refresh', 'update', 'fetch', 'new transactions'], run: () => {
    const btn = $('#sf-sync');
    if (btn && !btn.disabled) btn.click();
    else toast('info', btn ? 'Already syncing' : 'Not connected', btn ? 'It will finish on its own.' : 'Set up syncing under Accounts & data.');
  } },
  { label: 'Add a transaction', kind: 'Do', words: ['cash', 'new', 'manual', 'record', 'enter'], run: () => { openTransactions({}); setTimeout(() => $('#badd')?.click(), 60); } },
  { label: 'Keyboard shortcuts', kind: 'Show', run: () => showShortcuts(), words: ['help', 'keys', 'hotkeys'] },
  // Only where there is a passphrase to lock with; the button is hidden otherwise.
  { label: 'How your data is protected', kind: 'Open', run: () => $('#open-protection').click(), words: ['privacy', 'private', 'security', 'secure', 'safe', 'encrypted', 'encryption'] },
  { label: 'Lock', kind: 'Do', run: () => $('#lock-now').click(), when: () => !$('#lock-now').hidden },
  { label: 'Switch theme', kind: 'Do', run: () => setTheme(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === '#0f1419' ? 'light' : 'dark'), words: ['dark', 'light', 'night', 'colours', 'colors', 'appearance'] },
];

export let paletteItems = [];
export let paletteIndex = 0;

export function openPalette() {
  const dlg = $('#palette');
  $('#palette-input').value = '';
  paintPalette('');
  dlg.showModal();
  $('#palette-input').focus();
  loadShops();
}

// Each shop's six months, so "trader" answers what Trader Joe's costs rather
// than listing five charges there. Fetched once per change to the data.
let shops = { revision: null, list: [] };
async function loadShops() {
  if (!data || shops.revision === data.revision) return;
  try {
    const r = await fetch('/api/reports/merchants?months=6&limit=500');
    if (!r.ok) return;
    shops = { revision: data.revision, list: (await r.json()).merchants || [] };
    if ($('#palette').open && $('#palette-input').value.trim()) paintPalette($('#palette-input').value);
  } catch { /* search still works without it */ }
}

/** "about $372 a month · $326 this month", or what it is when it isn't monthly. */
function shopLine(m) {
  const now = (data.report?.topMerchants || []).find((x) => x.merchant === m.merchant);
  const usual = m.count >= 3 ? `about ${money(m.perMonth)} a month` : `${m.count} time${m.count === 1 ? '' : 's'}, ${money(m.total)} in all`;
  return now ? `${usual} · ${money(now.total)} this month` : usual;
}

export function paintPalette(q) {
  const raw = q.trim();
  const needle = raw.toLowerCase();
  const actions = PALETTE_ACTIONS.filter((a) => (!a.when || a.when()) && (!needle || a.label.toLowerCase().includes(needle)
    || (needle.length >= 2 && (a.words || []).some((w) => w.includes(needle) || (w.length >= 5 && needle.includes(w))))));
  const long = needle.length >= 2 && data;
  // A category by name opens this month of it, the question usually asked.
  const month = data?.report?.currentMonth;
  // The figure is what was asked: "Groceries this month" now says how much.
  const catNow = (c) => {
    const row = (data.report?.categories || []).find((x) => x.category === c);
    if (!row) return 'nothing yet';
    return `${money(row.amount)} so far${row.baseline ? ` · usually ${money(row.baseline)}` : ''}`;
  };
  const cats = long
    ? (CATEGORIES || []).filter((c) => c.toLowerCase().includes(needle)).slice(0, 3).flatMap((c) => [
        { label: `${c} this month`, kind: catNow(c), run: () => openTransactions({ category: c, month }) },
        { label: `${c}, every month`, kind: 'Transactions', run: () => openTransactions({ category: c }) },
      ])
    : [];
  // "citi" or "chase" found only rows that happened to say so; the account itself is what's meant.
  const accts = long
    ? (data.accounts || [])
        .filter((a) => [a.name, a.originalName, a.organization].some((v) => String(v || '').toLowerCase().includes(needle)))
        .slice(0, 3)
        .map((a) => ({ label: a.name, kind: `Account · its ${a.count} transaction${a.count === 1 ? '' : 's'}`, run: () => openTransactions({ account: a.id }) }))
    : [];
  // The recent rows are a few dozen; the search covers the whole history.
  const search = long
    ? [{ label: `Search all transactions for "${raw}"`, kind: 'Transactions', run: () => openTransactions({ q: raw }) }]
    : [];
  const nameOf = (raw) => data.merchantNames?.[raw] || raw;
  const shopHits = needle.length >= 3 && data
    ? shops.list.filter((m) => [m.merchant, nameOf(m.merchant)].some((v) => String(v).toLowerCase().includes(needle))).slice(0, 3)
    : [];
  const shopRows = shopHits.map((m) => ({ label: nameOf(m.merchant), kind: shopLine(m), shop: true, run: () => openTransactions({ q: nameOf(m.merchant) }) }));
  const answered = new Set(shopHits.map((m) => m.merchant));
  const matches = long
    ? (data.recentTransactions || [])
        // A shop with its own line above needs no list of its charges too.
        .filter((t) => !answered.has(t.merchant))
        .filter((t) => [t.name, t.description, t.merchant].some((v) => String(v || '').toLowerCase().includes(needle)))
        .slice(0, 5)
        .map((t) => ({
          label: t.name || t.description,
          kind: `${dt(t.date)} · ${money(Math.abs(t.amount), { cents: true })} ${t.amount < 0 ? 'out' : 'in'}`,
          run: () => openTransactions({ q: t.merchant }),
        }))
    : [];
  paletteItems = [...shopRows, ...actions, ...accts, ...cats, ...search, ...matches];
  paletteIndex = 0;
  const hint = raw ? '' : '<div class="pal-hint">Type a shop, a category, or what you want to do, like “Groceries”, “export” or “dark”.</div>';
  $('#palette-results').innerHTML = hint + (paletteItems.length
    ? paletteItems.map((a, i) => `
        <div class="pal-item${a.shop ? ' pal-shop' : ''}" role="option" aria-selected="${i === 0}" data-pal="${i}">
          <span class="label">${esc(a.label)}</span><span class="kind">${String(a.kind).split(' · ').map((part) => `<span class="part">${esc(part)}</span>`).join(' · ')}</span>
        </div>`).join('')
    : '<div class="pal-item"><span style="color:var(--muted)">Nothing matches</span></div>');
  for (const el of document.querySelectorAll('[data-pal]')) {
    el.onclick = () => runPalette(Number(el.dataset.pal));
    // Two rows lit at once (the hovered one and the one Return would open); now the pointer moves the one.
    el.onmousemove = () => markPalette(Number(el.dataset.pal));
  }
}

export function runPalette(i) {
  const item = paletteItems[i];
  $('#palette').close();
  if (item) item.run();
}

export function markPalette(i) {
  if (i === paletteIndex && document.querySelector(`[data-pal="${i}"][aria-selected="true"]`)) return;
  paletteIndex = i;
  for (const el of document.querySelectorAll('[data-pal]')) {
    el.setAttribute('aria-selected', String(Number(el.dataset.pal) === paletteIndex));
  }
}

$('#open-search').onclick = () => openPalette();
$('#open-search').title = `Find a shop, a category, a setting or an action (${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K'})`;
$('#palette-input').oninput = (e) => paintPalette(e.target.value);
$('#palette-input').onkeydown = (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    markPalette(Math.max(0, Math.min(paletteItems.length - 1, paletteIndex + (e.key === 'ArrowDown' ? 1 : -1))));
    document.querySelector(`[data-pal="${paletteIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  if (e.key === 'Enter') { e.preventDefault(); runPalette(paletteIndex); }
};

export const SHORTCUTS = [
  ['⌘K or Ctrl+K', 'Search: a shop, a category, a setting or an action (or the Search button)'],
  ['O', 'Overview'], ['B', 'Budget'], ['S', 'Bills and subscriptions'], ['W', 'Ways to save'], ['T', 'Transactions'], ['N', 'Net worth'],
  ['I', 'Investments'], ['R', 'Reports'],
  ['/', 'Search transactions'],
  ['?', 'These shortcuts'],
];

export function showShortcuts() {
  toast('info', 'Keyboard shortcuts', SHORTCUTS.map(([k, what]) => `${k}: ${what}`).join(' · '));
}

/** The transactions behind a question, with every other filter cleared. */
export function openTransactions({ q = '', category = '', month = '', account = '' } = {}) {
  browser.q = q;
  browser.category = category;
  browser.month = month;
  browser.account = account;
  browser.offset = 0;
  browser.selected.clear();
  if (currentView === 'transactions') renderView();
  else { history.pushState(null, '', '#transactions'); setView('transactions'); }
}

document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  // Behind an open dialog, a letter switched the view the dialog was covering.
  if (document.querySelector('dialog[open]')) return;
  // Single-key jumps, the way a keyboard-first product works.
  const views = { o: 'dashboard', b: 'budget', s: 'bills', w: 'save', t: 'transactions', n: 'networth', i: 'investments', r: 'reports' };
  const jump = views[e.key.toLowerCase()];
  if (jump === 'investments' && $('#nav-investments').hidden) return;
  if (jump) { e.preventDefault(); setView(jump); }
  if (e.key === '/') { e.preventDefault(); setView('transactions'); setTimeout(() => $('#bq')?.focus(), 50); }
  if (e.key === '?') { e.preventDefault(); showShortcuts(); }
});
