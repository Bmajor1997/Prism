import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  campaignBrief,
  createContent,
  transitionContent,
  handoff,
} from "../marketing.js";
test("campaign briefs validate budgets and dates and reject cross-product changes", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  db.prepare("INSERT INTO campaigns(id,product,name) VALUES (?,?,?)").run(
    "c",
    "a",
    "Launch",
  );
  const v = {
    id: "c",
    product: "a",
    objective: "Grow",
    audience: "Developers",
    budget: 10000,
    starts: "2026-12-01",
    ends: "2026-12-31",
  };
  campaignBrief(db, v);
  assert.equal(db.prepare("SELECT budget FROM campaigns").get().budget, 10000);
  for (const patch of [
    { budget: -1 },
    { starts: "2026-02-30" },
    { ends: "2026-01-01" },
    { product: "b" },
  ])
    assert.throws(() => campaignBrief(db, { ...v, ...patch }));
  db.close();
});
test("content requires approval before scheduling and prevents product/campaign mixing", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  db.prepare("INSERT INTO products VALUES (?,?)").run("b", "B");
  db.prepare("INSERT INTO campaigns(id,product,name) VALUES (?,?,?)").run(
    "c",
    "a",
    "Launch",
  );
  const input = {
    product: "a",
    campaign: "c",
    title: "Launch story",
    body: "Hello",
    platform: "linkedin",
  };
  assert.throws(() => createContent(db, { ...input, product: "b" }));
  const id = createContent(db, input);
  const v = {
    id,
    product: "a",
    status: "scheduled",
    scheduled: "2099-12-01T12:00:00Z",
  };
  assert.throws(() => transitionContent(db, v));
  transitionContent(db, { ...v, status: "review" });
  transitionContent(db, { ...v, status: "approved" });
  assert.throws(() => transitionContent(db, { ...v, product: "b" }));
  assert.throws(() =>
    transitionContent(db, { ...v, scheduled: "2020-01-01T00:00:00Z" }),
  );
  transitionContent(db, v);
  assert.equal(
    db.prepare("SELECT status FROM marketing_content").get().status,
    "scheduled",
  );
  transitionContent(db, { ...v, status: "draft" });
  assert.equal(
    db.prepare("SELECT scheduled FROM marketing_content").get().scheduled,
    null,
  );
  db.close();
});
test("manual packages require current product and approval without publishing", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "Product");
  for (const platform of ["youtube", "instagram", "tiktok", "email"]) {
    const id = createContent(db, {
      product: "p",
      title: "Launch",
      body: "Preview",
      platform,
    });
    const read = () =>
      db.prepare("SELECT * FROM marketing_content WHERE id=?").get(id);
    for (const status of ["review", "approved"]) {
      assert.throws(() => handoff(db, read()));
      transitionContent(db, { id, product: "p", status });
    }
    const record = read();
    if (platform === "email") assert.throws(() => handoff(db, record));
    else assert.equal(handoff(db, record).body, "Preview");
    assert.throws(() => handoff(db, { ...record, product: "other" }));
    assert.throws(() => handoff(db, { ...record, updated: "old" }));
    transitionContent(db, { id, product: "p", status: "draft" });
    assert.throws(() => handoff(db, record));
  }
  db.close();
});
