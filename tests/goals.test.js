import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  compose,
  generateBriefing,
  localDate,
  markBriefing,
  nextRun,
  periodBefore,
  removeSchedule,
  runBriefings,
  saveSchedule,
  sections,
  validZone,
  zoned,
} from "../briefings.js";
import {
  archiveGoal,
  changeGoal,
  checkIn,
  evaluate,
  recordGoals,
  saveGoal,
} from "../goals.js";
import {
  notify,
  recentNotifications,
  updateNotification,
} from "../notifications.js";
import { readView } from "../views.js";
const day = 86400000;
const t = (s) => Date.parse(s + "T12:00:00Z");
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App'),('b','Other')");
  let n = 0;
  const entry = (date, cents, kind = "revenue", product = "a") =>
    db
      .prepare("INSERT INTO entries VALUES(?,?,?,?,?)")
      .run("e" + n++, product, kind, cents, date);
  const subscribe = (id, date, { cents = 1000, days = 30, cancel } = {}) => {
    const at = t(date);
    const add = (type, when, extra = {}) =>
      db
        .prepare(
          "INSERT INTO subscription_events VALUES(?,?,?,?,'APP_STORE',?,?,'monthly',NULL,'NORMAL',?,?,?,'US',NULL,0,NULL,NULL)",
        )
        .run(
          "a",
          id + type + when,
          type,
          when,
          id,
          id,
          extra.cents ?? null,
          extra.start ?? null,
          extra.end ?? null,
        );
    add("INITIAL_PURCHASE", at, { cents, start: at, end: at + days * day });
    if (cancel) add("CANCELLATION", t(cancel));
  };
  const goal = (v, now) => {
    saveGoal(db, { product: "a", cadence: "once", ...v }, {}, now);
    return db.prepare("SELECT * FROM goals ORDER BY rowid DESC").get();
  };
  return { db, entry, subscribe, goal };
}

test("revenue goals add months, compare pace and record one outcome", () => {
  const { db, entry, goal } = setup();
  entry("2026-01-10", 10000);
  const g = goal(
    {
      metric: "monthly_revenue",
      target: "1,000.00",
      starts: "2026-01-01",
      ends: "2026-04-30",
    },
    t("2026-01-15"),
  );
  assert.equal(g.target, 100000);
  let e = evaluate(db, g, t("2026-02-20"));
  assert.equal(e.value, 10000);
  assert.equal(e.missing, 1);
  assert.equal(e.status, "behind");
  assert.equal(e.remaining, 90000);
  assert.ok(e.estimate > e.period.end);
  entry("2026-02-10", 60000);
  e = evaluate(db, g, t("2026-02-20"));
  assert.equal(e.status, "on_track");
  assert.equal(e.progress, 0.7);
  recordGoals(db, t("2026-02-20"));
  assert.equal(db.prepare("SELECT count(*) n FROM goal_results").get().n, 0);
  entry("2026-03-01", 40000);
  recordGoals(db, t("2026-03-02"));
  recordGoals(db, t("2026-03-03"));
  const [result] = db.prepare("SELECT * FROM goal_results").all();
  assert.equal(result.outcome, "achieved");
  assert.equal(result.reached, t("2026-03-02"));
  const alert = db.prepare("SELECT * FROM notifications").all();
  assert.equal(alert.length, 1);
  assert.match(alert[0].title, /achieved/);
  db.close();
});

