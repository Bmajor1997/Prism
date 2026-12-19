const supported = [
  "INITIAL_PURCHASE",
  "RENEWAL",
  "CANCELLATION",
  "UNCANCELLATION",
  "EXPIRATION",
  "BILLING_ISSUE",
  "SUBSCRIPTION_PAUSED",
];
export function updateSubscription(db, product, event) {
  if (event.environment !== "PRODUCTION" || !supported.includes(event.type))
    return;
  const expires = event.expiration_at_ms,
    updated = event.event_timestamp_ms ?? event.purchased_at_ms;
  if (
    typeof event.store !== "string" ||
    !event.store ||
    event.store.length > 100 ||
    typeof event.original_transaction_id !== "string" ||
    !event.original_transaction_id ||
    event.original_transaction_id.length > 300 ||
    typeof event.product_id !== "string" ||
    event.product_id.length > 300 ||
    !Number.isSafeInteger(expires) ||
    expires < 0 ||
    !Number.isSafeInteger(updated) ||
    updated < 0 ||
    typeof event.id !== "string"
  )
    return;
  const previous = db
    .prepare(
      "SELECT * FROM subscription_records WHERE product=? AND store=? AND original_transaction=?",
    )
    .get(product, event.store, event.original_transaction_id);
  const trial = event.period_type === "TRIAL";
  let status = trial ? "trial" : "active";
  if (event.type === "CANCELLATION") status = "cancelled";
  if (event.type === "EXPIRATION") status = "expired";
  if (event.type === "BILLING_ISSUE") status = "billing_issue";
  if (event.type === "SUBSCRIPTION_PAUSED") status = "paused";
  const paying =
    event.is_family_share === true
      ? 0
      : trial
        ? 0
        : ["INITIAL_PURCHASE", "RENEWAL"].includes(event.type) &&
            typeof event.price === "number"
          ? Number(event.price > 0)
          : (previous?.paying ?? 0);
  db.prepare(
    `INSERT INTO subscription_records VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(product,store,original_transaction) DO UPDATE SET tier=excluded.tier,status=excluded.status,paying=excluded.paying,expires=excluded.expires,updated_ms=excluded.updated_ms,last_event=excluded.last_event WHERE excluded.updated_ms>subscription_records.updated_ms OR (excluded.updated_ms=subscription_records.updated_ms AND excluded.last_event>subscription_records.last_event)`,
  ).run(
    product,
    event.store,
    event.original_transaction_id,
    event.product_id,
    status,
    paying,
    expires,
    updated,
    event.id,
  );
  // Payment evidence has its own clock: an older purchase arriving after a
  // cancellation must still establish paid access without reverting lifecycle.
  if (
    ["INITIAL_PURCHASE", "RENEWAL"].includes(event.type) &&
    (trial || event.is_family_share === true || Number.isFinite(event.price))
  ) {
    db.prepare(
      `INSERT INTO subscription_payments VALUES (?,?,?,?,?,?) ON CONFLICT(product,store,original_transaction) DO UPDATE SET paying=excluded.paying,updated_ms=excluded.updated_ms,last_event=excluded.last_event WHERE excluded.updated_ms>subscription_payments.updated_ms OR (excluded.updated_ms=subscription_payments.updated_ms AND excluded.last_event>subscription_payments.last_event)`,
    ).run(
      product,
      event.store,
      event.original_transaction_id,
      paying,
      updated,
      event.id,
    );
  }
  db.prepare(
    `UPDATE subscription_records SET paying=COALESCE((SELECT paying FROM subscription_payments WHERE product=? AND store=? AND original_transaction=?),paying) WHERE product=? AND store=? AND original_transaction=?`,
  ).run(
    product,
    event.store,
    event.original_transaction_id,
    product,
    event.store,
    event.original_transaction_id,
  );
}
export function subscriptionSummary(db, now = Date.now()) {
  const rows = db.prepare("SELECT * FROM subscription_records").all();
  const products = db
    .prepare("SELECT id FROM products")
    .all()
    .map(({ id }) => {
      const selected = rows.filter((r) => r.product === id);
      const active = (r) => r.expires > now;
      return {
        product: id,
        observed: selected.length,
        paying: selected.length
          ? selected.filter(
              (r) =>
                active(r) &&
                r.paying &&
                ["active", "cancelled"].includes(r.status),
            ).length
          : null,
        trials: selected.length
          ? selected.filter((r) => active(r) && r.status === "trial").length
          : null,
        cancelling: selected.filter(
          (r) => active(r) && r.status === "cancelled",
        ).length,
        expired: selected.filter((r) => !active(r) || r.status === "expired")
          .length,
        billingIssues: selected.filter(
          (r) => active(r) && r.status === "billing_issue",
        ).length,
        tiers: [...new Set(selected.map((r) => r.tier))],
      };
    });
  return {
    products,
    asOf: new Date(now).toISOString(),
    coverage:
      "Observed production webhook/import records only, not a reconciled provider total. Counts are subscriptions, not unique customers. Billing-issue/paused/family-shared access is excluded from paying counts.",
  };
}
