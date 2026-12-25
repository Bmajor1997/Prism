import { updateSubscription } from "./subscriptions.js";
import { recordLifecycle } from "./subscription-metrics.js";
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
  const reversal = event.type === "REFUND_REVERSED";
  if (!sale && !refund && !reversal) return null;
  // Without an amount the reversal still restores the subscription.
  if (reversal && !Number.isFinite(event.price)) return null;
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
  // Rates are optional estimates from the provider. Absent stays unknown.
  const share = (rate) =>
    Number.isFinite(rate) && rate >= 0 && rate <= 1
      ? Math.round(cents * rate)
      : null;
  const label = (value, max) =>
    typeof value === "string" && value && value.length <= max ? value : null;
  return {
    event: event.id,
    transaction: event.transaction_id,
    kind: refund ? "refund" : reversal ? "refund_reversal" : "revenue",
    cents,
    date: new Date(
      refund || reversal
        ? event.event_timestamp_ms || event.purchased_at_ms
        : event.purchased_at_ms,
    )
      .toISOString()
      .slice(0, 10),
    currency: "USD",
    basis: "RevenueCat USD price; estimated gross",
    source: "revenuecat",
    stream:
      event.type === "NON_RENEWING_PURCHASE"
        ? "one_time"
        : Number.isSafeInteger(event.expiration_at_ms)
          ? "subscription"
          : event.expiration_at_ms === null
            ? "one_time"
            : null,
    item: label(event.product_id, 300),
    store: label(event.store, 100),
    country: /^[A-Z]{2}$/.test(event.country_code) ? event.country_code : null,
    commission: share(event.commission_percentage),
    tax: share(event.tax_percentage),
    originalCurrency: /^[A-Z]{3}$/.test(event.currency) ? event.currency : null,
    originalAmount: Number.isFinite(event.price_in_purchased_currency)
      ? Math.abs(event.price_in_purchased_currency)
      : null,
  };
}
// Shared by webhooks and history imports so both deduplicate identically.
export function recordEvent(db, product, event, row = normalize(event)) {
  updateSubscription(db, product, event);
  recordLifecycle(db, product, event);
  const seen = db
    .prepare("INSERT OR IGNORE INTO webhook_receipts VALUES (?,?)")
    .run(product, event.id);
  if (!row) return 0;
  if (!seen.changes) {
    // Importing history again fills details that older versions did not store.
    db.prepare(
      `UPDATE provider_ledger SET stream=COALESCE(stream,?),item=COALESCE(item,?),store=COALESCE(store,?),country=COALESCE(country,?),
 commission=COALESCE(commission,?),tax=COALESCE(tax,?),original_currency=COALESCE(original_currency,?),original_amount=COALESCE(original_amount,?)
 WHERE product=? AND event=? AND cents=?`,
    ).run(
      row.stream,
      row.item,
      row.store,
      row.country,
      row.commission,
      row.tax,
      row.originalCurrency,
      row.originalAmount,
      product,
      event.id,
      row.cents,
    );
    return 0;
  }
  // A sale can be refunded, restored and refunded again. A second notice of
  // the same refund changes nothing.
  if (row.kind !== "revenue") {
    const { refunds, reversals } = db
      .prepare(
        "SELECT COALESCE(sum(kind='refund'),0) refunds,COALESCE(sum(kind='refund_reversal'),0) reversals FROM provider_ledger WHERE product=? AND transaction_id=?",
      )
      .get(product, row.transaction);
    if (
      row.kind === "refund"
        ? refunds > reversals
        : reversals && reversals >= refunds
    )
      return 0;
  }
  return Number(
    db
      .prepare(
        `INSERT OR IGNORE INTO provider_ledger(product,event,transaction_id,kind,cents,date,currency,basis,stream,item,store,country,commission,tax,original_currency,original_amount)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
        row.stream,
        row.item,
        row.store,
        row.country,
        row.commission,
        row.tax,
        row.originalCurrency,
        row.originalAmount,
      ).changes,
  );
}
export const refundsNet = (rows) =>
  rows.reduce(
    (n, r) =>
      n +
      (r.kind === "refund"
        ? r.cents
        : r.kind === "refund_reversal"
          ? -r.cents
          : 0),
    0,
  );
export function ingest(db, product, event) {
  const row = normalize(event);
  db.exec("BEGIN IMMEDIATE");
  try {
    recordEvent(db, product, event, row);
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
      refunds = refundsNet(selected);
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
