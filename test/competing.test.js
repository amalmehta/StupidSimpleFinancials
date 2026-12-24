// The five things the paid apps had and this did not: migration from them,
// household sharing, separate profiles, currency conversion, learned
// categorization, and investment performance.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseMigration, detectFormat, mapCategory } from '../server/ingest/migrate.js';
import { Vault, MODES, ROLES } from '../server/vault.js';
import { Profiles, DEFAULT_PROFILE } from '../server/profiles.js';
import { convert, rateFor, setRate, convertTransactions, currencyCoverage, fetchRates } from '../server/currency.js';
import { buildKnowledge, suggest, recordCorrection, promotable, buildLearning } from '../server/analysis/learn.js';
import { buildPortfolio, classifyHolding } from '../server/analysis/portfolio.js';
import { buildNetWorth } from '../server/analysis/networth.js';
import { categorize } from '../server/analysis/categorize.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-compete-'));

// ----------------------------------------------------------- migration
const MINT = `"Date","Description","Original Description","Amount","Transaction Type","Category","Account Name","Labels","Notes"
"10/01/2026","Whole Foods","WHOLE FOODS MKT 10382","84.20","debit","Groceries","Chase Checking","shared","weekly shop"
"10/02/2026","Paycheck","ACH NORTHWIND","2665.40","credit","Paycheck","Chase Checking","",""
"10/03/2026","Netflix","NETFLIX.COM","17.99","debit","Movies & DVDs","Amex","",""`;

const YNAB = `"Account","Flag","Date","Payee","Category Group/Category","Category Group","Category","Memo","Outflow","Inflow","Cleared"
"Checking","","10/01/2026","Tesco","Everyday: Groceries","Everyday","Groceries","big shop","84.20","0.00","Cleared"
"Checking","","10/02/2026","Employer","Inflow: Ready to Assign","Inflow","Ready to Assign","","0.00","2665.40","Cleared"`;

const MONARCH = `Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags
2026-10-01,Whole Foods,Groceries,Chase Checking,WHOLE FOODS MKT 10382,weekly,-84.20,shared`;

const COPILOT = `date,name,amount,status,category,account,note,tags,type,excluded
2026-10-01,Whole Foods,84.20,posted,Groceries,Chase,weekly,shared,regular,false
2026-10-09,Refund,25.00,posted,Shopping,Chase,,,income,true`;

test('a Mint export keeps its direction, categories, notes and labels', () => {
  const r = parseMigration(MINT, { accountId: 'imp' });
  assert.equal(r.summary.format, 'mint');
  assert.equal(r.transactions.length, 3);

  const shop = r.transactions.find((t) => t.description.includes('Whole Foods'));
  assert.equal(shop.amount, -84.2, 'Mint exports every amount positive; the type column holds the sign');
  assert.equal(shop.category, 'Groceries');
  assert.equal(r.txnMeta[shop.id].note, 'weekly shop');
  assert.deepEqual(r.txnMeta[shop.id].tags, ['shared']);

  const pay = r.transactions.find((t) => t.description.includes('Paycheck'));
  assert.equal(pay.amount, 2665.4, 'a credit stays positive');

  // Their taxonomy mapped onto ours.
  assert.equal(r.transactions.find((t) => t.description.includes('Netflix')).category, 'Entertainment');
  assert.equal(r.summary.accounts.length, 2, 'one account per source account');
  assert.deepEqual(r.summary.accounts.map((a) => a.name).sort(), ['Amex', 'Chase Checking'],
    'and each keeps the name it had over there');
});

test('a YNAB export reads its two amount columns', () => {
  const r = parseMigration(YNAB, { accountId: 'imp' });
  assert.equal(r.summary.format, 'ynab');
  assert.equal(r.transactions[0].amount, -84.2, 'outflow');
  assert.equal(r.transactions[1].amount, 2665.4, 'inflow');
  assert.equal(r.txnMeta[r.transactions[0].id].note, 'big shop');
});

