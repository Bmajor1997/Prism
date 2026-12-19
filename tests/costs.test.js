import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  createRecurring,
  postRecurring,
  addUsage,
  setBudget,
  costSummary,
} from "../costs.js";
import { financials } from "../finance.js";
test("recurring expenses post once per month and respect product and active range", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "P");
  const id = createRecurring(db, {
    product: "p",
    name: "Hosting",
    cents: 500,
    category: "hosting",
    starts: "2026-12",
    ends: "2027-01",
  });
  assert.equal(costSummary(db, "2026-12", "p").total, 0);
  postRecurring(db, { id, product: "p", month: "2026-12" });
  assert.equal(
    postRecurring(db, { id, product: "p", month: "2026-12" }).duplicate,
    true,
  );
  assert.equal(costSummary(db, "2026-12", "p").total, 500);
  assert.throws(() =>
    postRecurring(db, { id, product: "other", month: "2026-12" }),
  );
  assert.throws(() =>
    postRecurring(db, { id, product: "p", month: "2027-02" }),
  );
  db.close();
});
test("Prism usage is separate from product costs and budget alerts resolve without duplicate fees", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "P");
  const v = {
    product: "p",
    category: "ai",
    supplier: "Provider",
    cents: 200,
    units: 1000,
    reference: "Invoice 1",
    date: "2026-12-01",
  };
  addUsage(db, v);
  assert.throws(() => addUsage(db, v));
  addUsage(db, { ...v, product: "", reference: "Prism invoice", cents: 300 });
  setBudget(db, { product: "p", month: "2026-12", cents: 100 });
  assert.equal(costSummary(db, "2026-12", "p").total, 200);
  assert.equal(costSummary(db, "2026-12", "").prismOwnCosts, 300);
  assert.equal(costSummary(db, "2026-12", "p").budgets[0].exceeded, true);
  setBudget(db, { product: "p", month: "2026-12", cents: 500 });
  assert.equal(costSummary(db, "2026-12", "p").budgets[0].exceeded, false);
  assert.equal(db.prepare("SELECT active FROM notifications").get().active, 0);
  assert.equal(financials(db, "2026-12", "p").recordedUsageCosts, 200);
  db.close();
});
