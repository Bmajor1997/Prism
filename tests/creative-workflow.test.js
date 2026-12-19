import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  editContent,
  contentRevision,
  attachAsset,
  editScene,
  moveScene,
} from "../creative-workflow.js";
import { createContent } from "../marketing.js";
import { createProject, addScene, exportProject } from "../studio.js";
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  for (const p of ["a", "b"])
    db.prepare("INSERT INTO products VALUES (?,?)").run(p, p);
  return db;
}
test("editing approved content saves a revision and invalidates schedule and approval", () => {
  const db = setup();
  const id = createContent(db, {
    product: "a",
    title: "Original",
    body: "Original body",
    platform: "email",
  });
  db.prepare(
    "UPDATE marketing_content SET status='scheduled',scheduled='2099-12-01T12:00:00Z' WHERE id=?",
  ).run(id);
  assert.throws(() =>
    editContent(db, { id, product: "b", title: "Wrong", body: "Wrong" }),
  );
  editContent(db, { id, product: "a", title: "Updated", body: "Updated body" });
  const row = db.prepare("SELECT * FROM marketing_content").get();
  assert.equal(row.status, "draft");
  assert.equal(row.scheduled, null);
  const revision = db.prepare("SELECT id FROM content_revisions").get();
  assert.equal(
    contentRevision(db, revision.id, "a").snapshot.body,
    "Original body",
  );
  assert.throws(() => contentRevision(db, revision.id, "b"));
  editContent(db, { id, product: "a", title: "Updated", body: "Updated body" });
  assert.equal(
    db.prepare("SELECT count(*) n FROM content_revisions").get().n,
    1,
  );
  db.close();
});
test("scene edits and adjacent moves enforce ownership and preserve export ordering", () => {
  const db = setup();
  const project = createProject(db, {
    product: "a",
    title: "Film",
    format: "video",
  });
  const first = addScene(db, {
    project,
    product: "a",
    title: "First",
    narration: "A",
    duration: 5,
  });
  const second = addScene(db, {
    project,
    product: "a",
    title: "Second",
    narration: "B",
    duration: 10,
  });
  assert.throws(() =>
    moveScene(db, { id: second, product: "b", direction: "up" }),
  );
  moveScene(db, { id: second, product: "a", direction: "up" });
  editScene(db, {
    id: first,
    product: "a",
    title: "First edited",
    narration: "New A",
    duration: 15,
  });
  const scenes = exportProject(db, project, "a").scenes;
  assert.deepEqual(
    scenes.map((s) => s.id),
    [second, first],
  );
  assert.deepEqual(
    scenes.map((s) => s.position),
    [1, 2],
  );
  assert.equal(scenes[1].duration, 15);
  assert.throws(() =>
    moveScene(db, { id: second, product: "a", direction: "up" }),
  );
  db.close();
});
test("campaign asset links reject product mixing and duplicate attachments", () => {
  const db = setup();
  db.prepare("INSERT INTO campaigns(id,product,name) VALUES (?,?,?)").run(
    "c",
    "a",
    "Launch",
  );
  db.prepare("INSERT INTO media_assets VALUES (?,?,?,?,?,?,?,?,?)").run(
    "asset",
    "a",
    "Image",
    "",
    1,
    1,
    1,
    Buffer.from("x"),
    "2026-12-18",
  );
  attachAsset(db, { campaign: "c", product: "a", asset: "asset" });
  attachAsset(db, { campaign: "c", product: "a", asset: "asset" });
  assert.equal(db.prepare("SELECT count(*) n FROM campaign_assets").get().n, 1);
  assert.throws(() =>
    attachAsset(db, { campaign: "c", product: "b", asset: "asset" }),
  );
  db.close();
});
