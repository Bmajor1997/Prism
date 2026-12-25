import { createHash, randomUUID } from "node:crypto";
import { csvDate, importRows, parseCSV, tallyRows } from "./money.js";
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

// Reviewer names are not requested and extra columns are never read.
export function importReviews(db, v, { preview } = {}) {
  const rows = parseCSV(v.csv, ["id", "date", "rating", "title", "body"]);
  if (!text(v.source, 64) || !v.source.trim()) throw Error("Name the source");
  const source = v.source.trim();
  const results = importRows(db, rows, { preview }, (r) => {
    const rating = Number(r.rating);
    if (!r.id || r.id.length > 160) throw Error("Missing review id");
    if (![1, 2, 3, 4, 5].includes(rating)) throw Error("Rating must be 1 to 5");
    const created = csvDate(r.date) + "T00:00:00.000Z";
    const key = JSON.stringify([v.product, source, r.id]);
    const id = "import-" + createHash("sha256").update(key).digest("hex");
    const name = (r.title || r.body || rating + " of 5 stars").slice(0, 200);
    const result = {
      name,
      detail: r.date + " · " + rating + " of 5 stars",
      total: rating + " stars",
    };
    if (db.prepare("SELECT 1 FROM feedback WHERE id=?").get(id))
      return { ...result, status: "saved" };
    insertFeedback(
      db,
      {
        product: v.product,
        type: "review",
        title: name,
        body: r.body || r.title || noText,
        priority: "normal",
        source: source + " · " + r.id,
      },
      id,
    );
    db.prepare("UPDATE feedback SET created=? WHERE id=?").run(created, id);
    db.prepare("INSERT INTO feedback_details VALUES (?,?,?)").run(
      id,
      rating,
      (r.version || "").slice(0, 60) || null,
    );
    return { ...result, status: "new" };
  });
  const added = tallyRows(results, "new");
  return {
    results,
    message: added + " imported · " + (rows.length - added) + " already saved",
  };
}
export const noText = "The review has a rating and no text.";
const common = new Set(
  "a an and are as at be but by can could do does for from get had has have i if in is it its just like me my no not of on or so that the then there they this to too very was we when will with would you your app".split(
    " ",
  ),
);
// Two neighbouring words, whatever separates them except the end of a sentence.
export function phrasesOf(row) {
  const words = (row.title + " . " + row.body)
    .toLowerCase()
    .match(/[\p{L}\p{N}']+|[.!?;,\n]/gu);
  const phrases = new Set();
  for (let i = 1; i < (words?.length ?? 0); i++) {
    const pair = [words[i - 1], words[i]];
    if (pair.every((w) => w.length > 2 && !common.has(w)))
      phrases.add(pair.join(" "));
  }
  return phrases;
}
// Counts each phrase once per item, so one long message cannot create a trend.
export function recurringTerms(rows) {
  const found = new Map();
  for (const row of rows) {
    for (const p of phrasesOf(row)) {
      if (!found.has(p)) found.set(p, []);
      found.get(p).push(row);
    }
  }
  return [...found]
    .filter(([, items]) => items.length >= 3)
    .sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))
    .slice(0, 20)
    .map(([phrase, items]) => [
      phrase,
      items.length,
      items.filter((r) => r.status !== "resolved").length,
      items[0].title,
    ]);
}
