// Learning from corrections.
//
// Categorization has been a fixed list of rules plus whatever the user fixes
// by hand, and the hand-fixing never compounded: correcting the same merchant
// for the twelfth month running taught the app nothing.
//
// Two things change that. Corrections are counted per merchant, and once the
// same answer comes back consistently it becomes a rule — a visible, listed,
// removable rule, not a hidden model. And for rows that landed in Other, the
// words in the description are scored against the words in everything already
// categorized, which is enough to make a decent suggestion without a model
// file or a network call.

import { CATEGORIES, isTransfer } from './categorize.js';
import { normalizeMerchant, plainLine } from '../util.js';

const PROMOTE_AFTER = 2;     // same answer twice is a pattern, not a slip
const MIN_TOKEN_LENGTH = 3;
const MIN_CONFIDENCE = 0.55;
const MIN_EVIDENCE = 2;      // informative words needed before guessing
const EXCLUSIVE_USES = 3;    // ...unless one word is this telling on its own

/** Words too common to carry meaning. */
const STOP = new Set([
  'the', 'and', 'for', 'inc', 'llc', 'ltd', 'com', 'co', 'card', 'payment', 'purchase',
  'pos', 'debit', 'credit', 'online', 'store', 'shop', 'www', 'http', 'https',
]);

