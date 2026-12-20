import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { migrate } from "../database.js";
import { seal, digest } from "../security.js";
import { activityReports, refreshActivity } from "../provider-activity.js";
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
