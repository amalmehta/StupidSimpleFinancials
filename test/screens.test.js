// What you add, answer and change, done the way a person does it: files
// dropped, forms filled in, questions answered, things taken back.
//
// Most of this used to be checked by matching the page's source text, which
// failed when a sentence was reworded and passed when a button did nothing.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bankFiles, choose, close, goto, open, page, pageErrors, press, run, skip, type, until } from './chrome.js';

const DOWNLOADS = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-downloads-'));
process.env.SSF_DOWNLOADS_DIR = DOWNLOADS;

before(async () => {
  if (skip) return;
  await open();
  // The browser's own boxes are never used: OK and Cancel say nothing.
  await run(`window.__boxes = []; for (const k of ['confirm', 'prompt', 'alert']) window[k] = () => { window.__boxes.push(k); return null; };`);
});
after(async () => { await close(); fs.rmSync(DOWNLOADS, { recursive: true, force: true }); });

const pad = (n) => String(n).padStart(2, '0');
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
const us = (d) => `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dashboard = () => run(`return fetch('/api/dashboard').then((r) => r.json());`);
const text = (sel) => run(`return ($('${sel}')?.innerText || '').replace(/\\s+/g, ' ').trim();`);
const click = (sel) => run(`const el = $(${JSON.stringify(sel)}); if (!el) throw new Error('nothing at ' + ${JSON.stringify(sel)}); el.click();`);
/** Type into a box as a person does, replacing what is in it. */
async function fill(sel, words) {
  await run(`const el = $(${JSON.stringify(sel)}); el.focus(); el.select?.();`);
  if (words === '') await run(`const el = $(${JSON.stringify(sel)}); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true }));`);
  else await type(words);
}
const clearToasts = () => run(`$$('.toast').forEach((t) => t.remove());`);
async function undoFromToast() {
  await until(`$('.toast-undo')`, 'a message with Undo');
  await click('.toast-undo');
  await until(`$$('.toast').some((t) => /Undone/.test(t.textContent))`, 'Undone');
  await clearToasts();
}

/** The two bank files, with money sent to people and a shop the app can't place among them. */
function files() {
  const { chase, citi } = bankFiles();
  const [head, ...rows] = chase.trim().split('\n');
  const extra = [[3, 'ODDSHOP 12', 31.5], [9, 'ODDSHOP 12', 28.25], [2, 'VENMO *JAMIE LEE', 40], [16, 'VENMO *JAMIE LEE', 25], [6, 'VENMO CASHOUT', 60], [4, 'ONLINE BANKING', 450]]
    .map(([d, desc, a]) => `DEBIT,${us(daysAgo(d))},${desc},-${a.toFixed(2)},ACH,,,`);
  return { chase: [head, ...rows, ...extra].join('\n'), citi };
}

// ------------------------------------------------------- nothing added yet
test('with nothing imported, every screen says what will be there and how to start', { skip }, async () => {
  await run(`[...document.querySelectorAll('#gate button')].find((b) => /keep it on this computer/i.test(b.textContent)).click();`);
  await until(`$('#gate').hidden && !$('#onboarding').hidden`, 'the first screen');
  for (const view of ['budget', 'transactions', 'networth', 'reports']) {
    await goto(view);
    await run('await wait(250);');
    const said = await text(`#view-${view}`);
    assert.doesNotMatch(said, /nothing matching|\$0\b/, `${view} speaks of figures it has no grounds for`);
    assert.equal(await run(`return !!$('#view-${view} [data-open-accounts]') || '${view}' === 'reports';`), true, `${view} has the way to add a download`);
  }
  await click('#view-reports [data-open-accounts], #view-networth [data-open-accounts]');
  await until(`$('#data-dialog').open`, 'Accounts & data');
  await run(`$('#data-dialog').close();`);
});

// ------------------------------------------------------------ adding files
test('with only a brokerage in, the Overview says what it comes to, not $0 spent', { skip }, async () => {
  await goto('dashboard');
  await click('#open-data');
  await choose({ 'Portfolio_Positions_Dec-20-2026.csv': `Account Number,Account Name,Symbol,Description,Quantity,Last Price,Current Value,Cost Basis Total,Type
Z99998888,Individual,SPAXX**,HELD IN MONEY MARKET,,,$1500.00,,Cash,
Z99998888,Individual,FXAIX,FIDELITY 500 INDEX FUND,100,$200.00,$20000.00,$15000.00,Cash,
` });
  await until(`/Z?8888|8888/.test($('#import-note').innerText)`, 'the positions');
  await run(`$('#data-dialog').close();`);
  await until(`/Your investments are worth \\$21,500/.test($('#onboarding').innerText)`, 'what they come to');
  assert.equal(await run(`return !!$('#ob-import').offsetWidth && !$('#hero').offsetWidth && !/get your money/i.test($('#onboarding').innerText);`), true);
  await click('#onboarding [data-go-view="investments"]');
  await until(`/Fidelity 500 Index Fund/.test($('#pf-body').innerText)`, 'the holdings');
  assert.equal(await run(`return /[^0-9]0 shares|add what you paid/.test($('#pf-body').innerText);`), false, 'cash has no shares or price to ask about');

  // Its activity alone is money moving inside it, not a month of $0.
  await goto('dashboard');
  await click('#open-data');
  await choose({ 'History_for_Account_Z99998888.csv': `Run Date,Action,Symbol,Description,Type,Quantity,Price ($),Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date
${us(daysAgo(3))},YOU BOUGHT FIDELITY 500 INDEX FUND (FXAIX) (Cash),FXAIX,FIDELITY 500 INDEX FUND,Cash,2.5,200,,,,-500.00,1500.00,
${us(daysAgo(4))},Electronic Funds Transfer Received (Cash), ,No Description,Cash,0.000,,,,,500.00,2000.00,
` });
  await until(`/2 added/.test($('#import-note').innerText)`, 'its activity');
  await run(`$('#data-dialog').close();`);
  assert.equal((await dashboard()).everyday, false);
  assert.equal(await run(`return !!$('#ob-import').offsetWidth && !$('#hero').offsetWidth;`), true);
  await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/accounts/remove', { accountId: 'fidelity-8888' }));`);
  assert.equal((await dashboard()).accounts.length, 0);
  await clearToasts();
});

test('opened after a month away, it says how far it goes and what to fetch', { skip }, async () => {
  const rows = [];
  for (const back of [160, 145, 130, 115, 100, 85, 70, 55, 40]) rows.push(`DEBIT,${us(daysAgo(back))},AWAYSHOP,-${back % 7 + 20}.00,ACH,,,`);
  for (const back of [161, 131, 101, 71, 41]) rows.push(`DEBIT,${us(daysAgo(back))},NETFLIX.COM,-17.99,ACH,,,`);
  await goto('dashboard');
  await click('#open-data');
  await choose({ 'Chase6666_Activity_away.CSV': `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #,\n${rows.join('\n')}\n` });
  await until(`/14 added/.test($('#import-note').innerText)`, 'the old file');
  await run(`$('#data-dialog').close();`);
  const hero = await run(`return $('#hero').innerText;`);
  assert.match(hero, /Up to date through/i);
  assert.match(hero, /6666/);
  assert.doesNotMatch(hero, /\$0/, 'a month nobody has added is not $0');
  assert.equal(await run(`return $('#categories').hidden;`), true);
  await goto('bills');
  assert.match(await run(`return $('#subs-body').innerText;`), /not added yet/);
  assert.doesNotMatch(await run(`return $('#subs-body').innerText;`), /days late/);
  const { id } = (await dashboard()).accounts.find((a) => /6666/.test(a.name));
  await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/accounts/remove', { accountId: '${id}' }));`);
  await goto('dashboard');
  await clearToasts();
});

