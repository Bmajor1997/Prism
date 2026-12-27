import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  bounded,
  csvDate,
  importRows,
  monthEnd,
  monthStart,
  parseCents,
  parseCSV,
  ratio,
  reason,
  required,
  safe,
  savedBefore,
  shiftMonth,
  tallyRows,
  transaction,
  validMonth,
} from "../money.js";

test("amounts become exact cents and anything ambiguous is refused", () => {
  for (const [text, cents] of [
    ["0", 0],
    ["19.99", 1999],
    ["19.9", 1990],
    ["$1,234.50", 123450],
    ["12,345", 1234500],
    ["1,234,567.89", 123456789],
    ["+5", 500],
  ])
    assert.equal(parseCents(text), cents, text);
  for (const text of [
    "",
    null,
    "abc",
    "1,23",
    "1.234",
    "1e5",
    "5-",
    "5 (note)",
    "1,2345",
    "9999999999999999.99",
    "0000000000000005.00",
    "a(5)",
  ])
    assert.throws(() => parseCents(text), /Invalid amount|safe cents/, text);
});

test("negative amounts need permission, in either notation", () => {
  assert.equal(parseCents("-5.25", { negative: true }), -525);
  assert.equal(parseCents("(5.25)", { negative: true }), -525);
  assert.equal(parseCents("+5.25", { negative: true }), 525);
  assert.ok(Object.is(parseCents("-0", { negative: true }), 0));
  assert.throws(() => parseCents("-5.25"), /negative/);
  assert.throws(() => parseCents("(5.25)"), /negative/);
});

test("a currency symbol must agree with the currency", () => {
  assert.equal(parseCents("€5", { currency: "EUR" }), 500);
  assert.equal(parseCents("£5", { currency: "GBP" }), 500);
  assert.throws(() => parseCents("€5"), /currency is USD/);
  assert.throws(() => parseCents("$5", { currency: "EUR" }), /currency is EUR/);
});

