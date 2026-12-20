import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { migrate } from "../database.js";
import { seal, digest } from "../security.js";
import {
  activityReports,
  refreshActivity,
  scheduleActivity,
  syncDueActivity,
} from "../provider-activity.js";
import { normalizeReport } from "../google-reports.js";
const key = randomBytes(32).toString("hex");
const site = "sc-domain:example.invalid";
function setup(provider) {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const resource = provider === "googleAnalytics" ? "123" : digest(site);
  db.exec("INSERT INTO products VALUES ('a','First'),('b','Other')");
  const grant = seal(
    JSON.stringify({
      access: "test-google-credential",
      expires: Date.now() + 3600000,
    }),
    key,
    "account:" + provider,
  );
  db.prepare(
    "INSERT INTO provider_accounts(id,provider,label,credential,minutes,due) VALUES ('account',?,'Test',?,60,0)",
  ).run(provider, grant);
  db.prepare(
    "INSERT INTO provider_resources VALUES ('account',?,?,'resource',1)",
  ).run(resource, site);
  db.prepare("INSERT INTO provider_mappings VALUES ('account','a',?)").run(
    resource,
  );
  return {
    db,
    input: {
      account: "account",
      scope: "a",
      resource,
      month: "2024-02",
      consent: "aggregate",
      revision: 1,
    },
  };
}
const names = [
  "activeUsers",
  "sessions",
  "engagedSessions",
  "screenPageViews",
  "eventCount",
  "keyEvents",
];
const ga = {
  metricHeaders: names.map((name) => ({ name })),
  rows: [
    {
      metricValues: ["65", "110", "75", "320", "543", "2.5"].map((value) => ({
        value,
      })),
    },
  ],
};
const search = {
  rows: [{ clicks: 10, impressions: 120, ctr: 10 / 120, position: 5.2 }],
};
for (const provider of ["googleAnalytics", "googleSearch"])
  test(
    provider + " monthly queries isolate mappings and preserve prior results",
    async () => {
      const { db, input } = setup(provider);
      let now = Date.now();
      const run = (params, request) =>
        refreshActivity(db, key, params, request, (now += 310000), true);
      const request = async (url, opts) => {
        assert.equal(
          opts.headers.Authorization,
          "Bearer test-google-credential",
        );
        assert.equal(opts.redirect, "error");
        assert.equal(opts.method, "POST");
        const data = JSON.parse(opts.body);
        if (provider === "googleAnalytics") {
          assert.equal(
            url,
            "https://analyticsdata.googleapis.com/v1beta/properties/123:runReport",
          );
          assert.equal(data.dateRanges[0].endDate, "2024-02-29");
          assert.deepEqual(data.metrics, ga.metricHeaders);
          return Response.json(ga);
        }
        assert.equal(
          url,
          "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.invalid/searchAnalytics/query",
        );
        assert.equal(data.endDate, "2024-02-29");
        assert.equal(data.dataState, "final");
        return Response.json(search);
      };
      for (const change of [
        { scope: "b" },
        { consent: "" },
        { revision: 2 },
        { resource: "123/other" },
      ])
        await assert.rejects(run({ ...input, ...change }, request));
      assert.equal(await run(input, request), true);
      assert.deepEqual(activityReports(db), []);
      const [prior] = activityReports(db, true);
      if (provider === "googleAnalytics")
        assert.equal(prior.metrics.keyEvents, 2.5);
      else assert.equal(prior.metrics.clicks, 10);
      assert.equal(
        await run(input, async () => Response.json({ rows: [] })),
        false,
      );
      const [latest] = activityReports(db, true);
      assert.ok(latest.error);
      assert.deepEqual(latest.metrics, prior.metrics);
      assert.equal(latest.synced, prior.synced);
      assert.equal(
        await run(input, async (...args) => {
          db.exec("DELETE FROM provider_mappings");
          return request(...args);
        }),
        false,
      );
      assert.deepEqual(activityReports(db, true), []);
      db.close();
    },
  );
