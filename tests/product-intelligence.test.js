import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { digest, seal } from "../security.js";
import {
  requestDetails,
  saveEventMap,
  scheduleDetails,
  syncDueDetails,
} from "../provider-details.js";
import { sections } from "../detail-sections.js";
import { measure, metrics } from "../metrics.js";
import { readView } from "../views.js";
import { importReviews, recurringTerms, createFeedback } from "../feedback.js";
import { ingest } from "../revenuecat.js";
const key = "a".repeat(64);
const now = Date.parse("2026-03-20T00:00:00Z");
const month = "2026-03";
const site = "https://app.example/";
function setup(provider = "posthog", resource = "42", name = "Project") {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App'),('b','Other')");
  const secret = provider.startsWith("google")
    ? JSON.stringify({ access: "secret-token", refresh: "r", expires: 9e15 })
    : "secret-token";
  db.prepare(
    "INSERT INTO provider_accounts(id,provider,label,credential,minutes,due) VALUES('acc',?,'Main',?,60,0)",
  ).run(provider, seal(secret, key, "acc:" + provider));
  db.prepare("INSERT INTO provider_resources VALUES('acc',?,?,'',1)").run(
    resource,
    name,
  );
  db.prepare("INSERT INTO provider_mappings VALUES('acc','a',?)").run(resource);
  return { db, source: JSON.stringify(["acc", "a", resource]) };
}
const ask = (db, source, at = now) =>
  requestDetails(
    db,
    { source, month, confirm: "aggregate" },
    { vault: key },
    at,
  );
const run = (db, request, at = now) =>
  syncDueDetails(db, key, new AbortController().signal, request, at);
const view = (db, name, product = "a") =>
  readView(db, new URLSearchParams({ name, month, product }), now);
const table = (v, title) => v.tables.find((t) => t.title.includes(title));
const reply = (body, init) => new Response(JSON.stringify(body), init);

function posthog(calls, override = () => undefined) {
  return async (url, options) => {
    const body = options.body && JSON.parse(options.body).query;
    calls.push({ url, body, headers: options.headers });
    const custom = override(url, body);
    if (custom) return custom;
    if (url.includes("feature_flags"))
      return reply({
        results: [
          {
            key: "new-home",
            active: true,
            filters: { groups: [{ rollout_percentage: 25 }] },
          },
        ],
        next: null,
      });
    if (url.includes("experiments")) return reply({ results: [] });
    if (url.includes("session_recordings"))
      return reply({
        results: [
          {
            id: "rec-1",
            start_time: "2026-03-19T10:00:00Z",
            recording_duration: 30,
            console_error_count: 1,
            person: { properties: { email: "private@example.com" } },
          },
        ],
      });
    const q = body.query;
    const rows = q.includes("windowFunnel")
      ? [
          [1, 60, null],
          [2, 30, null],
          [3, 10, 120],
        ]
      : q.includes("INNER JOIN")
        ? [
            ["2026-03-01", 0, 10],
            ["2026-03-01", 1, 4],
            ["2026-03-15", 0, 5],
          ]
        : q.includes("GROUP BY event")
          ? [
              ["signed_up", 80, 60],
              ["paid", 12, 10],
            ]
          : q.includes("FROM sessions")
            ? [[200, 61.5, 40]]
            : q.includes("$exception'")
              ? [["TypeError", "2.0", 9, 5]]
              : q.includes("utm_source")
                ? [["news", "email", "spring", null, 20, 4]]
                : q.includes("GROUP BY day")
                  ? [
                      ["2026-03-01", 40, 50, 300],
                      ["2026-03-02", 60, 70, 500],
                    ]
                  : q.includes("country")
                    ? [["US", "Mobile", 90]]
                    : [[100, 30, 70, 20, 200, 5000]];
    return reply({ results: rows, hasMore: false });
  };
}