test("lower-is-better limits and rates are never achieved early", () => {
  const { db, entry, subscribe, goal } = setup();
  const cap = goal(
    {
      metric: "operating_expenses",
      target: "100",
      cadence: "monthly",
      starts: "2026-03-01",
    },
    t("2026-03-01"),
  );
  assert.equal(
    evaluate(db, cap, t("2026-03-10")).status,
    "unavailable",
    "no cost is not zero cost",
  );
  entry("2026-03-05", 3000, "expense");
  let e = evaluate(db, cap, t("2026-03-28"));
  assert.equal(e.status, "on_track");
  assert.equal(e.progress, 0.3);
  assert.equal(e.remaining, 7000);
  entry("2026-03-12", 5000, "expense");
  assert.match(evaluate(db, cap, t("2026-03-16")).reason, /pace would exceed/);
  entry("2026-03-13", 5000, "expense");
  assert.match(evaluate(db, cap, t("2026-03-16")).reason, /exceeded/);
  const churn = goal(
    { metric: "churn", target: "10", cadence: "monthly", starts: "2026-03-01" },
    t("2026-03-01"),
  );
  assert.equal(churn.target, 0.1);
  for (let i = 0; i < 10; i++)
    subscribe("s" + i, "2026-02-20", { days: i ? 60 : 20 });
  subscribe("early", "2026-01-05", { days: 200 });
  assert.equal(evaluate(db, churn, t("2026-03-05")).status, "on_track");
  recordGoals(db, t("2026-03-05"));
  assert.equal(
    db.prepare("SELECT count(*) n FROM goal_results WHERE goal=?").get(churn.id)
      .n,
    0,
  );
  db.exec("UPDATE goals SET checked=0");
  recordGoals(db, t("2026-04-02"));
  const final = db
    .prepare("SELECT * FROM goal_results WHERE goal=?")
    .get(churn.id);
  assert.equal(final.starts, "2026-03-01");
  assert.ok(Math.abs(final.value - 1 / 11) < 1e-9);
  assert.equal(final.outcome, "achieved");
  assert.equal(
    db.prepare("SELECT outcome FROM goal_results WHERE goal=?").get(cap.id)
      .outcome,
    "missed",
  );
  db.close();
});

test("recurring revenue goals use the baseline and estimate subscriptions", () => {
  const { db, subscribe, goal } = setup();
  subscribe("s1", "2026-01-05", { days: 365 * 1 });
  for (let i = 0; i < 4; i++)
    subscribe("m" + i, "2026-02-0" + (i + 1), { days: 31 });
  const g = goal(
    { metric: "mrr", target: "100", starts: "2026-02-01", ends: "2026-07-31" },
    t("2026-02-01"),
  );
  assert.equal(g.baseline, 83);
  const e = evaluate(db, g, t("2026-02-20"));
  assert.equal(e.value, 4083);
  assert.ok(Math.abs(e.progress - 4000 / 9917) < 1e-9);
  assert.equal(e.status, "on_track");
  assert.equal(e.subscribers, Math.ceil(5917 / (4083 / 5)));
  assert.ok(e.growth > 0 && e.estimate < e.period.end);
  const none = goal(
    {
      product: "b",
      metric: "mrr",
      target: "100",
      starts: "2026-02-01",
      ends: "2026-07-31",
    },
    t("2026-02-01"),
  );
  assert.equal(none.baseline, null);
  assert.equal(evaluate(db, none, t("2026-02-20")).value, null);
  db.close();
});

test("custom goals keep recorded values, edits and archives keep history", () => {
  const { db, goal } = setup();
  const now = t("2026-02-10");
  assert.throws(
    () =>
      goal(
        {
          metric: "custom",
          target: "5",
          starts: "2026-02-01",
          ends: "2026-03-01",
        },
        now,
      ),
    /unit/i,
  );
  assert.throws(
    () =>
      goal({ metric: "constructor", target: "5", starts: "2026-02-01" }, now),
    /measure/,
  );
  assert.throws(
    () =>
      goal(
        {
          metric: "mrr",
          target: "5",
          starts: "2026-02-01",
          ends: "2026-01-01",
        },
        now,
      ),
    /after/,
  );
  const g = goal(
    {
      metric: "custom",
      name: "Reviews",
      unit: "n",
      target: "50",
      starts: "2026-02-01",
      cadence: "monthly",
      product: "",
    },
    now,
  );
  assert.equal(g.product, null);
  assert.match(evaluate(db, g, now).reason, /Record/);
  assert.throws(
    () => checkIn(db, { goal: g.id, date: "2026-03-10", value: "3" }, {}, now),
    /future/,
  );
  checkIn(db, { goal: g.id, date: "2026-02-09", value: "55" }, {}, now);
  recordGoals(db, now);
  changeGoal(db, { goal: g.id, target: "80" }, {}, now);
  recordGoals(db, t("2026-03-05"));
  const rows = db.prepare("SELECT * FROM goal_results").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target, 50);
  assert.equal(
    db.prepare("SELECT product FROM notifications").get().product,
    null,
  );
  archiveGoal(db, { goal: g.id }, {}, now);
  assert.equal(recordGoals(db, t("2026-06-01")), 0);
  assert.throws(
    () => changeGoal(db, { goal: g.id, target: "1" }, {}, now),
    /Restore/,
  );
  assert.equal(db.prepare("SELECT count(*) n FROM goal_results").get().n, 1);
  archiveGoal(db, { goal: g.id }, {}, now);
  assert.equal(db.prepare("SELECT archived FROM goals").get().archived, null);
  db.close();
});

