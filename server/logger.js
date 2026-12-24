// Structured logging.
//
// Free-text console lines are fine until someone reports a problem and the
// only record is "[api] POST /api/import: something". Levels, a request id
// and machine-readable output turn that into something answerable.
//
// Human-readable by default because this mostly runs in a terminal; set
// SSF_LOG_FORMAT=json when something is collecting it.

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const threshold = LEVELS[process.env.SSF_LOG_LEVEL] ?? (process.env.SSF_QUIET === '1' ? LEVELS.warn : LEVELS.info);
const asJson = process.env.SSF_LOG_FORMAT === 'json';

/** Never let a token or an access URL into a log line. */
function scrub(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/\/\/[^/@\s]*:[^/@\s]*@/g, '//***:***@')
    .replace(/access-(sandbox|development|production)-[A-Za-z0-9-]+/g, 'access-***');
}

function emit(level, message, fields = {}) {
  if (LEVELS[level] < threshold) return;
  const clean = {};
  for (const [k, v] of Object.entries(fields)) clean[k] = scrub(v);

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), level, msg: scrub(message), ...clean })}\n`);
    return;
  }
  const extras = Object.entries(clean).map(([k, v]) => `${k}=${v}`).join(' ');
  const line = `${level === 'info' ? '' : `[${level}] `}${scrub(message)}${extras ? ` ${extras}` : ''}`;
  (level === 'error' || level === 'warn' ? console.error : console.log)(line);
}

export const log = {
  debug: (m, f) => emit('debug', m, f),
  info: (m, f) => emit('info', m, f),
  warn: (m, f) => emit('warn', m, f),
  error: (m, f) => emit('error', m, f),
  /** A short id so the lines belonging to one request can be found together. */
  requestId: () => Math.random().toString(36).slice(2, 8),
};
