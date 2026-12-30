// The app as someone uses it: a real Chrome, driven over the DevTools
// protocol, against a real server on a throwaway data folder.
//
// The rest of the suite checks the engine and the API, which proves the
// figures but not that a screen draws, a button does what it says, or a
// phone-width layout fits. These tests click, type and read what is on
// screen. screens.test.js does the same for what you add, answer and change.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bankFiles, base, close, goto, open, page, pageErrors, press, run, skip, type, until } from './chrome.js';

before(async () => { if (!skip) await open(); });
after(close);

// ---------------------------------------------------------------- tests
test('first run: choosing to keep it on this computer opens an empty app that says how to start', { skip }, async () => {
  await run(`[...document.querySelectorAll('#gate button')].find((b) => /keep it on this computer/i.test(b.textContent)).click();`);
  await until(`$('#gate').hidden`, 'the lock screen to close');
  await until(`/No transactions yet|nothing imported|Add/i.test($('main').innerText)`, 'an empty-state hint');
});

test('importing two bank downloads through the file picker fills every screen', { skip }, async () => {
  const { chase, citi } = bankFiles();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-files-'));
  const files = [['Chase1234_Activity.CSV', chase], ['Citi Custom Cash.csv', citi]].map(([n, c]) => { const p = path.join(dir, n); fs.writeFileSync(p, c); return p; });
  const { root } = await page.send('DOM.getDocument');
  const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#file-input' });
  await run(`$('#overview-more').open = true; window.__firstChart = null; new MutationObserver((_, watch) => {
    const svg = $('#trend-body svg'); if (!svg) return;
    window.__firstChart = { wide: svg.viewBox.baseVal.width, room: $('#trend-body').clientWidth }; watch.disconnect();
  }).observe($('#trend-body'), { childList: true, subtree: true });`);
  await page.send('DOM.setFileInputFiles', { nodeId, files });
  await until(`(window.__ssfCount = Number(($('#subtitle')?.textContent || '').match(/(\\d+) accounts?/)?.[1] || 0)) >= 2`, 'two accounts in the header', 15000);
  fs.rmSync(dir, { recursive: true, force: true });
  // The chart was drawn before its card was on screen, so its figures came
  // out a few pixels tall until the window changed size.
  await until(`window.__firstChart`, 'the six months');
  const drawn = await run('return window.__firstChart;');
  assert.ok(drawn.wide <= drawn.room + 1, `the first chart is drawn for the room it has: ${JSON.stringify(drawn)}`);
  for (const view of ['dashboard', 'budget', 'bills', 'save', 'transactions', 'networth', 'reports']) {
    await goto(view);
    await run('await wait(150);');
    assert.equal(await run(`return !$('#failure-banner') || $('#failure-banner').hidden;`), true, `${view} drew without the failure banner`);
  }
  await goto('transactions');
  await until(`/\\d+ transactions/.test($('#view-transactions').innerText)`, 'a transaction count');
});

test('search: the button opens it, an account name finds the account, Return opens its transactions', { skip }, async () => {
  await goto('dashboard');
  await run(`$('#open-search').click();`);
  await until(`$('#palette').open && document.activeElement === $('#palette-input')`, 'the search box');
  await type('citi');
  await until(`$('[data-pal="0"]')?.innerText.includes('Account')`, 'the account as the first result');
  await press('Enter');
  await until(`!$('#view-transactions').hidden && /matching/.test($('#view-transactions').innerText)`, 'the account\'s transactions');
  const shown = await run(`return $$('#view-transactions [data-recat]').length;`);
  assert.ok(shown > 0, 'rows are listed');
});

test('on a desktop the bills line up, Reports opens with what was kept, and Year in review bars end together', { skip }, async () => {
  await goto('bills');
  await until(`$$('#subs .bill-row').length`, 'the bills');
  const edges = await run(`return $$('#subs .bill-row').map((r) => [r.querySelector('.bill-main').getBoundingClientRect().left, r.querySelector('.bill-side .amt').getBoundingClientRect().right].map(Math.round).join(','));`);
  assert.equal(new Set(edges).size, 1, `every name and amount at the same place: ${edges.join(' | ')}`);
  assert.equal(await run(`return $$('#subs table').length;`), 0, 'a list, not a table');
  // A row opens that shop's own charges.
  await run(`$('#subs .bill-row').click();`);
  await until(`!$('#view-transactions').hidden && $('#bq').value.length > 2 && $$('.txrow').length`, 'that charge and its history');
  // And one press goes back to all of them.
  await run(`$('#bshowall').click();`);
  await until(`$('#bq').value === '' && !$('#bshowall') && $$('.txrow').length > 1`, 'the whole list again');
  await goto('reports');
  await until(`$$('#cf-body .mark').length && $$('.year-cats .bar-track').length`, 'the cash flow months and the year bars');
  assert.match(await run(`return $('#rep-note').textContent;`), /^You (kept \$[\d,]+ over \d+ months?(, \d+% of what came in)?|spent \$[\d,]+ more than came in over \d+ months?)\.$/);
  assert.equal(await run(`return $$('#cf-body .fig').length;`), 0, 'no figure over every bar');
  const ends = await run(`return $$('.year-cats .bar-track').filter((t) => t.checkVisibility()).map((t) => Math.round(t.getBoundingClientRect().right));`);
  assert.equal(new Set(ends).size, 1, `every year bar ends at the same place: ${ends.join(',')}`);
});

test('a home or a loan kept by hand: each box labelled, and the amount says Worth or Owed', { skip }, async () => {
  await goto('networth');
  await until(`$('#manual-form')`, 'the form');
  const labels = await run(`return $$('#manual-form .field > span:first-child').map((s) => s.textContent);`);
  assert.deepEqual(labels, ['What it is', 'Kind', 'Worth']);
  await run(`$('#manual-kind').value = 'mortgage'; $('#manual-kind').dispatchEvent(new Event('change'));`);
  assert.equal(await run(`return $('#manual-balance-said').textContent;`), 'Owed');
  await run(`$('#manual-kind').value = 'property'; $('#manual-kind').dispatchEvent(new Event('change'));`);
});

