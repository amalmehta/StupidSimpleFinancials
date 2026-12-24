// The HTTP server: static files, the request pipeline every API call goes
// through, and starting and stopping. The routes themselves are in routes/.
// No framework, no dependencies.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTANCE, MODE, store, vault } from './context.js';
import { writeFileSecure } from './crypto.js';
import { DATA_DIR } from './store.js';
import { MODES } from './vault.js';
import { SYNC_EVERY_MINUTES, notifier, scheduler } from './background.js';
import { LOCK_MINUTES, authorized, limiter, originAllowed } from './session.js';
import { csrfOk, routeClass, securityHeaders } from './http-security.js';
import { today } from './util.js';
import auth from './routes/auth.js';
import accounts from './routes/accounts.js';
import imports from './routes/imports.js';
import planning from './routes/planning.js';
import reports from './routes/reports.js';
import settings from './routes/settings.js';
import simplefin from './routes/simplefin.js';
import transactions from './routes/transactions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);
// Loopback only. This process serves a complete picture of someone's finances
// with no authentication; binding every interface would hand it to the whole
// network. Override deliberately if you know what you are doing.
const HOST = process.env.SSF_HOST || '127.0.0.1';
const QUIET = process.env.SSF_QUIET === '1';

const routes = { ...auth, ...transactions, ...imports, ...simplefin, ...accounts, ...planning, ...reports, ...settings };

/** Reachable while the app is locked — everything else is not. */
const OPEN_ROUTES = new Set([
  'GET /api/auth/status',
  'POST /api/auth/setup',
  'POST /api/auth/unlock',
  'POST /api/auth/lock',
  'GET /api/health',
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...securityHeaders(),
  });
  res.end(payload);
}

function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.slice(1));
  const target = path.join(PUBLIC_DIR, rel);
  // Never serve outside public/ — path traversal guard.
  if (!target.startsWith(PUBLIC_DIR + path.sep) && target !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(target, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(target)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      ...securityHeaders(),
    });
    res.end(data);
  });
}

export const server = http.createServer(async (req, res) => {
  const started = process.hrtime.bigint();
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const key = `${req.method} ${url.pathname}`;
  let status = 200;

  try {
    if (url.pathname.startsWith('/api/')) {
      const bucket = `${routeClass(req.method, url.pathname)}:${req.socket.remoteAddress || 'local'}`;
      const allowed = limiter.check(bucket);
      if (!allowed.ok) {
        status = 429;
        res.setHeader('retry-after', String(allowed.retryAfter));
        return json(res, status, {
          error: `Too many requests. Try again in ${allowed.retryAfter}s.`,
          retryAfter: allowed.retryAfter,
        });
      }
      if (!originAllowed(req)) {
        status = 403;
        return json(res, status, { error: `Requests from other sites are refused. Open the app at http://localhost:${server.address()?.port || PORT}` });
      }
      if (req.method !== 'GET' && !csrfOk(req)) {
        status = 403;
        return json(res, status, { error: 'Missing or invalid CSRF token. Reload the page.' });
      }
      const handler = routes[key];
      if (!handler) {
        status = 404;
        return json(res, status, { error: `No route for ${key}` });
      }
      // Everything except the auth handshake and the health probe needs an
      // unlocked vault and a live session.
      if (!OPEN_ROUTES.has(key) && !authorized(req)) {
        status = 401;
        return json(res, status, { error: 'Locked. Unlock with your passphrase to continue.', locked: true });
      }
      const body = await handler(req, url, res);
      return json(res, status, body);
    }

    if (req.method !== 'GET') {
      status = 405;
      return json(res, status, { error: 'Method not allowed' });
    }
    return serveStatic(req, res, url.pathname);
  } catch (err) {
    status = Number.isInteger(err.status) ? err.status : 500;
    // A 500 is our bug and deserves a stack; a 4xx is the caller's and does not.
    if (status >= 500) console.error(`[api] ${key}: ${err.stack || err.message}`);
    return json(res, status, { error: err.message || 'Internal error' });
  } finally {
    // A dashboard build can auto-queue cleanup decisions, which marks the
    // store dirty on what was nominally a read. Persist it either way.
    try {
      store.flush();
    } catch (err) {
      console.error(`[store] flush failed: ${err.message}`);
    }
    if (!QUIET) {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      if (status >= 400 || ms > 100) {
        console.log(`[${status}] ${key} ${ms.toFixed(1)}ms`);
      }
    }
  }
});

