// Forecasts extend a straight line through recent closed months. The range is
// one prediction standard error, so noisy history gives a wide range.
export function forecast(values, months = 3, signed = false) {
  const recent = [];
  for (const v of [...values].reverse()) {
    if (v === null || recent.length === 6) break;
    recent.unshift(v);
  }
  const n = recent.length;
  if (n < 3) return null;
  const mid = (n - 1) / 2,
    mean = recent.reduce((a, b) => a + b, 0) / n;
  const spread = recent.reduce((s, _, i) => s + (i - mid) ** 2, 0);
  const slope =
    recent.reduce((s, v, i) => s + (i - mid) * (v - mean), 0) / spread;
  const residual = Math.sqrt(
    recent.reduce((s, v, i) => s + (v - mean - slope * (i - mid)) ** 2, 0) /
      (n - 2),
  );
  return Array.from({ length: months }, (_, i) => {
    const x = n + i;
    const expected = mean + slope * (x - mid);
    const error = residual * Math.sqrt(1 + 1 / n + (x - mid) ** 2 / spread);
    const cents = (v) => (signed ? Math.round(v) : Math.max(0, Math.round(v)));
    return {
      low: cents(expected - error),
      expected: cents(expected),
      high: cents(expected + error),
      basedOn: n,
    };
  });
}

// The browser runs the same simulation while someone changes an input.
export { scenarios, simulate } from "./public/simulate.js";
