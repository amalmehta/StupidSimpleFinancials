// Investment performance.
//
// Holdings were being shown — symbol, shares, market value — which answers
// "what do I own?" but not "am I up?". Cost basis is already in the data from
// both providers, so unrealised gain, allocation and the best and worst
// positions all follow without needing a price feed.
//
// What is deliberately not claimed: a time-weighted return. That needs a full
// history of contributions and withdrawals priced at the time they happened,
// which neither provider reliably gives. Simple return against cost basis is
// honest and is what the number on a brokerage statement means.

import { addMoney, sumMoney } from '../money.js';
import { monthKey, monthLabelShort, round2, today } from '../util.js';

// ------------------------------------------------------------ asset mix
//
// What kind of thing each holding is, read from its name and a short list of
// the commonest tickers. No provider sends an asset class reliably, and a
// lookup service would mean sending your tickers somewhere, so this is a
// reading of the name, and anything it can't place says "not known" rather
// than being guessed into stocks.

const KNOWN = {
  cash: ['SPAXX', 'FDRXX', 'FZFXX', 'SPRXX', 'VMFXX', 'VMMXX', 'SWVXX', 'SNVXX', 'CORE'],
  bonds: ['BND', 'AGG', 'BNDX', 'VBTLX', 'VBMFX', 'FXNAX', 'SCHZ', 'VGIT', 'VGSH', 'VGLT', 'TLT', 'IEF', 'SHY', 'BIV', 'BSV', 'BLV', 'VTEB', 'MUB', 'TIP', 'VTIP', 'SGOV', 'BIL', 'FBNDX'],
  intl: ['VXUS', 'VTIAX', 'VEA', 'VWO', 'IXUS', 'IEFA', 'IEMG', 'EFA', 'EEM', 'FTIHX', 'FSPSX', 'SWISX', 'VTMGX', 'VEMAX', 'SCHF', 'SCHE'],
  global: ['VT', 'VTWAX', 'ACWI', 'URTH'],
  us: ['VTSAX', 'VTI', 'VOO', 'VFIAX', 'FXAIX', 'FSKAX', 'FZROX', 'SWTSX', 'SWPPX', 'SCHB', 'SCHX', 'ITOT', 'SPY', 'IVV', 'QQQ', 'VUG', 'VTV', 'VB', 'VO', 'IWM', 'VIG', 'SCHD', 'RSP', 'DIA'],
  crypto: ['IBIT', 'FBTC', 'GBTC', 'BITO', 'ETHE', 'FETH', 'BTC', 'ETH'],
  commodities: ['GLD', 'IAU', 'GLDM', 'SGOL', 'SLV', 'PDBC', 'DBC'],
  reit: ['VNQ', 'VGSLX', 'SCHH', 'FSRNX', 'IYR', 'XLRE'],
};

const PATTERNS = [
  ['cash', /MONEY MARKET|\bCASH\b|SWEEP|CORE POSITION|TREASURY MONEY|GOVERNMENT CASH/],
  ['crypto', /BITCOIN|ETHEREUM|\bCRYPTO/],
  ['commodities', /\bGOLD\b|\bSILVER\b|COMMODIT|PRECIOUS METAL/],
  ['reit', /REAL ESTATE|\bREITS?\b/],
  // A target-date or balanced fund holds stocks and bonds both; calling it
  // either would be wrong by a third.
  ['mixed', /TARGET (DATE|RETIREMENT)|RETIREMENT 20\d\d|TARGET 20\d\d|FREEDOM (INDEX )?20\d\d|LIFESTRATEGY|\bBALANCED\b|ASSET ALLOCATION|WELLINGTON|WELLESLEY/],
  ['bonds', /\bBONDS?\b|TREASUR|FIXED INCOME|AGGREGATE|\bTIPS\b|MUNICIPAL|\bMUNI\b|INFLATION.PROTECTED|INCOME FUND/],
  ['intl', /INTERNATIONAL|\bINTL\b|EX[- ]?U\.?S|DEVELOPED MARKETS?|EMERGING|EAFE|EUROPE|PACIFIC|\bJAPAN\b|\bCHINA\b/],
  ['global', /TOTAL WORLD|ALL[- ]WORLD|\bGLOBAL\b|\bACWI\b|\bWORLD\b/],
  ['us', /STOCK|S&P|\b500\b|TOTAL MARKET|NASDAQ|\bDOW\b|RUSSELL|LARGE.CAP|MID.CAP|SMALL.CAP|\bGROWTH\b|\bVALUE\b|DIVIDEND|EQUITY/],
];

// "Apple Inc", "NVIDIA Corp", "Berkshire Hathaway Inc Class B": one company.
const COMPANY = /\b(INC|CORP|CORPORATION|CO|COMPANY|LTD|PLC|HOLDINGS?|GROUP|N\.?V|S\.?A|AG|SE)\b\.?(\s+(CLASS|CL)\s+[A-Z])?\s*$/;