test('the notifications switch says how it stands, and sits beside its words', { skip }, async () => {
  await run(`$('#open-settings').click();`);
  await until(`$('#settings-dialog').open && $('#alerts-said').textContent`, 'Settings');
  const read = () => run(`return { on: $('#alertsEnabled').checked, said: $('#alerts-said').textContent, width: $('#alertsEnabled').offsetWidth };`);
  const before = await read();
  assert.match(before.said, before.on ? /^On:/ : /^Off:/);
  assert.ok(before.width < 40, `the box is a box, not ${before.width}px wide`);
  await run(`$('#alertsEnabled').click();`);
  const after = await read();
  assert.match(after.said, after.on ? /^On:/ : /^Off:/);
  assert.notEqual(after.said, before.said);
  await run(`$('#alertsEnabled').click(); $('#settings-dialog').close();`);
});

test('search answers what a shop costs, and a category says this month\'s figure', { skip }, async () => {
  await goto('dashboard');
  // The shop that has been paid most often, by the name the app shows.
  const shop = await run(`
    const [m, d] = await Promise.all([fetch('/api/reports/merchants?months=6&limit=500').then((r) => r.json()), fetch('/api/dashboard').then((r) => r.json())]);
    const top = [...m.merchants].sort((a, b) => b.count - a.count)[0];
    return d.merchantNames[top.merchant] || top.merchant;`);
  await run(`$('#open-search').click();`);
  await until(`$('#palette').open`, 'the search box');
  const find = async (q) => run(`const i = $('#palette-input'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input'));`);
  await find(shop.slice(0, 5).toLowerCase());
  await until(`$('.pal-shop')`, 'a line for the shop');
  const first = await run(`const e = $('[data-pal="0"]'); return { shop: e.classList.contains('pal-shop'), label: e.querySelector('.label').textContent, kind: e.querySelector('.kind').textContent };`);
  assert.equal(first.shop, true, 'the shop comes first');
  assert.equal(first.label, shop);
  assert.match(first.kind, /a month|in all/);
  const repeats = await run(`return $$('#palette-results [data-pal]:not(.pal-shop) .label').filter((l) => l.textContent === ${JSON.stringify(shop)}).length;`);
  assert.equal(repeats, 0, 'no list of that shop\'s charges under its own line');
  await find('groc');
  await until(`$$('#palette-results .label').some((l) => l.textContent === 'Groceries this month')`, 'Groceries this month');
  const kind = await run(`return $$('#palette-results [data-pal]').find((e) => e.querySelector('.label').textContent === 'Groceries this month').querySelector('.kind').textContent;`);
  assert.match(kind, /\$[\d,]+ so far|nothing yet/);
  await run(`$('#palette').close();`);
});

test('changing one row\'s category in place saves it', { skip }, async () => {
  await goto('transactions');
  await until(`$$('[data-recat]').length`, 'category buttons');
  const id = await run(`const b = $$('[data-recat]').find((x) => x.textContent.trim() === 'Groceries'); b.click(); return b.dataset.recat;`);
  await until(`document.activeElement?.tagName === 'SELECT'`, 'the category picker');
  await run(`const s = document.activeElement; s.value = 'Dining'; s.dispatchEvent(new Event('change'));`);
  await until(`[...document.querySelectorAll('.toast')].some((t) => /is now Dining/.test(t.innerText))`, 'the confirmation');
  const saved = await run(`const r = await fetch('/api/transactions?limit=500').then((x) => x.json()); return r.transactions.find((t) => t.id === ${JSON.stringify(id)})?.category;`);
  assert.equal(saved, 'Dining');
});

test('Undo in the message puts a change back: a category, and a dismissed flag', { skip }, async () => {
  await goto('transactions');
  await until(`$$('[data-recat]').length`, 'category buttons');
  const id = await run(`const b = $$('[data-recat]').find((x) => x.textContent.trim() === 'Groceries'); b.click(); return b.dataset.recat;`);
  await until(`document.activeElement?.tagName === 'SELECT'`, 'the category picker');
  await run(`for (const t of $$('.toast')) t.remove(); const s = document.activeElement; s.value = 'Travel'; s.dispatchEvent(new Event('change'));`);
  await until(`$('.toast .toast-undo')`, 'Undo in the message');
  const category = () => run(`return (await fetch('/api/transactions?limit=500').then((x) => x.json())).transactions.find((t) => t.id === ${JSON.stringify(id)}).category;`);
  assert.equal(await category(), 'Travel');
  await run(`$('.toast .toast-undo').click();`);
  await until(`$$('.toast').some((t) => /Undone/.test(t.innerText))`, 'the undone message');
  assert.equal(await category(), 'Groceries');
  await until(`$$('[data-recat]').some((b) => b.dataset.recat === ${JSON.stringify(id)} && b.textContent.trim() === 'Groceries')`, 'the row to say Groceries again');

  // A flag dismissed by mistake.
  await goto('dashboard');
  await until(`$('[data-dismiss][data-state="dismiss"]')`, 'a flag with Dismiss');
  const open = await run(`return $$('[data-dismiss][data-state="dismiss"]').length;`);
  await run(`for (const t of $$('.toast')) t.remove(); $('[data-dismiss][data-state="dismiss"]').click();`);
  await until(`$('.toast .toast-undo')`, 'Undo after dismissing');
  await until(`$$('[data-dismiss][data-state="dismiss"]').length === ${open} - 1`, 'one flag fewer');
  await run(`$('.toast .toast-undo').click();`);
  await until(`$$('[data-dismiss][data-state="dismiss"]').length === ${open}`, 'the flag back');
});