export function tokenize(text) {
  return plainLine(text)
    .toUpperCase()
    .split(/[^A-Z0-9&']+/)
    .filter((w) => w.length >= MIN_TOKEN_LENGTH && !STOP.has(w.toLowerCase()) && !/^\d+$/.test(w));
}

/**
 * Record that the user moved a transaction to a category.
 * @param {object} corrections  merchant -> {category: count}
 */
export function recordCorrection(corrections, merchant, category) {
  const key = normalizeMerchant(merchant);
  if (!key || !CATEGORIES[category]) return corrections;
  const forMerchant = corrections[key] || (corrections[key] = {});
  forMerchant[category] = (forMerchant[category] || 0) + 1;
  return corrections;
}

/**
 * Merchants corrected to the same category often enough to be worth a rule.
 * A merchant the user keeps changing their mind about is left alone.
 */
export function promotable(corrections, existingRules = [], minCount = PROMOTE_AFTER) {
  const already = new Set(existingRules.map((r) => String(r.match).toUpperCase()));
  const out = [];

  for (const [merchant, counts] of Object.entries(corrections || {})) {
    if (already.has(merchant.toUpperCase())) continue;
    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const [category, count] = entries[0];
    if (count < minCount) continue;
    const total = entries.reduce((t, [, n]) => t + n, 0);
    // Consistency matters as much as volume: three corrections split two ways
    // is not a decision.
    if (count / total < 0.75) continue;
    out.push({ merchant, category, count, total, confidence: round(count / total) });
  }
  return out.sort((a, b) => b.count - a.count);
}

/**
 * Build a picture of which words go with which category, from the rows the
 * user has already accepted or corrected.
 */
export function buildKnowledge(transactions) {
  const tokenCategory = new Map();     // token -> Map(category -> count)
  const categoryTotals = new Map();    // category -> number of rows
  const categoryTokens = new Map();    // category -> total token occurrences
  let documents = 0;

  for (const t of transactions) {
    if (!t.category || t.category === 'Other' || isTransfer(t.category)) continue;
    documents++;
    categoryTotals.set(t.category, (categoryTotals.get(t.category) || 0) + 1);
    const tokens = new Set(tokenize(t.description));
    categoryTokens.set(t.category, (categoryTokens.get(t.category) || 0) + tokens.size);
    for (const token of tokens) {
      let row = tokenCategory.get(token);
      if (!row) tokenCategory.set(token, (row = new Map()));
      row.set(t.category, (row.get(t.category) || 0) + 1);
    }
  }
  return { tokenCategory, categoryTotals, categoryTokens, vocabulary: tokenCategory.size, documents };
}

/**
 * Suggest a category for an unrecognised description.
 *
 * Naive Bayes over the words, which is old, cheap and well suited to short
 * merchant strings. It returns null rather than guessing when the evidence is
 * thin — a wrong category entered confidently is worse than none.
 */
export function suggest(description, knowledge) {
  const { tokenCategory, categoryTotals, documents } = knowledge;
  if (!documents) return null;
  const tokens = [...new Set(tokenize(description))].filter((t) => tokenCategory.has(t));
  if (!tokens.length) return null;

  // How telling is each word? One that turns up across many merchants —
  // "USA", "LTD", a city name — says almost nothing, and without this a
  // single incidental match produces a confident wrong answer. ("UNIQLO USA"
  // was being called a subscription purely because "SPOTIFY USA" exists.)
  const weighted = tokens.map((token) => {
    const row = tokenCategory.get(token);
    const uses = [...row.values()].reduce((t, n) => t + n, 0);
    const spread = row.size; // how many categories this word turns up in
    return { token, row, uses, spread, weight: Math.log(1 + documents / uses) / Math.max(1, spread) };
  }).filter((t) => t.weight > 0.3);

  if (!weighted.length) return null;

  // Thin evidence is no evidence. Either several informative words agree, or
  // one word is both common enough and exclusive enough to stand alone.
  const standalone = weighted.find((t) => t.spread === 1 && t.uses >= EXCLUSIVE_USES);
  if (weighted.length < MIN_EVIDENCE && !standalone) return null;

  // Multinomial naive Bayes. Smoothing has to divide by the number of token
  // occurrences in the category, not the number of rows: dividing by rows
  // made a category with one example the cheapest explanation for anything,
  // so a single overdraft fee was outscoring three hundred subscriptions.
  const { categoryTokens, vocabulary } = knowledge;
  const scores = new Map();
  for (const [category, rows] of categoryTotals) {
    const tokensInCategory = categoryTokens.get(category) || 0;
    let score = Math.log(rows / documents);
    for (const { row, weight } of weighted) {
      const seen = row.get(category) || 0;
      score += weight * Math.log((seen + 1) / (tokensInCategory + vocabulary));
    }
    scores.set(category, score);
  }

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return null;

  const max = ranked[0][1];
  const expSum = ranked.reduce((t, [, s]) => t + Math.exp(s - max), 0);
  const confidence = 1 / expSum;
  if (confidence < MIN_CONFIDENCE) return null;

  return {
    category: ranked[0][0],
    confidence: round(confidence),
    basedOn: weighted.sort((a, b) => b.weight - a.weight).slice(0, 4).map((t) => t.token),
    runnerUp: ranked[1] ? ranked[1][0] : null,
  };
}

/**
 * What the app has learned, and what it would like to do about it.
 * @param {object} opts  `dismissed` merchants are never suggested again — being
 *   asked twice about something you already said no to is worse than silence.
 * @returns {{promotable, suggestions, uncategorized}}
 */
export function buildLearning(transactions, corrections = {}, rules = [], opts = {}) {
  const { dismissed = [], limit = 25 } = typeof opts === 'number' ? { limit: opts } : opts;
  const ignored = new Set(dismissed.map((m) => String(m).toUpperCase()));
  const knowledge = buildKnowledge(transactions);

  // Rows still sitting in Other, newest first — those are the ones worth
  // asking about.
  const unknown = transactions
    .filter((t) => t.category === 'Other')
    .sort((a, b) => (a.date < b.date ? 1 : -1));

  const byMerchant = new Map();
  for (const t of unknown) {
    const cur = byMerchant.get(t.merchant) || { merchant: t.merchant, count: 0, total: 0, example: t.description, last: t.date };
    cur.count++;
    cur.total = Math.round((cur.total + Math.abs(t.amount)) * 100) / 100;
    if (t.date > cur.last) cur.last = t.date;
    byMerchant.set(t.merchant, cur);
  }

  const suggestions = [...byMerchant.values()]
    .filter((m) => !ignored.has(String(m.merchant).toUpperCase()))
    .map((m) => ({ ...m, suggestion: suggest(m.example, knowledge) }))
    .filter((m) => m.suggestion)
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);

  return {
    promotable: promotable(corrections, rules).filter((p) => !ignored.has(p.merchant.toUpperCase())),
    suggestions,
    uncategorized: {
      merchants: byMerchant.size,
      transactions: unknown.length,
      total: Math.round([...byMerchant.values()].reduce((t, m) => t + m.total, 0) * 100) / 100,
    },
    learnedFrom: knowledge.documents,
  };
}

const round = (n) => Math.round(n * 100) / 100;
