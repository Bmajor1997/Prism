import { test } from "node:test";
import assert from "node:assert/strict";
import { monthRange, revenueReport } from "../public/reporting.js";
test("revenue ranges handle leap years and preserve unavailable buckets with scoped comparisons", () => {
  assert.equal(monthRange("2024-02").end, "2024-02-29");
  assert.equal(monthRange("2026-02").end, "2026-02-28");
  const entries = [
    { product: "a", kind: "revenue", cents: 100, date: "2026-12-01" },
    { product: "a", kind: "revenue", cents: 50, date: "2026-11-30" },
    { product: "b", kind: "revenue", cents: 999, date: "2026-12-01" },
  ];
  const r = revenueReport(entries, {
    product: "a",
    start: "2026-12-01",
    end: "2026-12-01",
  });
  assert.equal(r.total, 100);
  assert.equal(r.previousTotal, 50);
  assert.equal(r.percent, 100);
  const missing = revenueReport(entries, {
    product: "a",
    start: "2026-12-02",
    end: "2026-12-03",
  });
  assert.equal(missing.total, null);
  assert.equal(missing.buckets[0].cents, null);
  assert.equal(missing.change, null);
});
test("weekly/monthly/yearly buckets use UTC boundaries and reject invalid ranges", () => {
  const entries = [
    { product: "a", kind: "revenue", cents: 100, date: "2026-12-31" },
    { product: "a", kind: "revenue", cents: 200, date: "2027-01-01" },
  ];
  assert.equal(
    revenueReport(entries, {
      start: "2026-12-31",
      end: "2027-01-01",
      grain: "weekly",
    }).buckets.length,
    1,
  );
  assert.equal(
    revenueReport(entries, {
      start: "2026-12-31",
      end: "2027-01-01",
      grain: "monthly",
    }).buckets.length,
    2,
  );
  assert.equal(
    revenueReport(entries, {
      start: "2026-12-31",
      end: "2027-01-01",
      grain: "annual",
    }).total,
    300,
  );
  assert.throws(() =>
    revenueReport(entries, { start: "2026-02-30", end: "2026-03-01" }),
  );
  assert.throws(() =>
    revenueReport(entries, { start: "2026-12-02", end: "2026-12-01" }),
  );
});
