import { randomUUID } from "node:crypto";
import { cancelWaiting } from "./marketing.js";
export function editContent(db, v) {
  const row = db
    .prepare("SELECT * FROM marketing_content WHERE id=? AND product=?")
    .get(v.id, v.product);
  if (
    !row ||
    typeof v.title !== "string" ||
    !v.title.trim() ||
    v.title.length > 200 ||
    typeof v.body !== "string" ||
    v.body.length > 5000
  )
    throw Error("Invalid content edit");
  if (row.title === v.title.trim() && row.body === v.body) return false;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT INTO content_revisions VALUES (?,?,?,?)").run(
      randomUUID(),
      v.id,
      JSON.stringify(row),
      new Date().toISOString(),
    );
    db.prepare(
      "UPDATE marketing_content SET title=?,body=?,status='draft',scheduled=NULL,updated=? WHERE id=? AND product=?",
    ).run(v.title.trim(), v.body, new Date().toISOString(), v.id, v.product);
    cancelWaiting(db, v.id);
    db.exec("COMMIT");
    return true;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function contentRevision(db, id, product) {
  const row = db
    .prepare(
      "SELECT r.snapshot,r.created FROM content_revisions r JOIN marketing_content c ON c.id=r.content WHERE r.id=? AND c.product=?",
    )
    .get(id, product);
  if (!row) throw Error("Revision not found");
  return { ...row, snapshot: JSON.parse(row.snapshot) };
}
export function attachAsset(db, v) {
  if (
    !db
      .prepare("SELECT 1 FROM campaigns WHERE id=? AND product=?")
      .get(v.campaign, v.product) ||
    !db
      .prepare("SELECT 1 FROM media_assets WHERE id=? AND product=?")
      .get(v.asset, v.product)
  )
    throw Error("Campaign and asset must belong to the same product");
  db.prepare("INSERT OR IGNORE INTO campaign_assets VALUES (?,?)").run(
    v.campaign,
    v.asset,
  );
}
function ownedScene(db, id, product) {
  const row = db
    .prepare(
      "SELECT s.* FROM creative_scenes s JOIN creative_projects p ON p.id=s.project WHERE s.id=? AND p.product=?",
    )
    .get(id, product);
  if (!row) throw Error("Scene not found");
  return row;
}
export function editScene(db, v) {
  ownedScene(db, v.id, v.product);
  if (
    typeof v.title !== "string" ||
    !v.title.trim() ||
    v.title.length > 200 ||
    typeof v.narration !== "string" ||
    v.narration.length > 2000 ||
    !Number.isSafeInteger(v.duration) ||
    v.duration < 1 ||
    v.duration > 600
  )
    throw Error("Invalid scene");
  db.prepare(
    "UPDATE creative_scenes SET title=?,narration=?,duration=? WHERE id=?",
  ).run(v.title.trim(), v.narration, v.duration, v.id);
}
export function moveScene(db, v) {
  const row = ownedScene(db, v.id, v.product);
  if (!["up", "down"].includes(v.direction)) throw Error("Invalid direction");
  const target = row.position + (v.direction === "up" ? -1 : 1),
    other = db
      .prepare("SELECT id FROM creative_scenes WHERE project=? AND position=?")
      .get(row.project, target);
  if (!other) throw Error("Scene is already at the boundary");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE creative_scenes SET position=-1 WHERE id=?").run(row.id);
    db.prepare("UPDATE creative_scenes SET position=? WHERE id=?").run(
      row.position,
      other.id,
    );
    db.prepare("UPDATE creative_scenes SET position=? WHERE id=?").run(
      target,
      row.id,
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
