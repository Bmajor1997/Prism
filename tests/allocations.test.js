import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  splitCents,
  saveAllocation,
  allocationSummary,
} from "../allocations.js";
import { addUsage, costSummary, setBudget } from "../costs.js";
import { financials } from "../finance.js";
test("allocation rounding conserves cents with deterministic ties and rejects invalid totals", () => {
  const shares = [
    { product: "a", bps: 5000 },
    { product: "b", bps: 5000 },
  ];
  assert.deepEqual(
    splitCents(1, shares).map((r) => r.cents),
    [1, 0],
  );
  assert.deepEqual(
    splitCents(101, shares).map((r) => r.cents),
    [51, 50],
  );
  assert.equal(
    splitCents(Number.MAX_SAFE_INTEGER, shares).reduce(
      (n, r) => n + r.cents,
      0,
    ),
    Number.MAX_SAFE_INTEGER,
  );
  assert.throws(() => splitCents(100, [{ product: "a", bps: 100 }]));
  assert.throws(() =>
    splitCents(100, [
      { product: "a", bps: 5000 },
      { product: "a", bps: 5000 },
    ]),
  );
});
test("shared costs affect product costs and budgets without increasing business totals", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  for (const id of ["a", "b"])
    db.prepare("INSERT INTO products VALUES (?,?)").run(id, id);
  addUsage(db, {
    product: "",
    category: "hosting",
    supplier: "Cloud",
    cents: 101,
    units: null,
    reference: "shared",
    date: "2026-12-01",
  });
  const id = db.prepare("SELECT id FROM cost_usage").get().id;
  const shares = [
    { product: "a", bps: 5000 },
    { product: "b", bps: 5000 },
  ];
  saveAllocation(db, { id, shares });
  saveAllocation(db, { id, shares });
  assert.equal(allocationSummary(db, "2026-12").total, 101);
  assert.equal(costSummary(db, "2026-12", "").total, 101);
  assert.equal(costSummary(db, "2026-12", "a").total, 51);
  assert.equal(costSummary(db, "2026-12", "b").total, 50);
  assert.equal(financials(db, "2026-12", "a").allocatedSharedCosts, 51);
  setBudget(db, { product: "a", month: "2026-12", cents: 50 });
  assert.equal(costSummary(db, "2026-12", "a").budgets[0].exceeded, true);
  assert.throws(() =>
    saveAllocation(db, { id, shares: [{ product: "missing", bps: 10000 }] }),
  );
  assert.equal(allocationSummary(db, "2026-12").total, 101);
  db.close();
});