test('a Monarch export uses the original statement, not the cleaned merchant', () => {
  const r = parseMigration(MONARCH, { accountId: 'imp' });
  assert.equal(r.summary.format, 'monarch');
  assert.match(r.transactions[0].description, /WHOLE FOODS MKT/);
  assert.equal(r.transactions[0].amount, -84.2);
});

test('a Copilot export is read as outflow unless marked income', () => {
  const r = parseMigration(COPILOT, { accountId: 'imp' });
  assert.equal(r.summary.format, 'copilot');
  assert.equal(r.transactions[0].amount, -84.2, 'type "regular" is spending');
  assert.equal(r.transactions[1].amount, 25, 'type "income" is not');
  assert.equal(r.txnMeta[r.transactions[1].id].hidden, true, 'excluded rows stay excluded');
});

test('an unrecognised category is kept as a tag rather than dropped', () => {
  const r = parseMigration(YNAB, { accountId: 'imp' });
  const inflow = r.transactions[1];
  assert.ok(r.txnMeta[inflow.id].tags.includes('Ready to Assign'), 'years of classification are not thrown away');
  assert.ok(r.summary.categoriesKeptAsTags.some((c) => c.name === 'Ready to Assign'));
});

test('category mapping handles nesting and synonyms, and admits defeat', () => {
  assert.equal(mapCategory('Food & Dining: Restaurants').category, 'Dining');
  assert.equal(mapCategory('Movies & DVDs').category, 'Entertainment');
  assert.equal(mapCategory('Veterinary').category, 'Pets');
  assert.equal(mapCategory('Something Bespoke').category, null);
  assert.equal(mapCategory('Something Bespoke').kept, 'Something Bespoke');
});

test('an ordinary bank CSV is left to the generic parser', () => {
  assert.equal(parseMigration('Date,Description,Amount\n2026-01-01,X,-1'), null);
  assert.equal(detectFormat(['date', 'description', 'amount']), null);
});

