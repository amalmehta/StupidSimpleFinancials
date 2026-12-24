// Currency conversion.
//
// Foreign transactions were detected and then excluded from every total,
// which is honest but not useful: an account in another currency simply
// vanished from the budget. Converting needs rates, and rates are the part
// a local-first app has to be careful about.
//
// Two ways to get them, and the app never reaches the network unless asked:
//   * type them in — a fixed rate per currency, which is fine for a holiday
//     account and works with no connection at all;
//   * fetch them from the European Central Bank's daily reference rates via
//     frankfurter.app, which needs no key and no account.
//
// Rates are stored per date so a two-year-old transaction converts at the
// rate that applied then, not at today's.

import { round2 } from './util.js';

export const RATE_SOURCE = 'https://api.frankfurter.app';

/**
 * @param {object} rates  { 'USD': { '2026-10-21': 1.0 }, 'GBP': { ... } }
 *   stored as "how many units of this currency per one unit of base"
 */
export function convert(amount, from, to, rates, date) {
  if (!from || !to || from === to) return round2(amount);
  const rate = rateFor(from, to, rates, date);
  if (rate == null) return null; // unknown: the caller must not guess
  return round2(amount * rate);
}

/** The rate to turn `from` into `to`, as close to `date` as the data allows. */
export function rateFor(from, to, rates = {}, date) {
  if (from === to) return 1;
  const direct = nearest(rates[`${from}/${to}`], date);
  if (direct != null) return direct;
  const inverse = nearest(rates[`${to}/${from}`], date);
  if (inverse != null && inverse !== 0) return 1 / inverse;
  // Cross via the base both are quoted against.
  const base = rates.base || 'USD';
  if (from !== base && to !== base) {
    const a = rateFor(from, base, rates, date);
    const b = rateFor(base, to, rates, date);
    if (a != null && b != null) return a * b;
  }
  return null;
}

/** The rate on that day, or the most recent one before it. */
function nearest(series, date) {
  if (!series) return null;
  if (!date) {
    const latest = Object.keys(series).sort().pop();
    return latest ? series[latest] : null;
  }
  if (series[date] != null) return series[date];
  const earlier = Object.keys(series).filter((d) => d <= date).sort().pop();
  if (earlier) return series[earlier];
  // Nothing before it: a rate from after is better than refusing outright,
  // but only because exchange rates move slowly relative to a budget.
  const later = Object.keys(series).filter((d) => d > date).sort()[0];
  return later ? series[later] : null;
}

/** Record a rate by hand. Works with no network at all. */
export function setRate(rates, from, to, value, date) {
  const key = `${from}/${to}`;
  const series = rates[key] || (rates[key] = {});
  series[date || 'fixed'] = Number(value);
  return rates;
}

/**
 * Fetch daily rates. Deliberately explicit: this is the app's only
 * unprompted outbound call, it carries no identifying information, and it
 * asks for nothing but exchange rates.
 */
export async function fetchRates({
  base = 'USD',
  symbols = [],
  start = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  if (!symbols.length) return {};
  const path = start ? `${start}..` : 'latest';
  const url = `${RATE_SOURCE}/${path}?base=${encodeURIComponent(base)}&symbols=${symbols.join(',')}`;

  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new Error(err.name === 'TimeoutError'
      ? 'The exchange-rate service did not respond in time.'
      : `Could not reach the exchange-rate service: ${err.message}`);
  }
  if (!res.ok) throw new Error(`The exchange-rate service returned ${res.status}.`);

  const payload = await res.json();
  const out = { base };
  // `latest` returns one set of rates; a range returns a map of dates.
  const series = payload.rates && payload.date ? { [payload.date]: payload.rates } : (payload.rates || {});
  for (const [date, perCurrency] of Object.entries(series)) {
    for (const [currency, value] of Object.entries(perCurrency)) {
      // frankfurter quotes "1 base = value currency", so going the other way
      // is what a foreign transaction actually needs.
      const key = `${currency}/${base}`;
      out[key] = out[key] || {};
      out[key][date] = round2Rate(1 / Number(value));
    }
  }
  return out;
}

const round2Rate = (n) => Math.round(n * 1e6) / 1e6;

/**
 * Convert a set of transactions into one currency.
 * Anything that cannot be converted is reported rather than dropped silently.
 */
export function convertTransactions(transactions, displayCurrency, rates) {
  const converted = [];
  const unconvertible = [];

  for (const t of transactions) {
    const from = t.currency || displayCurrency;
    if (from === displayCurrency) { converted.push(t); continue; }
    const amount = convert(t.amount, from, displayCurrency, rates, t.date);
    if (amount == null) { unconvertible.push(t); continue; }
    converted.push({
      ...t,
      amount,
      originalAmount: t.amount,
      originalCurrency: from,
      currency: displayCurrency,
      converted: true,
    });
  }
  return { converted, unconvertible };
}

/** Which currencies are in use and whether a rate exists for each. */
export function currencyCoverage(transactions, displayCurrency, rates) {
  const seen = new Map();
  for (const t of transactions) {
    const c = t.currency || displayCurrency;
    seen.set(c, (seen.get(c) || 0) + 1);
  }
  return [...seen.entries()]
    .filter(([c]) => c !== displayCurrency)
    .map(([currency, count]) => ({
      currency,
      count,
      rate: rateFor(currency, displayCurrency, rates),
      haveRate: rateFor(currency, displayCurrency, rates) != null,
    }));
}
