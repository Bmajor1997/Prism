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
  "store_fees",
  "payment_fees",
  "refunds",
  "other",
];
export const feeCategories = ["store_fees", "payment_fees"];
// A refund lowers revenue. It is not spending, so budgets leave it out.
export const spending = `SELECT * FROM (SELECT e.product,e.date,e.cents,COALESCE(d.category,(SELECT t.category FROM recurring_posts p JOIN recurring_expenses t ON t.id=p.template WHERE p.entry=e.id),'other') category
 FROM entries e LEFT JOIN entry_details d ON d.entry=e.id WHERE e.kind='expense') WHERE category<>'refunds' AND date LIKE ?`;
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
function transaction(db, action) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
function post(db, row, month) {
  if (
    !validMonth(month) ||
    month < row.starts ||
    (row.ends && month > row.ends)
  )
    throw Error("Expense outside active period");
  const previous = db
    .prepare("SELECT entry FROM recurring_posts WHERE template=? AND month=?")
    .get(row.id, month);
  if (previous) return { id: previous.entry, duplicate: true };
  const id = randomUUID();
  db.prepare("INSERT INTO entries VALUES (?,?,?,?,?)").run(
    id,
    row.product,
    "expense",
    row.cents,
    month + "-01",
  );
  db.prepare("INSERT INTO recurring_posts VALUES (?,?,?)").run(
    row.id,
    month,
    id,
  );
  return { id, duplicate: false };
}
// Every correction is confirmed, and is recorded in the audit log with it.
export function correct(db, v, action, remove) {
  if (v.confirm !== "remove") throw Error("Confirm the removal");
  return transaction(db, () => {
    const message = remove();
    db.prepare("INSERT INTO audit(action,created) VALUES(?,?)").run(
      action,
      new Date().toISOString(),
    );
    return { message };
  });
}
// A shared cost goes with its split between products.
export function remove_usage(db, v) {
  return correct(db, v, "usage/remove/" + v.id, () => {
    db.prepare("DELETE FROM shared_allocations WHERE cost=?").run(v.id);
    if (!db.prepare("DELETE FROM cost_usage WHERE id=?").run(v.id).changes)
      throw Error("Cost not found");
    return "Cost removed";
  });
}
// Months already posted stay as ordinary expenses, with the name and category
// they took from the template.
export function remove_recurring(db, v) {
  return correct(db, v, "recurring/remove/" + v.id, () => {
    const row = template(db, v);
    db.prepare("DELETE FROM recurring_schedules WHERE template=?").run(row.id);
    db.prepare(
      `INSERT INTO entry_details(entry,category,description,original_cents)
 SELECT p.entry,?,?,e.cents FROM recurring_posts p JOIN entries e ON e.id=p.entry WHERE p.template=?
 ON CONFLICT(entry) DO NOTHING`,
    ).run(row.category, row.name, row.id);
    db.prepare("DELETE FROM recurring_posts WHERE template=?").run(row.id);
    db.prepare("DELETE FROM recurring_expenses WHERE id=?").run(row.id);
    return "Recurring expense removed";
  });
}
function template(db, v) {
  const row = db
    .prepare("SELECT * FROM recurring_expenses WHERE id=? AND product=?")
    .get(v.id, v.product);
  if (!row) throw Error("Expense not found");
  return row;
}
export function postRecurring(db, v) {
  return transaction(db, () => post(db, template(db, v), v.month));
}

function nextMonth(month) {
  const d = new Date(month + "-01T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 7);
}

export function scheduleRecurring(db, v, now = new Date()) {
  return transaction(db, () => {
    const row = template(db, v);
    const earliest = nextMonth(now.toISOString().slice(0, 7));
    const first = row.starts > earliest ? row.starts : earliest;
    if (
      v.action === "enable" &&
      v.confirm === "yes" &&
      (!row.ends || first <= row.ends)
    ) {
      db.prepare("INSERT INTO recurring_schedules VALUES(?,?,?)").run(
        row.id,
        first,
        randomUUID(),
      );
    } else if (v.action === "disable") {
      if (
        !db
          .prepare(
            "DELETE FROM recurring_schedules WHERE template=? AND authorization=?",
          )
          .run(row.id, v.authorization).changes
      )
        throw Error("Schedule changed");
    } else throw Error("Confirm a future schedule");
    db.prepare("INSERT INTO audit(action,created) VALUES(?,?)").run(
      "recurring/" + v.action + "/" + row.id,
      now.toISOString(),
    );
  });
}

// Bounded catch-up. Each month, cursor and audit entry commit together.
export function postDue(db, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const due = db.prepare(
    "SELECT template FROM recurring_schedules WHERE next_month<=? LIMIT 1",
  );
  const next = db.prepare(
    "SELECT e.*,s.next_month FROM recurring_schedules s JOIN recurring_expenses e ON e.id=s.template WHERE next_month<=? ORDER BY next_month,template LIMIT 1",
  );
  let count = 0;
  while (count < 12 && due.get(month)) {
    const advanced = transaction(db, () => {
      const row = next.get(month);
      if (!row) return false;
      const result = post(db, row, row.next_month);
      db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
        "recurring/" +
          (result.duplicate ? "already-posted" : "automatic") +
          "/" +
          row.id +
          "/" +
          row.next_month,
        now.toISOString(),
      );
      if (row.ends === row.next_month)
        db.prepare("DELETE FROM recurring_schedules WHERE template=?").run(
          row.id,
        );
      else
        db.prepare(
          "UPDATE recurring_schedules SET next_month=? WHERE template=?",
        ).run(nextMonth(row.next_month), row.id);
      return true;
    });
    if (!advanced) break;
    count++;
  }
  return count;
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
    .prepare(spending + " AND (?='' OR product=?)")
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
                `SELECT COALESCE(sum(cents),0) n FROM (${spending} AND product=?)`,
              )
              .get(month + "%", b.scope).n);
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
