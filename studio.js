import { randomUUID } from "node:crypto";
const bounded = (v, max) => typeof v === "string" && v.length <= max;
export function saveBrand(db, v) {
  if (
    !/^#[0-9a-fA-F]{6}$/.test(v.color) ||
    !bounded(v.typography, 100) ||
    !bounded(v.tone, 500) ||
    !bounded(v.description, 2000)
  )
    throw Error("Invalid brand kit");
  db.prepare(
    "INSERT INTO brand_kits VALUES (?,?,?,?,?,?) ON CONFLICT(product) DO UPDATE SET color=excluded.color,typography=excluded.typography,tone=excluded.tone,description=excluded.description,updated=excluded.updated",
  ).run(
    v.product,
    v.color,
    v.typography,
    v.tone,
    v.description,
    new Date().toISOString(),
  );
}
export function createProject(db, v) {
  if (
    !bounded(v.title, 200) ||
    !v.title.trim() ||
    !["video", "image", "copy"].includes(v.format)
  )
    throw Error("Invalid creative project");
  const id = randomUUID();
  db.prepare(
    "INSERT INTO creative_projects(id,product,title,format,updated) VALUES (?,?,?,?,?)",
  ).run(id, v.product, v.title.trim(), v.format, new Date().toISOString());
  return id;
}
export function saveProject(db, v) {
  if (
    !bounded(v.script, 5000) ||
    !["draft", "review", "ready"].includes(v.status)
  )
    throw Error("Invalid creative project");
  if (
    db
      .prepare(
        "UPDATE creative_projects SET script=?,status=?,updated=? WHERE id=? AND product=?",
      )
      .run(v.script, v.status, new Date().toISOString(), v.id, v.product)
      .changes !== 1
  )
    throw Error("Project not found");
}
export function addScene(db, v) {
  if (
    !bounded(v.title, 200) ||
    !v.title.trim() ||
    !bounded(v.narration, 2000) ||
    !Number.isSafeInteger(v.duration) ||
    v.duration < 1 ||
    v.duration > 600
  )
    throw Error("Invalid scene");
  if (
    !db
      .prepare("SELECT 1 FROM creative_projects WHERE id=? AND product=?")
      .get(v.project, v.product)
  )
    throw Error("Project not found");
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    const position = db
      .prepare(
        "SELECT COALESCE(MAX(position),0)+1 n FROM creative_scenes WHERE project=?",
      )
      .get(v.project).n;
    if (position > 100) throw Error("Maximum 100 scenes");
    db.prepare("INSERT INTO creative_scenes VALUES (?,?,?,?,?,?)").run(
      id,
      v.project,
      position,
      v.title.trim(),
      v.narration,
      v.duration,
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return id;
}
export function exportProject(db, id, product) {
  const project = db
    .prepare("SELECT * FROM creative_projects WHERE id=? AND product=?")
    .get(id, product);
  if (!project) throw Error("Project not found");
  return {
    version: 1,
    project,
    brand:
      db.prepare("SELECT * FROM brand_kits WHERE product=?").get(product) ||
      null,
    scenes: db
      .prepare(
        "SELECT * FROM creative_scenes WHERE project=? ORDER BY position",
      )
      .all(id),
    exportType: "storyboard-json",
    mediaRendered: false,
  };
}
