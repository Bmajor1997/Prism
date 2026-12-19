import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { refreshHealth, updateNotification } from "../notifications.js";
test("integration alerts deduplicate, preserve acknowledgments, resolve and reopen on recurrence", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "Product");
  db.prepare(
    "INSERT INTO integrations(product,repository,error) VALUES (?,?,?)",
  ).run("p", "owner/repo", "failed");
  refreshHealth(db);
  refreshHealth(db);
  assert.equal(db.prepare("SELECT count(*) n FROM notifications").get().n, 1);
  updateNotification(db, "github:p", "p", "read");
  refreshHealth(db);
  assert.equal(db.prepare("SELECT read FROM notifications").get().read, 1);
  assert.throws(() => updateNotification(db, "github:p", "other", "dismiss"));
  db.prepare("UPDATE integrations SET error=NULL").run();
  refreshHealth(db);
  assert.equal(db.prepare("SELECT active FROM notifications").get().active, 0);
  db.prepare("UPDATE integrations SET error='again'").run();
  refreshHealth(db);
  assert.equal(db.prepare("SELECT read FROM notifications").get().read, 0);
  updateNotification(db, "github:p", "p", "dismiss");
  assert.equal(
    db.prepare("SELECT dismissed FROM notifications").get().dismissed,
    1,
  );
  db.close();
});