export const ASSET_CLASSES = {
  us: { label: 'US stock funds', group: 'Stocks' },
  intl: { label: 'International stock funds', group: 'Stocks' },
  global: { label: 'Global stock funds', group: 'Stocks' },
  single: { label: 'Individual stocks', group: 'Stocks' },
  mixed: { label: 'Stock and bond funds', group: 'Mixed' },
  bonds: { label: 'Bonds', group: 'Bonds' },
  cash: { label: 'Cash and money market', group: 'Cash' },
  crypto: { label: 'Crypto', group: 'Crypto' },
  commodities: { label: 'Gold and commodities', group: 'Commodities' },
  reit: { label: 'Real estate funds', group: 'Real estate' },
  unknown: { label: 'Not known', group: 'Not known' },
};

/** The asset class a holding reads as, from its name and ticker. */
export function classifyHolding({ symbol, description } = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  const name = String(description || '').toUpperCase();
  for (const [cls, list] of Object.entries(KNOWN)) if (list.includes(sym)) return cls;
  // A company before the fund words: "Bank of China Ltd" is one company, not
  // an international fund, and "Equity Residential Inc" not a stock fund.
  if (name && COMPANY.test(name.trim()) && !/FUND|INDEX|\bETF\b|TRUST|PORTFOLIO/.test(name)) return 'single';
  for (const [cls, re] of PATTERNS) if (re.test(name)) return cls;
  return 'unknown';
}

/**
 * A holding's name as you'd write it. Brokerages send capitals ("FIDELITY 500
 * INDEX FUND"); a name already in both cases is left as it is.
 */
