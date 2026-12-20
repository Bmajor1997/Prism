import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  createRecurring,
  scheduleRecurring,
  postDue,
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

test("automatic monthly postings require scoped consent and survive year rollover, downtime, contention and cancellation", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES ('p','Product'),('q','Other')");
  const product = "p";
  const input = {
    product,
    name: "Hosting",
    category: "hosting",
    cents: 105,
    starts: "2026-01",
    ends: "2027-03",
  };
  const id = createRecurring(db, input);
  const enable = { id, product, action: "enable", confirm: "yes" };
  const now = new Date("2026-12-31T23:59:59Z"),
    later = new Date("2027-04-01T00:00:00Z");
  assert.equal(postDue(db, later), 0);
  assert.throws(() => scheduleRecurring(db, { ...enable, confirm: "" }, now));
  assert.throws(() => scheduleRecurring(db, { ...enable, product: "q" }, now));
  scheduleRecurring(db, enable, now);
  assert.equal(postDue(db, now), 0);
  assert.throws(() => scheduleRecurring(db, enable, now));
  postRecurring(db, { id, product, month: "2027-02" });
  db.exec(
    "CREATE TRIGGER fail_post BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit failure'); END;",
  );
  assert.throws(() => postDue(db, later), /audit failure/);
  assert.equal(db.prepare("SELECT count(*) n FROM entries").get().n, 1);
  db.exec("DROP TRIGGER fail_post");
  assert.equal(postDue(db, later), 3);
  assert.equal(postDue(db, later), 0);
  assert.equal(db.prepare("SELECT sum(cents) n FROM entries").get().n, 315);
  assert.equal(
    db.prepare("SELECT count(*) n FROM recurring_schedules").get().n,
    0,
  );
  assert.throws(() => scheduleRecurring(db, enable, later));
  scheduleRecurring(db, enable, now);
  const stop = {
    id,
    product,
    action: "disable",
    authorization: db
      .prepare("SELECT authorization FROM recurring_schedules")
      .get().authorization,
  };
  scheduleRecurring(db, stop, now);
  scheduleRecurring(db, enable, now);
  assert.throws(() => scheduleRecurring(db, stop, now));
  db.close();
});
