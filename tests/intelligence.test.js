import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  createNote,
  createExperiment,
  updateExperiment,
  sourceURL,
} from "../intelligence.js";
test("research preserves evidence labels and rejects unsafe or missing verified sources", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  const v = {
    product: "a",
    kind: "competitor",
    title: "Pricing observation",
    body: "Published monthly price",
    source: "https://example.com/pricing",
    evidence: "verified",
  };
  createNote(db, v);
  assert.equal(
    db.prepare("SELECT evidence FROM intelligence_notes").get().evidence,
    "verified",
  );
  assert.throws(() => createNote(db, { ...v, source: "" }));
  assert.throws(() => createNote(db, { ...v, source: "javascript:alert(1)" }));
  assert.throws(() => sourceURL("https://user:secret@example.com"));
  createNote(db, { ...v, source: "", evidence: "estimate" });
  assert.equal(
    db.prepare("SELECT count(*) n FROM intelligence_notes").get().n,
    2,
  );
  db.close();
});
test("experiment results persist and reject cross-product edits and empty completion", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  const id = createExperiment(db, {
    product: "a",
    title: "New positioning",
    hypothesis: "Clearer copy increases signups",
    metric: "Signup conversion",
  });
  assert.throws(() =>
    updateExperiment(db, {
      id,
      product: "other",
      status: "running",
      result: "",
    }),
  );
  assert.throws(() =>
    updateExperiment(db, { id, product: "a", status: "completed", result: "" }),
  );
  updateExperiment(db, {
    id,
    product: "a",
    status: "completed",
    result: "Observed improvement; sample too small for significance",
  });
  assert.equal(
    db.prepare("SELECT status FROM growth_experiments").get().status,
    "completed",
  );
  db.close();
});
