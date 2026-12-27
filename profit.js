import { allocationSummary } from "./allocations.js";
import { feeCategories } from "./costs.js";
import { refundsNet } from "./revenuecat.js";
import { ratio, safe, shiftMonth, transaction } from "./money.js";

// Direct costs rise with usage. Everything else is treated as fixed.
export const directCategories = ["hosting", "ai", "storage", "email"];
const sum = (rows, key = "cents") => rows.reduce((n, r) => n + r[key], 0);

// Manual entries and provider records describe the same sales. Exactly one
// source counts for each product, so totals can be added across products.
export function basisFor(db, product) {
  const saved = db
    .prepare("SELECT basis FROM revenue_basis WHERE product=?")
    .get(product)?.basis;
  const manual = !!db
    .prepare("SELECT 1 FROM entries WHERE product=? AND kind='revenue' LIMIT 1")
    .get(product);
  const provider = !!db
    .prepare("SELECT 1 FROM provider_ledger WHERE product=? LIMIT 1")
    .get(product);
  return {
    basis: saved ?? (!manual && provider ? "provider" : "manual"),
    unresolved: !saved && manual && provider,
  };
}
export function saveBasis(db, v) {
  if (!["manual", "provider"].includes(v.basis)) throw Error("Choose a source");
  db.prepare(
    "INSERT INTO revenue_basis VALUES(?,?) ON CONFLICT(product) DO UPDATE SET basis=excluded.basis",
  ).run(v.product, v.basis);
}
function entriesFor(db, product, month) {
  return db
    .prepare(
      `SELECT e.kind,e.cents,d.campaign,COALESCE(d.category,(SELECT t.category FROM recurring_posts p JOIN recurring_expenses t ON t.id=p.template WHERE p.entry=e.id),'other') category
 FROM entries e LEFT JOIN entry_details d ON d.entry=e.id WHERE e.product=? AND e.date LIKE ?`,
    )
    .all(product, month + "%");
}
function productMonth(db, product, month, shared) {
  const { basis, unresolved } = basisFor(db, product);
  const entries = entriesFor(db, product, month);
  const usage = db
    .prepare(
      "SELECT category,cents FROM cost_usage WHERE product=? AND date LIKE ?",
    )
    .all(product, month + "%");
  const costs = [...entries.filter((e) => e.kind === "expense"), ...usage];
  const refund = (r) => r.category === "refunds";
  const fee = (r) => feeCategories.includes(r.category);
  let revenue = null,
    refunds = 0,
    tax = 0,
    fees = sum(costs.filter(fee)),
    feeSource = fees ? "Recorded" : "Not recorded",
    taxUnknown = false,
    streams;
  if (!fees) {
    fees =
      db
        .prepare(
          "SELECT sum(fees) n FROM payouts WHERE product=? AND date LIKE ? AND fees>0",
        )
        .get(product, month + "%").n ?? 0;
    if (fees) feeSource = "Payout statements";
  }
  if (basis === "provider") {
    const ledger = db
      .prepare("SELECT * FROM provider_ledger WHERE product=? AND date LIKE ?")
      .all(product, month + "%");
    const sales = ledger.filter((r) => r.kind === "revenue");
    const net = (key) =>
      ledger.reduce(
        (n, r) => n + (r.kind === "refund" ? -1 : 1) * (r[key] ?? 0),
        0,
      );
    if (ledger.length) {
      revenue = sum(sales);
      refunds = refundsNet(ledger);
      tax = net("tax");
      streams = {
        subscription: sum(sales.filter((r) => r.stream === "subscription")),
        one_time: sum(sales.filter((r) => r.stream === "one_time")),
        other: sum(sales.filter((r) => !r.stream)),
      };
    }
    taxUnknown = ledger.some((r) => r.kind === "revenue" && r.tax === null);
    if (!fees && ledger.some((r) => r.commission !== null)) {
      fees = net("commission");
      feeSource = "Provider estimate";
    }
  } else {
    const sales = entries.filter((e) => e.kind === "revenue");
    if (sales.length || costs.some(refund)) {
      revenue = sum(sales);
      refunds = sum(costs.filter(refund));
      streams = { subscription: 0, one_time: 0, other: 0 };
      for (const r of sales)
        streams[Object.hasOwn(streams, r.category) ? r.category : "other"] +=
          r.cents;
    }
  }
  const allocated = sum(shared.rows.filter((r) => r.product === product));
  const other = costs.filter((r) => !fee(r) && !refund(r));
  return totals({
    product,
    basis,
    unresolved,
    revenue,
    streams,
    refunds,
    tax,
    taxUnknown,
    fees,
    feeSource,
    recorded: costs,
    direct: sum(other.filter((r) => directCategories.includes(r.category))),
    marketing: sum(other.filter((r) => r.category === "marketing")),
    operating: sum(
      other.filter(
        (r) =>
          !directCategories.includes(r.category) && r.category !== "marketing",
      ),
    ),
    allocated,
    categories: other,
  });
}
function totals(r) {
  const known = r.revenue !== null;
  const net = known ? safe(r.revenue - r.refunds - r.tax) : null;
  const costs = safe(r.direct + r.marketing + r.operating + r.allocated);
  const proceeds = known ? safe(net - r.fees) : null;
  const grossProfit = known ? safe(proceeds - r.direct) : null;
  const profit = known ? safe(proceeds - costs) : null;
  return {
    ...r,
    net,
    proceeds,
    costs,
    grossProfit,
    profit,
    margin: ratio(profit, net),
    contribution: ratio(grossProfit, net),
  };
}
// Business totals add each product once plus shared costs nobody was allocated.
export function profitAndLoss(db, month, product = "") {
  const shared = allocationSummary(db, month);
  if (product) return productMonth(db, product, month, shared);
  const rows = db
    .prepare("SELECT id FROM products")
    .all()
    .map(({ id }) => productMonth(db, id, month, shared));
  const invoices = db
    .prepare(
      "SELECT category,cents FROM cost_usage WHERE product IS NULL AND date LIKE ?",
    )
    .all(month + "%");
  const known = rows.filter((r) => r.revenue !== null);
  const add = (key) => sum(rows, key);
  return {
    ...totals({
      product: "",
      basis: "mixed",
      unresolved: rows.some((r) => r.unresolved),
      revenue: known.length ? sum(known, "revenue") : null,
      streams:
        known.length &&
        Object.fromEntries(
          ["subscription", "one_time", "other"].map((k) => [
            k,
            known.reduce((n, r) => n + r.streams[k], 0),
          ]),
        ),
      refunds: add("refunds"),
      tax: add("tax"),
      taxUnknown: rows.some((r) => r.taxUnknown),
      recorded: [...rows.flatMap((r) => r.recorded), ...invoices],
      fees: add("fees"),
      feeSource:
        [...new Set(rows.filter((r) => r.fees).map((r) => r.feeSource))].join(
          ", ",
        ) || "Not recorded",
      direct: add("direct"),
      marketing: add("marketing"),
      operating: add("operating"),
      allocated: sum(invoices),
      categories: [...rows.flatMap((r) => r.categories), ...invoices],
    }),
    rows,
  };
}
export function profitHistory(db, month, product = "", length = 12) {
  return Array.from({ length }, (_, i) => {
    const period = shiftMonth(month, i + 1 - length);
    return { month: period, ...profitAndLoss(db, period, product) };
  });
}
// The sales behind each product's revenue: its own records or RevenueCat's, never both.
function counted_sales(db) {
  const from = {
    manual:
      "SELECT product,date,kind,cents FROM entries WHERE product=? AND kind='revenue'",
    provider:
      "SELECT product,date,kind,cents FROM provider_ledger WHERE product=? AND kind='revenue'",
  };
  return db
    .prepare("SELECT id FROM products")
    .all()
    .flatMap(({ id }) => db.prepare(from[basisFor(db, id).basis]).all(id));
}
// The figures for a month's summary cards, for the business (product "") and
// each product. They come from the profit statement, so the two always agree.
export function performance(db, month) {
  const before = shiftMonth(month, -1);
  const year = Array.from(
    { length: 12 },
    (_, i) => month.slice(0, 5) + String(i + 1).padStart(2, "0"),
  );
  const periods = new Map(
    [...new Set([before, ...year])].map((period) => {
      const total = profitAndLoss(db, period);
      return [
        period,
        new Map([total, ...total.rows].map((r) => [r.product, r])),
      ];
    }),
  );
  const rows = [...periods.get(month).values()].map((r) => {
    const sold = year
      .map((period) => periods.get(period).get(r.product).revenue)
      .filter((n) => n !== null);
    return {
      product: r.product,
      basis: r.basis,
      unresolved: r.unresolved,
      revenue: r.revenue,
      previousRevenue: periods.get(before).get(r.product).revenue,
      annualRevenue: sold.length ? safe(sold.reduce((n, c) => n + c, 0)) : null,
      costs: safe(r.costs + r.fees) || null,
      profit: r.profit,
      margin: r.margin,
    };
  });
  return { month, rows, sales: counted_sales(db) };
}
export function categoryTotals(rows) {
  const out = new Map();
  for (const r of rows)
    out.set(r.category, (out.get(r.category) || 0) + r.cents);
  return [...out].sort((a, b) => b[1] - a[1]);
}

