import { createHash, randomUUID } from "node:crypto";
import { notify } from "./notifications.js";
const text = (v, max) => typeof v === "string" && v.length <= max;
function alert(db, row) {
  const key = "feedback:" + row.id;
  if (["high", "urgent"].includes(row.priority) && row.status !== "resolved")
    notify(
      db,
      key,
      row.product,
      "Customer feedback needs attention: " + row.title,
      row.priority === "urgent" ? "critical" : "warning",
    );
  else db.prepare("UPDATE notifications SET active=0 WHERE key=?").run(key);
}
function insertFeedback(db, v, id) {
  if (
    !["bug", "feature", "support", "review"].includes(v.type) ||
    !["low", "normal", "high", "urgent"].includes(v.priority) ||
    !text(v.title, 200) ||
    !v.title.trim() ||
    !text(v.body, 5000) ||
    !v.body.trim() ||
    !text(v.source, 300)
  )
    throw Error("Invalid feedback");
  const now = new Date().toISOString();
  db.prepare("INSERT INTO feedback VALUES (?,?,?,?,?,?,?,?,?,?)").run(
    id,
    v.product,
    v.type,
    v.title.trim(),
    v.body,
    v.priority,
    "open",
    v.source,
    now,
    now,
  );
  alert(db, { ...v, id, status: "open" });
}
export function importFeedback(db, { product, source, records }) {
  if (
    !text(product, 128) ||
    !text(source, 64) ||
    !source.trim() ||
    !Array.isArray(records) ||
    !records.length ||
    records.length > 50
  )
    throw Error("Invalid import");
  let inserted = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of records) {
      if (!text(row?.id, 160) || !row.id.trim())
        throw Error("Missing external reference");
      const key = JSON.stringify([product, source.trim(), row.id.trim()]);
      const id = "import-" + createHash("sha256").update(key).digest("hex");
      if (db.prepare("SELECT 1 FROM feedback WHERE id=?").get(id)) continue;
      insertFeedback(
        db,
        { ...row, product, source: source.trim() + " · " + row.id.trim() },
        id,
      );
      inserted++;
    }
    db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
      "/api/feedback/import",
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return { inserted, skipped: records.length - inserted };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function createFeedback(db, v) {
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    insertFeedback(db, v, id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return id;
}
export function updateFeedback(db, v) {
  if (
    !["open", "triaged", "planned", "resolved"].includes(v.status) ||
    !["low", "normal", "high", "urgent"].includes(v.priority)
  )
    throw Error("Invalid status or priority");
  const row = db
    .prepare("SELECT * FROM feedback WHERE id=? AND product=?")
    .get(v.id, v.product);
  if (!row) throw Error("Feedback not found");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "UPDATE feedback SET status=?,priority=?,updated=? WHERE id=? AND product=?",
    ).run(v.status, v.priority, new Date().toISOString(), v.id, v.product);
    alert(db, { ...row, status: v.status, priority: v.priority });
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function addFeedbackNote(db, v) {
  if (!text(v.body, 2000) || !v.body.trim()) throw Error("Invalid note");
  if (
    !db
      .prepare("SELECT 1 FROM feedback WHERE id=? AND product=?")
      .get(v.id, v.product)
  )
    throw Error("Feedback not found");
  db.prepare("INSERT INTO feedback_notes VALUES (?,?,?,?)").run(
    randomUUID(),
    v.id,
    v.body,
    new Date().toISOString(),
  );
}
