import { updateSubscription } from "./subscriptions.js";
export function normalize(event) {
  if (
    !event ||
    typeof event.id !== "string" ||
    event.id.length > 200 ||
    typeof event.app_id !== "string"
  )
    throw Error("Invalid event");
  if (event.environment !== "PRODUCTION" || event.type === "TEST") return null;
  const sale = [
    "INITIAL_PURCHASE",
    "RENEWAL",
    "NON_RENEWING_PURCHASE",
  ].includes(event.type);
  const refund =
    event.type === "CANCELLATION" && event.cancel_reason === "CUSTOMER_SUPPORT";
  if (!sale && !refund) return null;
  if (
    typeof event.transaction_id !== "string" ||
    !Number.isFinite(event.price) ||
    (!refund && event.price < 0) ||
    !Number.isSafeInteger(event.purchased_at_ms) ||
    event.purchased_at_ms < 0
  )
    throw Error("Invalid transaction");
  const cents = Math.round(Math.abs(event.price) * 100);
  if (!Number.isSafeInteger(cents)) throw Error("Invalid price");
  return {
    event: event.id,
    transaction: event.transaction_id,
    kind: refund ? "refund" : "revenue",
    cents,
    date: new Date(
      refund
        ? event.event_timestamp_ms || event.purchased_at_ms
        : event.purchased_at_ms,
    )
      .toISOString()
      .slice(0, 10),
    currency: "USD",
    basis: "RevenueCat USD price; estimated gross",
    source: "revenuecat",
  };
}
export function ingest(db, product, event) {
  const row = normalize(event);
  db.exec("BEGIN IMMEDIATE");
  try {
    const seen = db
      .prepare("INSERT OR IGNORE INTO webhook_receipts VALUES (?,?)")
      .run(product, event.id);
    if (seen.changes && row)
      db.prepare(
        "INSERT OR IGNORE INTO provider_ledger(product,event,transaction_id,kind,cents,date,currency,basis) VALUES (?,?,?,?,?,?,?,?)",
      ).run(
        product,
        row.event,
        row.transaction,
        row.kind,
        row.cents,
        row.date,
        row.currency,
        row.basis,
      );
    updateSubscription(db, product, event);
    db.exec("COMMIT");
    return row;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function report(db, month, product) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error("Invalid month");
  const rows = db
    .prepare("SELECT * FROM provider_ledger WHERE (?='' OR product=?)")
    .all(product, product);
  const totals = (prefix) => {
    const selected = rows.filter((r) => r.date.startsWith(prefix));
    const gross = selected
        .filter((r) => r.kind === "revenue")
        .reduce((n, r) => n + r.cents, 0),
      refunds = selected
        .filter((r) => r.kind === "refund")
        .reduce((n, r) => n + r.cents, 0);
    return { gross, refunds, net: gross - refunds };
  };
  return {
    currency: "USD",
    month,
    monthly: totals(month),
    annual: totals(month.slice(0, 4)),
    coverage: rows.length
      ? "Webhook history only; not reconciled"
      : "Unavailable: no ingested financial events",
    basis:
      "Estimated gross USD; excludes fees, taxes, manual entries and expenses",
    rows,
  };
}
