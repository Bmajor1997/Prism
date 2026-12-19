import { updateSubscription } from "./subscriptions.js";
import { allocationSummary } from "./allocations.js";
import { normalize } from "./revenuecat.js";
import { validDate } from "./domain.js";
export function importHistory(db, product, events) {
  if (!Array.isArray(events) || events.length > 50 || !events.length)
    throw Error("Import 1–50 events");
  const rows = events.map((e) => ({ event: e, row: normalize(e) }));
  db.exec("BEGIN IMMEDIATE");
  try {
    let inserted = 0;
    for (const { event, row } of rows) {
      updateSubscription(db, product, event);
      const seen = db
        .prepare("INSERT OR IGNORE INTO webhook_receipts VALUES (?,?)")
        .run(product, event.id);
      if (seen.changes && row)
        inserted += Number(
          db
            .prepare(
              "INSERT OR IGNORE INTO provider_ledger VALUES (?,?,?,?,?,?,?,?)",
            )
            .run(
              product,
              row.event,
              row.transaction,
              row.kind,
              row.cents,
              row.date,
              row.currency,
              row.basis,
            ).changes,
        );
    }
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
export function financials(db, month, product) {
  const ledger = db
    .prepare(
      "SELECT * FROM provider_ledger WHERE date LIKE ? AND (?='' OR product=?)",
    )
    .all(month + "%", product, product);
  const gross = ledger
      .filter((r) => r.kind === "revenue")
      .reduce((n, r) => n + r.cents, 0),
    refunds = ledger
      .filter((r) => r.kind === "refund")
      .reduce((n, r) => n + r.cents, 0);
  const payouts = db
    .prepare("SELECT * FROM payouts WHERE date LIKE ? AND (?='' OR product=?)")
    .all(month + "%", product, product);
  const expenses = db
    .prepare(
      "SELECT cents FROM entries WHERE kind='expense' AND date LIKE ? AND (?='' OR product=?)",
    )
    .all(month + "%", product, product)
    .reduce((n, r) => n + r.cents, 0);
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
  const fees = payouts.reduce((n, r) => n + r.fees, 0);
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
        actualRefunds = rows
          .filter((r) => r.kind === "refund")
          .reduce((n, r) => n + r.cents, 0);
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
      "Provider revenue less recorded refunds, expenses and fees. Payout cash is separate, not additional revenue. Exclude statement fees from manual expenses to avoid double counting.",
    completeness:
      "Estimate; unrecorded costs, period timing differences and unreconciled products may remain.",
  };
}