test("each product maps its own events and names travel only as bound values", async () => {
  const { db, source } = setup();
  const hostile = "paid' OR 1=1 --";
  saveEventMap(db, {
    product: "a",
    funnel: "Sign up = signed_up\nTrial = trial\nPaid = " + hostile,
    features: "Search = search_used",
  });
  ask(db, source);
  const calls = [];
  await run(db, posthog(calls));
  const funnel = calls.find((c) => c.body?.query.includes("windowFunnel"));
  assert.ok(!funnel.body.query.includes("signed_up"));
  assert.equal(funnel.body.values.step0, "signed_up");
  assert.equal(funnel.body.values.step2, hostile);
  assert.ok(!funnel.body.query.includes("OR 1=1"));
  assert.ok(
    calls.every((c) =>
      c.url.startsWith("https://us.posthog.com/api/projects/42/"),
    ),
  );
  assert.ok(
    !JSON.stringify(
      db.prepare("SELECT * FROM provider_details").all(),
    ).includes("private@example.com"),
  );
  assert.ok(!JSON.stringify(view(db, "behavior")).includes("secret-token"));
  const job = db.prepare("SELECT * FROM detail_jobs").get();
  assert.equal(job.finished, now);
  assert.equal(job.failed, 0);
  assert.equal(job.saved, Object.keys(sections.posthog).length);
  const v = view(db, "behavior");
  const steps = table(v, "Funnel progress").rows;
  assert.deepEqual(
    steps.map((r) => r[1]),
    [100, 40, 10],
  );
  assert.deepEqual(
    steps.map((r) => r[4]),
    [0, 60, 30],
  );
  assert.equal(steps[2][3], 0.25);
  const mapped = table(v, "Mapped events").rows;
  assert.equal(mapped[0][6], "Observed");
  assert.equal(mapped[0][5], 0.6);
  assert.equal(mapped[3][6], "Not observed this month");
  assert.deepEqual(table(v, "Weekly retention").rows, [
    ["2026-03-01", 10, 0.4],
    ["2026-03-15", 5, null],
  ]);
  db.prepare(
    "UPDATE provider_details SET data=? WHERE kind='weekly_retention'",
  ).run(
    JSON.stringify({
      rows: [
        ["2026-03-01", 0, 10],
        ["2026-03-01", 2, 4],
        ["2026-03-15", 0, 5],
      ],
    }),
  );
  assert.deepEqual(table(view(db, "behavior"), "Weekly retention").rows, [
    ["2026-03-01", 10, 0, 0.4],
    ["2026-03-15", 5, null, null],
  ]);
  assert.equal(measure(db, "active_people", "a", month, now).value, 100);
  assert.equal(measure(db, "marketing_conversions", "a", month, now).value, 10);
  assert.equal(measure(db, "app_stability", "a", month, now).value, 0.95);
  assert.equal(measure(db, "active_people", "b", month, now).value, null);
  assert.throws(
    () => saveEventMap(db, { product: "a", funnel: "only" }),
    /two steps/,
  );
  assert.throws(
    () => saveEventMap(db, { product: "a", funnel: "a\na" }),
    /once/,
  );
  db.close();
});

test("failed or empty refreshes keep the last valid report", async () => {
  const { db, source } = setup();
  ask(db, source);
  await run(db, posthog([]));
  const saved = () =>
    db
      .prepare(
        "SELECT kind,data,error,synced FROM provider_details ORDER BY kind",
      )
      .all();
  const before = Object.fromEntries(saved().map((r) => [r.kind, r]));
  const later = now + 3600000;
  ask(db, source, later);
  await run(
    db,
    posthog([], (url, body) =>
      !body
        ? reply({}, { status: 403 })
        : reply({
            results: body.query.includes("GROUP BY")
              ? []
              : [[0, 0, 0, 0, 0, 0]],
          }),
    ),
    later,
  );
  const after = Object.fromEntries(saved().map((r) => [r.kind, r]));
  for (const kind of [
    "usage",
    "daily",
    "events",
    "acquisition",
    "weekly_retention",
  ]) {
    assert.equal(after[kind].data, before[kind].data, kind);
    assert.equal(after[kind].synced, now, kind);
    assert.ok(after[kind].error, kind);
  }
  assert.match(after.flags.error, /Permission/);
  assert.ok(table(view(db, "behavior"), "needing attention").rows.length > 4);
  db.close();
});

