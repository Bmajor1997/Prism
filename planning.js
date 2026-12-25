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

export const scenarios = [
  ["Worst case", 0.7, 1.3],
  ["Expected case", 1, 1],
  ["Best case", 1.3, 0.7],
];
// Every input is supplied by the owner. Nothing here reads recorded data.
export function simulate(v) {
  const number = (key, min, max) => {
    const n = Number(v[key]);
    if (
      v[key] === "" ||
      v[key] == null ||
      !Number.isFinite(n) ||
      n < min ||
      n > max
    )
      throw Error("Check " + key);
    return n;
  };
  const monthly = number("monthly", 0, 1e8),
    annual = number("annual", 0, 1e8),
    share = number("annualShare", 0, 100) / 100,
    start = number("subscribers", 0, 1e7),
    added = number("added", 0, 1e6),
    churn = number("churn", 0, 100) / 100,
    fee = number("fee", 0, 100) / 100,
    variable = number("variable", 0, 1e8),
    fixed = number("fixed", 0, 1e10),
    months = number("months", 1, 36);
  if (!Number.isInteger(months)) throw Error("Check months");
  const revenue = monthly * (1 - share) + (annual / 12) * share;
  const each = revenue * (1 - fee) - variable;
  const rows = scenarios.map(([name, growth, loss]) => {
    const rate = Math.min(1, churn * loss);
    let subscribers = start,
      total = 0,
      profitable = null;
    for (let m = 1; m <= months; m++) {
      subscribers = subscribers * (1 - rate) + added * growth;
      const profit = subscribers * each - fixed;
      total += profit;
      if (profitable === null && profit >= 0) profitable = m;
    }
    return {
      name,
      subscribers: Math.round(subscribers),
      mrr: Math.round(subscribers * revenue),
      profit: Math.round(subscribers * each - fixed),
      total: Math.round(total),
      profitable,
    };
  });
  // Twelve months of a monthly plan, allowing for customers who leave.
  const expected = churn
    ? (monthly * (1 - (1 - churn) ** 12)) / churn
    : monthly * 12;
  return {
    rows,
    contribution: Math.round(each),
    breakEven: each > 0 ? Math.ceil(fixed / each) : null,
    discount: monthly > 0 ? 1 - annual / (monthly * 12) : null,
    monthlyYear: Math.round(expected),
    annualYear: Math.round(annual),
  };
}
