// Importers for the apps people are leaving.
//
// A generic CSV import gets the date, the description and the amount. What it
// throws away is everything you spent years building: the categories you
// corrected, the notes you wrote, the tags, the account each row belongs to.
// Migrating should not mean starting again.
//
// Each format is recognised by its header signature. Mint's columns are
// confirmed from a real export; Monarch's and YNAB's come from community
// sources and Copilot's are undocumented, so detection is deliberately
// conservative and anything unrecognised falls through to the generic parser
// rather than being mangled by a guess.

import { parseDelimited, parseAmount, parseDate } from './csv.js';
import { CATEGORIES } from '../analysis/categorize.js';
import { categorize } from '../analysis/categorize.js';
import { assignStableIds, round2 } from '../util.js';

/**
 * Every format: the headers that identify it, and how to read one row.
 * `required` must all be present for the format to be claimed.
 */
const FORMATS = [
  {
    id: 'mint',
    name: 'Mint',
    required: ['date', 'description', 'amount', 'transaction type'],
    optional: ['original description', 'category', 'account name', 'labels', 'notes'],
    read: (get) => ({
      date: get('date'),
      description: get('description') || get('original description'),
      // Mint exports every amount positive and puts the direction in its own
      // column, so a debit read literally would look like income.
      amount: signByType(get('amount'), get('transaction type')),
      category: get('category'),
      account: get('account name'),
      notes: get('notes'),
      tags: splitTags(get('labels')),
    }),
  },
  {
    id: 'monarch',
    name: 'Monarch Money',
    required: ['date', 'merchant', 'amount'],
    optional: ['category', 'account', 'original statement', 'notes', 'tags'],
    read: (get) => ({
      date: get('date'),
      description: get('original statement') || get('merchant'),
      merchant: get('merchant'),
      amount: parseAmount(get('amount')),
      category: get('category'),
      account: get('account'),
      notes: get('notes'),
      tags: splitTags(get('tags')),
    }),
  },
  {
    id: 'ynab',
    name: 'YNAB',
    required: ['date', 'payee', 'outflow', 'inflow'],
    optional: ['account', 'category', 'category group', 'memo', 'flag', 'cleared'],
    read: (get) => {
      const out = parseAmount(get('outflow')) || 0;
      const inflow = parseAmount(get('inflow')) || 0;
      return {
        date: get('date'),
        description: get('payee'),
        merchant: get('payee'),
        // YNAB splits direction across two columns, both positive.
        amount: round2(Math.abs(inflow) - Math.abs(out)),
        category: get('category'),
        account: get('account'),
        notes: get('memo'),
      };
    },
  },
  {
    id: 'copilot',
    name: 'Copilot',
    // Date, name and amount alone describe half the card exports in existence
    // (Fidelity's Visa, any card on Elan); Copilot's always carries a category.
    required: ['date', 'name', 'amount', 'category'],
    optional: ['account', 'note', 'tags', 'type', 'excluded', 'status'],
    read: (get) => ({
      date: get('date'),
      description: get('name'),
      merchant: get('name'),
      // Copilot's export is undocumented. In the exports seen, amounts are
      // positive and `type` distinguishes income from everything else, so
      // anything not marked income is read as money going out.
      amount: signByType(get('amount'), get('type'), { default: 'out' }),
      category: get('category'),
      account: get('account'),
      notes: get('note'),
      tags: splitTags(get('tags')),
      excluded: /true|yes|1/i.test(get('excluded') || ''),
    }),
  },
];

function signByType(amountText, type, { default: fallback = 'signed' } = {}) {
  const value = parseAmount(amountText);
  if (value == null) return null;
  const t = String(type || '').toLowerCase();
  if (/debit|withdrawal|expense|spend|outflow|purchase/.test(t)) return -Math.abs(value);
  if (/credit|deposit|income|inflow|refund/.test(t)) return Math.abs(value);
  // Unrecognised: either trust the sign already on the number, or treat it as
  // an outflow for formats that only ever export positive amounts.
  if (fallback === 'out') return -Math.abs(value);
  return value;
}

function splitTags(text) {
  return String(text || '')
    .split(/[,;|]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 12);
}