test("rate limits pause a job and restarts never repeat a sent query", async () => {
  const { db, source } = setup();
  ask(db, source);
  assert.throws(() => ask(db, source), /already/);
  let calls = [];
  const limitedOnce = (n) =>
    posthog(calls, () =>
      calls.length === n
        ? reply({}, { status: 429, headers: { "retry-after": "60" } })
        : undefined,
    );
  await run(db, limitedOnce(3));
  assert.equal(calls.length, 3);
  assert.equal(await run(db, posthog(calls), now + 59000), false);
  await run(db, posthog(calls), now + 61000);
  const queries = calls.map(
    (c) => c.url + JSON.stringify(c.body?.query ?? "").slice(0, 160),
  );
  assert.equal(
    new Set(queries).size,
    queries.length - 1,
    "only the refused query runs again",
  );
  // A crash during a request leaves that section out of the queue.
  const next = now + 86400000 / 2;
  ask(db, source, next);
  calls = [];
  const controller = new AbortController();
  await syncDueDetails(
    db,
    key,
    controller.signal,
    async () => {
      controller.abort();
      throw Error("killed");
    },
    next,
  );
  const { pending } = db
    .prepare("SELECT pending FROM detail_jobs WHERE finished IS NULL")
    .get();
  assert.ok(!JSON.parse(pending).includes("usage"));
  db.close();
});

test("disconnecting a source removes its reports and queued work", async () => {
  const { db, source } = setup();
  ask(db, source);
  await run(
    db,
    posthog([], () => {
      db.prepare("DELETE FROM provider_mappings").run();
      return undefined;
    }),
  );
  for (const t of ["provider_details", "detail_jobs", "detail_schedules"])
    assert.equal(db.prepare(`SELECT count(*) n FROM ${t}`).get().n, 0);
  db.close();
});

test("automatic refresh needs approval, repeats by interval and expires", async () => {
  const { db, source } = setup();
  assert.throws(() => scheduleDetails(db, { source, interval: "7" }, {}, now));
  scheduleDetails(
    db,
    { source, interval: "7", confirm: "authorize-30-days" },
    {},
    now,
  );
  const jobs = () => db.prepare("SELECT count(*) n FROM detail_jobs").get().n;
  await run(db, posthog([]));
  assert.equal(jobs(), 1);
  assert.equal(await run(db, posthog([]), now + 86400000), false);
  await run(db, posthog([]), now + 7 * 86400000);
  assert.equal(jobs(), 2);
  assert.equal(await run(db, posthog([]), now + 31 * 86400000), false);
  db.close();
});

test("Google reports validate headers, dates and pagination", async () => {
  const { db, source } = setup("googleAnalytics", "123");
  ask(db, source);
  const seen = [];
  await run(db, async (url, options) => {
    const body = JSON.parse(options.body);
    seen.push([url, body.dateRanges[0]]);
    return reply({
      metricHeaders: body.metrics,
      rowCount: 5000,
      rows: [
        {
          dimensionValues: body.dimensions.map((d) => ({
            value: d.name === "date" ? "20260305" : "x",
          })),
          metricValues: body.metrics.map((_, i) => ({ value: String(10 - i) })),
        },
      ],
    });
  });
  assert.equal(
    seen[0][0],
    "https://analyticsdata.googleapis.com/v1beta/properties/123:runReport",
  );
  assert.deepEqual(seen[0][1], {
    startDate: "2026-03-01",
    endDate: "2026-03-19",
  });
  const v = view(db, "behavior");
  assert.equal(table(v, "Daily activity").rows[0][0], "2026-03-05");
  assert.match(table(v, "Landing pages").title, /partial/);
  db.close();

  const s = setup("googleSearch", digest(site), site);
  ask(s.db, s.source);
  await run(s.db, async (url) => {
    assert.ok(url.includes(encodeURIComponent(site)));
    return reply({
      rows: [
        {
          keys: ["best app"],
          clicks: 5,
          impressions: 100,
          ctr: 0.05,
          position: 3.2,
        },
      ],
    });
  });
  assert.deepEqual(table(view(s.db, "behavior"), "Search queries").rows, [
    ["best app", 5, 100, 0.05, 3.2],
  ]);
  s.db.close();
});

