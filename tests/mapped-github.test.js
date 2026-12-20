import { refreshHealth } from "../notifications.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { migrate } from "../database.js";
import { changeAccount, syncNext, directory } from "../directory.js";
import {
  configureRepository,
  syncRepository,
  syncDueRepository,
  scheduleRepository,
} from "../repository.js";
const key = randomBytes(32).toString("hex"),
  secret = "mock-read-only-credential";
const repository = "owner/private";
const meta = { id: 45, full_name: repository, private: true };
async function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES ('a','A'),('b','B')");
  changeAccount(db, key, {
    action: "connect",
    label: "Tools",
    provider: "github",
    secret,
    minutes: 60,
  });
  await syncNext(db, key, { request: async () => Response.json([meta]) });
  const a = directory(db, key).accounts[0];
  const map = { ...a, scope: "a", resource: "45" };
  changeAccount(db, key, { ...map, action: "map" });
  const input = { product: "a", account: a.id, resource: "45", repository };
  configureRepository(db, input);
  return { db, input, map };
}
function request(url, options) {
  assert.equal(options.headers.Authorization, "Bearer " + secret);
  assert.equal(options.redirect, "error");
  assert.equal(new URL(url).origin, "https://api.github.com");
  if (url.endsWith("/private")) return Response.json(meta);
  if (url.includes("/actions/")) return Response.json({ workflow_runs: [] });
  if (url.includes("/releases"))
    return Response.json([
      {
        id: 8,
        tag_name: "v1",
        html_url: "https://github.com/owner/private/releases/tag/v1",
      },
    ]);
  return Response.json([]);
}
test("mapped GitHub reads require product assignment and unlink clears cached private activity", async () => {
  const { db, input, map } = await setup();
  assert.throws(() => configureRepository(db, { ...input, product: "b" }));
  assert.throws(() =>
    configureRepository(db, { ...input, repository: "other/name" }),
  );
  assert.equal(await syncRepository(db, "a", key, request), true);
  assert.equal(await syncRepository(db, "a", key, request), false);
  const row = db.prepare("SELECT * FROM development_snapshots").get();
  assert.ok(!row.payload.includes(secret));
  assert.equal(JSON.parse(row.payload).releases[0].title, "v1");
  changeAccount(db, key, { ...map, action: "unmap" });
  for (const table of [
    "integrations",
    "development_events",
    "development_snapshots",
    "repository_bindings",
  ])
    assert.equal(db.prepare("SELECT COUNT(*) n FROM " + table).get().n, 0);
  db.close();
});
test("repository ID mismatch, revocation and stale errors cannot cross assignments", async () => {
  for (const mode of ["mismatch", "replace", "disconnect", "same"]) {
    const { db, map, input } = await setup();
    let calls = 0;
    await assert.rejects(
      syncRepository(db, "a", key, async (url, options) => {
        if (++calls === 1) {
          if (mode === "mismatch") return Response.json({ ...meta, id: 46 });
          if (mode === "disconnect")
            changeAccount(db, key, { ...map, action: "disconnect" });
          if (mode === "replace") {
            configureRepository(db, { product: "a", repository: "next/name" });
            throw Error("late");
          }
          if (mode === "same") configureRepository(db, input);
        }
        return request(url, options);
      }),
    );
    assert.equal(
      db.prepare("SELECT * FROM development_snapshots").get(),
      undefined,
    );
    const current = db.prepare("SELECT * FROM integrations").get();
    if (mode === "disconnect") assert.equal(current, undefined);
    else if (mode === "mismatch") assert.ok(current.error);
    else assert.equal(current.error, null);
    db.close();
  }
});

test("private development alerts deduplicate, require positive recovery evidence and exclude private labels", async () => {
  const { db, map } = await setup();
  let conclusion = "failure",
    release = 8;
  const run = async () => {
    db.exec("UPDATE integrations SET last_attempt=NULL");
    await syncRepository(db, "a", key, async (url, opts) => {
      if (url.includes("/actions/"))
        return Response.json({
          workflow_runs: conclusion
            ? [
                {
                  id: 1,
                  workflow_id: 2,
                  status: "completed",
                  conclusion,
                  name: "private workflow",
                  html_url: "https://github.com/owner/private/actions/runs/1",
                },
              ]
            : [],
        });
      if (url.includes("/releases"))
        return Response.json([
          {
            id: release,
            name: "private release",
            tag_name: "v1",
            published_at: "2025-03-01T12:00:00Z",
            html_url: "https://github.com/owner/private/releases/tag/v1",
          },
        ]);
      return request(url, opts);
    });
  };
  const rows = () =>
    db.prepare("SELECT * FROM notifications ORDER BY rowid").all();
  await run();
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].severity, "critical");
  db.exec(
    "UPDATE notifications SET read=1,dismissed=1; UPDATE development_snapshots SET synced='2025-03-01T11:00:00Z'",
  );
  release++;
  await run();
  await run();
  assert.equal(rows().length, 2);
  assert.equal(rows()[0].dismissed, 1);
  assert.equal(rows()[1].severity, "info");
  assert.ok(!JSON.stringify(rows()).includes("private"));
  conclusion = null;
  await run();
  assert.equal(rows()[0].active, 1);
  conclusion = "success";
  await run();
  assert.equal(rows()[0].active, 0);
  conclusion = "failure";
  await run();
  assert.equal(rows()[0].read, 0);
  assert.equal(rows()[0].dismissed, 0);
  changeAccount(db, key, { ...map, action: "disconnect" });
  refreshHealth(db);
  assert.ok(rows().every((row) => !row.active));
  db.close();
});