/**
 * Writes are batched behind a dirty flag, so an abrupt exit between a mutation
 * and its flush used to lose it. Stop listening, flush, then go.
 */
let shuttingDown = false;

// Two servers on one folder overwrite each other's saves, so each says where
// it is and the next one asks. A crash leaves the note behind; nobody
// answering at that address is how the next one knows.
const RUNNING = path.join(DATA_DIR, 'running.json');
async function alreadyRunning() {
  try {
    const { url, instance } = JSON.parse(fs.readFileSync(RUNNING, 'utf8'));
    const health = await (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) })).json();
    return health.instance === instance ? url : null;
  } catch {
    return null;
  }
}
function forgetRunning() {
  try {
    if (JSON.parse(fs.readFileSync(RUNNING, 'utf8')).instance === INSTANCE) fs.rmSync(RUNNING);
  } catch { /* never written, or someone else's */ }
}
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[ssf] ${signal} — finishing up`);
  scheduler.stop();
  notifier.stop();
  forgetRunning();
  server.close(() => {
    try {
      const wrote = store.flush();
      console.log(wrote ? '[ssf] pending changes saved' : '[ssf] nothing pending');
    } catch (err) {
      console.error(`[ssf] could not save on exit: ${err.message}`);
      process.exitCode = 1;
    }
    process.exit(process.exitCode ?? 0);
  });
  // Don't hang forever on a stuck connection.
  setTimeout(() => {
    try { store.flush(); } catch { /* already reported */ }
    process.exit(process.exitCode ?? 0);
  }, 5000).unref();
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => shutdown(signal));
}
process.on('beforeExit', () => {
  try { store.flush(); } catch { /* nothing more to do at this point */ }
});

// Importing this module from the tests must not open a port.
if (!process.env.SSF_NO_LISTEN) {
  const other = await alreadyRunning();
  if (other) {
    console.error(`Already running with this data, at ${other}. Use that one, or stop it first.`);
    process.exit(3);
  }
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE'
      ? `Port ${PORT} is being used by something else. Pick another: PORT=${PORT + 1} npm start`
      : `Could not start: ${err.message}`);
    process.exit(1);
  });
  // The Mac app holds this pipe open. If it goes away without saying so, the
  // server goes too, rather than running on unseen.
  if (process.env.SSF_STOP_WITH_STDIN === '1') process.stdin.on('end', () => shutdown('the app has closed')).resume();
  server.listen(PORT, HOST, () => {
    const bound = server.address().port;
    const at = HOST === '0.0.0.0' ? '127.0.0.1' : HOST.includes(':') ? `[${HOST}]` : HOST;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    writeFileSecure(RUNNING, JSON.stringify({ url: `http://${at}:${bound}`, instance: INSTANCE }));
    const txns = store.transactions;
    const range = txns.length
      ? ` (${txns.length} transactions, ${txns[0].date} → ${txns[txns.length - 1].date})`
      : ' (no data yet — import a CSV or OFX file)';
    console.log(`stupid simple financials — ${MODE} mode${range}`);
    console.log(`  http://${HOST}:${bound}   as of ${today()}`);
    const m = vault.mode();
    if (!m) console.log('  not set up yet — open the page to choose how your data is protected');
    else if (m === MODES.PASSPHRASE) console.log(`  encrypted · passphrase required · locks after ${LOCK_MINUTES} min idle`);
    else console.log('  encrypted with a local key · no passphrase set, so anything running as you can read it');
    if (store.recovery) console.log(`  RECOVERED: ${store.recovery.quarantined} was damaged — see the banner in the app`);
    scheduler.start();
    notifier.start();
    if (scheduler.enabled()) console.log(`  background sync every ${SYNC_EVERY_MINUTES} minutes`);
    if ((store.settings.notifyChannel || 'off') !== 'off') {
      console.log(`  notifying by ${store.settings.notifyChannel} with the page closed`);
    }
  });
}

// `notifier` is exported for the tests, which need to assert that delivery
// does not depend on a bank provider being connected.
export { store, notifier, scheduler };
