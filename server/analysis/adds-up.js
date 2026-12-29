// Do the transactions add up to the bank's own balance?
//
// Many bank files give the balance after every row. That is the bank's own
// answer to whether anything is missing or was read wrong: each day's rows
// have to move yesterday's balance to today's. What each file shows is kept
// on the account as stretches of days, {from, to, open, close}, so two files
// that leave something out between them are found too, to the cent.
//
// A Quicken file gives one balance, at its end, so one alone proves nothing:
// its stretches (`by: 'ofx'`) are held against the next file's. `loose` is
// what its last day came to, which its balance may or may not count yet, and
// `seen` that two balances were joined into one stretch.

import { addDays, dateText, diffDays, fmtMoney, hashId, monthKey, round2 } from '../util.js';

const same = (a, b) => Math.abs(a - b) < 0.005;
const cents = (rows) => Math.round(rows.reduce((s, r) => s + r.amount * 100, 0)) / 100;

/** Days in order, each day's rows joined to it, following `open` from the first. */
function follow(days, open) {
  const lost = { list: [], bad: Infinity };
  const out = [];
  let bad = 0;
  let loose = 0; // rows since the last balance, on days that gave none
  let now = { from: days[0].date, to: null, open, close: open };
  for (const d of days) {
    if (!d.balances.length) { loose = round2(loose + d.sum); continue; }
    // Any of the day's balances will do: banks don't agree on the order rows
    // go in within a day.
    const fits = (end) => d.balances.some((b) => same(b, end));
    const end = round2(now.close + loose + d.sum);
    if (!fits(end)) {
      // Chase leaves the balance off a charge that hasn't settled, because it
      // isn't in the balance yet. What's known stops at the day before.
      if (loose || d.settled !== d.sum) {
        if (!now.to || !fits(now.close + d.settled) || diffDays(days.at(-1).date, d.date) > 7) return lost;
        break;
      }
      bad++;
      out.push(now);
      now = { from: d.date, to: null, open: round2(d.last - d.sum), close: d.last };
    } else now.close = end;
    now.to = d.date;
    loose = 0;
  }
  out.push(now);
  return { list: out, bad };
}

/** A day put down out of order leaves two breaks that cancel out: nothing is missing. */
function settle(list) {
  const out = [...list];
  for (let i = 0; i < out.length; i++) {
    for (let j = out.length - 1; j > i + 1; j--) {
      const between = out.slice(i + 1, j).reduce((s, x) => round2(s + x.close - x.open), 0);
      if (!same(out[i].close + between, out[j].open)) continue;
      out.splice(i, j - i + 1, { from: out[i].from, to: out[j].to, open: out[i].open, close: out[j].close });
      break;
    }
  }
  return out;
}

/**
 * What a file's balance column shows.
 * @param {Array<{date, amount, balance}>} rows in the file's order, spending negative
 * @returns {{list: Array, owed: boolean}|null} null when the column can't be followed
 */
export function readBalances(rows) {
  if (!rows.some((r) => r.balance != null)) return null;
  const newestFirst = rows[0].date >= rows[rows.length - 1].date;
  const byDay = new Map();
  for (const r of newestFirst ? [...rows].reverse() : rows) {
    if (!byDay.has(r.date)) byDay.set(r.date, []);
    byDay.get(r.date).push(r);
  }
  const dates = [...byDay.keys()].sort();
  if (!byDay.get(dates[0]).some((r) => r.balance != null)) return null;

  // On a card the column is what you owe, which goes up as money goes out.
  const tryAs = (sign) => {
    const days = dates.map((date) => {
      const list = byDay.get(date);
      const balances = list.filter((r) => r.balance != null).map((r) => round2(sign * r.balance));
      return { date, list, sum: cents(list), settled: cents(list.filter((r) => r.balance != null)), balances, last: balances.at(-1) };
    });
    // Start from the first day whose own rows agree with its balances.
    for (let i = 0; i < Math.min(days.length, 4); i++) {
      const first = days[i];
      const opens = new Set(first.list.filter((r) => r.balance != null).map((r) => round2(sign * r.balance - r.amount)));
      const fits = [...opens].filter((o) => first.balances.some((b) => same(b, o + first.sum))).slice(0, 8);
      const tries = fits.map((o) => follow(days.slice(i), o)).sort((a, b) => a.bad - b.bad);
      if (tries.length) return { ...tries[0], bad: tries[0].bad + i };
    }
    return null;
  };
  let best = tryAs(1);
  let owed = false;
  if (!best || best.bad) {
    const other = tryAs(-1);
    if (other && (!best || other.bad < best.bad)) { best = other; owed = true; }
  }
  if (!best || best.bad === Infinity) return null;
  // A break or two is something missing. Many mean the column isn't a balance
  // that can be followed, and it's better to say nothing than to cry wolf.
  if (best.bad && (dates.length < 4 || best.bad > Math.max(2, dates.length * 0.2))) return null;
  return { list: settle(best.list), owed };
}