test("schedules follow the owner's clock through daylight saving", () => {
  assert.ok(
    validZone("Asia/Tokyo") && !validZone("Mars/Base") && !validZone(""),
  );
  assert.equal(
    new Date(zoned("2026-03-28", 8, "Europe/London")).toISOString(),
    "2026-03-28T08:00:00.000Z",
  );
  assert.equal(
    new Date(zoned("2026-03-30", 8, "Europe/London")).toISOString(),
    "2026-03-30T07:00:00.000Z",
  );
  assert.equal(
    new Date(zoned("2026-11-01", 8, "America/New_York")).toISOString(),
    "2026-11-01T13:00:00.000Z",
  );
  const plan = { cadence: "weekly", weekday: 1, hour: 8, zone: "Asia/Tokyo" };
  const next = nextRun(plan, Date.parse("2026-03-01T23:30:00Z"));
  assert.equal(new Date(next).toISOString(), "2026-03-08T23:00:00.000Z");
  assert.equal(localDate(next, "Asia/Tokyo"), "2026-03-09");
  assert.deepEqual(periodBefore("weekly", "2026-03-09"), {
    from: "2026-03-02",
    to: "2026-03-09",
  });
  assert.deepEqual(periodBefore("quarterly", "2026-01-01"), {
    from: "2025-10-01",
    to: "2026-01-01",
  });
  assert.deepEqual(periodBefore("annual", "2026-08-01"), {
    from: "2025-01-01",
    to: "2026-01-01",
  });
  assert.equal(
    new Date(
      nextRun({ ...plan, cadence: "annual", zone: "UTC" }, t("2026-01-02")),
    ).toISOString(),
    "2027-01-01T08:00:00.000Z",
  );
});

const everything = Object.fromEntries(
  Object.keys(sections).map((k) => ["include_" + k, "yes"]),
);
test("briefings report evidence, name missing data and never repeat", () => {
  const { db, entry, subscribe, goal } = setup();
  entry("2026-02-03", 100000);
  entry("2026-03-03", 50000);
  entry("2026-03-04", 70000, "expense");
  subscribe("s0", "2026-01-05", { days: 10 });
  subscribe("s1", "2026-02-10", { days: 90 });
  subscribe("s2", "2026-03-10", { days: 90, cancel: "2026-03-20" });
  goal(
    {
      metric: "monthly_revenue",
      target: "10000",
      starts: "2026-01-01",
      ends: "2026-12-31",
    },
    t("2026-01-01"),
  );
  notify(db, "x", "a", "Something broke", "critical");
  const body = compose(
    db,
    {
      cadence: "monthly",
      from: "2026-03-01",
      to: "2026-04-01",
      zone: "UTC",
      include: Object.keys(sections),
    },
    t("2026-04-01"),
  );
  const texts = body.findings.map((f) => f[0]);
  assert.ok(texts.includes("Net revenue fell 50.0%"));
  assert.ok(texts.includes("Costs were higher than revenue"));
  assert.ok(texts.includes("Active paid subscriptions rose by 1"));
  assert.ok(texts.includes("More subscriptions were cancelled than before"));
  assert.ok(texts.some((x) => x.startsWith("Goal behind")));
  assert.ok(texts.includes("1 critical alert unresolved"));
  assert.ok(body.findings.every((f) => f[1] && f[2].length === 5));
  assert.ok(!JSON.stringify(body).match(/because|due to|caused/i));
  for (const table of body.tables)
    for (const r of table.rows)
      assert.equal(r.length, table.columns.length, table.title);
  const empty = compose(
    db,
    {
      product: "b",
      cadence: "daily",
      from: "2026-03-09",
      to: "2026-03-10",
      zone: "UTC",
      include: Object.keys(sections),
    },
    t("2026-03-10"),
  );
  assert.equal(empty.tables[0].rows[0][1], null);
  assert.ok(
    empty.tables.find((x) => x.title === "Missing information").rows.length >=
      3,
  );
  // One week equals the sum of its days.
  const week = compose(
    db,
    {
      product: "a",
      cadence: "weekly",
      from: "2026-03-02",
      to: "2026-03-09",
      zone: "UTC",
      include: ["finance"],
    },
    t("2026-03-10"),
  );
  assert.deepEqual(week.tables[0].rows[0][1], ["usd", 50000]);

  const now = Date.parse("2026-04-01T07:00:00Z");
  const plan = {
    product: "",
    cadence: "monthly",
    weekday: "1",
    hour: "8",
    zone: "UTC",
    ...everything,
  };
  saveSchedule(db, plan, {}, now);
  saveSchedule(db, plan, {}, now);
  assert.equal(
    db.prepare("SELECT count(*) n FROM briefing_schedules").get().n,
    1,
  );
  assert.equal(runBriefings(db, now), 0);
  assert.equal(runBriefings(db, now + 3600000), 1);
  assert.equal(runBriefings(db, now + 3600001), 0);
  db.exec("UPDATE briefing_schedules SET next=0");
  assert.equal(
    runBriefings(db, now + 7200000),
    0,
    "the same period is never written twice",
  );
  assert.equal(
    runBriefings(db, t("2026-07-20")),
    1,
    "downtime writes only the latest period",
  );
  assert.deepEqual(
    db
      .prepare("SELECT starts,ends FROM briefings ORDER BY starts")
      .all()
      .map((r) => r.starts + " " + r.ends),
    ["2026-03-01 2026-03-31", "2026-06-01 2026-06-30"],
  );

  const manual = { product: "a", cadence: "daily", zone: "UTC", ...everything };
  generateBriefing(db, manual, {}, now);
  assert.throws(
    () => generateBriefing(db, manual, {}, now + 1000),
    /just generated/,
  );
  assert.throws(
    () => generateBriefing(db, { ...manual, before: "2027-01-01" }, {}, now),
    /future/,
  );
  assert.throws(
    () =>
      generateBriefing(
        db,
        { product: "", cadence: "daily", zone: "UTC" },
        {},
        now,
      ),
    /section/,
  );
  const { id } = db
    .prepare("SELECT id FROM briefings WHERE product IS NULL")
    .get();
  markBriefing(db, { id });
  assert.equal(
    db
      .prepare("SELECT read FROM notifications WHERE key=?")
      .get("briefing:" + id).read,
    1,
  );
  updateNotification(db, "briefing:" + id, "", "unread");
  removeSchedule(db, {
    schedule: db.prepare("SELECT id FROM briefing_schedules").get().id,
  });
  assert.equal(db.prepare("SELECT count(*) n FROM briefings").get().n, 3);
  for (const name of ["goals", "goal-summary", "briefings"])
    for (const product of ["", "a", "b"]) {
      const v = readView(
        db,
        new URLSearchParams({ name, month: "2026-03", product, id }),
        now,
      );
      for (const table of v.tables)
        for (const r of table.rows)
          assert.equal(r.length, table.columns.length, table.title);
    }
  db.close();
});

