import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { ingest } from "../revenuecat.js";
import { evaluate, saveGoal } from "../goals.js";
import { generateBriefing, sections } from "../briefings.js";
import { readView, views } from "../views.js";
const now = Date.parse("2026-04-01T09:00:00Z");
const find = (view, title) =>
  view.tables.find((t) => t.title.startsWith(title));

// The owner must see one figure for one question, wherever it is asked.
test("every workspace reports the same revenue, profit and subscriptions", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App'),('b','Other')");
  const entry = db.prepare("INSERT INTO entries VALUES(?,?,?,?,?)");
  entry.run("m1", "b", "revenue", 30000, "2026-03-04");
  entry.run("m2", "b", "expense", 12000, "2026-03-05");
  entry.run("m3", "a", "expense", 700, "2026-03-05");
  for (const id of ["1", "2"])
    ingest(db, "a", {
      id: "evt" + id,
      type: "INITIAL_PURCHASE",
      environment: "PRODUCTION",
      app_id: "app",
      store: "APP_STORE",
      transaction_id: "tx" + id,
      original_transaction_id: "tx" + id,
      original_app_user_id: "user" + id,
      product_id: "monthly",
      price: 10,
      price_in_purchased_currency: 10,
      currency: "USD",
      purchased_at_ms: Date.parse("2026-03-10T00:00:00Z"),
      event_timestamp_ms: Date.parse("2026-03-10T00:00:00Z"),
      expiration_at_ms: Date.parse("2026-04-10T00:00:00Z"),
      period_type: "NORMAL",
    });
  db.prepare(
    "INSERT INTO payouts(product,reference,cents,fees,date) VALUES('a','p1',1700,0,'2026-03-30')",
  ).run();
  const view = (name, product = "", extra = {}) =>
    readView(
      db,
      new URLSearchParams({ name, month: "2026-03", product, ...extra }),
      now,
    );
  const goal = (metric, product) => {
    saveGoal(
      db,
      {
        metric,
        product,
        target: "9000",
        cadence: "monthly",
        starts: "2026-03-01",
      },
      {},
      now,
    );
    const g = db.prepare("SELECT * FROM goals ORDER BY rowid DESC").get();
    const start = Date.parse("2026-03-01");
    return evaluate(db, g, now, { start, end: Date.parse("2026-04-01") }).value;
  };
  generateBriefing(
    db,
    {
      cadence: "monthly",
      zone: "UTC",
      ...Object.fromEntries(
        Object.keys(sections).map((k) => ["include_" + k, "yes"]),
      ),
    },
    {},
    now,
  );
  const briefing = view("briefings");
  const line = (table, name) =>
    find(briefing, table).rows.find((r) => r[0] === name)[1][1];
  const statement = view("finance-profit");
  const amount = (name) =>
    statement.tables.flatMap((t) => t.rows).find((r) => r[0] === name)?.[1];

  assert.equal(
    line("Revenue, costs", "Gross revenue"),
    32000,
    "payouts add nothing",
  );
  assert.equal(goal("monthly_revenue", ""), 32000);
  assert.equal(amount("Gross revenue"), 32000);
  assert.equal(
    line("Revenue, costs", "Estimated operating profit"),
    amount("Estimated operating profit"),
  );
  assert.equal(goal("net_profit", ""), amount("Estimated operating profit"));
  const each = find(briefing, "Product performance").rows;
  assert.equal(
    each.reduce((n, r) => n + r[1], 0),
    line("Revenue, costs", "Net revenue"),
  );
  assert.equal(
    each.reduce((n, r) => n + r[3], 0),
    line("Revenue, costs", "Estimated operating profit"),
  );

  assert.equal(goal("paying_subscribers", "a"), 2);
  assert.equal(line("Subscriptions", "Active paid subscriptions"), 2);
  assert.equal(
    line("Subscriptions", "Monthly recurring revenue"),
    goal("mrr", "a"),
  );
  const compared = view("comparison").tables[0];
  const column = compared.columns.findIndex(([n]) => /revenue/i.test(n));
  assert.ok(compared.rows.flat().includes(2) && column > 0);
  db.close();
});

test("every report opens for an empty business and for each product", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  for (const product of ["", "a"]) {
    if (product) db.exec("INSERT INTO products VALUES('a','App')");
    for (const name of Object.keys(views)) {
      const v = readView(
        db,
        new URLSearchParams({ name, month: "2026-03", product }),
        now,
        { publishing: true, base: "http://localhost" },
      );
      for (const t of v.tables)
        for (const r of t.rows)
          assert.equal(r.length, t.columns.length, name + " " + t.title);
      // An empty business has no revenue. It does not have zero revenue.
      assert.ok(
        !v.cards.some(([n, value]) => /revenue|profit/i.test(n) && value === 0),
        name,
      );
    }
  }
  db.close();
});
