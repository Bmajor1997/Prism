import { allocationSummary } from "./allocations.js";
import { normalize, recordEvent, refundsNet } from "./revenuecat.js";
import { validDate } from "./domain.js";
import { correct, feeCategories, spending } from "./costs.js";
export function importHistory(db, product, events) {
  if (!Array.isArray(events) || events.length > 50 || !events.length)
    throw Error("Import 1–50 events");
  const rows = events.map((e) => ({ event: e, row: normalize(e) }));
  db.exec("BEGIN IMMEDIATE");
  try {
    let inserted = 0;
    for (const { event, row } of rows)
      inserted += recordEvent(db, product, event, row);
    db.exec("COMMIT");
    return { inserted };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function payout(db, v) {
  if (
    !validDate(v.date) ||
    !Number.isSafeInteger(v.cents) ||
    v.cents < 0 ||
    !Number.isSafeInteger(v.fees) ||
    v.fees < 0 ||
    typeof v.reference !== "string" ||
    !v.reference.trim() ||
    v.reference.length > 200
  )
    throw Error("Invalid payout");
  db.prepare("INSERT INTO payouts VALUES (?,?,?,?,?)").run(
    v.product,
    v.reference,
    v.cents,
    v.fees,
    v.date,
  );
}
// A deposit that was matched to the payout goes back to unmatched.
export function remove_payout(db, v) {
  return correct(
    db,
    v,
    "payout/remove/" + v.product + "/" + v.reference,
    () => {
      db.prepare(
        "UPDATE bank_lines SET state='open',target=NULL,target_product=NULL WHERE state='payout' AND target_product=? AND target=?",
      ).run(v.product, v.reference);
      if (
        !db
          .prepare("DELETE FROM payouts WHERE product=? AND reference=?")
          .run(v.product, v.reference).changes
      )
        throw Error("Payout not found");
      return "Payout removed";
    },
  );
}
export function financials(db, month, product) {
  const ledger = db
    .prepare(
      "SELECT * FROM provider_ledger WHERE date LIKE ? AND (?='' OR product=?)",
    )
    .all(month + "%", product, product);
  const gross = ledger
      .filter((r) => r.kind === "revenue")
      .reduce((n, r) => n + r.cents, 0),
    refunds = refundsNet(ledger);
  const payouts = db
    .prepare("SELECT * FROM payouts WHERE date LIKE ? AND (?='' OR product=?)")
    .all(month + "%", product, product);
  const spent = db
    .prepare(spending + " AND (?='' OR product=?)")
    .all(month + "%", product, product);
  const expenses = spent.reduce((n, r) => n + r.cents, 0);
  // Fees already recorded as expenses replace the statement's fees.
  const feesRecorded = new Set(
    spent
      .filter((r) => feeCategories.includes(r.category))
      .map((r) => r.product),
  );
  const usageCosts = db
    .prepare(
      "SELECT COALESCE(sum(cents),0) n FROM cost_usage WHERE date LIKE ? AND (?='' OR product=?)",
    )
    .get(month + "%", product, product).n;
  const allocatedSharedCosts = product
    ? allocationSummary(db, month)
        .rows.filter((r) => r.product === product)
        .reduce((n, r) => n + r.cents, 0)
    : 0;
  const fees = payouts.reduce(
    (n, r) => n + (feesRecorded.has(r.product) ? 0 : r.fees),
    0,
  );
  const checks = db
    .prepare(
      "SELECT * FROM reconciliations WHERE month=? AND (?='' OR product=?)",
    )
    .all(month, product, product)
    .map((c) => {
      const rows = ledger.filter((r) => r.product === c.product);
      const actualGross = rows
          .filter((r) => r.kind === "revenue")
          .reduce((n, r) => n + r.cents, 0),
        actualRefunds = refundsNet(rows);
      return {
        ...c,
        actualGross,
        actualRefunds,
        status:
          actualGross === c.expected_gross &&
          actualRefunds === c.expected_refunds
            ? "matched"
            : "mismatch",
      };
    });
  return {
    currency: "USD",
    gross,
    refunds,
    recordedExpenses: expenses,
    recordedUsageCosts: usageCosts,
    allocatedSharedCosts,
    recordedFees: fees,
    estimatedProfitBeforeTax: ledger.length
      ? gross - refunds - expenses - fees - usageCosts - allocatedSharedCosts
      : null,
    paidOut: payouts.reduce((n, r) => n + r.cents, 0),
    checks,
    basis:
      "Provider revenue less recorded refunds, expenses and fees. Payout cash is separate, not additional revenue. Fees recorded as expenses replace statement fees. Refunds recorded as expenses are left out because provider refunds are already subtracted.",
    completeness:
      "Estimate; unrecorded costs, period timing differences and unreconciled products may remain.",
  };
}

// Report amounts are integer USD cents. Separate streams must never be added
// together, even when two totals happen to agree.
function shiftMonth(month, delta) {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}
function safe(value) {
  if (!Number.isSafeInteger(value)) throw Error("Report exceeds safe cents");
  return value;
}
export function exportReport(db, month, product = "", today = new Date()) {
  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    month < "0001-01" ||
    month > "9999-11" ||
    (product && !db.prepare("SELECT 1 FROM products WHERE id=?").get(product))
  )
    throw Error("Invalid reporting scope");
  const current = today.toISOString().slice(0, 7);
  if (month > current) throw Error("Select an observed month");
  db.exec("BEGIN");
  try {
    const account = db
      .prepare("SELECT name FROM products WHERE id=?")
      .get(product);
    const manual = db
      .prepare(
        `SELECT substr(date,1,7) period,
 sum(CASE WHEN kind='revenue' THEN cents END) revenue,
 sum(CASE WHEN kind='expense' THEN cents END) expenses FROM entries
 WHERE date>=? AND date<? AND (?='' OR product=?) GROUP BY period`,
      )
      .all(
        shiftMonth(month, -11) + "-01",
        shiftMonth(month, 1) + "-01",
        product,
        product,
      );
    const observed = new Map(manual.map((row) => [row.period, row]));
    const coverage = db.prepare(
      "SELECT count(*) n FROM payouts WHERE date LIKE ? AND (?='' OR product=?)",
    );
    const months = Array.from({ length: 12 }, (_, i) => {
      const period = shiftMonth(month, i - 11);
      const row = observed.get(period);
      const report = financials(db, period, product);
      const provider = report.estimatedProfitBeforeTax !== null;
      const cash = coverage.get(period + "%", product, product).n > 0;
      const expenses = row?.expenses ?? null;
      const revenue = row?.revenue ?? null;
      for (const value of [
        report.gross,
        report.refunds,
        report.recordedFees,
        report.recordedUsageCosts,
        report.allocatedSharedCosts,
        report.paidOut,
        report.recordedExpenses,
      ])
        safe(value);
      return {
        period,
        manualRevenue: revenue,
        manualExpenses: expenses,
        manualBalance:
          revenue === null ? null : safe(revenue - (expenses ?? 0)),
        providerGross: provider ? report.gross : null,
        providerRefunds: provider ? report.refunds : null,
        providerNetBeforeFees: provider
          ? safe(report.gross - report.refunds)
          : null,
        statementFees: cash ? report.recordedFees : null,
        paidOut: cash ? report.paidOut : null,
        recordedUsage: report.recordedUsageCosts,
        sharedAllocation: product ? report.allocatedSharedCosts : null,
        providerProfitEstimate: provider
          ? safe(report.estimatedProfitBeforeTax)
          : null,
        matched: report.checks.filter((c) => c.status === "matched").length,
        mismatched: report.checks.filter((c) => c.status === "mismatch").length,
      };
    });
    const closed = months.filter((row) => row.period < current).slice(-3);
    const inputs = closed.map((r) => r.manualRevenue);
    const estimate = inputs.every(Number.isSafeInteger)
      ? Number((inputs.reduce((sum, n) => sum + BigInt(n), 0n) + 1n) / 3n)
      : null;
    const previous = months.at(-2).manualRevenue,
      selected = months.at(-1).manualRevenue;
    const result = {
      currency: "USD",
      unit: "cents",
      month,
      product: product || null,
      scope: account?.name ?? "All products",
      currentMonthIncomplete: month === current,
      manualChangeCents:
        previous === null || selected === null
          ? null
          : safe(selected - previous),
      forecast: {
        period: shiftMonth(closed.at(-1).period, 1),
        manualRevenueEstimate: estimate,
        basedOn: closed.map((r) => r.period),
      },
      months,
      notes: [
        "Manual and provider records are overlapping alternatives. Never sum them. A missing revenue or payout source is null.",
        "Manual balance subtracts recorded ledger expenses only. Usage and allocation columns are recorded costs only, with zero when none recorded.",
        "Provider profit is pre-tax and subtracts refunds, recorded expenses, statement fees, usage and product allocations. Business usage includes shared costs once.",
        "Payout cash is separate. Matched and mismatched count recorded reconciliation checks only.",
        "Forecast averages three preceding closed months of manual revenue, rounded to the nearest cent. Missing inputs prevent estimation. This is not recurring revenue.",
      ],
    };
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
