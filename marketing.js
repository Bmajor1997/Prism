import { randomUUID } from "node:crypto";
import { validDate } from "./domain.js";
const text = (v, max) => typeof v === "string" && v.length <= max;
export function campaignBrief(db, v) {
  if (
    !text(v.objective, 1000) ||
    !text(v.audience, 1000) ||
    (v.budget !== null && (!Number.isSafeInteger(v.budget) || v.budget < 0)) ||
    (v.starts && !validDate(v.starts)) ||
    (v.ends && !validDate(v.ends)) ||
    (v.starts && v.ends && v.ends < v.starts)
  )
    throw Error("Invalid campaign brief");
  const changed = db
    .prepare(
      "UPDATE campaigns SET objective=?,audience=?,budget=?,starts=?,ends=? WHERE id=? AND product=?",
    )
    .run(
      v.objective,
      v.audience,
      v.budget,
      v.starts || null,
      v.ends || null,
      v.id,
      v.product,
    );
  if (changed.changes !== 1) throw Error("Campaign not found");
}
export function createContent(db, v) {
  if (
    !text(v.title, 200) ||
    !v.title.trim() ||
    !text(v.body, 5000) ||
    ![
      "email",
      "instagram",
      "linkedin",
      "youtube",
      "tiktok",
      "facebook",
      "other",
    ].includes(v.platform)
  )
    throw Error("Invalid content");
  if (
    v.campaign &&
    !db
      .prepare("SELECT 1 FROM campaigns WHERE id=? AND product=?")
      .get(v.campaign, v.product)
  )
    throw Error("Campaign belongs to another product");
  const id = randomUUID();
  db.prepare(
    "INSERT INTO marketing_content(id,product,campaign,title,body,platform,updated) VALUES (?,?,?,?,?,?,?)",
  ).run(
    id,
    v.product,
    v.campaign || null,
    v.title.trim(),
    v.body,
    v.platform,
    new Date().toISOString(),
  );
  return id;
}
export function transitionContent(db, v) {
  const row = db
    .prepare("SELECT * FROM marketing_content WHERE id=? AND product=?")
    .get(v.id, v.product);
  if (!row) throw Error("Content not found");
  const allowed = {
    draft: ["review"],
    review: ["draft", "approved"],
    approved: ["draft", "scheduled"],
    scheduled: ["draft", "scheduled"],
  };
  if (!allowed[row.status].includes(v.status))
    throw Error("Invalid approval transition");
  let scheduled = null;
  if (v.status === "scheduled") {
    if (
      typeof v.scheduled !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(v.scheduled) ||
      !validDate(v.scheduled.slice(0, 10)) ||
      new Date(v.scheduled).toISOString() !==
        v.scheduled.replace("Z", ".000Z") ||
      Date.parse(v.scheduled) <= Date.now()
    )
      throw Error("Future UTC schedule required");
    scheduled = v.scheduled;
  }
  db.prepare(
    "UPDATE marketing_content SET status=?,scheduled=?,updated=? WHERE id=? AND product=?",
  ).run(v.status, scheduled, new Date().toISOString(), v.id, v.product);
  if (v.status === "draft") cancelWaiting(db, v.id);
}
// A video waits for one approval. Withdrawing it, or changing the copy, ends
// the wait even if the same copy is approved again later.
export function cancelWaiting(db, content) {
  db.prepare(
    "UPDATE publications SET status='cancelled',note='Approval was withdrawn.',finished=? WHERE content=? AND status='scheduled'",
  ).run(Date.now(), content);
}

// Approval covers this saved copy only. Media stays on the owner's device.
export function handoff(db, v) {
  const row = db
    .prepare(
      "SELECT id,product,campaign,title,body,platform,status,scheduled,updated FROM marketing_content WHERE id=? AND product=?",
    )
    .get(v.id, v.product);
  if (
    !row ||
    !["approved", "scheduled"].includes(row.status) ||
    !["youtube", "instagram", "tiktok"].includes(row.platform) ||
    ["updated", "platform", "status", "scheduled"].some((k) => v[k] !== row[k])
  )
    throw Error("Review the latest approved content");
  return row;
}