test("totals past the safe integer range are refused, not rounded", () => {
  assert.equal(safe(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  assert.throws(() => safe(Number.MAX_SAFE_INTEGER + 1), /safe cents/);
  assert.throws(() => safe(1.5), /safe cents/);
});

test("a ratio with an unknown or zero side is unknown, never zero", () => {
  assert.equal(ratio(1, 4), 0.25);
  assert.equal(ratio(0, 4), 0);
  assert.equal(ratio(null, 4), null);
  assert.equal(ratio(4, null), null);
  assert.equal(ratio(4, 0), null);
  assert.equal(ratio(4, -1), null);
});

test("months are whole calendar months", () => {
  for (const month of ["2026-01", "2026-09", "2026-10", "2026-12", "0002-01"])
    assert.equal(validMonth(month), true, month);
  for (const month of [
    "2026-00",
    "2026-13",
    "2026-1",
    "2026-01-01",
    "x2026-01",
    "0001-12",
    ["2026-01"],
    null,
  ])
    assert.equal(validMonth(month), false, String(month));
});

test("months shift across years and end where the next one starts", () => {
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-05", 0), "2026-05");
  assert.equal(monthStart("2026-02"), Date.UTC(2026, 1, 1));
  assert.equal(monthEnd("2026-02"), Date.UTC(2026, 2, 1));
});

test("only our own messages are shown for a failed row", () => {
  assert.equal(reason(Error("Invalid amount")), "Invalid amount");
  const database = Object.assign(Error("UNIQUE entries.secret"), {
    code: "ERR_SQLITE_ERROR",
  });
  assert.equal(reason(database), "This row cannot be saved");
  assert.equal(reason(TypeError("x is undefined")), "This row cannot be saved");
});

test("CSV rows are bounded, trimmed and never shifted into another column", () => {
  const read = (text, limit) => parseCSV(text, ["date", "amount"], limit);
  assert.deepEqual(read('\uFEFFDate , Amount\r\n 2026-01-02 ,"1,200.00"\r\n'), [
    { date: "2026-01-02", amount: "1,200.00" },
  ]);
  assert.deepEqual(read('date,amount\n"a ""b""\nc",1'), [
    { date: 'a "b"\nc', amount: "1" },
  ]);
  assert.equal(read("date,amount\na,1\nb,2", 2).length, 2);
  assert.throws(() => read("date,amount\na,1\nb,2", 1), /between 1 and 1/);
  assert.throws(() => read("date,amount\n"), /between 1 and/);
  assert.throws(() => read("date,amount\na,1,200.00"), /more values/);
  assert.throws(() => read("date\na"), /Missing CSV column: amount/);
  assert.throws(() => read('date,amount\n"a,1'), /Unclosed quote/);
  assert.throws(() => read(" "), /Provide CSV content/);
  assert.throws(() => read("date,amount\na,1\nb,2,3"), /^Error: Row 3:/);
  const wide = (n) => "date,amount" + ",x".repeat(n - 2) + "\na,1";
  assert.equal(read(wide(50)).length, 1);
  assert.throws(() => read(wide(51)), /at most 50/);
});

test("CSV dates accept two formats and reject dates that do not exist", () => {
  assert.equal(csvDate("2026-02-28"), "2026-02-28");
  assert.equal(csvDate("2/8/2026"), "2026-02-08");
  assert.equal(csvDate("12/18/2026"), "2026-12-18");
  for (const value of [
    "2/30/2026",
    "13/1/2026",
    "28.02.2026",
    "x2/8/2026",
    "2/8/20261",
    "",
  ])
    assert.throws(() => csvDate(value), /Use YYYY-MM-DD/, value);
});

test("text limits count exactly and required text is not blank", () => {
  assert.equal(bounded("abc", 3), true);
  assert.equal(bounded("abcd", 3), false);
  assert.equal(bounded(["a"], 3), false);
  assert.equal(required(" a ", 3), true);
  assert.equal(required("   ", 3), false);
  assert.equal(required("abcd", 3), false);
});

const ledger = () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE saved(cents INTEGER NOT NULL UNIQUE)");
  const count = () => db.prepare("SELECT count(*) n FROM saved").get().n;
  const save = (cents) => {
    if (cents < 0) throw Error("Invalid amount");
    db.prepare("INSERT INTO saved VALUES (?)").run(cents);
    return { status: "saved" };
  };
  return { db, count, save };
};

test("a failed transaction leaves nothing behind and the next one works", () => {
  const { db, count, save } = ledger();
  assert.throws(
    () =>
      transaction(db, () => {
        save(1);
        throw Error("stopped");
      }),
    /stopped/,
  );
  assert.equal(count(), 0);
  assert.equal(
    transaction(db, () => save(1).status),
    "saved",
  );
  assert.equal(count(), 1);
});

test("an import saves every row or none and names the row at fault", () => {
  const { db, count, save } = ledger();
  assert.throws(
    () => importRows(db, [1, 2, -3], {}, save),
    (error) =>
      error.message === "Row 4: Invalid amount" &&
      error.cause.message === "Invalid amount",
  );
  assert.equal(count(), 0);
  let seen;
  const finish = (results) => (seen = results);
  const results = importRows(db, [1, 2], { finish }, save);
  assert.equal(count(), 2);
  assert.equal(seen, results);
  assert.deepEqual(results, [
    { row: 2, status: "saved" },
    { row: 3, status: "saved" },
  ]);
});

test("a preview reports every row, saves nothing and hides database detail", () => {
  const { db, count, save } = ledger();
  const results = importRows(db, [1, -2, 1, 3], { preview: true }, save);
  assert.deepEqual(results, [
    { row: 2, status: "saved" },
    { row: 3, status: "error", detail: "Invalid amount" },
    { row: 4, status: "error", detail: "This row cannot be saved" },
    { row: 5, status: "saved" },
  ]);
  assert.equal(tallyRows(results, "error"), 2);
  assert.equal(count(), 0);
  // The preview released its transaction, so a real import can follow.
  importRows(db, [1], {}, save);
  assert.equal(count(), 1);
});

test("a form ID finds the record it stored, and nothing else", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE entries(id TEXT,product TEXT,kind TEXT,cents INTEGER,date TEXT);
CREATE TABLE entry_details(entry TEXT,category TEXT,description TEXT,original_currency TEXT,original_cents INTEGER,campaign TEXT,reference TEXT)`);
  const form = "4f0e1f7e-3a36-4c3e-8d92-52a3f0a9c001";
  const never = () => assert.fail("nothing to compare");
  assert.equal(savedBefore(db, {}, never), null);
  assert.equal(savedBefore(db, { form }, never), null);
  db.prepare("INSERT INTO entries VALUES(?,'a','expense',5,'2026-03-01')").run(
    form,
  );
  db.prepare(
    "INSERT INTO entry_details VALUES(?,'ai','x','EUR',4,NULL,'r')",
  ).run(form);
  let seen;
  assert.equal(
    savedBefore(db, { form }, (row) => (seen = row)),
    form,
  );
  assert.equal(seen.cents, 5);
  assert.equal(seen.original_cents, 4);
  assert.equal(seen.category, "ai");
  assert.equal(seen.reference, "r");
  assert.throws(() => savedBefore(db, { form }, () => false), {
    message:
      "This form was already saved with other values. Reload to see that record before saving again",
  });
  for (const wrong of [
    "",
    null,
    form + "0",
    "0" + form,
    form.toUpperCase(),
    form.slice(9),
    form.replaceAll("-", ""),
  ])
    assert.throws(() => savedBefore(db, { form: wrong }, never), {
      message: "Invalid form ID",
    });
  db.close();
});
