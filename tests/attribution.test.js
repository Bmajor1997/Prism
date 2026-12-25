import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  addLink,
  assignIdentifiers,
  campaignFromTemplate,
  campaignResults,
  channelResults,
  importAds,
} from "../attribution.js";
import { profitAndLoss } from "../profit.js";
import { addRecord, removeRecord } from "../records.js";
import { ingest } from "../revenuecat.js";
import { readView } from "../views.js";
const month = "2026-03";
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App'),('b','Other')");
  campaignFromTemplate(db, {
    product: "a",
    template: "launch",
    name: "Spring Launch!",
  });
  campaignFromTemplate(db, {
    product: "a",
    template: "offer",
    name: "Spring launch",
  });
  const id = (utm) =>
    db.prepare("SELECT campaign FROM campaign_tracking WHERE utm=?").get(utm)
      ?.campaign;
  return { db, one: id("spring-launch"), two: id("spring-launch-2") };
}
function acquisition(db, rows) {
  db.exec(
    "INSERT INTO provider_accounts(id,provider,label,credential,minutes,due) VALUES('acc','posthog','M','x',60,0);INSERT INTO provider_resources VALUES('acc','1','P','',1);INSERT INTO provider_mappings VALUES('acc','a','1')",
  );
  db.prepare(
    "INSERT INTO provider_details VALUES('acc','a','1','acquisition',?,1,1,NULL,?)",
  ).run(month, JSON.stringify({ rows }));
}
function acquisitionGoal(db, goal, rows) {
  db.prepare("UPDATE provider_details SET data=? WHERE kind='acquisition'").run(
    JSON.stringify({ rows, goal }),
  );
}
test("tracked links keep existing parameters and unique campaign identifiers", () => {
  const { db, one, two } = setup();
  assert.ok(one && two);
  addLink(db, {
    product: "a",
    campaign: one,
    destination: "https://x.example/p?ref=1#top",
    source: "Tik Tok",
    medium: "Social",
  });
  const { url } = db.prepare("SELECT url FROM campaign_links").get();
  assert.equal(
    url,
    "https://x.example/p?ref=1&utm_source=tik-tok&utm_medium=social&utm_campaign=spring-launch#top",
  );
  for (const destination of [
    "http://x.example",
    "javascript:alert(1)",
    "https://u:p@x.example",
    "x",
  ])
    assert.throws(
      () =>
        addLink(db, {
          product: "a",
          campaign: one,
          destination,
          source: "a",
          medium: "b",
        }),
      /https/,
    );
  db.close();
});
test("advertising cost reaches Finance once and matches one campaign", () => {
  const { db, one } = setup();
  const csv =
    "date,campaign,spend,clicks,conversions,impressions\n2026-03-01,spring-launch,10.00,5,1,100\n2026-03-01,spring-launch,5.00,5,,100\n";
  const go = (text) =>
    importAds(db, { product: "a", channel: "Google", csv: text });
  assert.match(go(csv).message, /^1 days/);
  assert.match(go(csv).message, /^0 days imported · 1/);
  assert.equal(profitAndLoss(db, month, "a").marketing, 1500);
  assert.throws(
    () => go("date,campaign,spend\n2026-03-02,missing,1"),
    /Row 2: No campaign/,
  );
  assert.throws(
    () => importAds(db, { product: "b", channel: "Google", csv }),
    /No campaign/,
  );
  const r = campaignResults(db, "a", month).rows.find((c) => c.id === one);
  assert.deepEqual(
    [r.spend, r.clicks, r.conversions, r.cpa, r.cpc],
    [1500, 10, 1, 1500, 150],
  );
  db.close();
});
test("direct, estimated and unattributed revenue stay separate", () => {
  const { db, one, two } = setup();
  const add = (type, amount, campaign) =>
    addRecord(db, { product: "a", type, amount, date: "2026-03-05", campaign });
  add("revenue:subscription", "60", one);
  add("revenue:subscription", "40");
  add("expense:marketing", "20", one);
  let r = campaignResults(db, "a", month);
  assert.deepEqual([r.direct, r.estimated, r.unattributed], [6000, null, 4000]);
  const c = r.rows.find((x) => x.id === one);
  assert.deepEqual([c.roas, c.roi, c.profit, c.basis], [3, 2, 4000, "Direct"]);
  assert.throws(
    () =>
      addRecord(db, {
        product: "b",
        type: "expense:marketing",
        amount: "1",
        date: "2026-03-05",
        campaign: one,
      }),
    /another product/,
  );
  acquisition(db, [
    ["news", "email", "spring-launch-2", "Not provided", 50, 4],
    ["Not provided", "Not provided", "Not provided", "$direct", 30, 1],
    ["x", "y", "old", "z", 5, 0],
  ]);
  const at = Date.parse("2026-03-10T00:00:00Z");
  ingest(db, "a", {
    id: "s",
    type: "INITIAL_PURCHASE",
    environment: "PRODUCTION",
    app_id: "x",
    store: "APP_STORE",
    product_id: "m",
    transaction_id: "s",
    original_transaction_id: "s",
    price: 5,
    event_timestamp_ms: at,
    purchased_at_ms: at,
    expiration_at_ms: at + 30 * 86400000,
  });
  r = campaignResults(db, "a", month);
  const e = r.rows.find((x) => x.id === two);
  assert.deepEqual(
    [e.people, e.conversions, e.revenue, e.basis, e.roas],
    [50, 4, 400, "Estimated", null],
  );
  assert.equal(r.unattributed, 3600);
  assert.ok(r.unknown.some(([name]) => name === "old"));
  assert.deepEqual(
    channelResults(db, "a", month).map((x) => [
      x.name,
      x.people,
      x.conversions,
    ]),
    [
      ["news", 50, 4],
      ["Direct or unknown", 30, 1],
      ["x", 5, 0],
    ],
  );
  for (const product of ["", "a", "b"])
    for (const t of readView(
      db,
      new URLSearchParams({ name: "marketing", month, product }),
    ).tables)
      for (const row of t.rows)
        assert.equal(row.length, t.columns.length, t.title);
  db.close();
});