test("a failing schedule waits, reports and recovers", () => {
  const { db } = setup();
  const now = t("2026-03-10");
  saveSchedule(
    db,
    {
      product: "a",
      cadence: "daily",
      weekday: "1",
      hour: "8",
      zone: "UTC",
      ...everything,
    },
    {},
    now,
  );
  db.exec("UPDATE briefing_schedules SET include='broken'");
  assert.equal(runBriefings(db, now + day), 0);
  assert.match(
    db.prepare("SELECT error FROM briefing_schedules").get().error,
    /15 minutes/,
  );
  db.exec(`UPDATE briefing_schedules SET include='["finance"]'`);
  assert.equal(runBriefings(db, now + day + 60000), 0);
  assert.equal(runBriefings(db, now + day + 900000), 1);
  assert.equal(
    db.prepare("SELECT error FROM briefing_schedules").get().error,
    null,
  );
  db.close();
});

test("upgrading notifications keeps every record", () => {
  const { db } = setup();
  notify(db, "k", "a", "Kept");
  db.exec("UPDATE notifications SET read=1");
  db.exec(
    "DROP TABLE goal_checkins;DROP TABLE goal_results;DROP TABLE goals;DROP TABLE briefings;DROP TABLE briefing_schedules;ALTER TABLE subscription_events DROP COLUMN entitlements;DELETE FROM schema_migrations WHERE version=35",
  );
  migrate(db);
  const row = db.prepare("SELECT * FROM notifications").get();
  assert.equal(row.title + row.read, "Kept1");
  db.close();
});

const ofGoal = (db, id) =>
  db.prepare("SELECT * FROM goal_results WHERE goal=? ORDER BY ends").all(id);

