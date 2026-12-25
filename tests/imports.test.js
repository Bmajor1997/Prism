import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { importActions } from "../imports.js";
import { simulate } from "../public/simulate.js";
import { actions } from "../views.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App')");
  return db;
}
const everything = (db) =>
  JSON.stringify(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY 1")
      .all()
      .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
  );
const check = (db, name, v) =>
  importActions["import-preview"](db, { ...v, import: name }).preview;
const files = {
  "records-import": {
    product: "a",
    csv: "date,type,amount,category,reference\n2026-03-01,revenue,12.50,subscription,r1\n2026-03-02,expense,2.25,software,r2",
  },
  "bank-import": {
    account: "Main",
    currency: "EUR",
    csv: "date,description,amount\n2026-03-01,Deposit,10.00\n2026-03-02,Rent,-4.00",
  },
};

test("a preview writes nothing and matches what the import then saves", () => {
  for (const [name, v] of Object.entries(files)) {
    const db = setup(),
      before = everything(db);
    const p = check(db, name, v);
    assert.deepEqual([p.rows, p.ready, p.saved, p.errors], [2, 2, 0, 0], name);
    assert.equal(everything(db), before, name);
    const result = importActions[name](db, v);
    // Row contents can be private, so only a message returns.
    assert.deepEqual(Object.keys(result), ["message"]);
    const again = check(db, name, v);
    assert.deepEqual([again.ready, again.saved], [0, 2], name);
    assert.deepEqual(again.totals, []);
    db.close();
  }
});
test("totals stay apart by kind and currency", () => {
  const db = setup();
  const totals = (name) =>
    check(db, name, files[name]).totals.map((t) => [t.currency, t.cents]);
  assert.deepEqual(totals("records-import"), [
    ["USD", 1250],
    ["USD", 225],
  ]);
  assert.ok(totals("bank-import").every(([c]) => c === "EUR"));
  db.close();
});
test("every wrong row is reported, and one still cancels the whole import", () => {
  const db = setup();
  const v = {
    product: "a",
    csv: "date,type,amount,category\n2026-03-01,revenue,5,subscription\nx,revenue,5,subscription\n2026-03-01,revenue,no,subscription",
  };
  const p = check(db, "records-import", v);
  assert.deepEqual([p.ready, p.errors], [1, 2]);
  assert.deepEqual(
    p.items.slice(0, 2).map((r) => [r.row, r.status]),
    [
      [3, "error"],
      [4, "error"],
    ],
  );
  assert.throws(() => importActions["records-import"](db, v), /^Error: Row 3/);
  assert.equal(db.prepare("SELECT count(*) n FROM entries").get().n, 0);
  db.close();
});
test("only a known importer can be checked, and no view replaces one", () => {
  const db = setup();
  for (const name of ["constructor", "import-preview", "", undefined])
    assert.throws(() => check(db, name, {}), /Choose what to import/);
  for (const [name, run] of Object.entries(importActions))
    assert.equal(actions[name], run, name);
  db.close();
});
test("the simulator sets aside tax from profit only and names a wrong field", () => {
  const v = {
    monthly: 1000,
    annual: 12000,
    annualShare: 0,
    subscribers: 10,
    added: 0,
    churn: 0,
    fee: 0,
    variable: 0,
    fixed: 5000,
    months: 2,
    tax: 25,
  };
  const good = simulate(v).rows[1];
  assert.deepEqual(good.path, [5000, 5000]);
  assert.deepEqual([good.total, good.reserve], [10000, 2500]);
  const loss = simulate({ ...v, fixed: 20000 }).rows[1];
  assert.deepEqual([loss.total, loss.reserve], [-20000, 0]);
  assert.throws(() => simulate({ ...v, churn: "" }), /monthly churn/);
  assert.throws(() => simulate({ ...v, tax: 91 }), /tax reserve/);
});