/** What an account's files show, with one more added. Where two overlap, they become one. */
export function joinBalances(had = [], added = []) {
  let list = [...had];
  for (const n of added) {
    let now = { ...n };
    const apart = [];
    for (const o of list) {
      if (o.from > now.to || o.to < now.from) { apart.push(o); continue; }
      const first = o.from < now.from ? o : now;
      const last = o.to > now.to ? o : now;
      now = {
        from: first.from,
        open: first.open,
        to: last.to,
        close: last.close,
        ...(o.by || now.by ? {
          by: o.by === now.by ? o.by : 'both',
          loose: [first.loose?.[0] || 0, last.loose?.[1] || 0],
          seen: !!(o.seen || now.seen || o.by !== now.by || o.to !== now.to || !same(o.close, now.close)),
        } : {}),
      };
    }
    list = [...apart, now].sort((a, b) => (a.from < b.from ? -1 : 1));
  }
  return list.slice(-40);
}

/**
 * Hold an account's rows against the balances its files gave.
 * @param {Array} rows every row of the account, as the bank sent them
 * @returns {{ok, from, to, balance, count, problems: Array<{from, to, off}>}|null}
 *   off is how much further the balance moved than the rows say: below zero,
 *   money left that isn't listed. null when there is nothing to go by, or
 *   nothing that can be relied on.
 */
export function addsUp(rows, list) {
  if (!list?.length) return null;
  const sum = (from, to) => cents(rows.filter((t) => t.date >= from && t.date <= to));
  const found = [];
  let agreed = 0; // times two balances met
  const hold = (a, b, p, [m1, m2]) => {
    if ([0, m1, -m2, m1 - m2].some((x) => same(p.off, x))) { if (a !== b || !a.by || a.seen) agreed++; return; }
    found.push({ ...p, how: (a.by || 'csv') === (b.by || 'csv') ? a.by || 'csv' : 'both' });
  };
  list.forEach((x, i) => {
    hold(x, x, { from: x.from, to: x.to, off: round2(x.close - x.open - sum(x.from, x.to)) }, x.loose || [0, 0]);
    const next = list[i + 1];
    if (!next) return;
    const gone = round2(next.open - x.close - (addDays(x.to, 1) < next.from ? sum(addDays(x.to, 1), addDays(next.from, -1)) : 0));
    hold(x, next, { from: x.to, to: next.from, off: gone }, [x.loose?.[1] || 0, next.loose?.[0] || 0]);
  });
  const from = list[0].from;
  const { to, close } = list.at(-1);
  const inside = rows.filter((t) => t.date >= from && t.date <= to);
  // A connection, or another kind of file, dates rows its own way, so a
  // difference there says nothing about what is missing. Nor does a Quicken
  // file's until its bank's balances have met once: some count what is still
  // on its way.
  const problems = found
    .filter((p) => (p.how === 'csv' || (p.how === 'ofx' && agreed)) && rows.every((t) => t.date < p.from || t.date > p.to || t.source === p.how))
    .map(({ how, ...p }) => p);
  if (found.length ? !problems.length || inside.some((t) => !['csv', 'ofx'].includes(t.source)) : !agreed) return null;
  return { ok: !found.length, from, to, balance: close, count: inside.length, problems };
}

const when = (p, asOf) => (p.from === p.to ? `On ${dateText(p.from, asOf)}` : `Between ${dateText(p.from, asOf)} and ${dateText(p.to, asOf)}`);

/** One problem as a sentence. What's missing may be several rows, so it speaks of the balance. */
export const sayProblem = (p, asOf) => `${when(p, asOf)}, the bank's balance ${p.off < 0 ? 'fell' : 'rose'} ${fmtMoney(p.off)} more than the transactions here explain.`;

/** A flag for each account with something missing lately enough to change what the app says now. */
export function buildAddsUpAlerts(accounts, asOf) {
  const since = addDays(asOf, -100);
  const month = monthKey(asOf);
  return accounts.flatMap((a) => {
    const lately = (a.addsUp?.problems || []).filter((p) => p.to >= since);
    if (!lately.length) return [];
    const out = round2(lately.filter((p) => p.off < 0 && monthKey(p.to) === month).reduce((s, p) => s - p.off, 0));
    return [{
      id: hashId('missing_rows', a.id, lately.map((p) => `${p.from}:${p.off}`).join()),
      type: 'missing_rows',
      date: lately.at(-1).to,
      severity: 'warn',
      notify: false,
      title: `Something is missing from ${a.name}`,
      body: lately.slice(-3).map((p) => sayProblem(p, asOf)).join(' '),
      amount: round2(lately.reduce((s, p) => s + p.off, 0)),
      evidence: { account: a.id, name: a.name, from: lately[0].from, to: lately.at(-1).to, outThisMonth: out },
    }];
  });
}