test("limits and rates are judged only when their period ends", () => {
  const { db, goal } = setup();
  const now = t("2026-02-10");
  const g = goal(
    {
      metric: "custom",
      name: "Open bugs",
      unit: "n",
      lower: "yes",
      target: "5",
      starts: "2026-02-01",
      cadence: "monthly",
    },
    now,
  );
  checkIn(db, { goal: g.id, date: "2026-02-09", value: "3" }, {}, now);
  assert.equal(evaluate(db, g, now).status, "on_track");
  recordGoals(db, now);
  assert.equal(ofGoal(db, g.id).length, 0);
  checkIn(
    db,
    { goal: g.id, date: "2026-02-25", value: "9" },
    {},
    t("2026-02-25"),
  );
  recordGoals(db, t("2026-03-01"));
  assert.equal(ofGoal(db, g.id)[0].outcome, "missed");
  db.close();
});

test("a closed period keeps the target it had and an extension adds a result", () => {
  const { db, entry, goal } = setup();
  entry("2026-02-10", 60000);
  const monthly = goal(
    {
      metric: "monthly_revenue",
      target: "500",
      starts: "2026-02-01",
      cadence: "monthly",
    },
    t("2026-02-01"),
  );
  // Nothing recorded February before the owner raised the target in March.
  changeGoal(db, { goal: monthly.id, target: "900" }, {}, t("2026-03-05"));
  const [february] = ofGoal(db, monthly.id);
  assert.deepEqual([february.target, february.outcome], [50000, "achieved"]);
  const once = goal(
    {
      metric: "monthly_revenue",
      target: "900",
      starts: "2026-02-01",
      ends: "2026-02-28",
    },
    t("2026-02-01"),
  );
  recordGoals(db, t("2026-03-02"));
  entry("2026-03-10", 50000);
  changeGoal(db, { goal: once.id, ends: "2026-04-30" }, {}, t("2026-03-20"));
  recordGoals(db, t("2026-03-21"));
  assert.deepEqual(
    ofGoal(db, once.id).map((r) => [r.ends, r.outcome]),
    [
      ["2026-02-28", "missed"],
      ["2026-04-30", "achieved"],
    ],
  );
  db.close();
});

test("totals use whole months and count costs of months without sales", () => {
  const { db, entry, goal } = setup();
  const dates = { starts: "2026-02-01", ends: "2026-03-15" };
  const g = goal(
    { metric: "net_profit", target: "500", ...dates },
    t("2026-02-01"),
  );
  entry("2026-02-10", 60000);
  entry("2026-03-05", 20000, "expense");
  const e = evaluate(db, g, t("2026-03-20"));
  assert.equal(e.value, 40000);
  assert.equal(new Date(e.period.end).toISOString().slice(0, 10), "2026-04-01");
  assert.equal(e.status, "behind", "the last month is still counted");
  db.close();
});

test("levels use a baseline for each period and notice a fall", () => {
  const { db, subscribe, goal } = setup();
  for (let i = 0; i < 4; i++) subscribe("a" + i, "2026-01-05", { days: 90 });
  for (let i = 0; i < 4; i++) subscribe("b" + i, "2026-02-05", { days: 200 });
  const repeating = goal(
    {
      metric: "paying_subscribers",
      target: "12",
      starts: "2026-02-01",
      cadence: "monthly",
    },
    t("2026-01-20"),
  );
  assert.equal(repeating.baseline, null);
  assert.equal(evaluate(db, repeating, t("2026-01-25")).status, "upcoming");
  assert.equal(evaluate(db, repeating, t("2026-02-20")).baseline, 4);
  assert.equal(evaluate(db, repeating, t("2026-03-20")).baseline, 8);
  const later = goal(
    {
      metric: "paying_subscribers",
      target: "12",
      starts: "2026-03-10",
      cadence: "monthly",
    },
    t("2026-03-01"),
  );
  assert.equal(evaluate(db, later, t("2026-03-05")).status, "upcoming");
  // Four subscriptions end in April, below a target that was already met.
  const kept = goal(
    {
      metric: "paying_subscribers",
      target: "6",
      starts: "2026-04-01",
      ends: "2026-06-30",
    },
    t("2026-04-01"),
  );
  assert.equal(kept.baseline, 8);
  const e = evaluate(db, kept, t("2026-04-20"));
  assert.deepEqual([e.value, e.status], [4, "behind"]);
  assert.ok(e.progress < 1);
  db.close();
});