test("withheld GA4 totals, malformed metrics and impossible CTR are rejected", () => {
  assert.throws(() =>
    normalizeReport("googleAnalytics", {
      ...ga,
      metadata: { subjectToThresholding: true },
    }),
  );
  assert.throws(() =>
    normalizeReport("googleAnalytics", {
      ...ga,
      metricHeaders: ga.metricHeaders.toReversed(),
    }),
  );
  assert.throws(() =>
    normalizeReport("googleSearch", { rows: [{ ...search.rows[0], ctr: 3 }] }),
  );
});

test("migration 28 preserves previous PostHog snapshots and cascading mapping removal", () => {
  const { db } = setup("posthog");
  db.exec(`ALTER TABLE provider_activity DROP COLUMN metrics;
 ALTER TABLE provider_activity RENAME TO posthog_activity;
 DELETE FROM schema_migrations WHERE version=28;
 INSERT INTO posthog_activity(account,scope,resource,month,attempt,synced,people,events,views)
 SELECT account,scope,resource,'2024-02',111,111,4,9,6 FROM provider_mappings;`);
  migrate(db);
  migrate(db);
  assert.equal(activityReports(db)[0].people, 4);
  assert.deepEqual(activityReports(db, true), []);
  db.exec("DELETE FROM provider_mappings");
  assert.deepEqual(activityReports(db), []);
  db.close();
});

test("monthly schedules require opt-in, claim once, cross a month boundary and expire", async () => {
  const { db, input } = setup("googleAnalytics");
  const day = 86400000,
    now = Date.parse("2024-02-29T12:00:00Z");
  const enable = { ...input, confirm: "authorize-30-days", interval: "1" };
  let reads = 0;
  const request = async () => {
    reads++;
    return Response.json(ga);
  };
  const run = (time) =>
    syncDueActivity(db, key, new AbortController().signal, request, time);
  assert.equal(await run(now), false);
  for (const invalid of [
    { confirm: "" },
    { interval: "0" },
    { scope: "b" },
    { revision: 2 },
  ])
    assert.throws(() => scheduleActivity(db, { ...enable, ...invalid }, now));
  scheduleActivity(db, enable, now);
  assert.throws(() => scheduleActivity(db, enable, now));
  const pending = run(now);
  assert.equal(await run(now), false);
  assert.equal(await pending, true);
  assert.equal(await run(now + day - 1), false);
  assert.equal(await run(now + day), true);
  assert.deepEqual(
    activityReports(db, true)
      .map((r) => r.month)
      .sort(),
    ["2024-02", "2024-03"],
  );
  assert.equal(await run(now + 30 * day), false);
  assert.equal(reads, 2);
  const old = db.prepare("SELECT id FROM report_schedules").get();
  scheduleActivity(db, enable, now + 31 * day);
  assert.throws(() => scheduleActivity(db, { ...input, stop: old.id }));
  const current = db.prepare("SELECT id FROM report_schedules").get();
  scheduleActivity(db, { ...input, stop: current.id });
  assert.equal(await run(now + 32 * day), false);
  scheduleActivity(db, enable, now + 32 * day);
  db.exec("DELETE FROM provider_mappings");
  assert.equal(
    db.prepare("SELECT count(*) n FROM report_schedules").get().n,
    0,
  );
  db.close();
});

test("an uncertain scheduled result cannot trigger an immediate second charge", async () => {
  const { db, input } = setup("googleSearch");
  const now = Date.now();
  scheduleActivity(
    db,
    { ...input, confirm: "authorize-30-days", interval: "7" },
    now,
  );
  let calls = 0;
  const request = async () => {
    calls++;
    throw Error("timeout");
  };
  for (const at of [now, now + 3600000, now + 6 * 86400000])
    await syncDueActivity(db, key, new AbortController().signal, request, at);
  assert.equal(calls, 1);
  assert.ok(activityReports(db, true)[0].error);
  db.close();
});