// ----------------------------------------------------------- household
test('two people open the same books with their own passphrases', () => {
  const dir = tmp();
  try {
    const v = new Vault(dir);
    v.initialize({ mode: MODES.PASSPHRASE, passphrase: 'alice passphrase here', owner: 'Alice' });
    const key = v.key().toString('base64');
    v.addMember('Bob', 'bob has his own phrase');

    v.lock();
    assert.equal(v.unlock('bob has his own phrase').toString('base64'), key, 'same data key');
    assert.equal(v.whoami().name, 'Bob');

    v.lock();
    assert.equal(v.unlock('alice passphrase here').toString('base64'), key);
    assert.equal(v.whoami().name, 'Alice');
    assert.equal(v.whoami().role, ROLES.OWNER);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one member changing their passphrase does not lock the others out', () => {
  const dir = tmp();
  try {
    const v = new Vault(dir);
    v.initialize({ mode: MODES.PASSPHRASE, passphrase: 'alice passphrase here', owner: 'Alice' });
    v.addMember('Bob', 'bob has his own phrase');

    v.lock(); v.unlock('bob has his own phrase');
    v.changePassphrase('bob has his own phrase', 'bob changed it again');

    v.lock();
    assert.ok(v.unlock('alice passphrase here'), 'Alice is unaffected');
    v.lock();
    assert.ok(v.unlock('bob changed it again'), 'Bob has his new one');
    v.lock();
    assert.throws(() => v.unlock('bob has his own phrase'), /not correct/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removing a member revokes their access immediately', () => {
  const dir = tmp();
  try {
    const v = new Vault(dir);
    v.initialize({ mode: MODES.PASSPHRASE, passphrase: 'alice passphrase here', owner: 'Alice' });
    const bob = v.addMember('Bob', 'bob has his own phrase');
    v.removeMember(bob.id);
    v.lock();
    assert.throws(() => v.unlock('bob has his own phrase'), /not correct/);
    v.lock();
    assert.ok(v.unlock('alice passphrase here'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sharing is refused in the cases that would be unsafe or confusing', () => {
  const dir = tmp();
  try {
    const v = new Vault(dir);
    v.initialize({ mode: MODES.PASSPHRASE, passphrase: 'alice passphrase here', owner: 'Alice' });

    assert.throws(() => v.addMember('Carol', 'alice passphrase here'), /already in use/,
      'two members sharing a passphrase would be indistinguishable at unlock');
    assert.throws(() => v.addMember('', 'some other passphrase'), /name/);
    assert.throws(() => v.addMember('Dave', 'short'), /at least 8/);
    v.addMember('Bob', 'bob has his own phrase');
    assert.throws(() => v.addMember('bob', 'yet another passphrase'), /already a member/);

    const owner = v.members().find((m) => m.role === ROLES.OWNER);
    assert.throws(() => v.removeMember(owner.id), /owner cannot be removed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('you cannot grant access to a vault you cannot open', () => {
  const dir = tmp();
  try {
    const v = new Vault(dir);
    v.initialize({ mode: MODES.PASSPHRASE, passphrase: 'alice passphrase here', owner: 'Alice' });
    v.lock();
    assert.throws(() => v.addMember('Bob', 'bob has his own phrase'), /Unlock first/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('local mode says plainly that it has nothing to share', () => {
  const dir = tmp();
  try {
    const v = new Vault(dir);
    v.initialize({ mode: MODES.LOCAL });
    assert.throws(() => v.addMember('Bob', 'bob has his own phrase'), /needs a passphrase/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------- profiles
test('profiles are separate books with separate files', () => {
  const dir = tmp();
  try {
    const p = new Profiles(dir);
    assert.deepEqual(p.list().map((x) => x.id), [DEFAULT_PROFILE.id]);

    p.create('Business');
    assert.equal(p.fileFor('default', 'live'), 'state.json', 'the first profile keeps its original filename');
    assert.equal(p.fileFor('business', 'live'), 'state-business.json');

    p.switchTo('business');
    assert.equal(p.active().id, 'business');
    assert.throws(() => p.create('Business'), /already exists/);
    assert.throws(() => p.switchTo('nope'), /No such profile/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removing a profile keeps its data and falls back to the first', () => {
  const dir = tmp();
  try {
    const p = new Profiles(dir);
    p.create('Business');
    p.switchTo('business');
    fs.writeFileSync(path.join(dir, 'state-business.json'), '{}');

    const result = p.remove('business', 'live');
    assert.equal(result.dataKeptAt, 'state-business.json', 'a mistyped removal must not destroy records');
    assert.equal(p.active().id, DEFAULT_PROFILE.id);
    assert.throws(() => p.remove(DEFAULT_PROFILE.id, 'live'), /cannot be removed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------- currency
test('a transaction converts at the rate that applied on its date', () => {
  let rates = { base: 'USD' };
  setRate(rates, 'GBP', 'USD', 1.27, '2026-10-01');
  setRate(rates, 'GBP', 'USD', 1.31, '2026-10-20');
  assert.equal(rateFor('GBP', 'USD', rates, '2026-10-05'), 1.27, 'not today\'s rate');
  assert.equal(rateFor('GBP', 'USD', rates, '2026-10-21'), 1.31);
  assert.equal(convert(-50, 'GBP', 'USD', rates, '2026-10-05'), -63.5);
});

test('the inverse rate is derived rather than demanded', () => {
  const rates = setRate({ base: 'USD' }, 'GBP', 'USD', 1.25, '2026-10-01');
  assert.equal(rateFor('USD', 'GBP', rates, '2026-10-01'), 0.8);
});

test('a currency with no rate is reported, never guessed', () => {
  const rates = setRate({ base: 'USD' }, 'GBP', 'USD', 1.31, '2026-10-20');
  const txns = [
    { id: 'a', date: '2026-10-05', amount: -50, currency: 'GBP' },
    { id: 'b', date: '2026-10-06', amount: -40, currency: 'USD' },
    { id: 'c', date: '2026-10-07', amount: -1000, currency: 'JPY' },
  ];
  const { converted, unconvertible } = convertTransactions(txns, 'USD', rates);
  assert.equal(converted.length, 2);
  assert.equal(unconvertible.length, 1);
  assert.equal(unconvertible[0].currency, 'JPY');
  assert.equal(convert(-1000, 'JPY', 'USD', rates, '2026-10-07'), null);

  const coverage = currencyCoverage(txns, 'USD', rates);
  assert.equal(coverage.find((c) => c.currency === 'JPY').haveRate, false);
  assert.equal(coverage.find((c) => c.currency === 'GBP').haveRate, true);
});

test('changing the display currency does not relabel the history', async () => {
  const dir = tmp();
  const prev = process.env.SSF_DATA_DIR;
  process.env.SSF_DATA_DIR = dir;
  try {
    const vault = new Vault(dir);
    vault.initialize({ mode: MODES.LOCAL });
    const { Store } = await import(`../server/store.js?s=${Math.random()}`);
    const store = new Store('live', vault);
    store.addTransactions(
      [{ id: 't1', accountId: 'a', date: '2026-01-01', description: 'COFFEE', amount: -10, source: 'csv' }],
      { id: 'a', name: 'A' },
    );

    store.updateSettings({ currency: 'GBP' });
    // Those ten units were dollars. Switching the display must not turn them
    // into pounds — they become a foreign amount that needs a rate.
    assert.equal(store.state.transactions[0].currency, 'USD');
    const coverage = currencyCoverage(store.state.transactions, 'GBP', {});
    assert.equal(coverage.length, 1);
    assert.equal(coverage[0].currency, 'USD');
    assert.equal(coverage[0].haveRate, false);
    // Accounts too: a dollar balance must not be read as 4,183 pounds.
    assert.equal(store.state.accounts[0].currency, 'USD');
  } finally {
    if (prev === undefined) delete process.env.SSF_DATA_DIR; else process.env.SSF_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a foreign balance is converted, or left out and named', () => {
  const accounts = [
    { id: 'us', name: 'US Checking', kind: 'checking', balance: 1000, currency: 'USD' },
    { id: 'uk', name: 'UK Current', kind: 'checking', balance: 500, currency: 'GBP' },
    { id: 'jp', name: 'Tokyo account', kind: 'checking', balance: 90000, currency: 'JPY' },
  ];
  const rates = setRate({ base: 'USD' }, 'GBP', 'USD', 1.3, '2026-10-01');

  const nw = buildNetWorth(accounts, [], '2026-10-21', 12, { currency: 'USD', rates });
  // 1000 + (500 GBP at 1.3) = 1650. The yen account has no rate, so it is
  // named rather than added in as though it were 90,000 dollars.
  assert.equal(nw.net, 1650);
  assert.equal(nw.unknown.length, 1);
  assert.equal(nw.unknown[0].name, 'Tokyo account');
  assert.match(nw.unknown[0].reason, /JPY/);

  // Without a display currency the old behaviour stands, so nothing that
  // predates currency support changes underneath anyone.
  assert.equal(buildNetWorth(accounts, [], '2026-10-21').net, 91500);
});

test('a converted row remembers what it originally was', () => {
  const rates = setRate({ base: 'USD' }, 'GBP', 'USD', 1.3, '2026-10-01');
  const [row] = convertTransactions([{ id: 'a', date: '2026-10-05', amount: -50, currency: 'GBP' }], 'USD', rates).converted;
  assert.equal(row.amount, -65);
  assert.equal(row.originalAmount, -50);
  assert.equal(row.originalCurrency, 'GBP');
});

test('fetched rates are stored the way a foreign transaction needs them', async () => {
  const stub = async () => ({ ok: true, json: async () => ({ date: '2026-10-21', rates: { GBP: 0.8, EUR: 0.9 } }) });
  const rates = await fetchRates({ base: 'USD', symbols: ['GBP', 'EUR'], fetchImpl: stub });
  // The service quotes 1 USD = 0.8 GBP; converting a GBP charge needs the inverse.
  assert.equal(rates['GBP/USD']['2026-10-21'], 1.25);
  assert.equal(rateFor('GBP', 'USD', rates, '2026-10-21'), 1.25);
});

test('the rate service failing is reported, not swallowed', async () => {
  const failing = async () => { throw Object.assign(new Error('nope'), { name: 'TimeoutError' }); };
  await assert.rejects(() => fetchRates({ base: 'USD', symbols: ['GBP'], fetchImpl: failing }), /did not respond/);
});

// ------------------------------------------------------------- learning
function corpus() {
  const mk = (desc, cat) => {
    const c = categorize(desc, -10);
    return { id: desc, date: '2026-09-01', description: desc, amount: -10, category: cat || c.category, merchant: c.merchant };
  };
  const rows = [];
  for (let i = 0; i < 6; i++) {
    rows.push(mk(`SQ *BLUE BOTTLE COFFEE ${i}`), mk(`STARBUCKS STORE ${i}`), mk(`CHIPOTLE ${i}`));
    rows.push(mk(`WHOLE FOODS MKT ${i}`), mk(`TRADER JOES ${i}`));
    rows.push(mk(`NETFLIX.COM ${i}`), mk(`SPOTIFY USA ${i}`));
    rows.push(mk(`UNIQLO USA ${i}`, 'Shopping'));
    rows.push(mk(`OVERDRAFT FEE ${i}`));
  }
  return rows;
}

test('a merchant is suggested from the words it shares with known ones', () => {
  const k = buildKnowledge(corpus());
  assert.equal(suggest('WHOLE FOODS MARKET SAN FRANCISCO', k).category, 'Groceries');
  assert.equal(suggest('CHIPOTLE MEXICAN GRILL', k).category, 'Dining');
  assert.equal(suggest('NETFLIX.COM MONTHLY', k).category, 'Subscriptions');
});

test('a single incidental word is not enough to guess from', () => {
  const k = buildKnowledge(corpus());
  // "USA" appears in both SPOTIFY USA (Subscriptions) and UNIQLO USA
  // (Shopping). A naive model called UNIQLO a subscription on that alone.
  const s = suggest('UNIQLO USA', k);
  assert.ok(s === null || s.category === 'Shopping', `weak evidence must not produce a confident wrong answer (got ${s && s.category})`);
});

test('a rare category does not become the cheapest explanation for everything', () => {
  // One overdraft fee was outscoring hundreds of subscriptions because the
  // smoothing divided by rows rather than token occurrences.
  const k = buildKnowledge(corpus());
  assert.equal(suggest('SPOTIFY USA PREMIUM', k).category, 'Subscriptions');
});

test('an entirely unknown merchant gets no suggestion', () => {
  assert.equal(suggest('ZZZQX UNKNOWN VENDOR', buildKnowledge(corpus())), null);
});

test('corrections become a rule only once they are consistent', () => {
  let c = {};
  recordCorrection(c, 'HELIOSTAT MEDIA LLC', 'Subscriptions');
  assert.equal(promotable(c, []).length, 0, 'one correction is not a pattern');

  recordCorrection(c, 'HELIOSTAT MEDIA LLC', 'Subscriptions');
  const ready = promotable(c, []);
  assert.equal(ready.length, 1);
  assert.equal(ready[0].category, 'Subscriptions');

  // Somebody who keeps changing their mind is left alone.
  c = {};
  recordCorrection(c, 'FLIPFLOP CO', 'Dining');
  recordCorrection(c, 'FLIPFLOP CO', 'Shopping');
  recordCorrection(c, 'FLIPFLOP CO', 'Travel');
  assert.equal(promotable(c, []).length, 0);
});

test('a merchant that already has a rule is not proposed again', () => {
  const c = {};
  recordCorrection(c, 'HELIOSTAT MEDIA LLC', 'Subscriptions');
  recordCorrection(c, 'HELIOSTAT MEDIA LLC', 'Subscriptions');
  assert.equal(promotable(c, [{ match: 'HELIOSTAT MEDIA LLC', category: 'Subscriptions' }]).length, 0);
});

test('learning reports what is still uncategorized and what it costs', () => {
  const rows = [...corpus(), {
    id: 'u1', date: '2026-10-01', description: 'MYSTERY VENDOR', amount: -198,
    category: 'Other', merchant: 'MYSTERY VENDOR',
  }];
  const l = buildLearning(rows, {}, []);
  assert.equal(l.uncategorized.transactions, 1);
  assert.equal(l.uncategorized.total, 198);
  assert.ok(l.learnedFrom > 0);
});

// ----------------------------------------------------------- portfolio
const HOLDINGS = [
  { id: 'fid', name: 'Fidelity', holdings: [
    { symbol: 'VTSAX', description: 'Vanguard Total Stock', shares: 420.5, marketValue: 98000, costBasis: 70000 },
    { symbol: 'FXAIX', description: 'Fidelity 500', shares: 300, marketValue: 54300, costBasis: 41000 },
  ] },
  { id: 'isa', name: 'Pension', holdings: [
    { symbol: 'VTSAX', description: 'Vanguard Total Stock', shares: 100, marketValue: 23000, costBasis: 25000 },
    { symbol: 'GOLD', description: 'Gold ETF', shares: 50, marketValue: 7000, costBasis: null },
  ] },
  { id: 'chk', name: 'Checking', holdings: [] },
];

test('a position held in two accounts is one position', () => {
  const p = buildPortfolio(HOLDINGS, [], '2026-10-21');
  const vtsax = p.holdings.find((h) => h.symbol === 'VTSAX');
  assert.equal(vtsax.shares, 520.5, 'not 420.5 in one place and 100 in another');
  assert.equal(vtsax.marketValue, 121000);
  assert.equal(vtsax.costBasis, 95000);
  assert.equal(vtsax.accounts.length, 2);
});

test('return is measured against what was paid', () => {
  const p = buildPortfolio(HOLDINGS, [], '2026-10-21');
  assert.equal(p.total, 182300);
  assert.equal(p.costBasis, 136000, 'the holding with no cost basis is excluded');
  assert.equal(p.gain, 39300);
  assert.equal(p.gainPct, 28.9);
  assert.equal(p.valueWithoutCostBasis, 7000, 'and that exclusion is reported');
});

test('a cost you enter fills one the brokerage did not send, and never replaces one it did', () => {
  const p = buildPortfolio(HOLDINGS, [], '2026-10-21', { costBasis: { GOLD: 6000, VTSAX: 1 } });
  const gold = p.holdings.find((h) => h.symbol === 'GOLD');
  assert.equal(gold.costKnown, true);
  assert.equal(gold.costEntered, true);
  assert.equal(gold.gain, 1000);
  assert.equal(p.valueWithoutCostBasis, 0, 'nothing left out now');
  assert.equal(p.costBasis, 142000);
  const vtsax = p.holdings.find((h) => h.symbol === 'VTSAX');
  assert.equal(vtsax.costBasis, 95000, 'a reported basis wins');
  assert.equal(vtsax.costEntered, undefined);
});

test('when the largest position is a fund, the largest single company is named too', () => {
  const p = buildPortfolio([{ id: 'b', name: 'Brokerage', holdings: [
    { symbol: 'VTSAX', description: 'Vanguard Total Stock Market Index', shares: 100, marketValue: 30000, costBasis: 20000 },
    { symbol: 'AAPL', description: 'Apple Inc', shares: 60, marketValue: 17000, costBasis: 8000 },
    { symbol: 'NVDA', description: 'NVIDIA Corp', shares: 30, marketValue: 9000, costBasis: 3000 },
  ] }], [], '2026-10-21');
  assert.equal(p.concentration.symbol, 'VTSAX');
  assert.equal(p.concentration.assetClass, 'us');
  assert.deepEqual(p.largestCompany, { symbol: 'AAPL', pct: 30.36 });
});

test('a holding is read as stocks, bonds, cash or a mix from its name and ticker', () => {
  const cases = [
    [{ symbol: 'VTSAX', description: 'Vanguard Total Stock Market Index' }, 'us'],
    [{ description: 'SPDR S&P 500 ETF Trust' }, 'us'],
    [{ symbol: 'VTIAX' }, 'intl'],
    [{ description: 'iShares Core MSCI EAFE ETF' }, 'intl'],
    [{ description: 'Vanguard Total World Stock ETF' }, 'global'],
    [{ symbol: 'FXNAX', description: 'Fidelity US Bond Index' }, 'bonds'],
    [{ description: 'Vanguard Target Retirement 2055 Fund' }, 'mixed'],
    [{ symbol: 'SPAXX', description: 'Fidelity Government Money Market' }, 'cash'],
    [{ symbol: 'IBIT', description: 'iShares Bitcoin Trust' }, 'crypto'],
    [{ symbol: 'AAPL', description: 'Apple Inc' }, 'single'],
    [{ symbol: 'BRK.B', description: 'Berkshire Hathaway Inc Class B' }, 'single'],
    [{ description: 'Bank of China Ltd' }, 'single'],
    [{ symbol: 'GOLD', description: 'Gold ETF' }, 'commodities'],
    [{ description: 'Barrick Gold Corp' }, 'single'],
    [{ symbol: 'VNQ', description: 'Vanguard Real Estate ETF' }, 'reit'],
    [{ symbol: 'GRANDMA', description: 'Transferred-in shares, basis not reported' }, 'unknown'],
    [{ symbol: 'XYZQ' }, 'unknown'],
  ];
  for (const [h, want] of cases) assert.equal(classifyHolding(h), want, `${h.symbol || ''} ${h.description || ''}`);
});

test('the mix adds each class up and gives stocks, bonds and cash as a headline', () => {
  const p = buildPortfolio([{
    id: 'b', name: 'Brokerage', holdings: [
      { symbol: 'VTSAX', description: 'Vanguard Total Stock Market Index', marketValue: 6000, costBasis: 5000 },
      { symbol: 'AAPL', description: 'Apple Inc', marketValue: 1000, costBasis: 500 },
      { symbol: 'BND', description: 'Vanguard Total Bond Market ETF', marketValue: 2000, costBasis: 2100 },
      { symbol: 'SPAXX', description: 'Fidelity Government Money Market', marketValue: 500, costBasis: 500 },
      { symbol: 'OLD', description: 'Transferred-in shares', marketValue: 500, costBasis: null },
    ],
  }], [], '2026-10-21');
  const groups = Object.fromEntries(p.mix.groups.map((g) => [g.group, g.pct]));
  assert.deepEqual(groups, { Stocks: 70, Bonds: 20, Cash: 5, 'Not known': 5 }, 'a fund and a single company are both stocks');
  assert.deepEqual(p.mix.classes.map((c) => c.class), ['us', 'bonds', 'single', 'cash', 'unknown'], 'biggest first');
  assert.deepEqual(p.mix.classes.find((c) => c.class === 'us').positions, ['VTSAX']);
});

test('a holding with no cost basis reports no return rather than a fake one', () => {
  const p = buildPortfolio(HOLDINGS, [], '2026-10-21');
  const gold = p.holdings.find((h) => h.symbol === 'GOLD');
  assert.equal(gold.gain, null);
  assert.equal(gold.gainPct, null, 'it is not "up 100%" just because cost is unknown');
  assert.ok(gold.allocation > 0, 'but it still counts toward what you own');
});

test('allocation and concentration come out of the same numbers', () => {
  const p = buildPortfolio(HOLDINGS, [], '2026-10-21');
  const total = p.holdings.reduce((t, h) => t + h.allocation, 0);
  assert.ok(Math.abs(total - 100) < 0.1, `allocations sum to 100, got ${total}`);
  assert.equal(p.concentration.symbol, 'VTSAX');
  assert.equal(p.best.symbol, 'FXAIX');
});

test('an account with no holdings produces no portfolio at all', () => {
  assert.equal(buildPortfolio([{ id: 'c', name: 'Checking', holdings: [] }]).available, false);
});
