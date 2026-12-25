import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  addLink,
  campaignFromTemplate,
  campaignResults,
  channelResults,
  importAds,
} from "../attribution.js";
import { profitAndLoss } from "../profit.js";
import { addRecord } from "../records.js";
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
test("tracked links keep existing parameters and unique campaign identifiers", () => {
  const { db, one, two } = setup();
  assert.ok(one && two);
  addLink(db, {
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
        addLink(db, { campaign: one, destination, source: "a", medium: "b" }),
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
    [50, 4, 2000, "Estimated", null],
  );
  assert.equal(r.unattributed, 2000);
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
