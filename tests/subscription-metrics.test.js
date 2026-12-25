import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { ingest, report } from "../revenuecat.js";
import { importHistory } from "../finance.js";
import {
  cohorts,
  loadEvents,
  subscriptionMetrics,
} from "../subscription-metrics.js";
const at = (date) => Date.parse(date + "T00:00:00Z");
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App'),('b','Other')");
  return db;
}
let next = 0;
const event = (type, sub, from, to, extra = {}) => ({
  id: "event-" + ++next,
  type,
  environment: "PRODUCTION",
  app_id: "app",
  store: "APP_STORE",
  transaction_id: "tx-" + next,
  original_transaction_id: sub,
  original_app_user_id: "user-" + sub,
  product_id: "monthly",
  price: 10,
  purchased_at_ms: at(from),
  event_timestamp_ms: at(from),
  expiration_at_ms: at(to),
  period_type: "NORMAL",
  country_code: "US",
  ...extra,
});
const history = () => [
  event("INITIAL_PURCHASE", "1", "2026-01-10", "2026-02-10"),
  event("RENEWAL", "1", "2026-02-10", "2026-03-10"),
  event("RENEWAL", "1", "2026-03-10", "2026-04-10"),
  event("INITIAL_PURCHASE", "2", "2026-01-15", "2026-02-15"),
  event("CANCELLATION", "2", "2026-01-15", "2026-02-15", {
    price: undefined,
    transaction_id: "tx-cancel",
    event_timestamp_ms: at("2026-01-20"),
    cancel_reason: "UNSUBSCRIBE",
  }),
  event("EXPIRATION", "2", "2026-01-15", "2026-02-15", {
    event_timestamp_ms: at("2026-02-15"),
  }),
  event("INITIAL_PURCHASE", "3", "2026-02-05", "2027-02-05", {
    product_id: "annual",
    price: 96,
    original_app_user_id: "user-1",
    country_code: "DE",
  }),
];
const now = at("2026-04-01");

