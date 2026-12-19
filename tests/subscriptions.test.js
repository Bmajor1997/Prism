import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { ingest } from "../revenuecat.js";
import { importHistory } from "../finance.js";
import { subscriptionSummary } from "../subscriptions.js";
const now = Date.UTC(2026, 11, 18);
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  for (const p of ["a", "b"])
    db.prepare("INSERT INTO products VALUES (?,?)").run(p, p);
  return db;
}
const event = {
  id: "purchase",
  app_id: "app",
  environment: "PRODUCTION",
  type: "INITIAL_PURCHASE",
  store: "APP_STORE",
  original_transaction_id: "original",
  transaction_id: "t1",
  product_id: "monthly",
  price: 10,
  period_type: "NORMAL",
  purchased_at_ms: now - 10000,
  event_timestamp_ms: now - 10000,
  expiration_at_ms: now + 100000,
};
test("purchase evidence survives reversed lifecycle delivery and history import", () => {
  const cancel = {
    ...event,
    id: "cancel",
    type: "CANCELLATION",
    event_timestamp_ms: now - 1000,
  };
  delete cancel.price;
  for (const importEvents of [false, true]) {
    const results = [];
    for (const events of [
      [event, cancel],
      [cancel, event],
    ]) {
      const db = setup();
      if (importEvents) importHistory(db, "a", events);
      else for (const e of events) ingest(db, "a", e);
      results.push(subscriptionSummary(db, now).products[0]);
      db.close();
    }
    assert.deepEqual(results[0], results[1]);
    assert.equal(results[0].paying, 1);
    assert.equal(results[0].cancelling, 1);
  }
});
test("observed subscriptions deduplicate renewals, isolate products and reject stale expiration", () => {
  const db = setup();
  ingest(db, "a", event);
  ingest(db, "a", event);
  ingest(db, "a", {
    ...event,
    id: "renew",
    type: "RENEWAL",
    transaction_id: "t2",
    event_timestamp_ms: now - 5000,
  });
  ingest(db, "a", {
    ...event,
    id: "stale",
    type: "EXPIRATION",
    event_timestamp_ms: now - 20000,
  });
  let s = subscriptionSummary(db, now);
  assert.equal(s.products[0].paying, 1);
  assert.equal(s.products[1].paying, null);
  ingest(db, "a", {
    ...event,
    id: "cancel",
    type: "CANCELLATION",
    cancel_reason: "UNSUBSCRIBE",
    event_timestamp_ms: now - 1000,
  });
  assert.equal(subscriptionSummary(db, now).products[0].paying, 1);
  assert.equal(subscriptionSummary(db, now).products[0].cancelling, 1);
  ingest(db, "a", {
    ...event,
    id: "refund",
    type: "CANCELLATION",
    cancel_reason: "CUSTOMER_SUPPORT",
    price: -10,
    event_timestamp_ms: now - 500,
  });
  assert.equal(subscriptionSummary(db, now).products[0].paying, 1);
  ingest(db, "a", {
    ...event,
    id: "expired",
    type: "EXPIRATION",
    event_timestamp_ms: now + 1000,
  });
  assert.equal(subscriptionSummary(db, now + 2000).products[0].paying, 0);
  db.close();
});
test("trial, sandbox and incomplete data never fabricate paying subscribers; imports rebuild lifecycle", () => {
  const db = setup();
  ingest(db, "a", { ...event, id: "trial", period_type: "TRIAL", price: 0 });
  assert.equal(subscriptionSummary(db, now).products[0].trials, 1);
  assert.equal(subscriptionSummary(db, now).products[0].paying, 0);
  ingest(db, "b", { ...event, id: "sandbox", environment: "SANDBOX" });
  assert.equal(subscriptionSummary(db, now).products[1].paying, null);
  importHistory(db, "b", [{ ...event, id: "historic" }]);
  assert.equal(subscriptionSummary(db, now).products[1].paying, 1);
  db.prepare("DELETE FROM subscription_records WHERE product=?").run("b");
  importHistory(db, "b", [{ ...event, id: "historic" }]);
  assert.equal(subscriptionSummary(db, now).products[1].paying, 1);
  assert.equal(
    db.prepare("SELECT count(*) n FROM provider_ledger WHERE product='b'").get()
      .n,
    1,
  );
  db.close();
});