test('the list is grouped by day, with what went out that day, and a tap on a row opens its note', { skip }, async () => {
  await goto('transactions');
  await until(`$$('#browser-body .day-head').length`, 'day headings');
  const heads = await run(`return $$('#browser-body .day-head').map((h) => h.textContent.replace(/\\s+/g, ' ').trim());`);
  assert.ok(heads.length > 3, heads.join(' | '));
  assert.ok(heads.every((h) => /^(Today|Yesterday|(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]{2} \d+)/.test(h)), heads.join(' | '));
  // A day with two purchases or more says what went out in all.
  const busy = await run(`return $$('#browser-body section.day').filter((d) => [...d.querySelectorAll('.txrow:not(.is-transfer) .amt')].filter((a) => /^[-\u2212]/.test(a.textContent.trim())).length > 1).length;`);
  if (busy) assert.ok(heads.some((h) => /\$[\d,]+\.\d\d out/.test(h)), 'a day says what went out');
  // A day sums only what has two to add: one row's total is that row said twice.
  const echoes = await run(`return $$('#browser-body section.day').filter((d) => / out/.test(d.querySelector('.day-total').textContent)
    && [...d.querySelectorAll('.txrow .amt')].filter((a) => /^[-\u2212]/.test(a.textContent.trim())).length < 2).map((d) => d.querySelector('.day-head').textContent.trim());`);
  assert.deepEqual(echoes, [], 'no day totals a single purchase');
  const dated = await run(`return $$('#browser-body .txrow .meta').filter((m) => /^[A-Z][a-z]{2} [0-9]/.test(m.textContent.trim())).length;`);
  assert.equal(dated, 0, 'the date is in the heading, not on every row');
  await run(`for (const d of $$('dialog')) if (d.open) d.close(); $('#browser-body .txrow:not(.is-transfer) .amt').click();`);
  await until(`$$('dialog').some((d) => d.open && /note/i.test(d.textContent))`, 'the note dialog');
  await run(`for (const d of $$('dialog')) if (d.open) d.close();`);
});

test('a card payment is one line, "Paid" the card from checking, and ticking it ticks both rows', { skip }, async () => {
  await goto('transactions');
  // Whatever an earlier test filtered by, every account again.
  await run(`const a = $('#bacct'); if (a && a.value) { a.value = ''; a.dispatchEvent(new Event('change')); }`);
  await until(`!$('#bacct') || $('#bacct').value === ''`, 'all accounts');
  await run('await wait(300);');
  await until(`$$('#browser-body .txrow').length`, 'rows');
  const paid = await run(`return $$('#browser-body .txrow.is-transfer .name').map((n) => n.textContent.trim());`);
  assert.ok(paid.includes('Paid Citi Custom Cash') && paid.every((n) => /^(Paid|Moved to) /.test(n)), paid.join(' | '));
  const names = await run(`return $$('#browser-body .txrow .name').map((n) => n.textContent.trim());`);
  assert.equal(names.filter((n) => /Online Payment|Citi Autopay/i.test(n)).length, 0, 'neither leg shows on its own while both are listed');
  const amount = await run(`return $('#browser-body .txrow.is-transfer .amt').textContent.trim();`);
  assert.match(amount, /^\$[\d,]+\.\d\d$/, 'no plus or minus sign');
  // No boxes until Select; then a tap on the row ticks it, and both of its rows.
  assert.equal(await run(`return $$('#browser-body input[type=checkbox]').length;`), 0, 'no checkboxes before Select');
  await run(`$('#bselect').click();`);
  await until(`$$('#browser-body input[type=checkbox]').length`, 'the checkboxes');
  await run(`$('#browser-body .txrow.is-transfer .meta').click();`);
  await until(`/2 selected/.test($('#browser-body').innerText)`, 'two rows selected');
  await run(`$('#bulk-clear')?.click();`);
  await goto('dashboard');
  const recent = await run(`return $$('#txn-body .name').map((n) => n.textContent.trim());`);
  assert.equal(recent.filter((n) => /Online Payment|Citi Autopay/i.test(n)).length, 0, recent.join(' | '));
});