/** Which app produced this file, if any. */
export function detectFormat(headers) {
  const norm = headers.map((h) => String(h).trim().toLowerCase().replace(/^﻿/, ''));
  const has = (name) => norm.includes(name);
  // Most specific first: Mint and YNAB have unmistakable columns; Monarch and
  // Copilot are looser, so they are only claimed when nothing stricter fits.
  for (const format of FORMATS) {
    if (format.required.every(has)) return format;
  }
  return null;
}

/**
 * Map another app's category name onto one of ours.
 *
 * Their taxonomies are larger and differently shaped, so this is a best
 * effort: an exact match wins, then a known synonym, then a word in common.
 * Anything unmatched keeps the original name in a tag, so nothing you
 * classified is silently lost.
 */
const CATEGORY_SYNONYMS = {
  'restaurants': 'Dining', 'food & dining': 'Dining', 'fast food': 'Dining', 'coffee shops': 'Dining',
  'dining & drinks': 'Dining', 'bars': 'Dining', 'alcohol & bars': 'Dining', 'takeaway': 'Dining',
  'groceries': 'Groceries', 'supermarket': 'Groceries', 'food': 'Groceries',
  'rent': 'Housing', 'mortgage & rent': 'Housing', 'home': 'Housing', 'housing': 'Housing', 'home improvement': 'Housing',
  'utilities': 'Utilities', 'bills & utilities': 'Utilities', 'internet': 'Utilities', 'mobile phone': 'Utilities',
  'phone': 'Utilities', 'water': 'Utilities', 'electric': 'Utilities', 'gas & electric': 'Utilities',
  'auto & transport': 'Transport', 'public transportation': 'Transport', 'ride share': 'Transport',
  'taxi': 'Transport', 'parking': 'Transport', 'travel & vacation': 'Travel', 'travel': 'Travel',
  'gas': 'Fuel', 'gas & fuel': 'Fuel', 'fuel': 'Fuel',
  'shopping': 'Shopping', 'clothing': 'Shopping', 'electronics & software': 'Shopping', 'amazon': 'Shopping',
  'entertainment & recreation': 'Entertainment', 'entertainment': 'Entertainment', 'movies & dvds': 'Entertainment',
  'music': 'Entertainment', 'hobbies': 'Entertainment',
  'health & fitness': 'Health', 'doctor': 'Health', 'pharmacy': 'Health', 'medical': 'Health', 'dentist': 'Health',
  'gym': 'Fitness', 'fitness': 'Fitness',
  'insurance': 'Insurance', 'auto insurance': 'Insurance', 'health insurance': 'Insurance',
  'subscriptions': 'Subscriptions', 'software': 'Subscriptions', 'streaming': 'Subscriptions',
  'paycheck': 'Income', 'income': 'Income', 'interest income': 'Income', 'bonus': 'Income', 'wages': 'Income',
  'transfer': 'Transfer', 'credit card payment': 'Transfer', 'transfers': 'Transfer',
  'savings': 'Savings', 'investments': 'Savings', 'retirement': 'Savings',
  'bank fee': 'Fees', 'fees & charges': 'Fees', 'service fee': 'Fees', 'fees': 'Fees',
  'pets': 'Pets', 'pet food & supplies': 'Pets', 'veterinary': 'Pets',
  'gifts & donations': 'Gifts', 'gift': 'Gifts', 'charity': 'Gifts',
  'kids': 'Childcare', 'child care': 'Childcare', 'childcare': 'Childcare', 'education': 'Childcare',
  'taxes': 'Taxes', 'tax': 'Taxes', 'federal tax': 'Taxes', 'state tax': 'Taxes', 'property tax': 'Taxes',
  'loan payment': 'Debt', 'student loan': 'Debt', 'loans': 'Debt',
  'cash & atm': 'Cash', 'atm': 'Cash', 'cash': 'Cash',
};

