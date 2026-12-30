// Everything you've told the app, in words, so that it can be seen and taken
// back. Each answer used to be out of reach once its Undo was gone: a wrong
// "always Dining", or a check called rent that wasn't, stayed for good.

import { fmtMoney } from '../util.js';
import { readableName } from './categorize.js';

/**
 * @param {object} state  the books: rules, people, moves, cards, notBills, aliases, accounts
 * @param {Array} transactions  with those applied
 * @param {Map} names  merchant -> the name it is shown under
 * @returns {Array<{kind, key, what, said, count}>} `count` is how many rows it decides
 */
export function whatYouSaid(state, transactions, names = new Map()) {
  const by = new Map();
  for (const t of transactions) if (t.categorySource) by.set(t.categorySource, (by.get(t.categorySource) || 0) + 1);
  const called = (m) => names.get(m) || readableName(m);
  const account = (id) => state.accounts.find((a) => a.id === id)?.name;
  const out = [];

  for (const r of state.rules || []) {
    const shop = r.field === 'merchant' && [...names.keys()].find((m) => m.toUpperCase() === String(r.match).toUpperCase());
    out.push({
      kind: 'rule', key: r.id, count: by.get(`rule:${r.id}`) || 0,
      what: shop ? called(shop) : r.field === 'merchant' ? readableName(r.match) : `Anything with "${r.match}"`,
      said: `always ${r.category}`,
    });
  }
  for (const [key, category] of Object.entries(state.people || {})) {
    const check = key.match(/^Check for ([\d,]+(?:\.\d+)?)$/);
    const amount = check && Number(check[1].replace(/,/g, ''));
    const app = key.match(/^\((.+)\)$/);
    const from = key.startsWith('from:') && key.slice(5);
    const bill = key.startsWith('bill:') && key.slice(5);
    out.push({
      kind: check || bill ? 'check' : 'person', key, count: 0,
      what: check ? `Check for ${fmtMoney(amount, amount % 1 !== 0)}` : bill ? called(bill) : app ? `${app[1]} payments` : from ? `Money from ${from.startsWith('(') ? from.slice(1, -1) : readableName(from)}` : `Money to ${readableName(key)}`,
      said: from ? (category === 'Transfer' ? 'not income' : category === 'Income' ? 'counted as Income' : `paying you back for ${category}`) : category === 'Transfer' ? 'not spending' : `counted as ${category}`,
    });
  }
  for (const [key, mine] of Object.entries(state.moves || {})) {
    const [from, , to] = key.split('|');
    if (!account(from) || !account(to)) continue; // an account since removed
    out.push({ kind: 'move', key, count: 0, what: `${account(from)} to ${account(to)}`, said: mine ? 'your own money moving' : 'two separate things' });
  }
  for (const m of Object.keys(state.cards || {})) out.push({ kind: 'card', key: m, count: transactions.filter((t) => t.categorySource === 'card' && (t.aliasOf || t.merchant) === m).length, what: called(m), said: 'its bill counts as spending' });
  for (const m of Object.keys(state.notBills || {})) out.push({ kind: 'bill', key: m, count: 0, what: called(m), said: 'not a bill' });

  const mine = new Map();
  for (const [bank, name] of Object.entries(state.aliases || {})) mine.set(name, [...(mine.get(name) || []), bank]);
  for (const [name, banks] of mine) {
    out.push({ kind: 'name', key: name, count: 0, what: name, said: `your name for ${banks.length > 2 ? `${banks.length} shops` : banks.map((b) => `"${b}"`).join(' and ')}` });
  }
  return out;
}