test("a later advertising report corrects a day and removal allows it again", () => {
  const { db, one } = setup();
  const go = (rows, header = "date,campaign,spend,conversions") =>
    importAds(db, {
      product: "a",
      channel: "Google",
      csv: header + "\n" + rows,
    });
  const spent = () => profitAndLoss(db, month, "a").marketing;
  go("2026-03-01,spring-launch,10.00,1.5");
  const entry = db.prepare("SELECT id FROM entries").get().id;
  assert.match(go("2026-03-01,spring-launch,12.50,--").message, /1 corrected/);
  assert.equal(spent(), 1250);
  assert.equal(db.prepare("SELECT id FROM entries").get().id, entry);
  const row = campaignResults(db, "a", month).rows.find((c) => c.id === one);
  assert.deepEqual([row.conversions, row.reported], [1.5, 1.5]);
  removeRecord(db, { id: entry, confirm: "remove" });
  assert.equal(channelResults(db, "a", month).length, 0);
  assert.match(go("2026-03-01,spring-launch,12.50,2").message, /^1 days/);
  assert.equal(spent(), 1250);
  // The state before this release: the record is gone and its report is not.
  db.exec("DELETE FROM entries");
  go("2026-03-01,spring-launch,12.50,2");
  assert.equal(spent(), 1250);
  assert.throws(() => go("2026-03-02,spring-launch,1,99999999999999"), /count/);
  const currency = "date,campaign,spend,currency code";
  assert.throws(() => go("2026-03-03,spring-launch,1,EUR", currency), /rate/);
  db.exec("INSERT INTO exchange_rates VALUES('EUR','2026-03-01',1.1,'Bank')");
  go("2026-03-03,spring-launch,10,EUR", currency);
  assert.equal(spent(), 2350);
  db.close();
});
test("campaign cost, refunds and identifiers follow their definitions", () => {
  const { db, one } = setup();
  const add = (type, amount) =>
    addRecord(db, {
      product: "a",
      type,
      amount,
      date: "2026-03-05",
      campaign: one,
    });
  add("revenue:subscription", "60");
  add("expense:marketing", "20");
  add("expense:software", "15");
  add("expense:refunds", "10");
  const r = campaignResults(db, "a", month);
  const c = r.rows.find((x) => x.id === one);
  assert.deepEqual([c.spend, c.direct, r.unattributed], [2000, 5000, 0]);
  campaignFromTemplate(db, {
    product: "b",
    template: "launch",
    name: "Spring Launch",
  });
  db.exec("INSERT INTO campaigns(id,product,name) VALUES('old','b','Old one')");
  assignIdentifiers(db);
  const utm = (product) =>
    db
      .prepare("SELECT utm FROM campaign_tracking WHERE product=? ORDER BY utm")
      .all(product)
      .map((x) => x.utm);
  assert.deepEqual(utm("b"), ["old-one", "spring-launch-3"]);
  // A name that equals another campaign's identifier does not hide it.
  db.exec(
    "INSERT INTO campaigns(id,product,name) VALUES('n','a','spring-launch')",
  );
  importAds(db, {
    product: "a",
    channel: "x",
    csv: "date,campaign,spend\n2026-03-09,spring-launch,1",
  });
  assert.equal(
    db.prepare("SELECT campaign FROM ad_reports").get().campaign,
    one,
  );
  assert.throws(
    () =>
      addLink(db, {
        product: "b",
        campaign: one,
        destination: "https://x.example",
        source: "a",
        medium: "b",
      }),
    /not found/,
  );
  addLink(db, {
    product: "a",
    campaign: one,
    destination: "https://x.example/p?sig=a%20b+c&utm_term=old&empty",
    source: "a",
    medium: "b",
  });
  assert.equal(
    db.prepare("SELECT url FROM campaign_links").get().url,
    "https://x.example/p?sig=a%20b+c&empty&utm_source=a&utm_medium=b&utm_campaign=spring-launch",
  );
  db.close();
});
test("paid visits stay apart and one source answers for conversions", () => {
  const { db, one } = setup();
  importAds(db, {
    product: "a",
    channel: "google",
    csv: "date,campaign,spend,conversions\n2026-03-01,spring-launch,20,9",
  });
  acquisition(db, [
    ["google", "organic", "Not provided", "x", 500, 40],
    ["google", "cpc", "spring-launch", "x", 50, 4],
  ]);
  const channels = channelResults(db, "a", month);
  assert.deepEqual(
    channels.map((c) => [c.name, c.people, c.conversions, c.cpa]),
    [
      ["google", 500, 40, null],
      ["google · paid", 50, 4, 500],
    ],
  );
  // Without a funnel PostHog has no conversions, so Google Analytics answers.
  acquisitionGoal(db, null, [
    ["google", "cpc", "spring-launch", "x", 50, null],
  ]);
  db.exec(
    "INSERT INTO provider_accounts(id,provider,label,credential,minutes,due) VALUES('ga','googleAnalytics','M','x',60,0);INSERT INTO provider_resources VALUES('ga','2','P','',1);INSERT INTO provider_mappings VALUES('ga','a','2')",
  );
  db.prepare(
    "INSERT INTO provider_details VALUES('ga','a','2','campaigns',?,1,1,NULL,?)",
  ).run(
    month,
    JSON.stringify({ rows: [["google", "cpc", "spring-launch", 30, 40, 60]] }),
  );
  const row = campaignResults(db, "a", month).rows.find((c) => c.id === one);
  assert.deepEqual(
    [row.people, row.conversions, row.conversionSource, row.estimated],
    [30, 60, "Google Analytics sessions", null],
  );
  assert.equal(channelResults(db, "a", month)[0].rate, null);
  db.close();
});