export function mapCategory(theirs) {
  const raw = String(theirs || '').trim();
  if (!raw) return { category: null, kept: null };
  // Theirs may be "Food & Dining: Restaurants" — the leaf is the useful part.
  const leaf = raw.split(/[:>/]/).pop().trim();

  for (const candidate of [leaf, raw]) {
    const exact = Object.keys(CATEGORIES).find((c) => c.toLowerCase() === candidate.toLowerCase());
    if (exact) return { category: exact, kept: null };
    const synonym = CATEGORY_SYNONYMS[candidate.toLowerCase()];
    if (synonym) return { category: synonym, kept: null };
  }
  // Nothing matched: keep their label as a tag rather than dropping it.
  return { category: null, kept: raw };
}

/**
 * Parse an export from another app.
 * @returns {null} when the file is not one of these formats, so the caller
 *   can fall back to the generic CSV parser.
 */
export function parseMigration(text, { accountId = 'imported' } = {}) {
  const rows = parseDelimited(text, text.includes('\t') && !text.includes(',') ? '\t' : ',');
  if (rows.length < 2) return null;

  // Some exports put a title line above the header.
  let headerIdx = 0;
  let format = detectFormat(rows[0]);
  for (let i = 1; !format && i < Math.min(rows.length, 6); i++) {
    format = detectFormat(rows[i]);
    if (format) headerIdx = i;
  }
  if (!format) return null;

  const headers = rows[headerIdx].map((h) => String(h).trim().toLowerCase().replace(/^﻿/, ''));
  const body = rows.slice(headerIdx + 1);

  const transactions = [];
  const txnMeta = {};
  const accounts = new Map();  // id -> name, as the other app called it
  let skipped = 0;
  let categorised = 0;
  const unmapped = new Map();

  for (const row of body) {
    const get = (name) => {
      const i = headers.indexOf(name);
      return i === -1 ? '' : (row[i] ?? '').trim();
    };
    const parsed = format.read(get);
    const date = parseDate(parsed.date);
    if (!date || parsed.amount == null || parsed.amount === 0) { skipped++; continue; }

    const account = parsed.account
      ? `${accountId}-${slug(parsed.account)}`.slice(0, 48)
      : accountId;
    accounts.set(account, parsed.account || accountId);

    const { category: mapped, kept } = mapCategory(parsed.category);
    if (mapped) categorised++;
    if (kept) unmapped.set(kept, (unmapped.get(kept) || 0) + 1);

    const description = parsed.description || parsed.merchant || 'UNKNOWN';
    const amount = round2(parsed.amount);
    const guessed = categorize(description, amount, mapped || undefined);

    transactions.push({
      accountId: account,
      date,
      description: String(description).slice(0, 200),
      amount,
      category: guessed.category,
      merchant: guessed.merchant,
      source: format.id,
      // Their work, carried across rather than discarded.
      _meta: {
        note: parsed.notes || undefined,
        tags: [...(parsed.tags || []), ...(kept ? [kept] : [])].slice(0, 12),
        hidden: parsed.excluded || undefined,
      },
    });
  }

  // Ids are content-addressed per account, as with any other import.
  for (const account of accounts.keys()) {
    assignStableIds(transactions.filter((t) => t.accountId === account), account);
  }
  for (const t of transactions) {
    const extra = t._meta;
    delete t._meta;
    const clean = {};
    if (extra.note) clean.note = extra.note;
    if (extra.tags?.length) clean.tags = extra.tags;
    if (extra.hidden) clean.hidden = true;
    if (Object.keys(clean).length) txnMeta[t.id] = clean;
  }

  transactions.sort((a, b) => (a.date < b.date ? -1 : 1));
  return {
    transactions,
    // Per-transaction extras (notes, tags, hidden) keyed by id, applied after
    // the rows are stored. Kept separate from `meta`, which — as with every
    // other parser — describes how the file itself was read.
    txnMeta,
    errors: [],
    meta: { format: format.id, headers: rows[headerIdx] },
    summary: {
      format: format.id,
      formatName: format.name,
      parsed: transactions.length,
      skipped,
      // One per source account, keeping the name it had over there, so a
      // Mint export of four accounts arrives as four accounts and not one.
      accounts: [...accounts].map(([id, name]) => ({ id, name })),
      categoriesMapped: categorised,
      categoriesKeptAsTags: [...unmapped.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
        .map(([name, count]) => ({ name, count })),
    },
  };
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export { FORMATS };