export function holdingName({ symbol, description } = {}) {
  const raw = String(description || '').trim();
  if (/^HELD IN MONEY MARKET/i.test(raw)) return 'Cash';
  if (!raw) return symbol || 'Unknown';
  if (/[a-z]/.test(raw.replace(/\(cash\)$/, ''))) return raw;
  return raw.replace(/[A-Z][A-Z']+/g, (w) => (KEEP_CAPS.has(w) ? w : w[0] + w.slice(1).toLowerCase()));
}
const KEEP_CAPS = new Set(['ETF', 'ETFS', 'US', 'USA', 'USD', 'REIT', 'TIPS', 'ESG', 'MSCI', 'FTSE', 'SPDR', 'ADR', 'LLC', 'LP', 'PLC', 'NV', 'SA', 'AG', 'SE', 'II', 'III', 'IV', 'AI', 'IBM', 'AMD', 'QQQ', 'NASDAQ', 'ACWI', 'EAFE', 'CD', 'CDS', 'FDIC']);

/** Holdings grouped by class, biggest first, with each group's share. */
export function assetMix(holdings, total) {
  const by = new Map();
  for (const h of holdings) {
    const cls = h.assetClass || classifyHolding(h);
    const g = by.get(cls) || { class: cls, ...ASSET_CLASSES[cls], value: 0, positions: [] };
    g.value = addMoney(g.value, h.marketValue || 0);
    g.positions.push(h.symbol || h.description || 'Unnamed');
    by.set(cls, g);
  }
  const classes = [...by.values()]
    .map((g) => ({ ...g, pct: total > 0 ? round2((g.value / total) * 100) : 0 }))
    .sort((a, b) => b.value - a.value);
  // The headline: stocks, bonds, cash, and the rest, which is what "my mix"
  // usually means. Individual stocks and every flavour of stock fund are stocks.
  const groups = new Map();
  for (const c of classes) {
    const g = groups.get(c.group) || { group: c.group, value: 0 };
    g.value = addMoney(g.value, c.value);
    groups.set(c.group, g);
  }
  return {
    classes,
    groups: [...groups.values()]
      .map((g) => ({ ...g, pct: total > 0 ? round2((g.value / total) * 100) : 0 }))
      .sort((a, b) => b.value - a.value),
  };
}

/**
 * @param {Array} accounts  normalized accounts, some carrying `holdings`
 */
export function buildPortfolio(accounts, snapshots = [], asOf = today(), { costBasis: entered = {} } = {}) {
  const invested = accounts.filter((a) => Array.isArray(a.holdings) && a.holdings.length);
  if (!invested.length) return { available: false, asOf };

  // One row per security, combined across accounts — you own 400 shares of a
  // fund, not 180 in one account and 220 in another.
  const bySymbol = new Map();
  for (const account of invested) {
    for (const h of account.holdings) {
      const key = h.symbol || h.description || 'UNKNOWN';
      const cur = bySymbol.get(key) || {
        symbol: h.symbol || null,
        description: h.description || null,
        shares: 0,
        marketValue: 0,
        costBasis: 0,
        costKnown: true,
        accounts: [],
      };
      cur.shares = round2(cur.shares + (h.shares || 0));
      cur.marketValue = addMoney(cur.marketValue, h.marketValue || 0);
      if (h.costBasis == null) cur.costKnown = false;
      else cur.costBasis = addMoney(cur.costBasis, h.costBasis);
      if (!cur.accounts.includes(account.name)) cur.accounts.push(account.name);
      bySymbol.set(key, cur);
    }
  }

  // A cost you entered fills in one the brokerage didn't send. It never
  // replaces a reported one.
  for (const h of bySymbol.values()) {
    const key = String(h.symbol || '').toUpperCase();
    if (!h.costKnown && key && entered[key] != null) {
      h.costBasis = entered[key];
      h.costKnown = true;
      h.costEntered = true;
    }
  }

  const total = sumMoney([...bySymbol.values()], (h) => h.marketValue);

  const holdings = [...bySymbol.values()].map((h) => {
    const gain = h.costKnown ? round2(h.marketValue - h.costBasis) : null;
    return {
      ...h,
      gain,
      // Against what was paid. A position with no cost basis reports no
      // return rather than appearing to be up by its whole value.
      gainPct: h.costKnown && h.costBasis > 0 ? round2((gain / h.costBasis) * 100) : null,
      allocation: total > 0 ? round2((h.marketValue / total) * 100) : 0,
      pricePerShare: h.shares > 0 ? round2(h.marketValue / h.shares) : null,
      assetClass: classifyHolding(h),
      name: holdingName(h),
    };
  }).map((h) => ({ ...h, cash: h.assetClass === 'cash' && !h.costKnown })).sort((a, b) => b.marketValue - a.marketValue);

  const withCost = holdings.filter((h) => h.costKnown);
  const costBasis = sumMoney(withCost, (h) => h.costBasis);
  const valueWithCost = sumMoney(withCost, (h) => h.marketValue);
  const gain = round2(valueWithCost - costBasis);

  const ranked = holdings.filter((h) => h.gainPct != null).sort((a, b) => b.gainPct - a.gainPct);

  return {
    available: true,
    asOf,
    total,
    costBasis,
    gain,
    gainPct: costBasis > 0 ? round2((gain / costBasis) * 100) : null,
    // Positions whose cost is unknown are excluded from the return, and said
    // so. Cash isn't one: a dollar cost a dollar.
    valueWithoutCostBasis: sumMoney(holdings.filter((h) => !h.costKnown && !h.cash), (h) => h.marketValue),
    holdings,
    mix: assetMix(holdings, total),
    accounts: invested.map((a) => ({
      id: a.id,
      name: a.name,
      value: round2(a.holdingsValue ?? sumMoney(a.holdings, (h) => h.marketValue || 0)),
      positions: a.holdings.length,
    })),
    best: ranked[0] || null,
    worst: ranked.length > 1 ? ranked[ranked.length - 1] : null,
    concentration: holdings[0]
      ? { symbol: holdings[0].symbol || holdings[0].description, pct: holdings[0].allocation, assetClass: holdings[0].assetClass }
      : null,
    // A total-market fund at 36% is spread over thousands of companies; one
    // company at 20% is the concentration worth seeing.
    largestCompany: (() => {
      const top = holdings.find((h) => h.assetClass === 'single');
      return top ? { symbol: top.symbol || top.description, pct: top.allocation } : null;
    })(),
    history: portfolioHistory(invested, snapshots, total, asOf),
  };
}

/** Value over time, from the same daily snapshots net worth uses. */
function portfolioHistory(invested, snapshots, currentTotal, asOf) {
  const ids = new Set(invested.map((a) => a.id));
  const byMonth = new Map();
  for (const s of snapshots) {
    let value = 0;
    let found = false;
    for (const [id, balance] of Object.entries(s.balances || {})) {
      if (!ids.has(id)) continue;
      value = addMoney(value, Math.abs(balance));
      found = true;
    }
    if (found) byMonth.set(monthKey(s.date), value);
  }
  byMonth.set(monthKey(asOf), currentTotal);
  return [...byMonth.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .slice(-12)
    .map(([month, value]) => ({ month, label: monthLabelShort(month), value }));
}

/**
 * Contributions versus growth. Of the change in portfolio value, how much was
 * money you put in and how much the market did? This is the question a rising
 * balance hides.
 */
export function splitContributions(investmentTransactions, from, to) {
  const inWindow = investmentTransactions.filter((t) => t.date >= from && t.date <= to);
  // A purchase is cash arriving in the account to be invested; a sale is cash
  // leaving it. Dividends reinvested are growth, not a contribution.
  const contributed = sumMoney(
    inWindow.filter((t) => /contribution|deposit|transfer/i.test(t.investment?.subtype || '')),
    (t) => Math.abs(t.amount),
  );
  const withdrawn = sumMoney(
    inWindow.filter((t) => /withdrawal|distribution/i.test(t.investment?.subtype || '')),
    (t) => Math.abs(t.amount),
  );
  return { contributed, withdrawn, net: round2(contributed - withdrawn) };
}
