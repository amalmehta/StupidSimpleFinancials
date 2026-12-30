// A real Chrome for the tests that use the app as a person does: driven over
// the DevTools protocol, against a real server on a throwaway data folder.
//
// No dependency: Node's own WebSocket speaks the protocol. Where there is no
// Chrome (or no WebSocket, before Node 22) those tests are skipped, not failed.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find((p) => p && fs.existsSync(p));
export const skip = !CHROME ? 'no Chrome found (set CHROME_PATH)' : typeof WebSocket === 'undefined' ? 'needs Node 22+ for WebSocket' : false;

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-browser-'));
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-chrome-'));
let server, chrome;
export let base, page;
export const pageErrors = [];

// ------------------------------------------------------------ test data
// Seven months of a checking account and a credit card, ending today, so the
// screens have something to say whatever the date the suite runs on.
export function bankFiles() {
  const now = new Date();
  const months = Array.from({ length: 7 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - 6 + i, 1));
  const day = (m, d) => new Date(m.getFullYear(), m.getMonth(), d);
  const fmt = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  const past = (d) => d <= now;
  let seed = 11; const r = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  const card = []; const cardTotal = [];
  months.forEach((m, i) => {
    let total = 0;
    const add = (d, desc, amt) => { const when = day(m, d); if (!past(when)) return; amt = +amt.toFixed(2); card.push(`Cleared,${fmt(when)},"${desc}",${amt},,A MEMBER`); total += amt; };
    for (const d of [3, 10, 17, 24]) add(d, 'TRADER JOE S #123 SAN MATEO CA', 70 + r() * 50);
    for (const d of [6, 13, 20, 27]) add(d, 'SWEETGREEN SAN MATEO CA', 13 + r() * 8);
    add(8, 'NETFLIX.COM LOS GATOS CA', 17.99);
    add(11, 'SPOTIFY USA', 11.99);
    add(14, 'AMAZON.COM*M12KD AMZN.COM/BILL WA', 30 + r() * 90);
    cardTotal[i] = +total.toFixed(2);
  });
  // The first days of a month have nothing bought in them yet, and nothing to
  // flag: one large purchase today, so the suite passes on the 1st too.
  if (now.getDate() < 10) card.push(`Cleared,${fmt(now)},"BEST BUY 00001157 SAN MATEO CA",640.00,,A MEMBER`);
  months.slice(1).forEach((m, i) => { if (past(day(m, 15))) card.push(`Cleared,${fmt(day(m, 15))},"ONLINE PAYMENT, THANK YOU",,-${cardTotal[i]}`); });
  const rows = [];
  months.forEach((m, i) => {
    rows.push([day(m, 1), 'NORTHWIND INC PAYROLL PPD ID: 9111', 3200], [day(m, 15), 'NORTHWIND INC PAYROLL PPD ID: 9111', 3200]);
    rows.push([day(m, 1), 'OAKWOOD PROPERTY MGMT RENT', -2400], [day(m, 9), 'PGANDE WEB ONLINE', -(90 + Math.round(r() * 60))]);
    if (i > 0) rows.push([day(m, 15), 'CITI AUTOPAY PAYMENT 091526', -cardTotal[i - 1]]);
  });
  let bal = 3000;
  const chk = rows.filter(([d]) => past(d)).sort((a, b) => a[0] - b[0])
    .map(([d, desc, a]) => { bal += a; return `${a > 0 ? 'CREDIT' : 'DEBIT'},${fmt(d)},${desc},${a.toFixed(2)},ACH,${bal.toFixed(2)},,`; }).reverse();
  return {
    chase: 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #,\n' + chk.join('\n') + '\n',
    citi: 'Status,Date,Description,Debit,Credit,Member Name\n' + card.join('\n') + '\n',
  };
}

