// Cross-source duplicate detection.
//
// Content-addressed ids already make re-importing the *same* export idempotent,
// and they deliberately keep genuine same-day double-bills apart. What they
// cannot catch is the same transaction arriving from a different source: a CSV
// and an OFX export of one account describe identical activity in different
// words and post it on dates that can differ by a day or two.
//
// Left alone that silently doubles your spending and, worse, manufactures
// fake `duplicate_charge` alerts out of real single charges. So rows that look
// like something already present from another source are held back by default
// — reported, never discarded quietly, and importable anyway on request.

import { normalizeMerchant, plainLine } from '../util.js';

const DATE_WINDOW_DAYS = 2;

function dayNumber(iso) {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);
}

/** Do two merchant strings plausibly name the same business? */
export function merchantsMatch(a, b) {
  const x = normalizeMerchant(plainLine(a));
  const y = normalizeMerchant(plainLine(b));
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.startsWith(y) || y.startsWith(x)) return true;
  // "AMAZON COM" vs "AMAZON MKTPLACE" — same brand, different descriptor tail.
  const [fx] = x.split(' ');
  const [fy] = y.split(' ');
  return fx.length >= 4 && fx === fy;
}

/**
 * @param {Array} existing  transactions already stored
 * @param {Array} incoming  parsed rows about to be added
 * @returns {{duplicates: Array, unique: Array}} duplicates carry the match they hit
 */
export function findNearDuplicates(existing, incoming, { crossSourceOnly = false } = {}) {
  const known = new Set(existing.map((t) => t.id));

  // Index what we already have by amount, so each incoming row compares
  // against a handful of candidates rather than the whole history.
  const byAmount = new Map();
  for (const t of existing) {
    const cents = Math.round(Math.abs(t.amount) * 100);
    if (!byAmount.has(cents)) byAmount.set(cents, []);
    byAmount.get(cents).push(t);
  }

  const duplicates = [];
  const unique = [];
  for (const row of incoming) {
    if (known.has(row.id)) { unique.push(row); continue; } // exact re-import; handled by id

    const cents = Math.round(Math.abs(row.amount) * 100);
    const candidates = byAmount.get(cents) || [];
    const day = dayNumber(row.date);

    const match = candidates.find((t) => {
      if (Math.sign(t.amount) !== Math.sign(row.amount)) return false;
      // Same source and account is the one case ids already model correctly:
      // two such rows are a real double-bill, not an import artefact.
      if (t.accountId === row.accountId && t.source === row.source) return false;
      // Automatic syncs compare only against other sources. Within one source,
      // the same amount at the same merchant on two accounts two days apart is
      // far more likely to be two real purchases than one duplicated row.
      if (crossSourceOnly && t.source === row.source) return false;
      if (Math.abs(dayNumber(t.date) - day) > DATE_WINDOW_DAYS) return false;
      return merchantsMatch(t.description, row.description);
    });

    if (match) {
      duplicates.push({
        incoming: row,
        existing: { id: match.id, date: match.date, description: match.description, source: match.source, accountId: match.accountId },
        reason: match.date === row.date
          ? 'same amount and merchant, already present from another source'
          : `same amount and merchant, posted ${match.date} in ${match.source || 'an earlier import'}`,
      });
    } else {
      unique.push(row);
    }
  }
  return { duplicates, unique };
}