test("metrics separate subscriptions from customers and normalize annual plans", () => {
  const db = setup();
  const events = history();
  importHistory(db, "a", events);
  const feb = subscriptionMetrics(loadEvents(db, "a"), "2026-02", now);
  assert.equal(feb.active, 2);
  assert.equal(feb.customers, 1);
  assert.equal(feb.mrr, 1000 + 800);
  assert.equal(feb.arr, 21600);
  assert.deepEqual([feb.new, feb.renewals, feb.lost], [1, 1, 1]);
  assert.equal(feb.openingActive, 2);
  assert.equal(feb.churn, 0.5);
  assert.equal(feb.revenueChurn, 0.5);
  assert.deepEqual(feb.cycles, [
    ["Annual", 1],
    ["Monthly", 1],
  ]);
  assert.equal(subscriptionMetrics(loadEvents(db, "b"), "2026-02", now), null);
  db.close();
});
test("arrival order and duplicate delivery do not change results", () => {
  const events = history();
  const run = (list) => {
    const db = setup();
    for (const e of list) ingest(db, "a", e);
    const rows = loadEvents(db, "a");
    const result = [
      subscriptionMetrics(rows, "2026-02", now),
      cohorts(rows, "2026-03", now),
      report(db, "2026-02", "a").monthly,
    ];
    db.close();
    return result;
  };
  assert.deepEqual(run(events), run([...events].reverse().concat(events)));
});
test("churn is unavailable when history starts inside the period", () => {
  const db = setup();
  ingest(db, "a", event("RENEWAL", "9", "2026-02-10", "2026-03-10"));
  const feb = subscriptionMetrics(loadEvents(db, "a"), "2026-02", now);
  assert.equal(feb.covered, false);
  assert.equal(feb.churn, null);
  assert.equal(feb.retention, null);
  // A renewal without its purchase did not start in this period.
  assert.equal(feb.new, 0);
  assert.equal(feb.active, 1);
  db.close();
});
test("cohorts leave out subscriptions that have not reached the checkpoint", () => {
  const db = setup();
  importHistory(db, "a", history());
  const rows = cohorts(loadEvents(db, "a"), "2026-03", at("2026-03-12"));
  const january = rows.find((r) => r.cohort === "2026-01");
  assert.equal(january.size, 2);
  assert.deepEqual(january.retained.slice(0, 4), [1, 0.5, 1, null]);
  db.close();
});
test("refund ends access and a reversed refund restores revenue and access", () => {
  const db = setup();
  const purchase = event("INITIAL_PURCHASE", "1", "2026-02-01", "2026-03-01");
  const refund = event("CANCELLATION", "1", "2026-02-01", "2026-03-01", {
    transaction_id: purchase.transaction_id,
    price: -10,
    event_timestamp_ms: at("2026-02-05"),
    cancel_reason: "CUSTOMER_SUPPORT",
  });
  ingest(db, "a", purchase);
  ingest(db, "a", refund);
  assert.equal(subscriptionMetrics(loadEvents(db), "2026-02", now).active, 0);
  assert.deepEqual(report(db, "2026-02", "a").monthly, {
    gross: 1000,
    refunds: 1000,
    net: 0,
  });
  ingest(db, "a", {
    ...refund,
    id: "reversed",
    type: "REFUND_REVERSED",
    price: 10,
    cancel_reason: undefined,
    event_timestamp_ms: at("2026-02-20"),
  });
  assert.equal(subscriptionMetrics(loadEvents(db), "2026-02", now).active, 1);
  assert.equal(report(db, "2026-02", "a").monthly.net, 1000);
  db.close();
});
test("trials, plan changes and reactivation are classified from paid terms", () => {
  const db = setup();
  for (const e of [
    event("INITIAL_PURCHASE", "t", "2026-02-01", "2026-02-08", {
      period_type: "TRIAL",
      price: 0,
    }),
    event("RENEWAL", "t", "2026-02-08", "2026-03-08"),
    event("INITIAL_PURCHASE", "u", "2026-02-01", "2026-02-08", {
      period_type: "TRIAL",
      price: 0,
    }),
    event("INITIAL_PURCHASE", "p", "2026-01-05", "2026-02-05"),
    event("RENEWAL", "p", "2026-02-05", "2026-03-05", {
      product_id: "pro",
      price: 20,
    }),
    event("INITIAL_PURCHASE", "r", "2025-11-05", "2025-12-05"),
    event("RENEWAL", "r", "2026-02-20", "2026-03-20"),
  ])
    ingest(db, "a", e);
  const m = subscriptionMetrics(loadEvents(db, "a"), "2026-02", now);
  assert.equal(m.trialConversion, 0.5);
  assert.deepEqual([m.upgrades, m.downgrades, m.reactivations], [1, 0, 1]);
  assert.equal(m.active, 3);
  db.close();
});
test("customer identifiers are never stored in readable form", () => {
  const db = setup();
  ingest(db, "a", event("INITIAL_PURCHASE", "1", "2026-01-01", "2026-02-01"));
  assert.ok(!JSON.stringify(loadEvents(db)).includes("user-1"));
  db.close();
});

test("entitlements count active subscriptions and admit missing data", () => {
  const db = setup();
  const later = at("2026-01-20");
  const add = (sub, extra) =>
    ingest(
      db,
      "a",
      event("INITIAL_PURCHASE", sub, "2026-01-10", "2026-02-10", extra),
    );
  add("e1", { entitlement_ids: ["pro", "sync"] });
  add("e2", { entitlement_ids: ["pro", 5] });
  add("e3", { entitlement_ids: [] });
  add("e4");
  const { entitlements } = subscriptionMetrics(
    loadEvents(db, "a"),
    "2026-01",
    later,
  );
  assert.deepEqual(entitlements, [
    ["pro", 2],
    ["No entitlement", 1],
    ["Not reported", 1],
    ["sync", 1],
  ]);
  db.close();
});
