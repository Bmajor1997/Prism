import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { authLimiter } from "../auth-limits.js";
import { migrate } from "../database.js";
import { syncFirebase } from "../firebase.js";
import { seal } from "../security.js";

test("auth budgets isolate proxy clients and actions and reject untrusted forwarding", () => {
  const allow = authLimiter("::ffff:10.0.0.2");
  const request = (peer, client) => ({
    socket: { remoteAddress: peer },
    headers: { "x-prism-client-ip": client },
  });
  const a = request("10.0.0.2", "192.0.2.1");
  for (let i = 0; i < 10; i++) assert.equal(allow(a, "login", 1000), true);
  assert.equal(allow(a, "login", 1000), false);
  assert.equal(allow(request("10.0.0.2", "192.0.2.2"), "login", 1000), true);
  assert.equal(allow(a, "recover", 1000), true);
  assert.equal(allow(a, "login", 61000), true);
  for (let i = 0; i < 10; i++)
    assert.equal(
      allow(request("192.0.2.3", "198.51.100." + i), "login", 1000),
      true,
    );
  assert.equal(
    allow(request("192.0.2.3", "198.51.100.99"), "login", 1000),
    false,
  );
  assert.throws(() =>
    allow(request("10.0.0.2", "192.0.2.1, 192.0.2.2"), "login"),
  );
  assert.throws(() => allow(request("10.0.0.2", undefined), "login"));
  assert.throws(() => authLimiter("*"));
});

test("Firebase in-flight success and failure cannot overwrite replacement credentials", async () => {
  for (const fail of [false, true]) {
    for (const project of ["old-project", "new-project"]) {
      const db = new DatabaseSync(":memory:");
      migrate(db);
      db.prepare("INSERT INTO products VALUES ('a','A')").run();
      const key = "ab".repeat(32);
      db.prepare(
        "INSERT INTO firebase_connections(product,project,credential) VALUES (?,?,?)",
      ).run("a", "old-project", seal("old-token", key, "a"));
      let finish;
      const pending = syncFirebase(
        db,
        "a",
        key,
        () =>
          new Promise((resolve, reject) => {
            finish = fail
              ? () => reject(Error("provider failure"))
              : () => resolve({ projectId: "old-project" });
          }),
      );
      const rejected = assert.rejects(pending);
      db.prepare(
        "UPDATE firebase_connections SET project=?,credential=? WHERE product='a'",
      ).run(project, seal("new-token", key, "a"));
      finish();
      await rejected;
      const result = db.prepare("SELECT * FROM firebase_connections").get();
      assert.equal(result.project, project);
      assert.equal(result.status, "not_synced");
      assert.equal(result.snapshot, null);
      assert.equal(result.last_sync, null);
      db.close();
    }
  }
});