test('the charts carry their figures, and a tap on a bar or point reads it out under the chart', { skip }, async () => {
  await goto('dashboard');
  await until(`$$('#trend-body .mark').length === 6`, 'six months');
  const figs = await run(`return $$('#trend-body .fig').map((t) => t.textContent);`);
  assert.equal(figs.length, 6);
  assert.ok(figs.every((f) => /^\$[\d,]+$/.test(f)), figs.join(' | '));
  assert.match(await run(`return $('#trend-body .chart-read').textContent;`), /^[A-Z][a-z]+ \d{4} so far: \$[\d,]+ spent .* came in$/);
  await run(`$$('#trend-body .mark')[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  assert.doesNotMatch(await run(`return $('#trend-body .chart-read').textContent;`), /so far/);
  assert.match(await run(`return $('#trend-body .legend').textContent;`), /Income \(the dashed line\)/);
  // One stop for Tab, on the month being read; the arrow keys go along.
  assert.equal(await run(`return $$('#trend-body .mark[tabindex="0"]').length;`), 1);
  await run(`$('#trend-body .mark[tabindex="0"]').focus(); document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));`);
  assert.equal(await run(`return $$('#trend-body .mark').indexOf(document.activeElement);`), 1);
  assert.equal(await run(`return $$('#trend-body .mark[tabindex="0"]').length;`), 1);

  await goto('reports');
  await until(`$$('#cf-body .mark').length`, 'the cash-flow months');
  assert.match(await run(`return $('#cf-body .chart-read').textContent;`), /: \$[\d,]+ in, \$[\d,]+ out, \$[\d,]+ (kept|more out than in)$/);

  await goto('networth');
  await until(`$$('#nw-chart .mark').length`, 'the net-worth points');
  assert.match(await run(`return $('#nw-chart .chart-read').textContent;`), /^[A-Z][a-z]+ \d{4}: -?\$[\d,]+/);
  const ends = await run(`return $$('#nw-chart .fig').map((t) => t.getAttribute('text-anchor'));`);
  assert.ok(ends.includes('start') && ends.includes('end'), 'the line is labelled where it starts and where it is now');
  // One figure, then what makes it up, in words.
  assert.equal(await run(`return $$('#nw-body .nw-stat').length;`), 1);
  assert.match(await run(`return $('.nw-said').textContent;`), /^(You own \$[\d,]+ and owe (\$[\d,]+|nothing)\.( This leaves out what you've moved to .+)?|Counted so far: \$[\d,]+ owned( and \$[\d,]+ owed)?\.( What you owe on .+ isn't known yet\.)?)$/);
});

test('net worth says which way a missing balance would move it, and each one is typed in where it is listed', { skip }, async () => {
  await goto('networth');
  await until(`$$('.nw-missing-row').length`, 'the balances to add');
  const before = await run(`return $$('.nw-missing-row').length;`);
  const bound = () => run(`return $('.nw-stat .bound')?.textContent || '';`);
  const card = await run(`return $$('form.nw-fill').some((f) => f.dataset.liability);`);
  const asset = await run(`return $$('form.nw-fill').some((f) => !f.dataset.liability);`);
  assert.equal(await bound(), card && asset ? 'counted so far' : card ? 'at most' : 'at least');
  assert.ok(card, 'the test data has a card with no balance');
  // Not a figure: said there, nothing saved.
  await run(`const f = $$('form.nw-fill').find((x) => x.dataset.liability); f.querySelector('input').value = 'about a grand'; f.requestSubmit();`);
  await until(`/Type an amount/.test($$('form.nw-fill').find((x) => x.dataset.liability).querySelector('.nw-fill-err').textContent)`, 'the error beside the box');
  await run(`const f = $$('form.nw-fill').find((x) => x.dataset.liability); f.querySelector('input').value = '1,250.00'; f.requestSubmit();`);
  await until(`$$('.nw-missing-row').length === ${before} - 1`, 'one fewer to add');
  assert.equal(await bound(), asset ? 'at least' : '');
});

test('an empty card is one line, and an empty one of a pair goes under its neighbour', { skip }, async () => {
  await goto('reports');
  await until(`$('#cmp-body .quiet-line')`, 'the empty comparison');
  const tall = await run(`return $('#cmp-body').closest('.card').offsetHeight;`);
  assert.ok(tall < 140, `the empty card is ${tall}px tall`);
  const order = await run(`return getComputedStyle($('#cmp-body').closest('.card')).order;`);
  assert.equal(order, '2');
});

test('the budget can be created from the suggestions in one press', { skip }, async () => {
  await goto('budget');
  await until(`[...document.querySelectorAll('#budget-body button')].some((b) => /Use these as my budget/.test(b.textContent))`, 'the suggested budget');
  await run(`[...document.querySelectorAll('#budget-body button')].find((b) => /Use these as my budget/.test(b.textContent)).click();`);
  await until(`!/Use these as my budget/.test($('#budget-body').innerText)`, 'the budget to be set up', 10000);
  // One answer at the top, and the boxes only after Change amounts.
  assert.match(await run(`return $('.budget-sum .n').textContent.trim();`), /^\$[\d,]+ (over|left)$/);
  assert.equal(await run(`return $('[data-budget-for]').offsetParent === null;`), true, 'no amount boxes until asked');
  await run(`$('#budget-edit').click();`);
  await until(`$('[data-budget-for]') && $('[data-budget-for]').offsetParent !== null`, 'the amount boxes');
  assert.equal(await run(`return document.activeElement === $('[data-budget-for]');`), true, 'the first box has the cursor');
  assert.ok(await run(`return !!$('#budget-add-form');`), 'adding a category is there while changing amounts');
  await run(`$('#budget-edit').click();`);
  await until(`$('[data-budget-for]').offsetParent === null`, 'the boxes put away');
});

test('Settings saved with nothing changed says nothing and changes nothing', { skip }, async () => {
  const before = await run(`return JSON.stringify((await fetch('/api/dashboard').then((r) => r.json())).settings);`);
  await run(`$$('.toast').forEach((t) => t.remove()); $('#open-settings').click();`);
  await until(`$('#settings-dialog')?.open || [...document.querySelectorAll('dialog')].some((d) => d.open)`, 'the Settings dialog');
  await run(`$('#save-settings').click(); await wait(600);`);
  assert.equal(await run(`return $$('.toast').length;`), 0);
  assert.equal(await run(`return JSON.stringify((await fetch('/api/dashboard').then((r) => r.json())).settings);`), before);
});

test('a wide window has the sections down the side, a narrower one across the top, and every screen its own name', { skip }, async () => {
  const size = (width) => page.send('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
  try {
    for (const view of ['dashboard', 'budget', 'bills', 'save', 'transactions', 'networth', 'reports']) {
      await goto(view);
      const names = await run(`return $$('main h1').filter((h) => h.offsetParent).map((h) => h.textContent.trim());`);
      assert.equal(names.length, 1, `${view} has one name: ${names}`);
      assert.ok(names[0].length > 3);
    }
    await size(1280);
    await until(`getComputedStyle($('header.topbar')).position === 'fixed'`, 'the sidebar');
    await run('await wait(500);');
    const side = await run(`const at = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      return { search: at($('#open-search')), tabs: $$('#viewnav .btn.nav').filter((b) => b.offsetWidth).map(at), settings: at($('#open-settings')), pill: at($('.navpill')), on: at($('.btn.nav[aria-current="page"]')), main: at($('main')) };`);
    assert.ok(side.tabs.every((t) => t.right <= side.main.left && t.left === side.tabs[0].left), 'the sections stand in one column, clear of the page');
    assert.ok(side.tabs.every((t, i) => !i || t.top >= side.tabs[i - 1].bottom), 'one under another');
    assert.ok(side.search.bottom < side.tabs[0].top && side.settings.top > side.tabs.at(-1).bottom, 'Search over them, Settings under them');
    assert.ok(Math.abs(side.pill.top - side.on.top) < 2 && Math.abs(side.pill.bottom - side.on.bottom) < 2, `the highlight is under the open section: ${JSON.stringify([side.pill, side.on])}`);

    // Narrower: a bar with the whole name, and the rest behind the menu.
    await size(800);
    await until(`getComputedStyle($('header.topbar')).position === 'sticky'`, 'the top bar');
    await run('await wait(300);');
    assert.equal(await run(`const n = $('.brand-name'); return n.scrollWidth <= n.clientWidth;`), true, 'the name is not cut short');
    assert.equal(await run(`return $('#open-settings').offsetParent === null && $('#more-actions').offsetParent !== null;`), true, 'Settings is in the menu');
    assert.equal(await run(`return getComputedStyle($('#viewnav')).overflowY;`), 'hidden', 'no scrollbar beside the sections');

    // Just wide enough for the sidebar: the bills still fit, and
    // resizing on the way here was not reported as something going wrong.
    await size(940);
    await goto('bills');
    await until(`$$('#subs .bill-row').length`, 'the bills');
    await run('await wait(300);');
    const touching = await run(`const edges = (cell) => { const r = document.createRange(); r.selectNodeContents(cell); const b = [...r.getClientRects()].filter((q) => q.width); return [Math.min(...b.map((q) => q.left)), Math.max(...b.map((q) => q.right))]; };
      return $$('#subs .bill-row').filter((tr) => [...tr.children].some((c, i, all) => i && edges(all[i - 1])[1] > edges(c)[0] - 2)).map((tr) => tr.innerText);`);
    assert.deepEqual(touching, [], 'no amount runs into the next');
    await run(`window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.' }));`);
    assert.equal(await run(`return $('#failure-banner').hidden;`), true, 'resizing a window is not a failure');
  } finally {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  }
});

