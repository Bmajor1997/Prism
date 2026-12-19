import { test } from "node:test";
import assert from "node:assert/strict";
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
    entries = [
      { product: "a", date: "2026-12-01", kind: "revenue", cents: 1200 },
      { product: "a", date: "2026-12-02", kind: "expense", cents: 300 },
      { product: "b", date: "2025-12-01", kind: "revenue", cents: 100 },
    ];
  assert.deepEqual(compareProducts(products, entries, "2026-12"), [
    { id: "a", name: "A", revenue: 1200, expenses: 300, profit: 900 },
    { id: "b", name: "B", revenue: null, expenses: null, profit: null },
  ]);
  assert.throws(() => compareProducts(products, entries, "2026-99"));
});
