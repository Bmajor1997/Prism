import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { ingest, normalize, report } from "../revenuecat.js";

const at = Date.parse("2026-03-10T12:00:00Z");
const sale = {
  id: "e1",
  app_id: "app",
  environment: "PRODUCTION",
  type: "INITIAL_PURCHASE",
  transaction_id: "t1",
  price: 9.99,
  purchased_at_ms: at,
  expiration_at_ms: at + 30 * 864e5,
};

test("test purchases never count as revenue", () => {
  // Each event has its own transaction, so only the environment can exclude it.
  assert.equal(normalize({ ...sale, environment: "SANDBOX" }), null);
  assert.equal(normalize({ ...sale, environment: undefined }), null);
  assert.equal(normalize({ ...sale, type: "TEST" }), null);
  assert.equal(normalize(sale).cents, 999);
});

test("an event that cannot be a real transaction is refused", () => {
  for (const change of [
    { transaction_id: undefined },
    { price: undefined },
    { price: Number.NaN },
    { price: -1 },
    { purchased_at_ms: undefined },
    { purchased_at_ms: -1 },
    { price: Number.MAX_SAFE_INTEGER },
  ])
    assert.throws(
      () => normalize({ ...sale, ...change }),
      /Invalid (transaction|price)/,
      JSON.stringify(change),
    );
  for (const event of [
    null,
    { ...sale, id: undefined },
    { ...sale, id: "x".repeat(201) },
    { ...sale, app_id: undefined },
  ])
    assert.throws(() => normalize(event), /Invalid event/);
});

test("refunds use the refund date and a positive amount", () => {
  const refund = normalize({
    ...sale,
    type: "CANCELLATION",
    cancel_reason: "CUSTOMER_SUPPORT",
    price: -9.99,
    event_timestamp_ms: Date.parse("2026-04-02T00:00:00Z"),
  });
  assert.deepEqual(
    [refund.kind, refund.cents, refund.date],
    ["refund", 999, "2026-04-02"],
  );
  // Turning off renewal is not a refund.
  assert.equal(
    normalize({ ...sale, type: "CANCELLATION", cancel_reason: "UNSUBSCRIBE" }),
    null,
  );
});

test("unknown details stay unknown instead of being guessed", () => {
  const known = normalize({
    ...sale,
    commission_percentage: 0.15,
    tax_percentage: 1,
    product_id: "plus",
    store: "PLAY_STORE",
    country_code: "US",
    currency: "EUR",
    price_in_purchased_currency: 8.5,
  });
  assert.deepEqual(
    [known.commission, known.tax, known.item, known.store],
    [150, 999, "plus", "PLAY_STORE"],
  );
  assert.deepEqual(
    [known.country, known.originalCurrency, known.originalAmount],
    ["US", "EUR", 8.5],
  );
  const unknown = normalize({
    ...sale,
    commission_percentage: 1.5,
    tax_percentage: -0.1,
    product_id: "x".repeat(301),
    country_code: "USA",
    currency: "euro",
    expiration_at_ms: undefined,
  });
  for (const key of [
    "commission",
    "tax",
    "item",
    "country",
    "originalCurrency",
    "stream",
  ])
    assert.equal(unknown[key], null, key);
  assert.equal(
    normalize({ ...sale, expiration_at_ms: null }).stream,
    "one_time",
  );
});

test("the annual total covers the year and the monthly total only the month", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "Product");
  const add = (id, date, price) =>
    ingest(db, "p", {
      ...sale,
      id,
      transaction_id: id,
      price,
      purchased_at_ms: Date.parse(date),
    });
  add("a", "2026-01-31T23:59:59Z", 1);
  add("b", "2026-02-01T00:00:00Z", 2);
  add("c", "2025-12-31T23:59:59Z", 4);
  const { monthly, annual } = report(db, "2026-02", "p");
  assert.equal(monthly.gross, 200);
  assert.equal(annual.gross, 300);
  assert.throws(() => report(db, "2026-2", "p"), /Invalid month/);
  db.close();
});

const cancelled = {
  ...sale,
  type: "CANCELLATION",
  cancel_reason: "CUSTOMER_SUPPORT",
  price: -9.99,
};
const restored = { ...sale, type: "REFUND_REVERSED" };
const with_product = (check) => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "Product");
  try {
    return check((...events) => {
      for (const event of events) ingest(db, "p", event);
      return report(db, "2026-03", "p").monthly;
    }, db);
  } finally {
    db.close();
  }
};