test('the Overview says good morning, and how the month is going in one line', { skip }, async () => {
  const said = await run(`const { greeting, monthInWords } = await import('/js/overview.js');
    const month = (affordability, more = {}, days = {}) => monthInWords({ mode: 'live', dataBehind: null, ...more, report: { monthLabel: 'December 2026', daysLeft: 8, ...days, totals: { spendMTD: 1200 }, affordability: { income: 2000, fixedExpenses: 900, savingsTarget: 100, allowance: 1000, discretionaryMTD: 700, remaining: 300, provisional: false, ...affordability } } });
    return {
      hours: [2, 8, 13, 20].map(greeting),
      left: month({}), over: month({ remaining: -474.4, discretionaryMTD: 1474.4 }), unset: month({ allowance: 0 }), noCard: month({}, { alerts: [{ type: 'card_missing' }] }), early: month({ provisional: true }), last: month({}, {}, { daysLeft: 1 }),
      behind: month({}, { dataBehind: { through: '2026-11-30', days: 23 } }),
    };`);
  assert.deepEqual(said.hours, ['Up late', 'Good morning', 'Good afternoon', 'Good evening']);
  assert.equal(said.left, 'You have $300 left for extras in December, with 8 days to go, counting today.');
  assert.equal(said.over, "You're $474 over what you had for extras in December, with 8 days to go, counting today.");
  assert.equal(said.last, 'You have $300 left for extras in December. Today is the last day.');
  assert.equal(said.unset, "You've spent $1,200 so far in December, with 8 days to go, counting today.");
  assert.equal(said.early, said.unset, 'an allowance guessed from one month is not said as fact');
  assert.equal(said.noCard, "You've spent at least $1,200 so far in December, with 8 days to go, counting today.", "nor one that leaves out a card's spending");
  // $3,204.60 out of $1,170 is $2,035 over, whichever way it is said.
  // With pay stopped, how long what's there would last: rounded down, and never on figures that aren't whole.
  assert.deepEqual(await run(`const { lastsFor, monthsSaid } = await import('/js/overview.js');
    const d = (a = {}, more = {}) => ({ mode: 'live', dataBehind: null, alerts: [], cardPayments: [{ amount: 712 }], runway: { known: true, available: 14986, owedOnCards: 0 }, report: { affordability: { payStopped: [{ merchant: 'X' }], allowance: 0, provisional: false, income: 0, fixedExpenses: 3041, ...a } }, ...more });
    const months = (x) => { const l = lastsFor(x); return l && monthsSaid(l.months); };
    return [months(d()), months(d({ income: 1800 })), months(d({ fixedExpenses: 9000 })), months(d({ fixedExpenses: 30000 })), months(d({ fixedExpenses: 400 })), months(d({ payStopped: [] })), months(d({}, { dataBehind: { days: 20 } })), months(d({}, { runway: { known: false } })), months(d({}, { alerts: [{ type: 'card_missing' }] }))];`),
  ['about 4 months', 'about 11 months', 'about 1 month', 'under a month', 'over 2 years', null, null, null, null]);
  assert.deepEqual(await run(`const { extras } = await import('/js/overview.js'); return extras({ income: 3170.4, fixedExpenses: 1500, savingsTarget: 500, allowance: 1170, discretionaryMTD: 3204.6 });`), { had: 1170, used: 3205, left: -2035 }, 'what is shown adds up as shown');
  assert.match(said.behind, /^Nothing has been added since Nov 30(, 2026)?, so December can't be judged yet\.$/);
  await goto('dashboard');
  assert.match(await run(`return $('#hello').textContent;`), /^(Up late|Good (morning|afternoon|evening))\.$/);
  assert.match(await run(`return $('#hello-note').textContent;`), /\.$/);
});

test('at phone width no screen is wider than the phone, and the sections are along the bottom', { skip }, async () => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  try {
    for (const view of ['dashboard', 'budget', 'bills', 'save', 'transactions', 'networth', 'reports']) {
      await goto(view);
      await run('await wait(200);');
      const over = await run(`return document.documentElement.scrollWidth - innerWidth;`);
      assert.ok(over <= 0, `${view} is ${over}px wider than the screen`);
    }
    // One line at the top, four sections along the bottom, the rest behind More.
    const bar = await run(`return $('header.topbar').offsetHeight;`);
    assert.ok(bar <= 72, `the top bar is ${bar}px tall`);
    const tabs = await run(`return $$('#viewnav .btn.nav').filter((b) => b.offsetWidth).map((b) => { const r = b.getBoundingClientRect(); return { word: b.innerText.trim(), left: r.left, right: r.right, bottom: r.bottom }; });`);
    assert.deepEqual(tabs.map((t) => t.word), ['Overview', 'Budget', 'Bills', 'Activity', 'More']);
    for (const t of tabs) {
      assert.ok(t.left >= 0 && t.right <= 375 && t.bottom <= 812 && t.bottom > 760, `${t.word} is at ${t.left}–${t.right}, bottom ${t.bottom}`);
      assert.ok(t.word, 'every tab has a word');
    }
    assert.equal(await run(`return $('#open-settings').offsetParent === null;`), true, 'Settings is in the menu');
    // The last screen opened was Reports, which is under More.
    assert.equal(await run(`return $('#more-tab').classList.contains('on') && getComputedStyle($('.navpill')).opacity === '1';`), true, 'More is lit for a section inside it');
    await run(`$('#more-tab').click();`);
    await until(`$('#open-settings').offsetParent !== null`, 'the menu');
    assert.equal(await run(`return $$('main .view').filter((v) => !v.hidden).map((v) => v.id).join();`), 'view-reports', 'the page stays where it was');
    const menu = await run(`const r = $('#topbar-more').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, right: r.right, tabs: $('#viewnav').getBoundingClientRect().top };`);
    assert.ok(menu.top > 0 && menu.right <= 375 && menu.bottom <= menu.tabs, `the menu is on screen, over the tabs: ${JSON.stringify(menu)}`);
    await run(`$('.menu-sections [data-go-view="save"]').click();`);
    await until(`!$('#view-save').hidden && $('#open-settings').offsetParent === null`, 'Ways to save, and the menu closed');
    await run(`$('#more-tab').click();`);
    await until(`$('#open-settings').offsetParent !== null`, 'the menu again');
    await run(`$('#open-settings').click();`);
    await until(`$$('dialog').some((d) => d.open)`, 'Settings');
    await run(`for (const d of $$('dialog')) if (d.open) d.close();`);
    assert.equal(await run(`return $('#open-settings').offsetParent === null;`), true, 'the menu closed');
    // Accounts & data: whole names, the balance and buttons under them.
    await run(`$('#more-tab').click(); $('#open-data').click();`);
    await until(`$('#data-dialog').open && $$('#accounts-list .row .name').length && $('#accounts-list .row .name').clientWidth > 0`, 'the accounts, on screen');
    const squeezed = await run(`return $$('#accounts-list .row .name').filter((n) => n.scrollWidth > n.clientWidth + 1 || n.clientWidth < n.closest('.row').clientWidth * 0.9).map((n) => n.textContent);`);
    assert.deepEqual(squeezed, [], 'each account name has the width of the row');
    await run(`for (const d of $$('dialog')) if (d.open) d.close();`);
    // Bills are rows, not a table to scroll sideways.
    await goto('bills');
    await until(`$$('#subs .bill-row').length`, 'the bill rows');
    assert.match(await run(`return $('#subs .bill-row .meta').textContent;`), /^(every [^·]+, [^·]+ each time · )?(next|last) /);
    // A fixed monthly charge says its price once, exactly, and a charge a few
    // weeks off says no year.
    const monthly = await run(`return $$('#subs .bill-row').map((r) => ({ meta: r.querySelector('.bill-main .meta').textContent, amt: r.querySelector('.amt').textContent })).filter((r) => !/each time/.test(r.meta));`);
    assert.ok(monthly.length, 'the test data has monthly charges');
    for (const r of monthly) {
      assert.doesNotMatch(r.meta, /\$|every month/, `the price is said once, and monthly goes without saying: ${r.meta} | ${r.amt}`);
      assert.doesNotMatch(r.meta, /, 20\d\d/, `no year on a date weeks away: ${r.meta}`);
    }
    // The filters wait behind Filter.
    await goto('transactions');
    await until(`$('#bfilter')`, 'Filter');
    // A row's second line is quieter than its name, and the search box's
    // hint fits it with the filters shut and open.
    await until(`$('.txrow .meta')`, 'a transaction row');
    const sizes = await run(`return [parseFloat(getComputedStyle($('.txrow .name')).fontSize), parseFloat(getComputedStyle($('.txrow .meta')).fontSize)];`);
    assert.ok(sizes[1] < sizes[0], `the line under a name is smaller than the name: ${sizes}`);
    const hintFits = `(() => { const q = $('#bq'); const cs = getComputedStyle(q); const c = document.createElement('canvas').getContext('2d'); c.font = cs.fontSize + ' ' + cs.fontFamily; return c.measureText(q.placeholder).width <= q.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); })()`;
    assert.equal(await run(`return ${hintFits};`), true, 'the search hint fits with the filters shut');
    assert.equal(await run(`return $('#bcat').offsetParent === null;`), true, 'the filters are folded');
    await run(`$('#bfilter').click();`);
    assert.equal(await run(`return ${hintFits};`), true, 'the search hint fits with the filters open');
    await run(`$('#bfilter').click();`);
    await run(`$('#bfilter').click();`);
    assert.equal(await run(`return $('#bcat').offsetParent !== null && $('#bfilter').getAttribute('aria-expanded');`), 'true');
    await run(`$('#bfilter').click();`);
    // Adding by hand is in sight with the filters folded, and each box says what it is for.
    assert.equal(await run(`return $('#badd').offsetParent !== null;`), true, 'Add is on screen without opening Filter');
    await run(`$('#badd').click();`);
    await until(`$('#add-form').offsetParent !== null`, 'the add form');
    const labels = await run(`return $$('#add-form .field > span:first-child').map((s) => s.textContent);`);
    assert.deepEqual(labels, ['What it was', 'Date', 'Money', 'Amount', 'Category']);
    await run(`$('#a-cancel').click();`);
    assert.equal(await run(`return $('#add-form').offsetParent === null && document.activeElement === $('#badd');`), true, 'Cancel folds it and goes back to Add');
    // The goals form: labelled, and no box stretched tall in its column.
    await goto('budget');
    await until(`$('#goal-form')`, 'the goals form');
    const tall = await run(`return $$('#goal-form input, #goal-form select').filter((b) => b.offsetHeight > 60).map((b) => b.id);`);
    assert.deepEqual(tall, [], 'no goal box is taller than a line');
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
});

test('a change made on another screen shows on the Overview when you go back to it', { skip }, async () => {
  await goto('dashboard');
  const before = await run(`await wait(300); return $('#hero .stat .value').textContent;`);
  await goto('transactions');
  const id = await run(`const m = (await fetch('/api/dashboard').then((x) => x.json())).report.currentMonth;
    const r = await fetch('/api/transactions?limit=200').then((x) => x.json());
    return r.transactions.find((t) => t.amount < -20 && t.date.startsWith(m) && ['Groceries', 'Dining', 'Shopping'].includes(t.category))?.id;`);
  assert.ok(id, 'a purchase this month');
  await until(`$('#bselect')`, 'Select');
  await run(`$('#bselect').click();`);
  await until(`$('[data-pick="' + ${JSON.stringify(id)} + '"]')`, 'its checkbox');
  await run(`const cb = $('[data-pick="' + ${JSON.stringify(id)} + '"]'); cb.checked = true; cb.dispatchEvent(new Event('change'));`);
  await until(`$('#bulk-hide')`, 'the Hide button');
  await run(`$('#bulk-hide').click();`);
  await until(`$$('.toast').some((t) => /left out of reports/.test(t.innerText))`, 'the confirmation');
  await goto('dashboard');
  const after = await run(`await wait(200); return $('#hero .stat .value').textContent;`);
  assert.notEqual(after, before, 'the spending figure caught up');
});

test('the Overview is short: one figure, the next charges, and the rest behind a line that stays as you left it', { skip }, async () => {
  await goto('dashboard');
  await until(`$('#coming-body .row')`, 'the coming-up rows');
  assert.equal(await run(`return $$('#hero .value').length;`), 1, 'one big figure');
  assert.ok(await run(`return $$('#coming-body .row').length;`) <= 3);
  // Closed, the charts and recent rows take no room; opened, the chart is drawn at its card's width.
  await run(`$('#overview-more').open = false; await wait(50);`);
  assert.equal(await run(`return $('#txns').checkVisibility();`), false);
  assert.equal(await run(`return localStorage.getItem('ssf-overview-more');`), '');
  await run(`$('#overview-more > summary').click(); await wait(100);`);
  assert.equal(await run(`return localStorage.getItem('ssf-overview-more');`), '1', 'open next time too');
  assert.ok(await run(`return Math.abs($('#trend-body svg').viewBox.baseVal.width - $('#trend-body').clientWidth) <= 1;`), 'the chart fits its card');
  assert.equal(await run(`return $$('#txn-body .row').length;`), 6);
  await run(`$('#coming-body [data-go-view="bills"]').click();`);
  await until(`!$('#view-bills').hidden && $$('#subs-body .bill-row').length`, 'the Bills screen with its list');
  await goto('dashboard');
  await run(`$('#txn-body [data-go-view="transactions"]').click();`);
  await until(`!$('#view-transactions').hidden`, 'the Transactions screen');
});

test('every place Search can take you opens, and every dialog closes again', { skip }, async () => {
  const labels = await run(`$('#open-search').click(); await wait(50); const l = $$('#palette-results [data-pal]').map((e) => e.querySelector('.label').textContent); $('#palette').close(); return l;`);
  assert.ok(labels.length >= 12, labels.join(', '));
  for (const label of labels) {
    if (/Save|Sync|Lock/.test(label)) continue; // a download, the network, the lock screen
    await run(`for (const t of $$('.toast')) t.remove(); $('#open-search').click(); await wait(30);
      $$('#palette-results [data-pal]').find((e) => e.querySelector('.label').textContent === ${JSON.stringify(label)}).click();
      await wait(250);
      for (const d of $$('dialog[open]')) d.close();`);
  }
  // A note, opened and backed out of.
  await goto('transactions');
  await run(`$('[data-note]').click(); await wait(100);`);
  await until(`$('#row-dialog').open`, 'the note dialog');
  await press('Escape');
  await until(`!$('#row-dialog').open`, 'the note dialog to close');
  assert.equal(await run(`return $$('dialog[open]').length;`), 0);
});

test('the sample data: three alerts, a line each that opens, ways to save on a screen of its own, and investments in plain words', { skip }, async () => {
  await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/sample/open', {}));`);
  await until(`!$('#sample-banner').hidden`, 'the sample banner');
  await goto('dashboard');
  await until(`$$('#flags-body .flag').length`, 'the alerts');
  const flags = await run(`return { shown: $$('#flags-body > .flag').length, more: $('#flags-body .flag-more > summary')?.textContent || '', folded: $$('#flags-body .flag-more .flag').length };`);
  assert.ok(flags.folded > 1, `the sample has more than three alerts to fold: ${JSON.stringify(flags)}`);
  assert.equal(flags.shown, 3, 'three alerts show');
  // Being over for the month is said once, at the top, with what would help.
  assert.match(await run(`return $('#hello-note').textContent;`), / over /);
  assert.equal(await run(`return $$('#flags-body .flag-title').filter((t) => /over what you had for extras/.test(t.textContent)).length;`), 0);
  assert.ok(await run(`return $$('#hero .coach li').length;`) > 1, 'what would help is under the figure');
  assert.equal(await run(`return $('#hero details').open;`), false);
  // A line each until one is asked about, and what to do is in it.
  assert.equal(await run(`return $$('#flags-body .flag').filter((f) => f.open).length;`), 0, 'every alert starts as one line');
  await run(`$('#flags-body > .flag > summary').click();`);
  assert.equal(await run(`return $('#flags-body > .flag .flag-text').offsetHeight > 0 && $('#flags-body > .flag [data-dismiss]').offsetHeight > 0;`), true, 'opened, it says what it means and can be dismissed');
  // Where the money went is compared with usual in money, once.
  assert.ok(await run(`return $$('#cat-body .vs').some((v) => v.textContent.endsWith(' more than usual') && v.textContent.startsWith('$'));`), 'against usual, in dollars');
  assert.doesNotMatch(await run(`return $('#cat-body').innerText;`), /essential|%|\dx/, 'no tags or shares to work out');
  // The three biggest savings, and the way to all of them.
  assert.equal(await run(`return $$('#save-body .row').length;`), 3);
  await run(`$('#save-body [data-go-view="save"]').click();`);
  await until(`!$('#view-save').hidden && location.hash === '#ways-to-save'`, 'Ways to save');
  assert.match(await run(`return $('#save-note').textContent;`), /^You could keep about \$[\d,]+ a year: /);
  assert.match(flags.more, new RegExp(`^${flags.folded} more, `));
  assert.doesNotMatch(await run(`return $('#hero').innerText + $('#flags-body').textContent;`), /over budget/, 'what there is for extras is not called a budget');
  // Cleanup: dates said the app's way, plain tags, and on a phone the reason has the width.
  await until(`$$('#cleanup .bloat').length`, 'the cleanup list');
  const cleanup = await run(`return $('#cleanup').innerText;`);
  assert.doesNotMatch(cleanup, /\d{4}-\d{2}-\d{2}/, 'no date printed raw');
  assert.doesNotMatch(cleanup, /confident/i);
  // A line each until one is opened, with its reason and buttons inside; deciding closes it.
  assert.equal(await run(`return $$('#cleanup details.bloat').filter((b) => b.open).length;`), 0);
  await run(`$('#cleanup [data-group="open"] details.bloat > summary').click(); await wait(50);`);
  assert.ok(await run(`const b = $('#cleanup details.bloat[open]'); return b.querySelector('.bloat-reason').offsetHeight > 0 && b.querySelector('[data-cleanup]').offsetHeight > 0;`), 'why, and what to do');
  // A heading for each stage; how to cancel opens when asked.
  const shown = await run(`return { groups: $$('#cleanup .save-group').map((g) => g.dataset.group), routes: $$('#cleanup .route').map((r) => r.open) };`);
  assert.deepEqual(shown.groups, ['still-charging', 'open', 'queued'], JSON.stringify(shown));
  assert.doesNotMatch(await run(`return $('[data-key="cleanup-review"]').textContent;`), /Zenflow/, 'one already cancelled is not asked about again');
  assert.ok(shown.routes.length && shown.routes.every((open) => !open), 'how to cancel waits to be asked');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  try {
    await run('await wait(200);');
    await run(`for (const b of $$('#cleanup details.bloat')) b.open = true; await wait(50);`);
    const narrow = await run(`return $$('#cleanup .bloat').filter((b) => b.offsetHeight && (b.querySelector('.bloat-main') || b.querySelector('.bloat-more')).offsetWidth < b.clientWidth * 0.78).length;`);
    assert.equal(narrow, 0, 'every cleanup reason takes the width of its item on a phone');
    // An opened alert's text has the width of its card, and Dismiss is under it.
    await goto('dashboard');
    await run(`for (const f of $$('#flags-body > .flag')) f.open = true; await wait(100);`);
    const cramped = await run(`return $$('#flags-body > .flag').filter((f) => f.querySelector('.flag-text').offsetWidth < f.clientWidth * 0.8).length;`);
    assert.equal(cramped, 0, 'every alert\'s text takes the width of its card on a phone');
    const overlap = await run(`return $$('#flags-body > .flag').filter((f) => { const b = f.querySelector('[data-dismiss]').getBoundingClientRect(); const t = f.querySelector('.flag-title'); const r = document.createRange(); r.selectNodeContents(t); return [...r.getClientRects()].some((l) => l.right > b.left && l.left < b.right && l.bottom > b.top && l.top < b.bottom); }).length;`);
    assert.equal(overlap, 0, 'no alert title runs under Dismiss');
    // Net worth: the first figure sits on the side the line leaves from,
    // and no figure touches the month names.
    await goto('networth');
    await until(`$('#nw-chart svg .fig')`, 'the net worth chart');
    const nw = await run(`
      const svg = $('#nw-chart svg');
      const pts = svg.querySelector('path').getAttribute('d').match(/-?[\\d.]+ -?[\\d.]+/g).map((p) => p.split(' ').map(Number));
      const figs = [...svg.querySelectorAll('text.fig')].map((t) => t.getBBox());
      const months = [...svg.querySelectorAll('text:not(.fig)')].filter((t) => !t.closest('g')).map((t) => t.getBBox());
      const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
      const first = svg.querySelector('text.fig');
      return { climbs: pts[1][1] < pts[0][1], below: +first.getAttribute('y') > pts[0][1], touching: figs.filter((f) => months.some((m) => hit(f, m))).length };
    `);
    if (nw.climbs) assert.ok(nw.below, 'a line that climbs from its start has its first figure under it');
    else assert.ok(!nw.below, 'a line that falls from its start has its first figure over it');
    assert.equal(nw.touching, 0, 'no figure touches a month name');
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
  await goto('investments');
  await until(`$('#pf-body .holding')`, 'the holdings');
  const held = await run(`return $$('#pf-body .holding').map((r) => r.innerText.replace(/\\s+/g, ' '));`);
  assert.ok(held.some((h) => /^Apple Inc AAPL [\d.]+ shares at \$[\d.,]+ · paid \$[\d,]+ \$[\d,]+ up \$[\d,]+, [\d.]+%$/.test(h)), held.join(' | '));
  assert.ok(await run(`return $$('#pf-body [data-basis]').length;`) >= 1, 'a missing price paid can be typed in');
  assert.match(await run(`return $('#pf-body .nw-stat:nth-child(2) .k').textContent;`), /^(up|down) on what you paid, [\d.]+%$/);
  assert.doesNotMatch(await run(`return $('#pf-note').textContent;`), /\d{4}-\d{2}-\d{2}/, 'the date is said, not printed raw');
  await run(`$('#sample-close').click();`);
  await until(`$('#sample-banner').hidden`, 'back to the test\'s own data');
});

test('several things arriving at once pop up once, not once each', { skip }, async () => {
  await goto('transactions');
  // The server answers a poll with what is newly due, most serious first.
  // Three at once is a first run; a popup each covered the page.
  await run(`
    for (const t of $$('.toast')) t.remove();
    const real = window.fetch;
    const due = [
      { id: 't1', severity: 'critical', title: 'Something urgent', body: 'One' },
      { id: 't2', severity: 'warn', title: 'Something to check', body: 'Two' },
      { id: 't3', severity: 'warn', title: 'Another to check', body: 'Three' },
    ];
    window.fetch = (path, opts) => String(path).includes('/api/notifications/poll')
      ? Promise.resolve(new Response(JSON.stringify({ due, digest: 'a digest' }), { headers: { 'content-type': 'application/json' } }))
      : real(path, opts);
    try {
      const { poll } = await import('/js/notifications.js');
      await poll();
    } finally {
      window.fetch = real;
    }
  `);
  const toasts = await run(`return $$('.toast').map((t) => t.textContent.replace(/\\s+/g, ' ').trim());`);
  await run(`for (const t of $$('.toast')) t.remove();`);
  assert.equal(toasts.length, 1, `one popup: ${JSON.stringify(toasts)}`);
  assert.match(toasts[0], /3 new things to look at/);
  assert.match(toasts[0], /Something urgent, and 2 more/, 'it names the most serious');
});

test('leaving the sample data, the picker of whose books are open stops saying Sample data', { skip }, async () => {
  const picker = `(() => { const s = $('#profile-switch'); return s.hidden ? '' : s.selectedOptions[0]?.textContent || ''; })()`;
  await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/sample/open', {}));`);
  await until(`${picker} === 'Sample data'`, 'the picker on Sample data');
  await run(`$('#sample-close').click();`);
  await until(`$('#sample-banner').hidden && ${picker} !== 'Sample data'`, 'the picker back on your own');
});

test('nothing went wrong in the page along the way', { skip }, () => {
  assert.deepEqual(pageErrors, []);
});
