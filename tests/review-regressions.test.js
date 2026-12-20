import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { workspaceLimiter, authLimiter } from "../auth-limits.js";
import { migrate } from "../database.js";
import {
  syncFirebase,
  firebaseProjects,
  firebaseConnections,
  disconnectFirebase,
} from "../firebase.js";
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

import {
  issueSession,
  sessionHandle,
  digest as sessionDigest,
} from "../security.js";
test("opaque cookies bind only to hashed server sessions and reject ambiguous identities", () => {
  for (const hosted of [false, true]) {
    let dbHash, cookie;
    issueSession(
      {
        setHeader: (name, value) => {
          assert.equal(name, "Set-Cookie");
          cookie = value;
        },
      },
      hosted,
      (hash, expires) => {
        dbHash = hash;
        assert.ok(expires > Date.now());
      },
    );
    const pair = cookie.split(";")[0];
    const handle = sessionHandle({ headers: { cookie: "a=b;" + pair } });
    assert.match(handle, /^[a-f0-9]{64}$/);
    assert.notEqual(handle, dbHash);
    assert.equal(sessionDigest(handle), dbHash);
    assert.equal(cookie.includes("Secure"), hosted);
    assert.match(cookie, /HttpOnly; SameSite=Strict; Path=\//);
    for (const invalid of ["prefix" + pair, pair + "; " + pair, pair + "a"])
      assert.equal(sessionHandle({ headers: { cookie: invalid } }), undefined);
  }
});
test("workspace request budgets isolate tenants, reads, writes and window boundaries", () => {
  const check = workspaceLimiter({ reads: 2, writes: 1 });
  assert.equal(check("a", "POST", 1000), 0);
  assert.equal(check("a", "POST", 1001), 60);
  assert.equal(check("b", "POST", 1001), 0);
  assert.equal(check("a", "GET", 1001), 0);
  assert.equal(check("a", "GET", 1001), 0);
  assert.equal(check("a", "GET", 60999), 1);
  assert.equal(check("a", "POST", 61000), 0);
});

test("Firebase discovery pins the host, follows bounded cursors and only returns active project names and IDs", async () => {
  const token = "mock-google-access-token";
  let calls = 0;
  const projects = await firebaseProjects(token, async (url, opts) => {
    const u = new URL(url);
    assert.equal(u.origin, "https://firebase.googleapis.com");
    assert.equal(u.pathname, "/v1beta1/projects");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Authorization, "Bearer " + token);
    if (calls++) {
      assert.equal(
        u.searchParams.get("pageToken"),
        "https://example.invalid/path",
      );
      return Response.json({
        results: [{ projectId: "second-project", state: "DELETE_REQUESTED" }],
      });
    }
    return Response.json({
      results: [
        {
          projectId: "first-project",
          displayName: "First",
          secret: token,
          state: "ACTIVE",
        },
      ],
      nextPageToken: "https://example.invalid/path",
    });
  });
  assert.deepEqual(projects, [{ id: "first-project", label: "First" }]);
  await assert.rejects(
    firebaseProjects(token, async () =>
      Response.json({ nextPageToken: "again" }),
    ),
  );
  await assert.rejects(
    firebaseProjects(token, async () =>
      Response.json({
        results: [
          { projectId: "example-project", displayName: token, state: "ACTIVE" },
        ],
      }),
    ),
  );
  await assert.rejects(
    firebaseProjects(token, async () => new Response("", { status: 403 })),
  );
});

test("Firebase removal requires confirmation against the exact saved credential and fences pending reads", async () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','First'),('b','Second')");
  const key = "aa".repeat(32);
  const save = db.prepare(
    "INSERT OR REPLACE INTO firebase_connections(product,project,credential) VALUES(?,?,?)",
  );
  for (const product of ["a", "b"])
    save.run(product, "same-project", seal("initial", key, product));
  const first = firebaseConnections(db).find((r) => r.product === "a");
  assert.ok(!("credential" in first));
  assert.throws(() => disconnectFirebase(db, first));
  assert.throws(() =>
    disconnectFirebase(db, { ...first, product: "b", confirm: "disconnect" }),
  );
  save.run("a", "same-project", seal("rotation", key, "a"));
  assert.throws(() =>
    disconnectFirebase(db, { ...first, confirm: "disconnect" }),
  );
  const pending = syncFirebase(db, "a", key, async () => ({
    projectId: "same-project",
  }));
  disconnectFirebase(db, {
    ...firebaseConnections(db).find((r) => r.product === "a"),
    confirm: "disconnect",
  });
  await assert.rejects(pending);
  assert.deepEqual(
    firebaseConnections(db).map((r) => r.product),
    ["b"],
  );
  db.close();
});
