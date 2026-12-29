// Which account a file belongs to, when its name doesn't say.
//
// Citi's download is called after the dates it covers, so a second card's file
// looks just like the first's, and its purchases went into the first card's
// account. The rows can usually tell: a bank puts everything it has for the
// dates it covers into the file. So an account with purchases in those dates
// that the file lacks is another account, and one whose rows are all in the
// file is the same one. When the rows can't tell, the page asks.

const cents = (t) => `${t.date}|${Math.round(t.amount * 100)}`;

/**
 * @param {Array} existing  an account's rows
 * @param {Array} incoming  the file's rows
 * @returns {'same'|'other'|'unknown'}
 */
export function fits(existing, incoming) {
  if (!incoming.length) return 'unknown';
  const dates = incoming.map((t) => t.date).sort();
  const [from, to] = [dates[0], dates.at(-1)];
  const left = new Map();
  for (const t of incoming) left.set(cents(t), (left.get(cents(t)) || 0) + 1);
  let shared = 0;
  let missing = 0;
  for (const t of existing) {
    if (t.date < from || t.date > to || t.source === 'manual') continue;
    const n = left.get(cents(t)) || 0;
    if (n) { left.set(cents(t), n - 1); shared++; }
    // The first and last day can be cut partway through, by the download or
    // by a purchase that posted after it.
    else if (t.date > from && t.date < to) missing++;
  }
  if (shared && shared >= missing) return 'same';
  return missing >= 2 && missing > shared * 2 ? 'other' : 'unknown';
}

/**
 * @param {object} o
 * @param {string} o.label      the account's name as far as the file says: "Citi card"
 * @param {object} o.sniffed    {institution, accountType}, from the file's layout
 * @param {Array} o.accounts
 * @param {Array} o.transactions
 * @param {Array} o.incoming
 * @returns {{account?: object, unsure?: boolean, ask?: object}} an account to add to
 *   (`unsure` when nothing in the rows confirms it), a question, or neither
 *   when it's the first from this bank
 */
export function whichAccount({ label, sniffed = {}, accounts, transactions, incoming }) {
  const is = (name, what) => String(name || '').toLowerCase() === what.toLowerCase();
  const bank = String(sniffed.institution || '').toLowerCase();
  // Named by an earlier file that didn't say either, or chosen for one.
  const ours = (a) => a.bank === label || is(a.name, label) || is(a.originalName, label);
  // Or named by the person, after the bank: "Citi Double Cash".
  const theirs = (a) => bank && [a.name, a.originalName].some((n) => String(n || '').toLowerCase().includes(bank))
    && a.type === (sniffed.accountType || a.type);
  const could = accounts.filter((a) => ours(a) || theirs(a)).map((account) => ({
    account, fit: fits(transactions.filter((t) => t.accountId === account.id), incoming),
  }));
  if (!could.length) return {};
  const same = could.filter((c) => c.fit === 'same');
  if (same.length === 1) return { account: same[0].account };
  if (could.length === 1 && could[0].fit === 'unknown' && ours(could[0].account)) return { account: could[0].account, unsure: true };
  return {
    ask: {
      kind: sniffed.accountType === 'credit' ? 'card' : 'account',
      bank: sniffed.institution || null,
      // Every one of them has other purchases on the same days.
      other: could.every((c) => c.fit === 'other'),
      accounts: could.map((c) => ({ id: c.account.id, name: c.account.name })),
      suggested: nextName(label, accounts),
    },
  };
}

/**
 * The account already here with the card number in the file's name. "Citi 4821
 * old.csv" and "Citi 4821 new.csv" are one card, and made two. A number that
 * could be a year isn't one: "Citi Double Cash 2026" says nothing about which.
 */
export function sameNumber(label, sniffed = {}, accounts = []) {
  const digits = String(label || '').match(/··(\d{4})(?!\d)/)?.[1];
  if (!digits || /^(19|20)\d\d$/.test(digits)) return null;
  const bank = String(sniffed.institution || label).toLowerCase().split(' ')[0];
  const found = accounts.filter((a) => [a.name, a.originalName].some((n) => {
    const name = String(n || '').toLowerCase();
    return name.includes(`··${digits}`) && name.includes(bank);
  }) && (!sniffed.accountType || !a.type || a.type === 'imported' || a.type === sniffed.accountType));
  return found.length === 1 ? found[0] : null;
}

/** "Citi card 2", or the next number that isn't taken. */
export function nextName(label, accounts) {
  const taken = new Set(accounts.flatMap((a) => [a.name, a.originalName]).filter(Boolean).map((n) => n.toLowerCase()));
  let n = 2;
  while (taken.has(`${label} ${n}`.toLowerCase())) n++;
  return `${label} ${n}`;
}