test("RevenueCat history reads charts in either documented point shape", async () => {
  const { db, source } = setup("revenuecat", "proj1");
  ask(db, source);
  const urls = [];
  const feb = Date.parse("2026-02-01T00:00:00Z") / 1000;
  await run(db, async (url) => {
    urls.push(url);
    if (url.endsWith("/options"))
      return reply({
        resolutions: [
          { id: "0", display_name: "Day" },
          { id: "2", display_name: "Month" },
        ],
      });
    if (url.includes("overview"))
      return reply({
        currency: "USD",
        metrics: [{ name: "MRR", value: 512.5, unit: "$", period: "P0D" }],
      });
    return reply({
      object: "chart_data",
      display_name: "Chart",
      yaxis: "$",
      measures: url.includes("/churn")
        ? [
            { display_name: "Actives", unit: "#" },
            { display_name: "Rate", unit: "%" },
          ]
        : null,
      values: url.includes("/churn")
        ? [
            { cohort: feb, measure: 0, value: 10 },
            { cohort: feb, measure: 1, value: 5, incomplete: true },
          ]
        : [[feb, 99.5]],
    });
  });
  assert.ok(urls.length <= 25);
  assert.ok(!urls.some((u) => u.includes("customers")));
  assert.ok(
    urls.some(
      (u) => u.includes("resolution=2") && u.includes("start_date=2025-04-01"),
    ),
  );
  const v = view(db, "subscriptions");
  assert.deepEqual(table(v, "Churn history").rows, [
    ["2026-02", "Actives", 10, "#", "Incomplete"],
    ["2026-02", "Rate", 5, "%", "Incomplete"],
  ]);
  assert.deepEqual(table(v, "recurring revenue history").rows, [
    ["2026-02", "Chart", 99.5, "$", "Final"],
  ]);
  assert.equal(measure(db, "mrr", "a", month, now).value, null);
  db.close();
});

test("release comparison waits for full windows and never fills missing sources", () => {
  const { db } = setup();
  db.exec(
    "INSERT INTO development_events VALUES('a','1','v2','https://github.com/o/r/releases/1','2026-02-20T09:00:00Z'),('a','2','v3','https://github.com/o/r/releases/2','2026-03-15T09:00:00Z')",
  );
  const sale = (id, date) =>
    ingest(db, "a", {
      id,
      type: "INITIAL_PURCHASE",
      environment: "PRODUCTION",
      app_id: "x",
      store: "APP_STORE",
      product_id: "m",
      transaction_id: id,
      original_transaction_id: id,
      price: 10,
      event_timestamp_ms: Date.parse(date),
      purchased_at_ms: Date.parse(date),
      expiration_at_ms: Date.parse(date) + 30 * 86400000,
    });
  sale("one", "2026-02-10");
  sale("two", "2026-02-21");
  const rows = table(view(db, "releases"), "Release comparison").rows;
  assert.deepEqual(rows[0].slice(0, 6), [
    "v3",
    "2026-03-15",
    null,
    null,
    0,
    null,
  ]);
  assert.deepEqual(rows[1].slice(0, 6), [
    "v2",
    "2026-02-20",
    1000,
    1000,
    null,
    1,
  ]);
  db.close();
});

test("reviews import once and recurring topics count items, not repetitions", () => {
  const { db } = setup();
  const csv =
    "id,date,rating,title,body,version,reviewer\n1,2026-03-01,1,Login screen,crash on login screen,2.0,Jane Doe\n2,2026-03-02,5,Great,Love it,2.0,X\n";
  assert.match(
    importReviews(db, { product: "a", source: "App Store", csv }).message,
    /^2/,
  );
  assert.match(
    importReviews(db, { product: "a", source: "App Store", csv }).message,
    /^0/,
  );
  assert.throws(
    () =>
      importReviews(db, {
        product: "a",
        source: "S",
        csv: "id,date,rating,title,body\n9,2026-03-01,7,a,b",
      }),
    /Row 2/,
  );
  assert.ok(
    !JSON.stringify(db.prepare("SELECT * FROM feedback").all()).includes(
      "Jane",
    ),
  );
  const item = (body) => ({ title: "t", body, status: "open" });
  assert.deepEqual(
    recurringTerms([item("login screen login screen login screen")]),
    [],
  );
  assert.deepEqual(
    recurringTerms([1, 2, 3].map(() => item("the login screen froze"))).map(
      (r) => r.slice(0, 2),
    ),
    [
      ["login screen", 3],
      ["screen froze", 3],
    ],
  );
  createFeedback(db, {
    product: "a",
    type: "bug",
    title: "x",
    body: "y",
    priority: "urgent",
    source: "",
  });
  const health = table(view(db, "health"), "signals").rows;
  assert.equal(
    health.find((r) => r[1] === "Customer feedback")[2],
    "Needs attention",
  );
  assert.equal(
    health.find((r) => r[1] === "Application errors")[2],
    "Unavailable",
  );
  db.close();
});