test('two accounts with one card number are offered as one, and joined, with Undo', { skip }, async () => {
  const { store } = await import('../server/index.js');
  const row = (id, accountId, d, what, amount) => ({ id, accountId, date: d, description: what, merchant: what, amount, category: 'Shopping', source: 'csv' });
  const iso = (n) => { const d = daysAgo(n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  await store.mutate(() => {
    store.addTransactions([row('j1', 'j-old', iso(30), 'JOIN ONE', -10), row('j2', 'j-old', iso(28), 'JOIN TWO', -20)], { id: 'j-old', name: 'Citi Card ··5150 old', type: 'credit' });
    store.addTransactions([row('j3', 'j-new', iso(5), 'JOIN THREE', -30)], { id: 'j-new', name: 'Citi Card ··5150 new', type: 'credit' });
  });
  await run(`const { load } = await import('/js/load.js'); await load();`);
  await click('#open-data');
  await until(`$('[data-join="j-new"]')`, 'the question on its line');
  assert.equal(await run(`return $$('[data-join]').length;`), 1, 'asked by one of them, not both');
  await click('[data-join="j-new"]');
  await until(`/Is Citi Card ··5150 new the same as Citi Card ··5150 old/.test($('#ask-dialog').innerText)`, 'asked first');
  await run(`$$('#ask-choices button').at(-1).click();`);
  await until(`$$('.toast').some((t) => /Joined into one account/.test(t.textContent))`, 'joined');
  assert.deepEqual((await dashboard()).accounts.map((a) => `${a.name} ${a.count}`), ['Citi Card ··5150 old 3']);
  // Once it has slid in: on a busy computer it was still on its way.
  await until(`(() => { const b = $('.toast-undo').getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.className === 'linkish toast-undo'; })()`, 'Undo on top of the window, where it can be pressed');
  await undoFromToast();
  assert.deepEqual((await dashboard()).accounts.map((a) => a.count).sort(), [1, 2]);
  for (const id of ['j-old', 'j-new']) await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/accounts/remove', { accountId: '${id}' }));`);
  await run(`$('#data-dialog').close();`);
  await clearToasts();
});

test('a file let go of anywhere on the window is added, once', { skip }, async () => {
  const { chase, citi } = files();
  await goto('dashboard');
  const drag = `const dt = new DataTransfer(); dt.items.add(new File([window.__csv], 'Chase1234_Activity.CSV'));
    const send = (type, on = document.body) => { const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }); on.dispatchEvent(e); return e.defaultPrevented; };`;
  await run(`window.__csv = ${JSON.stringify(chase)};`);
  const over = await run(`${drag} send('dragenter'); const taken = send('dragover'); return { taken, said: getComputedStyle(document.body, '::after').content };`);
  assert.equal(over.taken, true, 'or the browser would open the file and leave the app');
  assert.match(over.said, /Drop it/);
  await run(`${drag} send('drop');`);
  await until(`/added to/.test($('#import-note').textContent)`, 'the file to be added');
  assert.equal(await run(`return getComputedStyle(document.body, '::after').content;`), 'none', 'and the sign goes away');
  // On the drop zone itself the window's own handler leaves it alone.
  await run(`${drag} send('drop', $('#dropzone'));`);
  await until(`/Nothing new/.test($('#import-note').textContent)`, 'the same file recognised');
  await run(`$('#data-dialog').close();`);
  // Checking alone pays a Citi card that isn't here: no figure to spend from,
  // and no "you kept", until its spending is counted too.
  assert.match(await text('#hero'), /a card you pay isn't here/);
  assert.doesNotMatch(await text('#hero'), /a day/);
  await goto('reports');
  await until(`/isn't here/.test($('#rep-note').textContent)`, 'Reports to say what is missing');
  await goto('dashboard');
  // The card may never be added: its bill can count instead, and does until it is.
  const short = (await dashboard()).report.totals.spendMTD;
  await click('#hero [data-count-card]');
  await until(`!/isn't here/.test($('#hero').textContent)`, 'the bill to count');
  const counted = await dashboard();
  assert.equal(counted.cardsCounted, 1);
  assert.ok(counted.report.monthly.reduce((n, m) => n + (m.byCategory['Card bills'] || 0), 0) > 0);
  assert.ok(counted.report.totals.spendMTD >= short);
  assert.match(await run(`const { api } = await import('/js/load.js'); return (await api('/api/told')).told.filter((t) => t.kind === 'card').map((t) => t.said + ' ' + t.count).join();`), /^its bill counts as spending [1-9]/, 'and it can be taken back in Settings');
  await clearToasts();
  await choose({ 'Citi Custom Cash.csv': citi });
  await until(`/2 accounts/.test($('#subtitle').textContent)`, 'both accounts');
  await until(`!/isn't here/.test($('#hero').textContent)`, 'the card to be found');
  assert.equal((await dashboard()).cardsCounted, 0, 'its purchases count now, so its bills do not');
  assert.equal((await dashboard()).imports.filter((i) => i.added > 0).length, 2);
  await clearToasts();
});

test("two cards' files added at once: the second is asked about, named, and both results stay on screen", { skip }, async () => {
  const file = (...rows) => `Status,Date,Description,Debit,Credit,Member Name\n${rows.map(([d, what, amt]) => `Cleared,${us(daysAgo(d))},"${what}",${amt},,A MEMBER`).join('\n')}\n`;
  const before = (await dashboard()).accounts.map((a) => a.name);
  await goto('dashboard');
  await click('#open-data');
  await choose({
    'Since Jan 2, 2026.CSV': file([1, 'TWOCARD PEARS', 5], [6, 'TWOCARD PLUMS', 6], [12, 'TWOCARD FIGS', 7], [20, 'TWOCARD LIMES', 8]),
    'Since Jan 3, 2026.CSV': file([2, 'TWOCARD ROPE', 15], [9, 'TWOCARD NAILS', 16], [15, 'TWOCARD GLUE', 17], [21, 'TWOCARD WOOD', 18]),
  });
  const answer = (label) => run(`const b = $$('#ask-choices button').find((x) => x.textContent === ${JSON.stringify(label)}); if (!b) throw new Error($('#ask-dialog').innerText); b.click();`);
  // The Citi card already here has its own purchases on these days.
  for (const [shop, name] of [['Twocard Limes', 'Fruit card'], ['Twocard Wood', 'Shed card']]) {
    await until(`$('#ask-dialog').open && $('#ask-text').textContent.includes('${shop}')`, `the question about ${name}`);
    await answer('A different card');
    await until(`$('#ask-field input')`, 'a box for its name');
    await fill('#ask-field input', name);
    await answer('Add it');
  }
  await until(`/4 added to a new account, Shed card/.test($('#import-note').innerText)`, 'the second added');
  assert.match(await text('#import-note'), /4 added to a new account, Fruit card/, "and the first one's result, with its Undo, is still there");
  assert.equal(await run(`return $$('#import-note [data-undo-file]').length;`), 2);
  for (const left of [1, 0]) {
    await click('#import-note [data-undo-file]');
    await until(`$$('#import-note [data-undo-file]').length === ${left}`, 'its own import undone');
  }
  // Backing out of the question adds nothing.
  await choose({ 'Year to date.CSV': file([40, 'TWOCARD OTHER', 9]) });
  await until(`$('#ask-dialog').open`, 'which card');
  await answer('Cancel');
  await until(`/wasn't added/.test($('#import-note').textContent)`, 'it said so');
  assert.deepEqual((await dashboard()).accounts.map((a) => a.name), before);
  await run(`$('#data-dialog').close();`);
  await clearToasts();
});

test('a later month joins the one card there is, and can be moved out; held-back rows from Downloads can be added', { skip }, async () => {
  const before = (await dashboard()).accounts.length;
  const discover = (...rows) => `Trans. Date,Post Date,Description,Amount,Category\n${rows.map(([d, what, amt]) => `${us(daysAgo(d))},${us(daysAgo(d))},${what},${amt},Merchandise`).join('\n')}\n`;
  await goto('dashboard');
  await click('#open-data');
  await choose({ 'Discover-Statement-20260101.csv': discover([70, 'LATERON ONE', 11], [66, 'LATERON TWO', 12], [62, 'LATERON THREE', 13]) });
  await until(`/3 added to a new account, Discover/.test($('#import-note').innerText)`, 'the first Discover file');
  await choose({ 'Discover-Statement-20260201.csv': discover([40, 'LATERON FOUR', 14], [35, 'LATERON FIVE', 15], [31, 'LATERON SIX', 16]) });
  await until(`/3 added to Discover/.test($('#import-note').innerText)`, 'the second joins it');
  await click('[data-other-account]');
  await until(`$('#ask-field input')`, 'what to call it');
  await fill('#ask-field input', 'Discover travel');
  await run(`$$('#ask-choices button').at(-1).click();`);
  await until(`/3 added to a new account, Discover travel/.test($('#import-note').innerText)`, 'moved to its own');
  assert.deepEqual((await dashboard()).accounts.filter((a) => /Discover/.test(a.name)).map((a) => `${a.name} ${a.count}`).sort(), ['Discover 3', 'Discover travel 3']);

  // The same purchase in another account's file is held back, wherever the file came from.
  await run(`$('#data-dialog').close();`);
  fs.writeFileSync(path.join(DOWNLOADS, 'Chase8888_Activity_x.CSV'), `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #,\nDEBIT,${us(daysAgo(35))},LATERON FIVE,-15.00,ACH,,,\n`);
  await click('#open-data');
  if (!await run(`return $('#watchDownloads').checked;`)) await click('#watchDownloads');
  await run(`$('#data-dialog').close();`);
  await until(`$('#found-card') && !$('#found-card').hidden && /Chase8888/.test($('#found-card').textContent)`, 'the offer', 20000);
  await click('[data-found-add]');
  await until(`$('[data-force-import]')`, 'the row held back');
  await click('[data-force-import]');
  await until(`/1 previously held-back/.test($('#import-note').textContent)`, 'added anyway');
  assert.equal((await dashboard()).accounts.find((a) => /8888/.test(a.name))?.count, 1);

  await run(`$('#data-dialog').close();`);
  for (const a of (await dashboard()).accounts.filter((x) => /Discover|8888/.test(x.name))) {
    await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/accounts/remove', { accountId: '${a.id}' }));`);
  }
  assert.equal((await dashboard()).accounts.length, before);
  await click('#open-data');
  await click('#watchDownloads');
  await run(`$('#data-dialog').close();`);
  fs.rmSync(path.join(DOWNLOADS, 'Chase8888_Activity_x.CSV'));
  await clearToasts();
});

test('a bank file in Downloads is offered on the Overview, and added with one press', { skip }, async () => {
  const words = `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #,\nDEBIT,${us(daysAgo(1))},CORNER CAFE,-7.25,ACH,,,\n`;
  fs.writeFileSync(path.join(DOWNLOADS, 'Chase1234_Activity_new.CSV'), words);
  fs.writeFileSync(path.join(DOWNLOADS, 'guests.csv'), 'Name,Table\nSam,4\n');
  await goto('dashboard');
  assert.equal(await run(`return $('#found-card').hidden;`), true, 'not looked for until asked');
  await click('#open-data');
  await click('#watchDownloads');
  await until(`!$('#found-card').hidden`, 'the offer', 20000);
  await run(`$('#data-dialog').close();`);
  assert.match(await text('#found-card'), /A new bank file in your Downloads Chase1234_Activity_new\.CSV from Chase/);
  assert.doesNotMatch(await text('#found-card'), /guests/);
  await click('[data-found-add]');
  await until(`$('#found-card').hidden && $$('.toast').some((t) => /1 transaction added to/.test(t.textContent))`, 'the file added');
  assert.equal(await run(`return $('#data-dialog').open;`), false, 'with nothing to settle, it stays out of the way');
  await clearToasts();
});

// --------------------------------------------------------------- questions
test('more files than the app takes in a minute wait their turn, and none is lost', { skip }, async () => {
  const { limiter } = await import('../server/session.js');
  const usual = limiter.limits;
  await goto('dashboard');
  await click('#open-data');
  limiter.windows.clear();
  limiter.limits = { ...usual, bulk: { max: 2, windowMs: 1500 } };
  try {
    const month = (n) => `Trans. Date,Post Date,Description,Amount,Category\n${us(daysAgo(20 + n))},${us(daysAgo(20 + n))},WAITING ${'ABCDE'[n]},${10 + n},Merchandise\n`;
    await choose(Object.fromEntries([0, 1, 2, 3, 4].map((n) => [`Discover-Statement-2026010${n + 1}.csv`, month(n)])));
    await until(`/short break/.test($('#import-note').innerText)`, 'a pause that says so');
    await until(`($('#import-note').innerText.match(/1 added/g) || []).length === 5`, 'all five', 20000);
  } finally { limiter.limits = usual; limiter.windows.clear(); }
  await run(`$('#data-dialog').close();`);
  const all = (await dashboard()).accounts.filter((a) => /Discover/.test(a.name));
  assert.equal(all.reduce((n, a) => n + a.count, 0), 5);
  for (const a of all) await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/accounts/remove', { accountId: '${a.id}' }));`);
  await clearToasts();
});

test('the same check each month is asked about, and counts as what you say', { skip }, async () => {
  const first = (back) => { const d = new Date(); d.setMonth(d.getMonth() - back, 1); return us(d); };
  await goto('dashboard');
  await click('#open-data');
  await choose({ 'Chase7777_Activity_checks.CSV': `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #,\n${[2, 1, 0].map((b, i) => `CHECK,${first(b)},CHECK ${1040 + i},-1850.00,CHECK_PAID,,${1040 + i},`).join('\n')}\n` });
  await until(`/3 added/.test($('#import-note').innerText)`, 'the checks');
  await run(`$('#data-dialog').close();`);
  await until(`!$('#checks-card').hidden && /Is your \\$1,850 check each month rent/.test($('#checks-card').textContent)`, 'the question');
  await run(`$('#checks-card').open = true; const s = $('[data-check]'); s.value = 'Childcare'; s.dispatchEvent(new Event('change'));`);
  await until(`$('#checks-card').hidden`, 'answered, so gone');
  const row = (await dashboard()).recentTransactions.find((t) => t.name === 'Check for $1,850');
  assert.equal(row?.category, 'Childcare');
  await undoFromToast();
  await until(`!$('#checks-card').hidden`, 'asked again after Undo');
  const { id } = (await dashboard()).accounts.find((a) => /7777/.test(a.name));
  await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/accounts/remove', { accountId: '${id}' }));`);
  await clearToasts();
});

test('a big payment each month to a name nobody knows is asked about', { skip }, async () => {
  const first = (back) => { const d = new Date(); d.setMonth(d.getMonth() - back, 1); return us(d); };
  await goto('dashboard');
  await click('#open-data');
  await choose({ 'Chase7779_Activity_rent.CSV': `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #,\n${[2, 1, 0].map((b, i) => `DEBIT,${first(b)},"THE MARLOWE      WEB PMTS   10020${i}     WEB ID: 1203989213",-1850.00,ACH_DEBIT,,,`).join('\n')}\n` });
  await until(`/3 added/.test($('#import-note').innerText)`, 'the rent');
  await run(`$('#data-dialog').close();`);
  await until(`!$('#checks-card').hidden && /Is the \\$1,850 a month to The Marlowe rent or a mortgage/.test($('#checks-card').textContent)`, 'the question');
  await run(`$('#checks-card').open = true; const s = $('[data-check]'); s.value = 'Savings'; s.dispatchEvent(new Event('change'));`);
  await until(`$('#checks-card').hidden`, 'answered, so gone');
  assert.equal((await dashboard()).recentTransactions.find((t) => t.name === 'The Marlowe')?.category, 'Savings');
  const { told } = await run(`return (await import('/js/load.js')).api('/api/told');`);
  assert.ok(told.some((t) => t.what === 'The Marlowe' && t.said === 'counted as Savings'), JSON.stringify(told));
  await undoFromToast();
  await until(`!$('#checks-card').hidden`, 'asked again after Undo');
  const line = await run(`const { paidBackLine } = await import('/js/overview.js'); const p = document.createElement('div');
    p.innerHTML = paidBackLine({ thisMonth: { back: { Travel: 412.5 } }, totals: { spendMTD: 900 } }); return p.textContent;`);
  assert.match(line, /^Less \$41[23] more paid back than you spent on Travel, so \$900 in all\.$/);
  const { id } = (await dashboard()).accounts.find((a) => /7779/.test(a.name));
  await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/accounts/remove', { accountId: '${id}' }));`);
  await clearToasts();
});

test("what you've told it is listed in Settings, and can be forgotten and put back", { skip }, async () => {
  const { store } = await import('../server/index.js');
  await store.mutate(() => { store.addRule({ match: 'TOLDSHOP', category: 'Dining', field: 'merchant' }); });
  await run(`const { load } = await import('/js/load.js'); await load(); $('#open-settings').click();`);
  await until(`!$('#sect-told').hidden && /Toldshop/.test($('#told-body').textContent)`, 'the rule, in words');
  assert.match(await run(`return $('#told-body').textContent;`), /always Dining/);
  await run(`$('#sect-told').open = true; [...$('#told-body').querySelectorAll('.row')].find((r) => /Toldshop/.test(r.textContent)).querySelector('button').click();`);
  await until(`!/Toldshop/.test($('#told-body').textContent)`, 'gone from the list');
  assert.ok(!store.state.rules.some((r) => r.match === 'TOLDSHOP'));
  await undoFromToast();
  await until(`/Toldshop/.test($('#told-body').textContent)`, 'back');
  await store.mutate(() => { store.removeRule(store.state.rules.find((r) => r.match === 'TOLDSHOP').id); });
  await run(`$('#settings-dialog').close(); const { load } = await import('/js/load.js'); await load();`);
  await clearToasts();
});

test('money sent to someone is asked about once, and counts as what you say', { skip }, async () => {
  await goto('dashboard');
  await until(`!$('#people-card').hidden`, 'the question');
  // A line until it is opened; answering leaves the way it was.
  assert.match(await text('#people-card'), /^Was money you sent Jamie Lee spending\? one question$/);
  await click('#people-card > summary');
  assert.match(await text('#people-card'), /Jamie Lee \$65 in 2 payments by Venmo/);
  assert.doesNotMatch(await text('#people-card'), /cashout/i, 'your own balance moving is not a question');
  const spent = async () => (await dashboard()).report.monthly.reduce((n, m) => n + (m.byCategory.Gifts || 0), 0);
  assert.equal(await spent(), 0);
  await run(`const s = $('[data-person]'); s.value = 'Gifts'; s.onchange();`);
  await until(`$('#people-card').hidden`, 'the question answered');
  assert.equal(await spent(), 65);
  await undoFromToast();
  await until(`!$('#people-card').hidden`, 'the question back');
  await click('[data-person-no]');
  await until(`$('#people-card').hidden`, '"No" to be an answer too');
  assert.equal(await spent(), 0);
  await clearToasts();
});

test('money a client sends by Zelle is one press from being income', { skip }, async () => {
  const { store } = await import('../server/index.js');
  const { addDays, today } = await import('../server/util.js');
  const rows = [40, 12].map((n) => ({ id: `client-${n}`, accountId: store.rawTransactions[0].accountId, date: addDays(today(), -n), description: 'Zelle payment from OAKLINE STUDIO LLC 123', merchant: 'ZELLE OAKLINE STUDIO', amount: 1500, category: 'Transfer', source: 'csv' }));
  await store.mutate(() => { store.addTransactions(rows); });
  const reload = () => run(`const { load } = await import('/js/load.js'); await load();`);
  await reload();
  await goto('dashboard');
  await until(`!$('#from-card').hidden`, 'the question');
  assert.match(await text('#from-card'), /^Is money from Oakline Studio LLC income\? one question$/);
  await click('#from-card > summary');
  assert.match(await text('#from-card'), /\$3,000 in 2 payments by Zelle/);
  const came = async () => (await dashboard()).report.monthly.reduce((n, m) => n + m.income, 0);
  const before = await came();
  await click('[data-from-yes]');
  await until(`$('#from-card').hidden`, 'the question answered');
  assert.equal(await came() - before, 3000);
  await undoFromToast();
  await until(`!$('#from-card').hidden`, 'the question back');
  // Or it is a flatmate's share: neither income nor lost, but off what was spent.
  const housing = async () => (await dashboard()).report.monthly.reduce((n, m) => n + (m.byCategory.Housing || 0), 0);
  const rent = await housing();
  await run(`$('#from-card').open = true; const s = $('[data-from-back]'); s.value = 'Housing'; s.dispatchEvent(new Event('change'));`);
  await until(`$('#from-card').hidden`, 'answered as paid back');
  assert.equal(await came(), before);
  assert.equal(await housing() - rent, -3000);
  await undoFromToast();
  await until(`!$('#from-card').hidden`, 'the question back again');
  await store.mutate(() => { store.state.transactions = store.state.transactions.filter((t) => !t.id.startsWith('client-')); store.touch(); });
  await reload();
  await clearToasts();
});

test('money moved between your own accounts is asked about, then counts as neither spent nor earned', { skip }, async () => {
  assert.equal(await run(`return $('#moves-card').hidden;`), true, 'one side alone is not a pair');
  await choose({ 'Ally Savings.csv': `Date,Description,Amount\n${iso(daysAgo(3))},DEPOSIT,450.00\n${iso(daysAgo(8))},MONTHLY FEE,-2.00\n` });
  await until(`!$('#moves-card').hidden`, 'the question');
  await run(`$('#data-dialog').close();`);
  await click('#moves-card > summary');
  assert.match(await text('#moves-card'), /Did you move this money yourself\?.*\$450\.00 from Chase.* to Ally Savings “Online Banking” .*, then “Deposit”/);
  const other = async () => (await dashboard()).report.monthly.reduce((n, m) => n + (m.byCategory.Other || 0), 0);
  const was = await other();
  await click('[data-move-yes]');
  await until(`$('#moves-card').hidden`, 'the question answered');
  assert.equal(Math.round(was - await other()), 450);
  await undoFromToast();
  await until(`!$('#moves-card').hidden`, 'the question back');
  assert.equal(await other(), was);
  await click('[data-move-yes]');
  await until(`$('#moves-card').hidden`, 'the question answered again');
  await clearToasts();
});

test('Coming up says whether the money lasts until payday', { skip }, async () => {
  await goto('dashboard');
  const { runway } = await dashboard();
  assert.ok(runway.known && runway.nextIncome, 'a checking balance and a payday are known');
  const said = await text('.payday');
  assert.match(said, runway.shortfall > 0 ? /^About \$[\d,]+ short before payday/ : /^About \$[\d,]+ left by payday/);
  assert.match(said, /in checking and savings, less .*everyday spending/);
});

test('with nothing left over for extras, the Overview says so instead of asking for income it knows', { skip }, async () => {
  await goto('dashboard');
  const said = await run(`const base = await import('/js/base.js'); const { renderHero } = await import('/js/overview.js');
    const a = base.data.report.affordability, was = { ...a };
    Object.assign(a, { allowance: 0, income: 2429, fixedExpenses: 2473, savingsTarget: 0, provisional: false });
    renderHero(); const some = $('#hero').innerText;
    Object.assign(a, { income: 0, provisional: true }); renderHero(); const none = $('#hero').innerText;
    Object.assign(a, was); renderHero();
    return [some, none];`);
  assert.match(said[0], /Nothing is left over for extras in a usual month\. About \$2,429 comes in and \$2,473 goes on essentials\./);
  assert.doesNotMatch(said[0], /Set your income/);
  assert.match(said[1], /Set your income/);
});

test('net worth names the accounts you send money to that are not here', { skip }, async () => {
  const said = (moves) => run(`const base = await import('/js/base.js'); const { renderNetWorth } = await import('/js/networth.js');
    const was = base.data.regularMoves;
    base.data.regularMoves = ${JSON.stringify(moves)};
    renderNetWorth();
    const said = $('.nw-said').textContent.trim();
    base.data.regularMoves = was; renderNetWorth();
    return said;`);
  const move = (merchant, away = true) => ({ merchant, away, amount: 300, date: '2027-01-08', inDays: 8, category: 'Savings' });
  assert.match(await said([move('Transfer to savings ··9876'), move('Fidelity')]), / This leaves out what you've moved to savings ··9876 and Fidelity, because those accounts aren't here\. Add them$/);
  assert.match(await said([move('Fidelity')]), / moved to Fidelity, because that account isn't here\. Add it$/);
  assert.doesNotMatch(await said([move('Fidelity', false)]), /leaves out/);
});

test('a chart opens on the last month with anything in it', { skip }, async () => {
  const said = await run(`const base = await import('/js/base.js'); const { renderTrend } = await import('/js/overview.js');
    const keep = base.data, m = (key, label, spend, income) => ({ key, label, spend, income, essential: spend, discretionary: 0 }), out = [];
    for (const jan of [0, 1650]) {
      base.setData({ ...keep, dataBehind: null, report: { ...keep.report, currentMonth: '2027-01', since: '2026-11-01', monthly: [m('2026-11', 'Nov', 2879, 5221), m('2026-12', 'Dec', 3756, 5221), m('2027-01', "Jan '27", jan, 0)] } });
      renderTrend(); out.push($('#trend-body .chart-read').textContent);
    }
    base.setData(keep); renderTrend(); return out;`);
  assert.match(said[0], /^December 2026: \$3,756 spent/, 'an empty January has nothing to say');
  assert.match(said[1], /^January 2027 so far: \$1,650 spent/);
});

test('something you cancelled stays on the page, with what came of it', { skip }, async () => {
  const said = await run(`const base = await import('/js/base.js'); const { renderCleanup } = await import('/js/save.js');
    const keep = base.data, x = (id, merchant, more = {}) => ({ id, merchant, merchants: [merchant], cancelled: true, status: 'cancelled', annualCost: 228, cancelledOn: '2026-10-30', nextCheck: '2026-12-02', ...more });
    const show = (done) => { base.setData({ ...keep, bloat: { ...keep.bloat, items: [], zombies: [], review: [], done } }); renderCleanup();
      return { head: $('#cleanup-body .table-title')?.textContent || '', rows: $$('#cleanup-body .judged').map((r) => r.querySelector('.meta').textContent + (r.querySelector('button') ? ' [' + r.querySelector('button').textContent + ']' : '')), text: $('#cleanup-body').textContent }; };
    const out = [show([x('a', 'HULU'), x('b', 'GYM', { behind: true }), x('c', 'ADOBE', { status: 'verified' })]), show([x('d', 'Bank fees', { merchants: [], cancelled: false })])];
    base.setData(keep); renderCleanup(); return out;`);
  assert.match(said[0].head, /^Cancelled/);
  assert.match(said[0].rows[0], /^\$228 a year · cancelled Oct 30(, 2026)? · checking until Dec 2(, 2026)? \[Undo\]$/);
  assert.match(said[0].rows[1], /add your latest file to check \[Undo\]$/);
  assert.match(said[0].rows[2], /no charge since$/);
  assert.doesNotMatch(said[0].text, /Nothing to cut/);
  assert.match(said[1].head, /^Done/);
  assert.doesNotMatch(said[1].rows[0], /cancel/);
});

test('what has stopped charging is listed apart, and not in the totals', { skip }, async () => {
  const said = await run(`const base = await import('/js/base.js'); const { renderSubs } = await import('/js/overview.js');
    const keep = base.data, r = (merchant, category, lastCharge, more = {}) => ({ merchant, category, kind: 'subscription', cadence: 'monthly', typicalAmount: 18, monthlyCost: 18, annualCost: 216, lastCharge, nextExpected: '2027-01-11', daysUntilNext: 30, flags: [{ type: 'lapsed' }], history: [], ...more });
    const on = r('NETFLIX COM', 'Subscriptions', '2026-12-11', { flags: [] });
    const show = (all) => { base.setData({ ...keep, asOf: '2026-12-12', recurring: all, activeRecurring: [on], upcoming: { items: [] } }); renderSubs(); return [$('#subs-note').textContent, ($('#bills-stopped')?.innerText || '').replace(/\\s+/g, ' ').trim()]; };
    const out = [show([on, r('HULU', 'Subscriptions', '2026-10-08'), r('OLD GYM', 'Fitness', '2026-03-01'), r('PARKVIEW', 'Housing', '2026-11-01', { kind: 'bill' })]), show([on])];
    base.setData(keep); renderSubs(); return out;`);
  assert.match(said[0][0], /^\$18 a month in subscriptions/);
  assert.match(said[0][1], /^No longer charging you ?\$216 a year less Hulu ?last charged Oct 8(, 2026)? \$18\.00 a month Still paying for it\? It may be on a card that isn't here\.$/i);
  assert.equal(said[1][1], '', 'nothing stopped, nothing said');
});

test('someone who changed banks is asked for the new balance, not told they are short', { skip }, async () => {
  const said = await run(`const base = await import('/js/base.js'); const { paydayLine } = await import('/js/overview.js'); const { renderNetWorth } = await import('/js/networth.js');
    const d = await fetch('/api/dashboard').then((r) => r.json()), keep = base.data, p = document.createElement('div');
    const next = { ...d, dataBehind: null, report: { ...d.report, affordability: { ...d.report.affordability, provisional: false } }, runway: { ...d.runway, known: false, needs: 'Citi ··4821', nextIncome: '2027-01-15' },
      netWorth: { ...d.netWorth, assets: 0, debts: 0, unknown: [{ id: 'x', name: 'Citi ··4821', canSet: true }], uncountedAssets: ['Citi ··4821'], uncountedDebts: [], staleManual: [], change: { amount: 0, since: 'Nov' }, groups: [{ group: 'Cash', total: 0, accounts: [{ id: 'o', name: 'Chase ··7719', kind: 'checking', signed: 0 }] }] } };
    p.innerHTML = paydayLine(next);
    base.setData(next); renderNetWorth(); const out = { line: p.textContent.trim(), note: $('#nw-note').textContent, chart: !!$('#nw-chart'), stat: !!$('#nw-body .nw-stat'), box: $$('.nw-missing-row').length };
    base.setData(keep); renderNetWorth(); return out;`);
  assert.match(said.line, /^Will your money last until payday, Jan 15(, 2027)?\? Add what's in Citi ··4821 and the app can say\.$/);
  assert.deepEqual({ ...said, line: '' }, { line: '', note: "needs what's in Citi ··4821", chart: false, stat: false, box: 1 });
});

test('a card payment is said with the money it comes out of, before payday or after it', { skip }, async () => {
  const said = (cards, runway = {}) => run(`const { paydayLine } = await import('/js/overview.js');
    const d = await fetch('/api/dashboard').then((r) => r.json());
    const p = document.createElement('div');
    p.innerHTML = paydayLine({ ...d, dataBehind: null, accounts: [{ id: 'c', name: 'Citi ··4821' }], cardPayments: ${JSON.stringify(cards)},
      report: { ...d.report, affordability: { ...d.report.affordability, provisional: false } },
      runway: { known: true, nextIncome: '2027-01-15', daysToIncome: 10, available: 5000, incomeToday: 0, billsBefore: 0, cardsBefore: 0, variableBefore: 0, projected: 5000, shortfall: 0, owedOnCards: 0, ...${JSON.stringify(runway)} } });
    return p.querySelector('.meta').textContent.trim();`);
  const citi = { accountId: 'c', merchant: 'CITI AUTOPAY', amount: 2100, date: '2027-01-14', inDays: 9 };
  assert.equal(await said([citi], { cardsBefore: 2100, billsBefore: 90, variableBefore: 60 }),
    "$5,000 in checking and savings, less $90 of bills, about $2,100 for your Citi ··4821 payment and about $60 of everyday spending. What goes on the card isn't taken off until it's paid.");
  assert.match(await said([{ ...citi, date: '2027-01-20', inDays: 15 }]), /^\$5,000 in checking and savings\. Your Citi ··4821 payment, about \$2,100, comes after that, around Jan 20(, 2027)?\. /);
  assert.equal(await said([], { movesBefore: 1000, billsBefore: 90 }), '$5,000 in checking and savings, less $90 of bills and $1,000 of regular transfers.');
  assert.match(await said([], { incomeSince: 2650, billsBefore: 90 }), /^\$5,000 in checking and savings and \$2,650 of pay due since your last download, less \$90 of bills\.$/);
  assert.match(await said([{ ...citi, accountId: null }], { cardsBefore: 2100 }), /for your Citi card payment\.$/, 'a card not here goes by its bank');
});

test('the first week of a month says how the last one ended', { skip }, async () => {
  const said = (over) => run(`const { lastMonthLine } = await import('/js/overview.js');
    const d = await fetch('/api/dashboard').then((r) => r.json());
    const o = ${JSON.stringify(over)};
    const p = document.createElement('div');
    p.innerHTML = lastMonthLine({ ...d, alerts: [], accountsBehind: [], dataBehind: null, asOf: '2027-01-02', dateRange: { from: '2026-01-01', to: o.to || '2027-01-02' }, ...o.d,
      report: { ...d.report, lastMonth: { ...d.report.lastMonth, key: '2026-12', spend: 4021, income: 5300, net: 1279, ...o.m }, totals: { ...d.report.totals, spendLastMonth: o.spend ?? 4021 } } });
    return p.textContent.trim();`);
  assert.equal(await said({}), 'December: $4,021 spent and $1,279 kept. Look back on 2026');
  assert.equal(await said({ to: '2026-12-30' }), 'December: $4,021 spent and $1,279 kept so far. Look back on 2026');
  assert.equal(await said({ m: { key: '2026-11', net: -200 } }), 'November: $4,021 spent, $200 more than came in. See November');
  assert.equal(await said({ m: { income: 0, net: -4021 } }), 'December: $4,021 spent. Look back on 2026', 'a card alone shows no pay');
  assert.equal(await said({ d: { asOf: '2027-01-08' } }), '', 'only for the first week');
  assert.equal(await said({ spend: 0 }), '', 'not a month the history starts partway through');
});

test('something that repeats but isn\'t a bill comes off the list, and goes back on', { skip }, async () => {
  await goto('bills');
  await until(`$('#bills-tidy')`, 'the Bills screen');
  const n = await run(`return $$('.bill-row').length;`);
  await click('#bills-tidy');
  const [first, buttons] = await run(`return [$('.bill-row .name').textContent.trim(), $$('[data-not-bill]').length];`);
  assert.equal(buttons, await run(`return $$('.bill-group').filter((g) => !/Places you go back to/.test(g.textContent)).reduce((k, g) => k + g.querySelectorAll('.bill-row').length, 0);`), 'every bill and subscription has its button');
  await click('[data-not-bill]');
  await until(`$('[data-bill-back]')`, 'the list of what was taken off');
  assert.equal(await run(`return $$('.bill-row').length;`), n - 1);
  assert.match(await text('.bills-foot'), new RegExp(`Not bills, because you said so: ${first.split(' ')[0]}`));
  await click('[data-bill-back]');
  await until(`$$('.bill-row').length === ${n}`, 'it back on the list');
  await clearToasts();
});

// ------------------------------------------------------------ transactions
const findRows = async (q) => {
  await goto('transactions');
  await until(`$('#bq')`, 'the search box');
  await run(`const b = $('#bq'); b.value = ${JSON.stringify(q)}; b.dispatchEvent(new Event('input'));`);
  await until(`/matching/.test($('#browser-note').textContent) && !/showing/.test($('#browser-note').textContent)`, `rows for ${q}`);
  await run('await wait(400);');
};

test('a shop is renamed, and a note written, in one box; Undo takes both back', { skip }, async () => {
  await findRows('oddshop');
  await click('#browser-body .txrow .name');
  await until(`$('#row-dialog').open`, 'the transaction');
  assert.match(await text('#row-text'), /out\. Your statement calls it "ODDSHOP 12"|out\./);
  await fill('#row-name', 'Corner shop');
  await fill('#row-note', 'light bulbs');
  await run(`$('#row-form').requestSubmit();`);
  await until(`!$('#row-dialog').open && $$('#browser-body .txrow').length === 2 && $$('#browser-body .name').every((n) => n.textContent === 'Corner shop')`, 'both rows renamed');
  assert.match(await text('#browser-body .txnote'), /light bulbs/);
  await undoFromToast();
  await until(`!$('#browser-body .txnote') && $$('#browser-body .name').every((n) => /oddshop/i.test(n.textContent))`, 'both put back');
});

test('moving the same shop twice, the row itself offers to always do it', { skip }, async () => {
  await findRows('oddshop');
  await run(`const { api, apply } = await import('/js/load.js'); const { loadBrowser, browser } = await import('/js/browser.js');
    for (let i = 0; i < 2; i++) apply(await api('/api/transactions/bulk', { ids: browser.rows.map((t) => t.id), category: 'Pets' })); // the second time changes nothing
    await loadBrowser();`);
  await until(`$('.guess')`, 'the offer');
  assert.equal(await run(`return $$('.guess').length;`), 1, 'asked once, not on every row');
  assert.match(await text('.guess'), /to Pets twice\. Always do that\?/);
  await click('[data-guess-yes]');
  await until(`!$('.guess')`, 'the question answered');
  assert.equal(await run(`return JSON.parse((await fetch('/api/export?format=json').then((r) => r.json())).content).rules.length;`), 1);
  await clearToasts();
});

test('adding by hand asks spent or received, and a purchase isn\'t filed as pay', { skip }, async () => {
  await findRows('');
  await click('#badd');
  await fill('#a-desc', 'Farmers market');
  await fill('#a-amt', '12.50');
  await run(`$('#add-form').requestSubmit();`);
  await until(`$$('.toast').some((t) => /Farmers market is in your transactions/.test(t.textContent))`, 'it to be added');
  const at = (q) => run(`return (await fetch('/api/transactions?q=${q}').then((r) => r.json())).transactions[0];`);
  let row = await at('Farmers');
  assert.deepEqual([row.amount, row.category], [-12.5, 'Other']);
  await run(`const { renderBrowser } = await import('/js/browser.js'); renderBrowser();`);
  await click('#badd');
  await run(`const d = $('#a-dir'); d.value = 'in'; d.onchange();`);
  await fill('#a-desc', 'Sold the bike');
  await fill('#a-amt', '80');
  await run(`$('#add-form').requestSubmit();`);
  await until(`$$('.toast').some((t) => /Sold the bike/.test(t.textContent))`, 'the second');
  row = await at('bike');
  assert.deepEqual([row.amount, row.category], [80, 'Income']);
  await clearToasts();
});

test('a search that finds nothing has a way back to everything', { skip }, async () => {
  await findRows('zzzz');
  await until(`$('#bclear')`, 'the way back');
  await click('#bclear');
  await until(`$$('#browser-body .txrow').length > 5 && $('#bq').value === ''`, 'everything again');
});

// ---------------------------------------------------------------- settings
test('Settings is a few things, says what it worked out for you, and says what a save changed', { skip }, async () => {
  await click('#open-settings');
  await until(`$('#settings-dialog').open`, 'Settings');
  const seen = await run(`return { controls: $$('#settings-dialog .dialog-body input, #settings-dialog .dialog-body select').length,
    focus: document.activeElement.textContent, income: $('#monthlyIncome').value, hint: $('#monthlyIncome').placeholder,
    signs: $$('#settings-dialog .cur-field').map((e) => getComputedStyle(e, '::before').content), note: $('#settings-note').textContent };`);
  assert.equal(seen.controls, 7);
  assert.equal(seen.focus, 'Settings', 'it opens on its title, not a ringed Close');
  assert.equal(seen.income, '', 'an automatic figure is an empty box');
  assert.match(seen.hint, /^6,400$/);
  assert.deepEqual(seen.signs, ['"$"', '"$"', '"$"', '"$"'], 'every money box carries the sign');
  await fill('#savingsTarget', '500');
  await click('#save-settings');
  await until(`$$('.toast').some((t) => /Budget updated/.test(t.textContent) && /Changed savings target\\./.test(t.textContent))`, 'what changed');
  await clearToasts();
  assert.equal((await dashboard()).settings.savingsTarget, 500);
  assert.equal((await dashboard()).settings.monthlyIncome, 0, 'the empty box is still automatic');
});

test('light and dark can be chosen, and Automatic goes back to the system', { skip }, async () => {
  const colour = () => run(`return getComputedStyle(document.body).backgroundColor;`);
  const pick = async (to) => { await run(`const p = $('#theme-pick'); p.value = '${to}'; p.dispatchEvent(new Event('change')); await wait(300);`); return colour(); };
  const [light, dark] = [await pick('light'), await pick('dark')];
  assert.notEqual(light, dark);
  assert.ok([light, dark].includes(await pick('system')));
  assert.equal(await run(`return document.documentElement.hasAttribute('data-theme');`), false);
});

test('the protection panel says what is true here, and leads to a passphrase', { skip }, async () => {
  await click('#open-protection');
  await until(`$('#protection-dialog').open`, 'the panel');
  const says = await text('#protection-body');
  assert.match(says, /Encrypted, on this computer/);
  assert.match(says, /Opens without a passphrase/, 'never called locked when it is not');
  assert.match(says, /Anyone signed in to this computer as you can open/);
  assert.match(says, /Not connected to any bank/);
  assert.match(says, /A backup made before you add one still opens what was in it then/, 'and no more is promised than is so');
  assert.match(says, /copy of its whole folder/, 'the key is beside the data until there is a passphrase');
  assert.equal(await text('#trust-said'), 'Encrypted, no passphrase');
  await click('#add-passphrase');
  await until(`$('#data-dialog').open && $('#sect-passphrase').open && !$('#protection-dialog').open`, 'where a passphrase is set');
  await run(`$('#sect-passphrase').open = false; $('#data-dialog').close();`);
});

// ------------------------------------------------------ checks and backups
test('a statement typed in: a match says so, and a difference says where to look', { skip }, async () => {
  const from = iso(daysAgo(20)); const to = iso(daysAgo(1));
  const id = (await dashboard()).accounts.find((a) => /Chase/.test(a.name)).id;
  const total = await run(`const { transactions } = await fetch('/api/transactions?limit=2000&account=${id}').then((r) => r.json());
    return transactions.filter((t) => t.amount < 0 && t.date >= '${from}' && t.date <= '${to}').reduce((n, t) => n - t.amount, 0);`);
  await click('#open-data');
  await click(`[data-edit-account="${id}"]`);
  await click(`[data-check-account="${id}"]`);
  await until(`$('.check-form')`, 'the form');
  await run(`const f = $('.check-form').elements; f.from.value = '${from}'; f.to.value = '${to}';`);
  const check = async (typed, want) => {
    await run(`$('.check-result').innerHTML = '';`);
    await fill('.check-form input[name=total]', typed);
    await run(`$('.check-form').requestSubmit();`);
    await until(`${want}.test($('.check-result').textContent)`, `${typed} to be checked`);
    return text('.check-result');
  };
  await check('lots', '/Type the total/');
  await check(total.toFixed(2), '/It matches, to the cent/');
  assert.match(await check((total - 40).toFixed(2), '/more than the statement/'), /\$40\.00 more .*Jamie Lee|\$40\.00 more .*VENMO \*JAMIE LEE/i, 'the one row that is the difference is named');
  await click('.check-form [data-cancel]');
  assert.match(await text(`[data-account-row="${id}"]`), /\$40\.00 over your statement to/);
  await run(`$('#data-dialog').close();`);
});

test('Accounts & data shows accounts and adding a file; the rest is a line each, and Search opens the one asked for', { skip }, async () => {
  await click('#open-data');
  await until(`$('#profiles-panel').children.length && $('#household-panel').children.length`, 'the panels');
  const lines = await run(`return $$('#data-dialog details.sect:not([hidden])').map((d) => ({ says: d.querySelector('summary').textContent.trim(), open: d.open }));`);
  assert.deepEqual(lines.map((l) => l.says), ['Money in and out look swapped?', 'Update automaticallyoptional', 'Separate books', 'Passphrase and sharing']);
  assert.ok(lines.every((l) => !l.open), 'closed until asked for');
  await run(`$('#data-dialog').close();`);
  await run(`const { PALETTE_ACTIONS } = await import('/js/palette.js'); PALETTE_ACTIONS.find((a) => /Passphrase/.test(a.label)).run();`);
  await until(`$('#data-dialog').open && $('#sect-passphrase').open`, 'the passphrase section, open');
  await run(`for (const d of $$('#data-dialog details.sect')) d.open = false; $('#data-dialog').close();`);
});

test('what can\'t be undone asks first, and Return backs out', { skip }, async () => {
  const n = (await dashboard()).transactionCount;
  await click('#open-data');
  await click('#accounts-list [data-edit-account]');
  for (const [sel, title] of [['#accounts-list [data-remove]', /^Remove .*\?$/], ['#reset-data', /^Start over\?$/]]) {
    await click(sel);
    await until(`$('#ask-dialog').open`, 'the question');
    const q = await run(`return { title: $('#ask-title').textContent, focus: document.activeElement.textContent, danger: $('#ask-choices .danger').textContent };`);
    assert.match(q.title, title);
    assert.equal(q.focus, 'Cancel');
    assert.match(q.danger, /Remove|Delete/, 'the button says what it does');
    await press('Enter');
    await until(`!$('#ask-dialog').open`, 'the question to close');
  }
  assert.equal((await dashboard()).transactionCount, n);
  await run(`$('#data-dialog').close();`);
});

test('a question asked again straight after backing out gets its own answer', { skip }, async () => {
  // The browser says a dialog closed a frame later. That word, from the first
  // question, used to answer the second one with Cancel.
  const got = await run(`const { ask } = await import('/js/notifications.js');
    const q = () => ask({ title: 'Sure?', choices: [{ label: 'Yes', danger: true }] });
    const first = q(); $('#ask-choices .btn').click();
    const second = q(); await wait(400);
    const open = $('#ask-dialog').open; $('#ask-choices .danger').click();
    const late = (p) => Promise.race([p, wait(2000).then(() => 'no answer')]);
    return { first: await late(first), open, second: await late(second) };`);
  assert.deepEqual(got, { first: null, open: true, second: true });
});

test('a full backup dropped on the page asks before it replaces anything, and Undo puts things back', { skip }, async () => {
  const backup = await run(`return (await fetch('/api/export?format=json').then((r) => r.json())).content;`);
  const small = JSON.parse(backup);
  small.transactions = small.transactions.slice(0, 5);
  const n = (await dashboard()).transactionCount;
  await click('#open-data');
  await choose({ 'my-backup.json': JSON.stringify(small) });
  await until(`$('#ask-dialog').open`, 'the question');
  assert.match(await text('#ask-text'), new RegExp(`with 5 transactions in \\d accounts?\\. It takes the place of everything here now: ${n} transactions`));
  await press('Enter');
  await until(`!$('#ask-dialog').open`, 'backing out');
  await run('await wait(200);');
  assert.equal((await dashboard()).transactionCount, n, 'backing out changes nothing');
  await choose({ 'my-backup.json': JSON.stringify(small) });
  await until(`$('#ask-dialog').open`, 'the question again');
  await click('#ask-choices .danger');
  await until(`$$('.toast').some((t) => /Backup loaded/.test(t.textContent))`, 'the backup');
  assert.equal((await dashboard()).transactionCount < n, true);
  await undoFromToast();
  assert.equal((await dashboard()).transactionCount, n);
  await run(`$('#data-dialog').close();`);
});

// ------------------------------------------------------ search and the lock
test('money missing from a bank file is said on the Overview, and goes once those days are added', { skip }, async () => {
  const file = (...rows) => `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\n${rows.map(([d, what, amount, balance]) => `DEBIT,${us(daysAgo(d))},${what},${amount},ACH_DEBIT,${balance},,`).join('\n')}\n`;
  const whole = [[0, 'HOLE PEARS', -5, 380], [1, 'HOLE PLUMS', -10, 385], [2, 'HOLE FIGS', -100, 395], [3, 'HOLE LIMES', -5, 495], [9, 'HOLE KIWIS', -20, 500]];
  await goto('dashboard');
  await click('#open-data');
  await choose({ 'Chase6060_Activity_1.csv': file(...whole.filter((r) => r[1] !== 'HOLE FIGS')) });
  await until(`/Something is missing/.test($('#import-note').innerText)`, 'the file to be found short');
  assert.match(await text('#import-note'), /the bank's balance fell \$100\.00 more than the transactions here explain/);
  assert.match(await run(`return $$('#accounts-list .row').find((r) => /6060/.test(r.innerText)).innerText;`), /something missing between/);
  await run(`$('#data-dialog').close();`);
  const flag = `$$('#flags-body details.flag').find((d) => /Something is missing from Chase/.test(d.textContent))`;
  assert.ok(await run(`return !!(${flag})?.querySelector('[data-open-accounts]');`), 'with the way to add it');
  await click('#open-data');
  await choose({ 'Chase6060_Activity_2.csv': file(...whole) });
  await until(`/It all adds up/.test($('#import-note').innerText)`, 'the same days, whole');
  assert.match(await text('#import-note'), /1 added.*4 already here.*All 5 transactions match the bank's own balance, to the cent: \$380\.00/s);
  assert.equal(await run(`return !!(${flag});`), false);
  const { id } = (await dashboard()).accounts.find((a) => /6060/.test(a.name));
  await run(`const { api, apply } = await import('/js/load.js'); apply(await api('/api/accounts/remove', { accountId: '${id}' })); $('#data-dialog').close();`);
  await clearToasts();
});

test('search understands everyday words, not only shops', { skip }, async () => {
  for (const word of ['dark', 'export', 'password', 'import', 'cancel', 'goal']) {
    await click('#open-search');
    await until(`$('#palette').open`, 'Search');
    await run(`const i = $('#palette-input'); i.value = '${word}'; i.dispatchEvent(new Event('input'));`);
    await until(`$('#palette-results').children.length`, `something for ${word}`);
    const first = await run(`return $('#palette-results').firstElementChild.innerText;`);
    assert.doesNotMatch(first, /^Search transactions|matching/i, `"${word}" finds a task: ${first}`);
    await run(`$('#palette').close();`);
  }
});

test('unlocking with the passphrase opens the section the address names', { skip }, async () => {
  const pass = 'a throwaway test phrase';
  const res = await run(`const { api } = await import('/js/load.js'); return api('/api/auth/passphrase', { next: ${JSON.stringify(pass)} }).then(() => 'ok', (e) => e.message);`);
  assert.equal(res, 'ok');
  await run(`const { api } = await import('/js/load.js'); location.hash = '#reports'; await wait(600); await api('/api/auth/lock', {}); location.reload();`).catch(() => { /* the page went away, as asked */ });
  await until(`document.readyState === 'complete' && $('#gate') && !$('#gate').hidden && $('#gate-pass').offsetWidth`, 'the lock screen');
  await fill('#gate-pass', pass);
  await run(`$('#gate-form').requestSubmit();`);
  await until(`$('#gate').hidden && !$('#view-reports').hidden`, 'Reports, not the Overview', 30000);
  assert.equal(await text('#trust-said'), 'Locked with a passphrase');
  await click('#open-protection');
  await until(`$('#protection-dialog').open`, 'the panel');
  assert.match(await text('#protection-body'), /Locked with your passphrase.*locks itself after \d+ minutes/s);
  assert.equal(await run(`return !!$('#add-passphrase');`), false, 'nothing left to set up');
  await run(`$('#protection-dialog').close();`);
});

test('the passphrase can be changed, and the new one is what opens it', { skip }, async () => {
  await click('#open-data');
  await until(`$('#changepass-form')`, 'the form');
  await run(`for (let el = $('#changepass-form'); el; el = el.parentElement) if (el.tagName === 'DETAILS') el.open = true;`);
  await fill('#changepass-now', 'not the one');
  await fill('#changepass', 'a second throwaway phrase');
  await fill('#changepass2', 'a second throwaway phrase');
  await run(`$('#changepass-form').requestSubmit();`);
  await until(`$$('.toast').some((t) => /Couldn.t change it/.test(t.textContent))`, 'a wrong passphrase refused');
  await fill('#changepass-now', 'a throwaway test phrase');
  await run(`$('#changepass-form').requestSubmit();`);
  await until(`!$('#gate').hidden && $('#gate-pass').offsetWidth`, 'the lock screen');
  await fill('#gate-pass', 'a second throwaway phrase');
  await run(`$('#gate-form').requestSubmit();`);
  await until(`$('#gate').hidden`, 'in with the new one', 30000);
});

test('nothing went wrong in the page, and the browser\'s own boxes were never used', { skip }, async () => {
  assert.deepEqual(pageErrors.filter((e) => !/40[01]/.test(e)), []);
  assert.deepEqual(await run(`return window.__boxes || [];`), []);
});
