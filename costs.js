import { allocationSummary } from "./allocations.js";
import { randomUUID } from "node:crypto";
import { validDate } from "./domain.js";
import { notify } from "./notifications.js";
export const categories = [
  "hosting",
  "ai",
  "marketing",
  "media",
  "email",
  "software",
  "storage",
  "other",
];
const amount = (n) => Number.isSafeInteger(n) && n >= 0;
export const validMonth = (m) =>
  typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
export function createRecurring(db, v) {
  if (
    typeof v.name !== "string" ||
    !v.name.trim() ||
    v.name.length > 200 ||
    !amount(v.cents) ||
    !categories.includes(v.category) ||
    !validMonth(v.starts) ||
    (v.ends && !validMonth(v.ends)) ||
    (v.ends && v.ends < v.starts)
  )
    throw Error("Invalid recurring expense");
  const id = randomUUID();
  db.prepare("INSERT INTO recurring_expenses VALUES (?,?,?,?,?,?,?)").run(
    id,
    v.product,
    v.name.trim(),
    v.cents,
    v.category,
    v.starts,
    v.ends || null,
  );
  return id;
}
export function postRecurring(db, v) {
  if (!validMonth(v.month)) throw Error("Invalid month");
  const row = db
    .prepare("SELECT * FROM recurring_expenses WHERE id=? AND product=?")
    .get(v.id, v.product);
  if (!row || v.month < row.starts || (row.ends && v.month > row.ends))
    throw Error("Expense outside active period");
  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = db
      .prepare("SELECT entry FROM recurring_posts WHERE template=? AND month=?")
      .get(v.id, v.month);
    if (previous) {
      db.exec("COMMIT");
      return { id: previous.entry, duplicate: true };
    }
    const id = randomUUID();
    db.prepare("INSERT INTO entries VALUES (?,?,?,?,?)").run(
      id,
      v.product,
      "expense",
      row.cents,
      v.month + "-01",
    );
    db.prepare("INSERT INTO recurring_posts VALUES (?,?,?)").run(
      v.id,
      v.month,
      id,
    );
    db.exec("COMMIT");
    return { id, duplicate: false };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function addUsage(db, v) {
  if (
    !amount(v.cents) ||
    !validDate(v.date) ||
    !categories.includes(v.category) ||
    typeof v.supplier !== "string" ||
    !v.supplier.trim() ||
    v.supplier.length > 200 ||
    typeof v.reference !== "string" ||
    !v.reference.trim() ||
    v.reference.length > 200 ||
    (v.units !== null && !amount(v.units))
  )
    throw Error("Invalid usage record");
  db.prepare("INSERT INTO cost_usage VALUES (?,?,?,?,?,?,?,?)").run(
    randomUUID(),
    v.product || null,
    v.category,
    v.supplier,
    v.cents,
    v.units,
    v.reference,
    v.date,
  );
}
export function setBudget(db, v) {
  if (!amount(v.cents) || !validMonth(v.month)) throw Error("Invalid budget");
  const scope = v.product || "prism";
  db.prepare(
    "INSERT INTO cost_budgets VALUES (?,?,?) ON CONFLICT(scope,month) DO UPDATE SET cents=excluded.cents",
  ).run(scope, v.month, v.cents);
}
export function costSummary(db, month, product) {
  if (!validMonth(month)) throw Error("Invalid month");
  const usage = db
    .prepare(
      "SELECT * FROM cost_usage WHERE date LIKE ? AND (?='' OR product=?)",
    )
    .all(month + "%", product, product);
  const manual = db
    .prepare(
      "SELECT cents FROM entries WHERE kind='expense' AND date LIKE ? AND (?='' OR product=?)",
    )
    .all(month + "%", product, product);
  const allocation = allocationSummary(db, month);
  const allocated = product
    ? allocation.rows
        .filter((r) => r.product === product)
        .reduce((n, r) => n + r.cents, 0)
    : 0;
  const total =
    allocated +
    usage.reduce((n, r) => n + r.cents, 0) +
    manual.reduce((n, r) => n + r.cents, 0);
  const budgets = db
    .prepare("SELECT * FROM cost_budgets WHERE month=?")
    .all(month)
    .map((b) => {
      const allocatedForScope =
        b.scope === "prism"
          ? -allocation.total
          : allocation.rows
              .filter((r) => r.product === b.scope)
              .reduce((n, r) => n + r.cents, 0);
      const actual =
        allocatedForScope +
        db
          .prepare(
            "SELECT COALESCE(sum(cents),0) n FROM cost_usage WHERE date LIKE ? AND ((?='prism' AND product IS NULL) OR product=?)",
          )
          .get(month + "%", b.scope, b.scope).n +
        (b.scope === "prism"
          ? 0
          : db
              .prepare(
                "SELECT COALESCE(sum(cents),0) n FROM entries WHERE kind='expense' AND product=? AND date LIKE ?",
              )
              .get(b.scope, month + "%").n);
      if (
        b.scope !== "prism" &&
        db.prepare("SELECT 1 FROM products WHERE id=?").get(b.scope)
      ) {
        const key = "budget:" + b.scope + ":" + month;
        if (actual > b.cents)
          notify(db, key, b.scope, "Recorded costs exceed the monthly budget");
        else
          db.prepare("UPDATE notifications SET active=0 WHERE key=?").run(key);
      }
      return { ...b, actual, exceeded: actual > b.cents };
    })
    .filter((b) => !product || b.scope === product);
  return {
    month,
    total,
    prismOwnCosts: usage
      .filter((r) => r.product === null)
      .reduce((n, r) => n + r.cents, 0),
    allocatedSharedCosts: allocated,
    allocationRows: allocation.rows.filter(
      (r) => !product || r.product === product,
    ),
    unallocatedPrismCosts: product
      ? 0
      : usage
          .filter((r) => r.product === null)
          .reduce((n, r) => n + r.cents, 0) - allocation.total,
    usage,
    budgets,
    basis:
      "Recorded USD costs only; recurring templates excluded until explicitly posted. Budget warnings do not block external spending.",
  };
}