test("the metric registry never reports missing inputs as zero", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App')");
  for (const id of Object.keys(metrics)) {
    const { value } = measure(db, id, "a", month, now);
    assert.equal(value, null, id);
  }
  db.close();
});

const put = (db, kind, data, { account = "acc", resource = "42", at } = {}) =>
  db
    .prepare(
      "INSERT OR REPLACE INTO provider_details VALUES(?,'a',?,?,?,?,?,NULL,?)",
    )
    .run(
      account,
      resource,
      kind,
      month,
      at ?? now,
      at ?? now,
      JSON.stringify(data),
    );

test("combined figures use one source and one definition of a conversion", () => {
  const { db } = setup();
  db.exec(
    "INSERT INTO provider_accounts(id,provider,label,credential,minutes,due) VALUES('ga','googleAnalytics','M','x',60,0);INSERT INTO provider_resources VALUES('ga','9','P','',1);INSERT INTO provider_mappings VALUES('ga','a','9')",
  );
  const ga = { account: "ga", resource: "9" };
  put(db, "usage", { rows: [["Month", 900, 1, 1, 1, 1000, 2, 0.5]] }, ga);
  put(db, "daily", { rows: [["2026-03-01", 700, 1, 1, 1]] }, ga);
  put(db, "channels", { rows: [["Organic", 1, 1, 1, 25]] }, ga);
  put(db, "usage", { rows: [["Month", 100, 30, 70, 20, 200, 5000]] });
  const value = (id) => measure(db, id, "a", month, now).value;
  assert.equal(value("active_people"), 100, "PostHog answers first");
  assert.equal(
    view(db, "behavior").cards.find((c) => /daily active/.test(c[0]))[1],
    null,
    "daily figures of another source are not mixed in",
  );
  assert.equal(value("marketing_conversions"), 25);
  saveEventMap(db, { product: "a", funnel: "Start = start\nPaid = paid" });
  assert.equal(value("marketing_conversions"), null);
  put(db, "funnel", {
    rows: [
      [1, 5, null],
      [2, 3, 9],
    ],
    steps: ["start", "paid"],
  });
  assert.equal(value("marketing_conversions"), 3);
  saveEventMap(db, { product: "a", funnel: "Start = start\nPaid = bought" });
  assert.equal(value("marketing_conversions"), null);
  assert.ok(table(view(db, "behavior"), "(earlier event names)"));
  put(db, "errors", { rows: [["E", "1", 9, 5]], partial: true });
  assert.equal(value("app_stability"), null);
  db.close();
});

test("a failing provider is tried again and a stopped refresh ends", async () => {
  const { db, source } = setup();
  ask(db, source);
  const calls = [];
  const down = async () => {
    calls.push(1);
    return reply({}, { status: 503 });
  };
  await run(db, down);
  assert.equal(calls.length, 1, "one failure pauses the job");
  assert.equal(db.prepare("SELECT failed FROM detail_jobs").get().failed, 0);
  db.exec("UPDATE provider_accounts SET error='Authorization failed'");
  assert.match(
    scheduleDetails(db, { source, interval: "stop" }, {}, now).message,
    /cancelled/,
  );
  db.exec("UPDATE provider_accounts SET error=NULL");
  assert.equal(await run(db, down, now + 3600000), false);
  // Every section fails for good after three tries.
  ask(db, source, now + 3600000);
  for (let i = 1; i < 60; i++) await run(db, down, now + 3600000 + i * 900000);
  const job = db.prepare("SELECT * FROM detail_jobs ORDER BY rowid DESC").get();
  assert.ok(job.finished);
  db.close();
});