test("one damaged goal does not hold back the others", () => {
  const { db, entry, goal } = setup();
  const v = {
    metric: "monthly_revenue",
    target: "10",
    starts: "2026-02-01",
    ends: "2026-02-28",
  };
  const broken = goal(v, t("2026-02-01"));
  const fine = goal(v, t("2026-02-01"));
  entry("2026-02-03", 5000);
  db.prepare("UPDATE goals SET metric='gone' WHERE id=?").run(broken.id);
  assert.throws(() => recordGoals(db, t("2026-02-05")), /1 goals/);
  assert.equal(ofGoal(db, fine.id).length, 1);
  assert.equal(recordGoals(db, t("2026-02-05") + 60000), 0);
  db.close();
});

test("late, retried and changed schedules keep the period they were due for", () => {
  const { db } = setup();
  const plan = {
    product: "a",
    cadence: "weekly",
    weekday: "1",
    hour: "8",
    zone: "UTC",
    ...everything,
  };
  saveSchedule(db, plan, {}, t("2026-03-03"));
  // Due on Monday the 9th, written on Wednesday, after the owner changed it.
  saveSchedule(db, { ...plan, hour: "9" }, {}, t("2026-03-11"));
  assert.equal(runBriefings(db, t("2026-03-11")), 1);
  const row = db.prepare("SELECT starts,ends FROM briefings").get();
  assert.deepEqual([row.starts, row.ends], ["2026-03-02", "2026-03-08"]);
  // Midnight did not exist in Beirut on 31 March 2024.
  const start = zoned("2024-03-31", 0, "Asia/Beirut");
  assert.equal(new Date(start).toISOString(), "2024-03-30T22:00:00.000Z");
  assert.equal(localDate(start, "Asia/Beirut"), "2024-03-31");
  db.close();
});

test("briefings report goals for their own period and one source of fees", () => {
  const { db, entry, goal } = setup();
  const make = (metric, target, starts, ends) =>
    goal(
      { metric, target, starts, ends, cadence: ends ? "once" : "monthly" },
      t("2026-01-01"),
    );
  entry("2026-01-10", 10000);
  entry("2026-02-10", 10000);
  const old = make("monthly_revenue", "50", "2026-01-01", "2026-01-31");
  const missed = make("monthly_revenue", "500", "2026-02-01", "2026-02-28");
  const monthly = make("monthly_revenue", "100", "2026-01-01");
  const names = {
    [old.id]: "Old",
    [missed.id]: "Missed",
    [monthly.id]: "Each",
  };
  for (const [id, name] of Object.entries(names))
    db.prepare("UPDATE goals SET name=? WHERE id=?").run(name, id);
  recordGoals(db, t("2026-01-15"));
  db.exec("UPDATE goals SET checked=0");
  recordGoals(db, t("2026-02-15"));
  const now = Date.parse("2026-03-01T08:00:00Z");
  const february = {
    cadence: "monthly",
    from: "2026-02-01",
    to: "2026-03-01",
    zone: "UTC",
    include: ["goals"],
  };
  // The server records goals before it writes briefings.
  db.exec("UPDATE goals SET checked=0");
  recordGoals(db, now);
  const { findings, tables } = compose(db, february, now);
  assert.deepEqual(findings.map((f) => f[0]).sort(), [
    "Goal achieved · Each",
    "Goal not reached · Missed",
  ]);
  assert.deepEqual(tables[0].rows.map((r) => r[0]).sort(), ["Each", "Missed"]);

  db.exec(
    "INSERT INTO entries VALUES('f','a','expense',300,'2026-02-10');INSERT INTO entry_details(entry,category,original_cents) VALUES('f','store_fees',300)",
  );
  db.exec("INSERT INTO payouts VALUES('a','p',9700,300,'2026-02-11')");
  const week = compose(
    db,
    {
      product: "a",
      cadence: "weekly",
      from: "2026-02-09",
      to: "2026-02-16",
      zone: "UTC",
      include: ["finance"],
    },
    now,
  );
  const costs = week.tables[0].rows.find((r) => r[0] === "Costs and fees");
  assert.deepEqual(costs[1], ["usd", 300], "the same fee is charged once");
  db.close();
});

test("unresolved alerts stay listed behind many notices", () => {
  const { db } = setup();
  notify(db, "important", "a", "Something broke", "critical");
  db.exec("UPDATE notifications SET updated='2020-01-01'");
  for (let i = 0; i < 120; i++)
    notify(db, "briefing:" + i, "a", "Ready", "info");
  const rows = recentNotifications(db);
  assert.equal(rows.length, 100);
  assert.equal(rows.at(-1).key, "important");
  db.close();
});