test("trends keep sources and evidence apart and leave empty months empty", () => {
  const { db } = setup();
  importAds(db, {
    product: "a",
    channel: "Google",
    csv: "date,campaign,spend,conversions\n2026-01-05,spring-launch,10.00,7",
  });
  acquisition(db, [["news", "email", "spring-launch", "", 50, 4]]);
  acquisitionGoal(db, undefined, [
    ["news", "email", "spring-launch", "", 50, 4],
  ]);
  const look = (extra) =>
    readView(
      db,
      new URLSearchParams({ name: "marketing", month, product: "a", ...extra }),
    );
  const trend = (v, title) => v.visuals.find((b) => b.title === title);
  const over = trend(look(), "Conversions over time");
  assert.deepEqual(
    over.series.map((s) => [s.name, s.values.slice(-3)]),
    [
      ["Advertising report", [7, null, null]],
      ["PostHog first touch", [null, null, 4]],
    ],
  );
  assert.match(over.note, /cannot be compared/);
  const cost = trend(look(), "Cost by campaign");
  assert.deepEqual(cost.series[0].values.slice(-3), [1000, null, null]);
  assert.equal(cost.series.length, 1, "a campaign without cost has no line");
  const people = look({ measure: "people_posthog" });
  assert.deepEqual(
    trend(
      people,
      "People · PostHog first touch by campaign",
    ).series[0].values.slice(-2),
    [null, 50],
  );
  // Nothing is offered that no month can answer.
  const [measure] = people.filters.fields;
  assert.ok(!measure.options.some(([k]) => k === "direct"));
  assert.equal(
    look({ measure: "direct" }).filters.fields[0].value,
    "cost",
    "an unknown measure falls back",
  );
  db.close();
});

test("a refund in a later month lowers the campaign's confirmed revenue", () => {
  const { db, one } = setup();
  const add = (type, date) =>
    addRecord(db, {
      product: "a",
      type,
      amount: "500",
      date,
      campaign: one,
    });
  add("revenue:subscription", "2026-02-05");
  add("expense:refunds", "2026-03-05");
  const v = readView(
    db,
    new URLSearchParams({
      name: "marketing",
      month,
      product: "a",
      measure: "direct",
    }),
  );
  const [line] = v.visuals.find((b) =>
    /^Revenue.* by campaign$/.test(b.title),
  ).series;
  assert.deepEqual(line.values.slice(-2), [50000, -50000]);
  assert.equal(line.values.at(-3), null);
  // The month itself has no confirmed sale, so an estimate would still show.
  const now = campaignResults(db, "a", month).rows.find((c) => c.id === one);
  assert.equal(now.direct, null);
  db.close();
});
