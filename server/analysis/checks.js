// Checks: "CHECK 1042", "Check Paid #1042".
//
// The bank says a number and an amount, never who it was to. A check for the
// same amount month after month is a bill, most often the rent; as one
// merchant called "Check" it was read as a subscription, and $1,850 of rent
// as spending on extras. One that repeats is named for its amount, counted as
// Housing when it is rent-sized, and asked about once.

const CHECK = /^(PAPER )?(CHECK|CHK)( PAID)?\s*(#|NO\.?)?\s*\d*\s*$/i;
/** Below this a repeating check could be anything, so it isn't guessed at. */
export const RENT_SIZED = 400;

const isCheck = (t) => t.amount < 0 && CHECK.test(String(t.description || ''));
const cents = (t) => Math.round(-t.amount * 100);

/** Checks of one amount, about one a month in two months or more, get a name of their own. */
export function nameChecks(transactions) {
  const by = new Map();
  for (const t of transactions) {
    if (!isCheck(t)) continue;
    const g = by.get(cents(t)) || { count: 0, months: new Set() };
    g.count++;
    g.months.add(t.date.slice(0, 7));
    by.set(cents(t), g);
  }
  // The 1st and the 31st can share a month, so one more than the months is still monthly.
  const steady = new Set([...by].filter(([, g]) => g.months.size >= 2 && g.count <= g.months.size + 1).map(([c]) => c));
  if (!steady.size) return transactions;
  return transactions.map((t) => {
    if (!isCheck(t) || !steady.has(cents(t))) return t;
    const amount = (cents(t) / 100).toLocaleString('en-US', { minimumFractionDigits: cents(t) % 100 ? 2 : 0 });
    const guess = t.category === 'Other' && -t.amount >= RENT_SIZED;
    return { ...t, check: true, merchant: `Check for ${amount}`, ...(guess ? { category: 'Housing', categorySource: 'check' } : {}) };
  });
}

/** What you said a repeating check is for. A rule, or a category you chose for the row, wins. */
export function applyChecks(transactions, answers = {}) {
  return transactions.map((t) => {
    const said = t.categorySource === 'check' && answers[t.merchant];
    return said && said !== t.category ? { ...t, category: said } : t;
  });
}

/** Repeating checks still counted on a guess, dearest first. */
export function checksToAsk(transactions, answers = {}) {
  const ask = new Map();
  for (const t of transactions) {
    if (t.categorySource !== 'check' || answers[t.merchant] || t.hidden || t.splitOf) continue;
    const cur = ask.get(t.merchant) || { key: t.merchant, amount: -t.amount, count: 0, last: t.date };
    cur.count++;
    if (t.date > cur.last) cur.last = t.date;
    ask.set(t.merchant, cur);
  }
  return [...ask.values()].sort((a, b) => b.amount - a.amount);
}
