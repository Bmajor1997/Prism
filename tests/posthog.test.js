import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { migrate } from "../database.js";
import { changeAccount, directory, syncNext } from "../directory.js";
import { activityReports, refreshActivity } from "../provider-activity.js";
const key = randomBytes(32).toString("hex");
const secret = "mock-posthog-credential";
async function setup(provider = "posthog") {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','First'),('b','Other')");
  changeAccount(db, key, {
    provider,
    label: "Product",
    action: "connect",
    secret,
    minutes: 60,
  });
  await syncNext(db, key, {
    request: async () =>
      Response.json({ results: [{ id: 12, name: "Example" }], next: null }),
  });
  const account = directory(db, key).accounts[0];
  const mapping = {
    id: account.id,
    revision: account.revision,
    resource: "12",
    scope: "a",
  };
  changeAccount(db, key, { ...mapping, action: "map" });
  return {
    db,
    mapping,
    input: {
      ...mapping,
      account: account.id,
      consent: "aggregate",
      month: "2024-02",
    },
  };
}
test("regional PostHog queries enforce permissions, UTC month boundaries and aggregate-only storage", async () => {
  for (const region of ["posthog", "posthogEU"]) {
    const { db, input } = await setup(region);
    const now = Date.now();
    let calls = 0;
    const request = async (url, opts) => {
      calls++;
      assert.equal(
        url,
        "https://" +
          (region === "posthog" ? "us" : "eu") +
          ".posthog.com/api/projects/12/query/",
      );
      assert.equal(opts.redirect, "error");
      assert.equal(opts.headers.Authorization, "Bearer " + secret);
      assert.match(opts.body, /1706745600.*1709251200/);
      return Response.json({ results: [[12, 20, 14]], extra: secret });
    };
    for (const changes of [
      { scope: "b" },
      { consent: null },
      { revision: 4 },
      { month: "2024-00" },
      { resource: "../" },
    ])
      await assert.rejects(
        refreshActivity(db, key, { ...input, ...changes }, request, now),
      );
    assert.equal(calls, 0);
    assert.equal(await refreshActivity(db, key, input, request, now), true);
    await assert.rejects(refreshActivity(db, key, input, request, now));
    assert.equal(calls, 1);
    const [report] = activityReports(db);
    assert.equal(report.people, 12);
    assert.equal(report.views, 14);
    assert.ok(!JSON.stringify(report).includes(secret));
    db.close();
  }
});
test("permission failures, empty results and malformed counts retain data and remapping fences delayed replies", async () => {
  const { db, input, mapping } = await setup();
  let now = Date.now();
  const run = (fn) => refreshActivity(db, key, input, fn, (now += 310000));
  await run(async () => Response.json({ results: [[1, 4, 3]] }));
  for (const value of [
    new Response(secret, { status: 403 }),
    Response.json({ results: [[0, 0, 0]] }),
    Response.json({ results: [[2, 1, 0]] }),
  ]) {
    assert.equal(await run(async () => value), false);
    const [row] = activityReports(db);
    assert.equal(row.events, 4);
    assert.ok(row.error && !row.error.includes(secret));
  }
  assert.equal(
    await run(async () => {
      changeAccount(db, key, { ...mapping, action: "unmap" });
      changeAccount(db, key, { ...mapping, action: "map" });
      return Response.json({ results: [[2, 5, 3]] });
    }),
    false,
  );
  assert.deepEqual(activityReports(db), []);
  db.close();
});

test("remapping cannot bypass the provider retry deadline", async () => {
  const { db, input, mapping } = await setup();
  const now = Date.now();
  await refreshActivity(
    db,
    key,
    input,
    async () =>
      new Response(null, { status: 429, headers: { "retry-after": "3600" } }),
    now,
  );
  changeAccount(db, key, { ...mapping, action: "unmap" });
  changeAccount(db, key, { ...mapping, action: "map" });
  await assert.rejects(
    refreshActivity(
      db,
      key,
      input,
      async () => Response.json({}),
      now + 320000,
    ),
  );
  db.close();
});