test("automatic samples require opt-in, share the manual claim, and stop on reassignment", async () => {
  const { db, input } = await setup();
  const run = () => syncDueRepository(db, key, undefined, request);
  assert.equal(await run(), false);
  const enable = { ...input, minutes: "60" };
  for (const changed of [
    { minutes: "1" },
    { product: "b" },
    { resource: "46" },
    { repository: "wrong/name" },
  ])
    assert.throws(() => scheduleRepository(db, { ...enable, ...changed }));
  scheduleRepository(db, enable);
  const first = run();
  assert.equal(await run(), false);
  assert.equal(await syncRepository(db, "a", key, request), false);
  assert.equal(await first, true);
  const previous = db.prepare("SELECT * FROM development_snapshots").get();
  assert.ok(previous);
  db.exec("UPDATE integrations SET last_attempt='2020-01-01T00:00:00Z'");
  scheduleRepository(db, { ...input, minutes: "0" });
  assert.equal(await run(), false);
  scheduleRepository(db, enable);
  assert.equal(
    await syncDueRepository(db, key, AbortSignal.abort(), request),
    false,
  );
  assert.equal(
    await syncDueRepository(
      db,
      key,
      undefined,
      async () => new Response(secret, { status: 403 }),
    ),
    true,
  );
  assert.deepEqual(
    db.prepare("SELECT * FROM development_snapshots").get(),
    previous,
  );
  assert.equal(await run(), false);
  assert.ok(
    !db.prepare("SELECT error FROM integrations").get().error.includes(secret),
  );
  configureRepository(db, input);
  assert.equal(
    db.prepare("SELECT refresh_minutes FROM integrations").get()
      .refresh_minutes,
    0,
  );
  db.close();
});

test("GitHub rate limits pause sibling products and discovery until reset", async () => {
  const { db, input, map } = await setup();
  changeAccount(db, key, { ...map, action: "map", scope: "b" });
  const sibling = { ...input, product: "b" };
  configureRepository(db, sibling);
  scheduleRepository(db, { ...sibling, minutes: "60" });
  const before = Date.now();
  await assert.rejects(
    syncRepository(
      db,
      "a",
      key,
      async () =>
        new Response("", { status: 403, headers: { "retry-after": "7200" } }),
    ),
  );
  const account = directory(db, key).accounts[0];
  assert.ok(account.blocked_until >= before + 7200000);
  assert.equal(account.remaining, 0);
  assert.equal(await syncDueRepository(db, key, undefined, request), false);
  assert.equal(await syncRepository(db, "b", key, request), false);
  assert.throws(() =>
    changeAccount(db, key, { ...account, action: "sync" }, before + 3600000),
  );
  assert.equal(
    await syncNext(db, key, {
      clock: () => account.blocked_until - 1,
      request,
    }),
    false,
  );
  assert.equal(
    await syncNext(db, key, {
      clock: () => account.blocked_until,
      request: async () => Response.json([meta]),
    }),
    true,
  );
  db.close();
});

test("last allowed discovery succeeds but blocks mapped reads and rotation clears the old quota", async () => {
  const { db, map } = await setup();
  db.exec("UPDATE provider_accounts SET due=0");
  await syncNext(db, key, {
    request: async () =>
      Response.json([meta], { headers: { "x-ratelimit-remaining": "0" } }),
  });
  const account = directory(db, key).accounts[0];
  assert.ok(account.last_success);
  assert.equal(account.error, null);
  assert.equal(await syncRepository(db, "a", key, request), false);
  changeAccount(db, key, {
    ...map,
    action: "rotate",
    secret: "new-mocked-directory-key",
  });
  assert.equal(directory(db, key).accounts[0].blocked_until, 0);
  db.close();
});

test("a rate-limited collection prevents fan-out and keeps the prior sample", async () => {
  const { db } = await setup();
  await syncRepository(db, "a", key, request);
  const prior = db.prepare("SELECT * FROM development_snapshots").get();
  db.exec("UPDATE integrations SET last_attempt=NULL");
  let calls = 0;
  await assert.rejects(
    syncRepository(db, "a", key, async (url, opts) => {
      if (++calls === 1) return request(url, opts);
      return new Response("", { status: 429 });
    }),
  );
  assert.equal(calls, 2);
  assert.deepEqual(
    db.prepare("SELECT * FROM development_snapshots").get(),
    prior,
  );
  assert.ok(directory(db, key).accounts[0].blocked_until > Date.now());
  db.close();
});