test("a source unassigned while access renews receives no request", async () => {
  const { db, source } = setup("googleAnalytics", "123");
  db.prepare("UPDATE provider_accounts SET credential=?").run(
    seal(
      JSON.stringify({
        access: "old",
        refresh: "r",
        client: "c",
        clientSecret: "s",
        expires: 0,
      }),
      key,
      "acc:googleAnalytics",
    ),
  );
  ask(db, source);
  const urls = [];
  await run(db, async (url) => {
    urls.push(String(url));
    db.exec("DELETE FROM provider_mappings");
    return reply({ access_token: "new-token", expires_in: 3600 });
  });
  assert.ok(urls.every((u) => !u.includes("analyticsdata")));
  db.close();
});

test("a finished month is read once more and lists of today stay out of it", async () => {
  const { db, source } = setup();
  const start = Date.parse("2026-03-28T00:00:00Z");
  scheduleDetails(
    db,
    { source, interval: "7", confirm: "authorize-30-days" },
    {},
    start,
  );
  await run(db, posthog([]), start);
  const april = start + 7 * 86400000;
  await run(db, posthog([]), april);
  await run(db, posthog([]), april + 3600000);
  const jobs = db
    .prepare("SELECT month FROM detail_jobs ORDER BY created")
    .all();
  assert.deepEqual(
    jobs.map((j) => j.month),
    ["2026-03", "2026-03", "2026-04"],
  );
  const flags = db
    .prepare(
      "SELECT synced FROM provider_details WHERE kind='flags' ORDER BY month",
    )
    .all();
  assert.deepEqual(
    flags.map((f) => f.synced),
    [start, april + 3600000],
  );
  // Saving the schedule again does not start another refresh.
  scheduleDetails(
    db,
    { source, interval: "7", confirm: "authorize-30-days" },
    {},
    april + 7200000,
  );
  assert.equal(await run(db, posthog([]), april + 7200000), false);
  assert.throws(() => ask(db, source, april), /just refreshed/);
  db.close();
});

test("shortened lists are marked and an unfinished chart month is incomplete", () => {
  const rows = Array.from({ length: 101 }, () => ["E", "1", 1, 1]);
  const errors = sections.posthog.errors.parse({ results: rows });
  assert.deepEqual([errors.rows.length, errors.partial], [100, true]);
  const at = (m) => Date.parse(m + "-01T00:00:00Z") / 1000;
  const chart = sections.revenuecat.revenue.parse(
    {
      object: "chart_data",
      values: [
        [at("2026-02"), 5],
        [at("2026-03"), 2],
      ],
    },
    { month, end: now },
  );
  assert.deepEqual(
    chart.rows.map((r) => r[4]),
    ["Final", "Incomplete"],
  );
});

test("health and release reports separate no evidence from no problem", () => {
  const { db } = setup();
  db.exec(
    "INSERT INTO integrations(product,repository,error) VALUES('a','o/r','failed')",
  );
  db.prepare("INSERT INTO development_snapshots VALUES('a','o/r',?,?)").run(
    "2026-03-19T00:00:00Z",
    JSON.stringify({
      repository: "o/r",
      pulls: [],
      workflows: [],
      issues: [
        { title: "Later", labels: ["non-blocking"] },
        { title: "Now", labels: ["blocker"] },
      ],
    }),
  );
  db.exec(
    "INSERT INTO development_events VALUES('a','1','v2','https://github.com/o/r/releases/1','2026-02-20T09:00:00Z')",
  );
  importReviews(db, {
    product: "a",
    source: "App Store",
    csv: "id,date,rating,title,body\n1,2026-03-01,5,,\n2,2026-03-02,4,,\n3,2026-03-02,4,,",
  });
  const releases = view(db, "releases");
  assert.deepEqual(
    table(releases, "Blockers").rows.map((r) => r[0]),
    ["Now"],
  );
  assert.equal(table(releases, "comparison").rows[0][6], null);
  const signal = (name) =>
    table(view(db, "health"), "signals").rows.find((r) => r[1] === name);
  assert.equal(signal("Automated checks")[2], "Needs attention");
  assert.equal(signal("Customer feedback")[2], "None open");
  put(db, "events", { rows: [] });
  db.exec("UPDATE provider_details SET error='Permission denied.'");
  assert.equal(signal("Data connections")[2], "Needs attention");
  const feedback = view(db, "feedback");
  assert.equal(feedback.cards[1][1], 0);
  assert.equal(table(feedback, "Recurring topics").rows.length, 0);
  db.close();
});
