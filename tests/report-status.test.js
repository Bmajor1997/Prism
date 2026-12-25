import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { sectionBlocks } from "../behavior-blocks.js";
import { createFeedback, phrasesOf, recurringTerms } from "../feedback.js";
import { sourceStatus } from "../report-status.js";
import { trackedLink } from "../public/links.js";
import { readView } from "../views.js";

const day = 86400000;
const now = Date.parse("2026-03-20T00:00:00Z");
const month = "2026-03";
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec(`INSERT INTO products VALUES('a','App'),('b','Other');
 INSERT INTO provider_accounts(id,provider,label,credential,minutes,due) VALUES('acc','posthog','Main','x',60,0);
 INSERT INTO provider_resources VALUES('acc','1','Site','',1);
 INSERT INTO provider_mappings VALUES('acc','a','1')`);
  return db;
}
const save = (db, kind, { synced = now, error = null, m = month } = {}) =>
  db
    .prepare("INSERT INTO provider_details VALUES('acc','a','1',?,?,?,?,?,?)")
    .run(
      kind,
      m,
      now,
      synced,
      error,
      synced ? JSON.stringify({ rows: [["Month", 1, 1, 1, 1, 1, 1]] }) : null,
    );
const schedule = (db, due, expires) =>
  db
    .prepare(
      "INSERT OR REPLACE INTO detail_schedules VALUES('acc','a','1',7,?,?)",
    )
    .run(due, expires);
const read = (db, m = month, at = now) =>
  sourceStatus(db, "a", m, ["posthog"], at)[0];
const status = (...args) => read(...args).status[0];

test("a source reports one status, and never invents a good one", () => {
  const db = setup();
  assert.equal(status(db), "Not loaded");
  assert.equal(read(db).facts[0][1], null);
  save(db, "usage", { synced: null, error: "Permission denied. Check it." });
  assert.equal(status(db), "Missing permission");
  db.exec("DELETE FROM provider_details");
  save(db, "usage", { synced: null, error: "Provider unavailable" });
  assert.equal(status(db), "Failed");
  save(db, "events");
  const partial = read(db);
  assert.equal(partial.status[0], "Partial");
  assert.match(partial.reason, /1 of 2.*still shown/);
  db.exec("DELETE FROM provider_details WHERE error IS NOT NULL");
  assert.equal(status(db), "Up to date");
  assert.equal(status(db, month, now + 8 * day), "Out of date");
  db.close();
});
test("schedules show delays and an approval that ended", () => {
  const db = setup();
  save(db, "usage");
  schedule(db, now + day, now + 20 * day);
  const good = read(db);
  assert.equal(good.status[0], "Up to date");
  assert.deepEqual(good.facts[2], ["Next refresh", now + day, "date"]);
  schedule(db, now - 2 * day, now + 20 * day);
  assert.equal(status(db), "Delayed");
  schedule(db, now - 2 * day, now - 1);
  const ended = read(db);
  assert.equal(ended.status[0], "Approval expired");
  assert.equal(ended.facts[2][1], "Not scheduled");
  // It can still be renewed or removed.
  assert.deepEqual(
    ended.actions.map((a) => a[2]),
    ["Refresh now", "Renew approval", "Stop"],
  );
  db.close();
});
test("a past month is final only when read after its late data", () => {
  const db = setup();
  save(db, "usage", { m: "2026-02", synced: Date.parse("2026-03-01") });
  assert.equal(status(db, "2026-02"), "Not final");
  db.exec("DELETE FROM provider_details");
  save(db, "usage", { m: "2026-02", synced: Date.parse("2026-03-05") });
  assert.equal(status(db, "2026-02"), "Final");
  db.close();
});
test("a broken connection wins over saved data and offers no refresh", () => {
  const db = setup();
  save(db, "usage");
  schedule(db, now + day, now + 20 * day);
  db.exec("UPDATE provider_accounts SET error='Provider unavailable'");
  const failed = read(db);
  assert.equal(failed.status[0], "Failed");
  assert.deepEqual(
    failed.actions.map((a) => a[2]),
    ["Stop"],
  );
  assert.equal(failed.go[1], "Integrations");
  db.exec("UPDATE provider_resources SET available=0");
  assert.equal(status(db), "Unavailable");
  db.close();
});
test("the preview address keeps signed parameters and replaces old tracking", () => {
  const v = { source: "Tik Tok", medium: "CPC", content: "" };
  assert.equal(
    trackedLink(
      { ...v, destination: "https://a.example/x?s=a%20b&utm_source=old#top" },
      "launch",
    ).address,
    "https://a.example/x?s=a%20b&utm_source=tik-tok&utm_medium=cpc&utm_campaign=launch#top",
  );
  for (const destination of ["", "http://a.example", "https://u:p@a.example"])
    assert.throws(() => trackedLink({ ...v, destination }, "launch"), /https/);
  assert.throws(
    () => trackedLink({ destination: "https://a.example" }, "launch"),
    /source and medium/,
  );
});
test("feedback filters combine, and a bad value is ignored", () => {
  const db = setup();
  for (const [title, type] of [
    ["Crash on start", "bug"],
    ["Dark mode", "feature"],
    ["Crash again", "bug"],
  ])
    createFeedback(db, {
      product: "a",
      title,
      body: "Text",
      type,
      priority: "normal",
      source: "Email",
    });
  const items = (query) =>
    readView(
      db,
      new URLSearchParams({ name: "feedback", month, product: "a", ...query }),
      now,
    )
      .visuals.find((v) => v.group === "Browse feedback")
      .items.map((i) => i.name)
      .sort();
  assert.deepEqual(items({ q: "CRASH", type: "bug" }), [
    "Crash again",
    "Crash on start",
  ]);
  assert.deepEqual(items({ q: "crash", type: "feature" }), []);
  assert.equal(items({ type: "nonsense" }).length, 3);
  assert.deepEqual(items({ rating: "1" }), []);
  db.close();
});
test("health lists every area and never calls missing data healthy", () => {
  const db = setup();
  const v = readView(
    db,
    new URLSearchParams({ name: "health", month, product: "b" }),
    now,
  );
  const areas = v.visuals[0].areas;
  assert.equal(areas.length, 6);
  for (const a of areas.filter((a) => a.name !== "Customer feedback"))
    assert.deepEqual(
      a.items.map((i) => [i.status, i.tone]),
      [["Unavailable", "neutral"]],
      a.name,
    );
  db.close();
});

