// Money arithmetic.
//
// Amounts are stored as ordinary two-decimal numbers, which is fine as a
// representation — the problem was accumulating them. Adding a few thousand
// binary floats and rounding at the end leaves error in the total, and
// comparing two of them for equality is unreliable.
//
// So every sum and comparison goes through integer cents here, and the result
// is converted back once. A total of ten thousand rows is then exact rather
// than nearly right.

/** A money value as an exact integer number of cents. */
export function toCents(amount) {
  return Math.round(Number(amount) * 100);
}

export function fromCents(cents) {
  return cents / 100;
}

/** Exact sum. `fn` picks the amount out of each item. */
export function sumMoney(items, fn = (x) => x) {
  let cents = 0;
  for (const item of items) cents += toCents(fn(item));
  return fromCents(cents);
}

/** Exact addition of a handful of values. */
export function addMoney(...amounts) {
  let cents = 0;
  for (const a of amounts) cents += toCents(a);
  return fromCents(cents);
}

export function subMoney(a, b) {
  return fromCents(toCents(a) - toCents(b));
}

/** Multiply a money value by a plain factor, rounding once to the cent. */
export function scaleMoney(amount, factor) {
  return fromCents(Math.round(toCents(amount) * factor));
}

/** Equality that means what it says. */
export function sameMoney(a, b) {
  return toCents(a) === toCents(b);
}

/** Median of money values, exact at the cent. */
export function medianMoney(amounts) {
  if (!amounts.length) return 0;
  const cents = amounts.map(toCents).sort((a, b) => a - b);
  const mid = cents.length >> 1;
  return fromCents(cents.length % 2 ? cents[mid] : Math.round((cents[mid - 1] + cents[mid]) / 2));
}