test("a repeated refund notice is subtracted once, also after a reversal", () => {
  with_product((after) => {
    const kept = { gross: 999, refunds: 0, net: 999 },
      refunded = { gross: 999, refunds: 999, net: 0 };
    assert.deepEqual(after(sale), kept);
    assert.deepEqual(after({ ...cancelled, id: "refund" }), refunded);
    assert.deepEqual(after({ ...cancelled, id: "refund again" }), refunded);
    assert.deepEqual(after({ ...restored, id: "reversal" }), kept);
    assert.deepEqual(after({ ...restored, id: "reversal again" }), kept);
    assert.deepEqual(after({ ...cancelled, id: "second refund" }), refunded);
    assert.deepEqual(after({ ...restored, id: "second reversal" }), kept);
  });
});

test("a refund reversal without an amount changes no money", () => {
  assert.equal(normalize({ ...restored, price: undefined }), null);
  assert.equal(normalize(restored).kind, "refund_reversal");
  // Only a cancellation can be a refund, whatever reason another event names.
  assert.equal(
    normalize({
      ...sale,
      type: "EXPIRATION",
      cancel_reason: "CUSTOMER_SUPPORT",
    }),
    null,
  );
});

test("importing history again fills missing details and adds no money", () => {
  with_product((after, db) => {
    after(sale);
    const { net } = after({ ...sale, product_id: "plus", store: "APP_STORE" });
    assert.equal(net, 999);
    const { item, store } = db
      .prepare("SELECT item,store FROM provider_ledger")
      .get();
    assert.deepEqual([item, store], ["plus", "APP_STORE"]);
  });
});

test("an event that cannot be saved leaves the ledger usable", () => {
  with_product((after, db) => {
    db.exec(
      "CREATE TRIGGER full BEFORE INSERT ON provider_ledger WHEN NEW.event='broken' BEGIN SELECT RAISE(ABORT,'disk full'); END",
    );
    const broken = { ...sale, id: "broken", transaction_id: "t2" };
    assert.throws(() => after(broken), /disk full/);
    // Nothing of the failed event stays, so a later delivery is counted.
    db.exec("DROP TRIGGER full");
    assert.equal(after(broken).net, 999);
  });
});

test("a sale keeps what the provider said about it, up to each limit", () => {
  const row = normalize({
    ...sale,
    id: "e".repeat(200),
    price: 0,
    purchased_at_ms: 0,
    product_id: "p".repeat(300),
    store: "PLAY_STORE",
    currency: "EUR",
    commission_percentage: 0,
    tax_percentage: 1,
  });
  assert.deepEqual(
    [row.kind, row.cents, row.date, row.currency, row.source, row.basis],
    [
      "revenue",
      0,
      "1970-01-01",
      "USD",
      "revenuecat",
      "RevenueCat USD price; estimated gross",
    ],
  );
  assert.deepEqual(
    [row.item.length, row.store, row.originalCurrency, row.commission, row.tax],
    [300, "PLAY_STORE", "EUR", 0, 0],
  );
  assert.equal(normalize({ ...sale, commission_percentage: 0 }).commission, 0);
  const unknown = normalize({
    ...sale,
    product_id: "p".repeat(301),
    store: ["PLAY_STORE"],
    currency: "XEUR",
  });
  assert.deepEqual(
    [unknown.item, unknown.store, unknown.originalCurrency],
    [null, null, null],
  );
  assert.equal(normalize({ ...sale, currency: "EURX" }).originalCurrency, null);
  // A sale is dated when it was bought, even if the notice came later.
  assert.equal(
    normalize({ ...sale, event_timestamp_ms: at + 40 * 864e5 }).date,
    "2026-03-10",
  );
});

test("a renewal counts as revenue and keeps the subscription current", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "Product");
  const renewal = {
    ...sale,
    type: "RENEWAL",
    app_user_id: "person",
    store: "PLAY_STORE",
    original_transaction_id: "t1",
    product_id: "monthly",
    event_timestamp_ms: at,
  };
  ingest(db, "p", renewal);
  ingest(db, "p", { ...renewal, id: "e2", transaction_id: "t2" });
  const found = report(db, "2026-03", "p");
  assert.equal(found.monthly.gross, 1998);
  assert.equal(found.currency, "USD");
  assert.equal(found.coverage, "Webhook history only; not reconciled");
  assert.equal(
    found.basis,
    "Estimated gross USD; excludes fees, taxes, manual entries and expenses",
  );
  const kept = (table) =>
    db.prepare(`SELECT count(*) n FROM ${table}`).get().n > 0;
  assert.ok(kept("subscription_records"), "the subscription itself");
  assert.ok(kept("subscription_events"), "its history");
  assert.equal(
    report(db, "2026-03", "other").coverage,
    "Unavailable: no ingested financial events",
  );
  for (const month of ["12026-03", "2026-031", "2026-13"])
    assert.throws(() => report(db, month, "p"), /Invalid month/);
});
