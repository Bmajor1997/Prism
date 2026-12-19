import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  createFeedback,
  updateFeedback,
  addFeedbackNote,
} from "../feedback.js";
test("feedback triage and notes enforce product ownership and resolve/reopen priority alerts", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  db.prepare("INSERT INTO products VALUES (?,?)").run("b", "B");
  const v = {
    product: "a",
    type: "bug",
    title: "Checkout fails",
    body: "Steps to reproduce",
    priority: "urgent",
    source: "Ticket 42",
  };
  const id = createFeedback(db, v);
  assert.equal(
    db.prepare("SELECT count(*) n FROM notifications WHERE active=1").get().n,
    1,
  );
  assert.throws(() => createFeedback(db, { ...v, type: "invalid" }));
  assert.throws(() =>
    updateFeedback(db, {
      id,
      product: "b",
      status: "resolved",
      priority: "low",
    }),
  );
  assert.throws(() =>
    addFeedbackNote(db, { id, product: "b", body: "Wrong owner" }),
  );
  addFeedbackNote(db, { id, product: "a", body: "Reproduced on Windows" });
  assert.equal(
    db.prepare("SELECT body FROM feedback_notes").get().body,
    "Reproduced on Windows",
  );
  updateFeedback(db, {
    id,
    product: "a",
    status: "resolved",
    priority: "urgent",
  });
  assert.equal(db.prepare("SELECT active FROM notifications").get().active, 0);
  updateFeedback(db, { id, product: "a", status: "open", priority: "urgent" });
  assert.equal(db.prepare("SELECT active FROM notifications").get().active, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM notifications").get().n, 1);
  db.close();
});