// ------------------------------------------------------ DevTools protocol
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let id = 0; const waiting = new Map(); const listeners = [];
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && waiting.has(msg.id)) {
      const { ok, no } = waiting.get(msg.id); waiting.delete(msg.id);
      msg.error ? no(new Error(msg.error.message)) : ok(msg.result);
    } else if (msg.method) for (const l of listeners) l(msg);
  };
  const send = (method, params = {}) => new Promise((ok, no) => { const n = ++id; waiting.set(n, { ok, no }); ws.send(JSON.stringify({ id: n, method, params })); });
  return { send, on: (fn) => listeners.push(fn), close: () => ws.close() };
}

/** Run an async function body in the page and hand back what it returns. */
export async function run(body) {
  const res = await page.send('Runtime.evaluate', {
    expression: `(async () => { const $ = (s) => document.querySelector(s); const $$ = (s) => [...document.querySelectorAll(s)]; const wait = (ms) => new Promise((r) => setTimeout(r, ms)); ${body} })()`,
    awaitPromise: true, returnByValue: true,
  });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
  return res.result.value;
}

/** Wait until the expression is truthy in the page. */
// Long, for a busy computer: it returns the moment the thing is there.
export async function until(expr, what, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await run(`return !!(${expr});`)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A key press as a person makes it, so handlers see a trusted event. */
export async function press(key, { meta = false } = {}) {
  const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
  const modifiers = meta ? (process.platform === 'darwin' ? 4 : 2) : 0;
  const vk = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 }[key] || key.toUpperCase().charCodeAt(0);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers, windowsVirtualKeyCode: vk, ...(key === 'Enter' ? { text: '\r' } : {}) });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: vk });
}

export async function type(text) { await page.send('Input.insertText', { text }); }

export async function goto(view) {
  await run(`$('[data-view="${view}"]').click();`);
  await until(`!$('#view-${view}')?.hidden || '${view}' === 'dashboard'`, `the ${view} screen`);
}

/** Hand the page files, as choosing them in the file picker does. */
export async function choose(files) {
  const dir = fs.mkdtempSync(path.join(DATA, 'files-'));
  const paths = Object.entries(files).map(([name, content]) => { const p = path.join(dir, name); fs.writeFileSync(p, content); return p; });
  const { root } = await page.send('DOM.getDocument');
  const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#file-input' });
  await page.send('DOM.setFileInputFiles', { nodeId, files: paths });
}

/** Start the server and open the page on its first screen. */
export async function open() {
  Object.assign(process.env, { SSF_DATA_DIR: DATA, SSF_MODE: 'live', SSF_NO_LISTEN: '1', SSF_QUIET: '1' });
  ({ server } = await import('../server/index.js'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;

  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${PROFILE}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--window-size=1280,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  process.once('exit', killChrome);
  const wsUrl = await new Promise((ok, no) => {
    let err = '';
    const t = setTimeout(() => no(new Error(`Chrome did not start: ${err.slice(-400)}`)), 60000); // a busy machine once took longer than 15
    chrome.stderr.on('data', (b) => { err += b; const m = err.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); ok(m[1]); } });
  });
  const port = new URL(wsUrl).port;
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  page = await connect(target.webSocketDebuggerUrl);
  page.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Page.navigate', { url: base });
  await until(`document.readyState === 'complete' && $('#gate') && !$('#gate').hidden`, 'the lock screen');
}

/**
 * Chrome and every helper it started, which is why it is spawned as a group.
 * Killing only the first left the others running on Linux, still writing to
 * the profile as it was being removed.
 */
function killChrome() {
  try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* already gone */ }
}

export async function close() {
  page?.close();
  if (chrome) {
    const gone = new Promise((r) => { chrome.once('exit', r); });
    killChrome();
    await gone;
    chrome.stderr.destroy();
  }
  // Chrome keeps connections open, and closing waits for every one of them.
  server?.closeAllConnections();
  if (server?.listening) await new Promise((r) => server.close(r));
  for (const dir of [DATA, PROFILE]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