// Uses observed subscriptions only. Any missing input leaves the result empty.
export function unitEconomics(pnl, subs) {
  const active = subs?.active || null;
  const per = (value) =>
    value === null || !active ? null : Math.round(value / active);
  const each = per(pnl.grossProfit);
  const fixed = pnl.costs - pnl.direct;
  const contribution = pnl.contribution;
  const cac =
    pnl.marketing && subs?.new ? Math.round(pnl.marketing / subs.new) : null;
  // Small samples make churn, and therefore lifetime value, meaningless.
  const reliable = subs?.churn > 0 && subs.openingActive >= 20;
  const lifetime =
    reliable && contribution !== null
      ? Math.round(((subs.mrr / subs.active) * contribution) / subs.churn)
      : null;
  return {
    revenuePerSubscriber: per(pnl.net),
    costPerSubscriber: per(pnl.costs + pnl.fees),
    contributionPerSubscriber: each,
    breakEvenSubscribers: each > 0 ? Math.ceil(fixed / each) : null,
    breakEvenRevenue: contribution > 0 ? Math.ceil(fixed / contribution) : null,
    cac,
    lifetime,
    lifetimeToCac: ratio(lifetime, cac),
  };
}
export function savePlan(db, v, cash) {
  const tax = Number(v.tax);
  if (!Number.isFinite(tax) || tax < 0 || tax > 90)
    throw Error("Enter a reserve between 0 and 90 percent");
  transaction(db, () =>
    db
      .prepare(
        "INSERT INTO finance_plan VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET tax_bps=excluded.tax_bps,cash=excluded.cash,cash_date=excluded.cash_date",
      )
      .run(
        Math.round(tax * 100),
        cash,
        cash === null ? null : new Date().toISOString().slice(0, 10),
      ),
  );
}
export const readPlan = (db) =>
  db.prepare("SELECT * FROM finance_plan WHERE id=1").get() ?? {
    tax_bps: 0,
    cash: null,
    cash_date: null,
  };