test("lists without history do not keep a finished month open", () => {
  const db = setup();
  save(db, "usage", { m: "2026-02", synced: Date.parse("2026-03-05") });
  save(db, "flags", { m: "2026-02", synced: Date.parse("2026-02-20") });
  // The funnel was removed, so its old section is never read again.
  save(db, "funnel", { m: "2026-02", synced: Date.parse("2026-02-20") });
  assert.equal(status(db, "2026-02"), "Final");
  db.close();
});
test("daily charts are in date order and leave gaps", () => {
  const table = { columns: [], rows: [] };
  const [people] = sectionBlocks(
    "googleAnalytics",
    "daily",
    {
      data: {
        rows: [
          ["2026-03-04", 7, 1, 9, 1],
          ["2026-03-01", 5, 1, 6, 1],
        ],
      },
    },
    table,
    "",
    { funnel: [] },
  );
  assert.deepEqual(people.labels, [
    "2026-03-01",
    "2026-03-02",
    "2026-03-03",
    "2026-03-04",
  ]);
  assert.deepEqual(people.series[0].values, [5, null, null, 7]);
});
test("acquisition names the referrer and drops conversions for another goal", () => {
  const rows = [
    ["Not provided", "Not provided", "Not provided", "www.google.com", 10, 4],
    ["Not provided", "Not provided", "Not provided", "Not provided", 5, 1],
  ];
  const read = (goal) =>
    sectionBlocks("posthog", "acquisition", { data: { rows, goal } }, {}, "", {
      funnel: ["start", "paid"],
    })[0].rows;
  assert.deepEqual(read("paid"), [
    ["www.google.com", 10, "4 converted · 40.0%"],
    ["Direct or unknown", 5, "1 converted · 20.0%"],
  ]);
  assert.equal(read("start")[0][2], "");
});
test("a topic finds the items it counted, however the words were joined", () => {
  const rows = ["Dark-mode please", "dark  mode", "Dark mode!"].map(
    (title) => ({
      title,
      body: "",
      status: "open",
    }),
  );
  assert.equal(recurringTerms(rows)[0][1], 3);
  assert.ok(rows.every((r) => phrasesOf(r).has("dark mode")));
});
