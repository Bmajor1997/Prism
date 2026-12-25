// Shared by the server and the browser, so both always agree.
const names = {
  monthly: "Monthly price",
  annual: "Annual price",
  annualShare: "Subscribers on annual",
  subscribers: "Current subscribers",
  added: "New subscribers per month",
  churn: "Monthly churn",
  fee: "Store and payment fees",
  variable: "Variable cost per subscriber",
  fixed: "Fixed monthly costs",
  months: "Months to simulate",
  tax: "Tax reserve",
};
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
      throw Error("Check " + names[key].toLowerCase());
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
    months = number("months", 1, 36),
    tax = v.tax === undefined ? 0 : number("tax", 0, 90) / 100;
  if (!Number.isInteger(months)) throw Error("Use whole months");
  const revenue = monthly * (1 - share) + (annual / 12) * share;
  const each = revenue * (1 - fee) - variable;
  const rows = scenarios.map(([name, growth, loss]) => {
    const rate = Math.min(1, churn * loss);
    let subscribers = start,
      total = 0,
      profitable = null;
    const path = [];
    for (let m = 1; m <= months; m++) {
      subscribers = subscribers * (1 - rate) + added * growth;
      const profit = subscribers * each - fixed;
      total += profit;
      if (profitable === null && profit >= 0) profitable = m;
      path.push(Math.round(profit));
    }
    return {
      name,
      subscribers: Math.round(subscribers),
      mrr: Math.round(subscribers * revenue),
      profit: Math.round(subscribers * each - fixed),
      total: Math.round(total),
      // Only a profit is set aside for tax. It is a planning choice.
      reserve: Math.round(Math.max(0, total) * tax),
      path,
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
    margin: revenue > 0 ? each / revenue : null,
    breakEven: each > 0 ? Math.ceil(fixed / each) : null,
    discount: monthly > 0 ? 1 - annual / (monthly * 12) : null,
    monthlyYear: Math.round(expected),
    annualYear: Math.round(annual),
  };
}
