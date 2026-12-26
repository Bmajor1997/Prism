import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { performance } from "../profit.js";
import { searchRecords, compareProducts } from "../public/discovery.js";
test("search scopes products, ranks title matches, excludes secrets and caps results", () => {
  const state = {
    products: [
      { id: "a", name: "Alpha" },
      { id: "b", name: "Beta" },
    ],
    feedback: [
      { id: "f", product: "a", title: "Checkout issue", body: "Alpha bug" },
    ],
    integrations: [{ product: "a", secret: "never-search-this" }],
  };
  assert.equal(searchRecords(state, "Alpha", "a").length, 2);
  assert.equal(searchRecords(state, "Alpha", "b").length, 0);
  assert.equal(searchRecords(state, "never-search-this").length, 0);
  assert.equal(searchRecords(state, "a").length, 0);
  assert.equal(searchRecords(state, "Alpha")[0].type, "Application");
  state.content = Array.from({ length: 50 }, (_, i) => ({
    id: String(i),
    product: "a",
    title: "Alpha " + i,
  }));
  assert.equal(searchRecords(state, "Alpha").length, 30);
});
test("comparisons preserve missing data and isolate dates and products", () => {
  const products = [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
    db = new DatabaseSync(":memory:");
  migrate(db);
  for (const { id, name } of products)
    db.prepare("INSERT INTO products VALUES(?,?)").run(id, name);
  for (const [i, e] of [
    ["a", "revenue", 1200, "2026-12-01"],
    ["a", "expense", 300, "2026-12-02"],
    ["b", "revenue", 100, "2025-12-01"],
  ].entries())
    db.prepare("INSERT INTO entries VALUES(?,?,?,?,?)").run("e" + i, ...e);
  assert.deepEqual(compareProducts(products, performance(db, "2026-12").rows), [
    { id: "a", name: "A", revenue: 1200, expenses: 300, profit: 900 },
    { id: "b", name: "B", revenue: null, expenses: null, profit: null },
  ]);
  // Before the figures arrive nothing is known, which is not the same as zero.
  assert.deepEqual(compareProducts(products.slice(0, 1), []), [
    { id: "a", name: "A", revenue: null, expenses: null, profit: null },
  ]);
});
