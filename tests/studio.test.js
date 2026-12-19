import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  saveBrand,
  createProject,
  saveProject,
  addScene,
  exportProject,
} from "../studio.js";
test("Studio persists brands, scripts, ordered scenes and exports product-scoped storyboards", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  db.prepare("INSERT INTO products VALUES (?,?)").run("b", "B");
  const brand = {
    product: "a",
    color: "#216857",
    typography: "System",
    tone: "Clear",
    description: "Business clarity",
  };
  saveBrand(db, brand);
  assert.throws(() => saveBrand(db, { ...brand, color: "javascript:bad" }));
  const id = createProject(db, {
    product: "a",
    title: "Launch film",
    format: "video",
  });
  saveProject(db, { id, product: "a", script: "Welcome", status: "review" });
  assert.throws(() =>
    saveProject(db, { id, product: "b", script: "Wrong", status: "ready" }),
  );
  addScene(db, {
    project: id,
    product: "a",
    title: "Intro",
    narration: "Hello",
    duration: 10,
  });
  addScene(db, {
    project: id,
    product: "a",
    title: "Demo",
    narration: "See it",
    duration: 20,
  });
  assert.throws(() =>
    addScene(db, {
      project: id,
      product: "b",
      title: "Wrong",
      narration: "",
      duration: 10,
    }),
  );
  assert.throws(() =>
    addScene(db, {
      project: id,
      product: "a",
      title: "Invalid",
      narration: "",
      duration: 0,
    }),
  );
  const result = exportProject(db, id, "a");
  assert.equal(result.brand.tone, "Clear");
  assert.equal(result.project.script, "Welcome");
  assert.deepEqual(
    result.scenes.map((s) => s.position),
    [1, 2],
  );
  assert.equal(result.mediaRendered, false);
  assert.throws(() => exportProject(db, id, "b"));
  db.close();
});
