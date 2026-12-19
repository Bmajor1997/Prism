import { test } from "node:test";
import assert from "node:assert/strict";
import { metrics } from "./domain.js";
test("actual annual revenue, product isolation and profit use integer cents", () => {
  const rows = [
    { product: "a", kind: "revenue", cents: 100, date: "2026-12-01" },
    { product: "a", kind: "expense", cents: 30, date: "2026-12-02" },
    { product: "a", kind: "revenue", cents: 50, date: "2026-01-01" },
    { product: "b", kind: "revenue", cents: 900, date: "2026-12-01" },
  ];
  assert.deepEqual(metrics(rows, "a", "2026-12"), {
    monthly: 100,
    annual: 150,
    profit: 70,
  });
  assert.equal(metrics(rows, "", "2026-12").monthly, 1000);
});

import { validDate } from "./domain.js";
test("calendar dates reject rollover, invalid types and accept leap days", () => {
  assert.equal(validDate("2026-02-30"), false);
  assert.equal(validDate("2024-02-29"), true);
  assert.equal(validDate("2026-02-29"), false);
  assert.equal(validDate(null), false);
});
test("period boundaries exclude other years and isolate absent products", () => {
  const entries = [
    { product: "a", kind: "revenue", cents: 500, date: "2025-12-31" },
    { product: "a", kind: "expense", cents: 300, date: "2026-01-01" },
  ];
  assert.deepEqual(metrics(entries, "a", "2026-01"), {
    monthly: 0,
    annual: 0,
    profit: -300,
  });
  assert.deepEqual(metrics(entries, "missing", "2026-01"), {
    monthly: 0,
    annual: 0,
    profit: 0,
  });
});
