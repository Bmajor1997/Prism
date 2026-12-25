import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { discrepancies, importBank, reconcile, resolveLine } from "../bank.js";
import { generateBriefing } from "../briefings.js";
import { costSummary, setBudget } from "../costs.js";
import { financials, importHistory, payout } from "../finance.js";
import { saveGoal } from "../goals.js";
import { parseCents, parseCSV } from "../money.js";
import { profitAndLoss, savePlan } from "../profit.js";
import { addRecord, importRecords } from "../records.js";
import { ingest } from "../revenuecat.js";
import { subscriptionMetrics } from "../subscription-metrics.js";
import { readView } from "../views.js";

const at = (date) => Date.parse(date + "T00:00:00Z");
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App')");
  return db;
}
const record = (db, type, amount, date = "2026-03-05", extra = {}) =>
  addRecord(db, { product: "a", type, amount, date, ...extra });
const event = (id, type, extra = {}) => ({
  id,
  type,
  environment: "PRODUCTION",
  app_id: "app",
  store: "APP_STORE",
  product_id: "monthly",
  transaction_id: "tx",
  original_transaction_id: "sub",
  price: 10,
  period_type: "NORMAL",
  purchased_at_ms: at("2026-03-10"),
  event_timestamp_ms: at("2026-03-10"),
  expiration_at_ms: at("2026-04-10"),
  ...extra,
});
const view = (db, name, month, now, extra = {}) =>
  readView(db, new URLSearchParams({ name, month, ...extra }), at(now));

test("amounts must agree with their currency and CSV rows with their header", () => {
  assert.throws(() => parseCents("€12.50"), /currency is USD/);
  assert.equal(parseCents("€12.50", { currency: "EUR" }), 1250);
  assert.throws(
    () => parseCents("$12.50", { currency: "EUR" }),
    /uses \$ but the currency is EUR/,
  );
  assert.equal(parseCents("$12.50", { currency: "CAD" }), 1250);
  assert.throws(
    () => parseCSV("date,amount\n2026-03-01,1,200.00", ["date", "amount"]),
    /Row 2: more values/,
  );
  assert.deepEqual(parseCSV("a,b\n1,2,,", ["a"]), [{ a: "1", b: "2" }]);
  const wide = Array.from({ length: 51 }, (_, i) => "c" + i).join();
  assert.throws(() => parseCSV(wide + "\n1", ["c0"]), /50 CSV columns/);
});

test("a sale, fee and refund can share one reference and stay repeatable", () => {
  const db = setup();
  const csv =
    "date,type,amount,category,reference\n2026-03-01,revenue,20,subscription,O1\n2026-03-01,expense,3,store_fees,O1\n2026-03-02,expense,20,refunds,O1";
  assert.match(importRecords(db, { product: "a", csv }).message, /^3 imported/);
  assert.match(importRecords(db, { product: "a", csv }).message, /^0 imported/);
  const p = profitAndLoss(db, "2026-03", "a");
  assert.deepEqual([p.revenue, p.refunds, p.fees], [2000, 2000, 300]);
  db.close();
});

test("a second refund after a reversal counts and repeats do not", () => {
  const db = setup();
  const refund = (id) =>
    event(id, "CANCELLATION", {
      cancel_reason: "CUSTOMER_SUPPORT",
      price: -10,
    });
  const refunds = () => financials(db, "2026-03", "a").refunds;
  ingest(db, "a", event("1", "INITIAL_PURCHASE"));
  ingest(db, "a", refund("2"));
  ingest(db, "a", refund("2b"));
  assert.equal(refunds(), 1000);
  ingest(db, "a", event("3", "REFUND_REVERSED"));
  assert.equal(refunds(), 0);
  ingest(db, "a", refund("4"));
  assert.equal(refunds(), 1000);
  // A reversal without an amount is accepted and changes no money.
  ingest(db, "a", event("5", "REFUND_REVERSED", { price: null }));
  assert.equal(refunds(), 1000);
  db.close();
});

test("importing history again fills tax and commission older versions left out", () => {
  const db = setup();
  const full = event("1", "INITIAL_PURCHASE", {
    tax_percentage: 0.1,
    commission_percentage: 0.3,
  });
  ingest(db, "a", {
    ...full,
    tax_percentage: null,
    commission_percentage: null,
  });
  assert.equal(profitAndLoss(db, "2026-03", "a").taxUnknown, true);
  assert.equal(importHistory(db, "a", [full]).inserted, 0);
  const p = profitAndLoss(db, "2026-03", "a");
  assert.deepEqual([p.revenue, p.tax, p.fees], [1000, 100, 300]);
  assert.equal(p.taxUnknown, false);
  db.close();
});

test("refunds are not spending and fees are subtracted once", () => {
  const db = setup();
  ingest(db, "a", event("1", "INITIAL_PURCHASE", { price: 100 }));
  payout(db, {
    product: "a",
    reference: "r",
    cents: 8500,
    fees: 1500,
    date: "2026-03-31",
  });
  record(db, "expense:store_fees", "15");
  record(db, "expense:refunds", "10");
  assert.equal(financials(db, "2026-03", "a").estimatedProfitBeforeTax, 8500);
  setBudget(db, { product: "a", month: "2026-03", cents: 1500 });
  const costs = costSummary(db, "2026-03", "a");
  assert.equal(costs.total, 1500);
  assert.equal(costs.budgets[0].exceeded, false);
  db.close();
});

test("payout statement fees also apply to manually recorded revenue", () => {
  const db = setup();
  record(db, "revenue:subscription", "100");
  payout(db, {
    product: "a",
    reference: "r",
    cents: 8500,
    fees: 1500,
    date: "2026-03-31",
  });
  const p = profitAndLoss(db, "2026-03", "a");
  assert.deepEqual([p.profit, p.feeSource], [8500, "Payout statements"]);
  db.close();
});

test("a late expiration ends its own term and a grace period keeps access", () => {
  const first = event("1", "INITIAL_PURCHASE");
  const second = event("2", "RENEWAL", {
    transaction_id: "tx2",
    purchased_at_ms: at("2026-04-12"),
    event_timestamp_ms: at("2026-04-12"),
    expiration_at_ms: at("2026-05-12"),
  });
  const read = (events, month, now) => {
    const db = setup();
    for (const e of events) ingest(db, "a", e);
    const m = subscriptionMetrics(
      db.prepare("SELECT * FROM subscription_events").all(),
      month,
      at(now),
    );
    db.close();
    return m;
  };
  const late = event("3", "EXPIRATION", {
    event_timestamp_ms: at("2026-04-13"),
  });
  assert.equal(read([first, second, late], "2026-04", "2026-05-01").active, 1);
  const issue = event("4", "BILLING_ISSUE", {
    event_timestamp_ms: at("2026-04-10"),
    grace_period_expiration_at_ms: at("2026-04-26"),
  });
  assert.equal(read([first, issue], "2026-04", "2026-04-20").active, 1);
  assert.equal(read([first, issue], "2026-04", "2026-05-01").active, 0);
  assert.equal(
    read([first, issue, second], "2026-04", "2026-05-01").reactivations,
    0,
  );
});

test("bank totals cover every line, and only imported dates are checked", () => {
  const db = setup();
  const rows = Array.from(
    { length: 300 },
    (_, i) => `2026-02-0${1 + (i % 9)},Deposit ${i},1.00`,
  );
  importBank(db, {
    account: "1234 5678",
    csv:
      "date,description,amount\n" +
      rows.join("\n") +
      "\n2026-02-10,card 1234.5678.9012.3456,-1.00",
  });
  const bank = view(db, "finance-bank", "2026-02", "2026-03-20");
  assert.deepEqual([bank.cards[0][1], bank.cards[1][1]], [30000, 301]);
  assert.match(bank.tables[1].title, /1–50 of 301/);
  const older = view(db, "finance-bank", "2026-02", "2026-03-20", {
    lines: "7",
  });
  assert.equal(older.tables[1].rows.length, 1);
  const saved = db
    .prepare("SELECT account,description FROM bank_lines WHERE cents<0")
    .get();
  assert.equal(saved.account, "•••• 5678");
  assert.equal(saved.description, "card ••••.••••.••••.3456");
  payout(db, {
    product: "a",
    reference: "jan",
    cents: 5,
    fees: 0,
    date: "2026-01-20",
  });
  assert.equal(
    discrepancies(db, "2026-01", "a", at("2026-03-20"))[0].kind,
    "Payout not checked",
  );
  db.close();
});

test("records beyond one page stay reachable", () => {
  const db = setup();
  const rows = Array.from(
    { length: 250 },
    (_, i) => `2026-03-01,expense,1,software,r${i}`,
  );
  importRecords(db, {
    product: "a",
    csv: "date,type,amount,category,reference\n" + rows.join("\n"),
  });
  const seen = ["1", "2", "3", "4", "5"].flatMap((records) =>
    view(db, "finance-records", "2026-03", "2026-04-01", { records })
      .tables.find((t) => t.pager)
      .rows.map((r) => r.at(-1)[1].id),
  );
  assert.equal(new Set(seen).size, 250);
  db.close();
});

test("cash forecasts subtract refunds and start on the date cash was entered", () => {
  const db = setup();
  for (const m of ["2026-01", "2026-02", "2026-03"]) {
    record(db, "revenue:subscription", "100", m + "-05");
    record(db, "expense:refunds", "40", m + "-06");
    record(db, "expense:software", "10", m + "-07");
  }
  savePlan(db, { tax: "0" }, 10000);
  const cash = (date, month = "2026-03") => {
    db.prepare("UPDATE finance_plan SET cash_date=?").run(date);
    return view(db, "finance-planning", month, "2026-04-16").tables.find(
      (t) => t.title === "Cash flow forecast",
    ).rows;
  };
  assert.deepEqual(
    cash("2026-03-31").map((r) => [r[1], r[3]]),
    [
      [5000, 15000],
      [5000, 20000],
      [5000, 25000],
    ],
  );
  // Half of April remained when the balance was entered.
  assert.deepEqual(cash("2026-04-15")[0], ["2026-04", 2500, 0, 12500]);
  assert.deepEqual(
    cash("2026-05-31").map((r) => r[3]),
    [null, 10000, 15000],
  );
  assert.deepEqual(
    cash("2025-10-01").map((r) => r[3]),
    [null, null, null],
  );
  db.close();
});

test("dates before 2000 are refused because period arithmetic cannot end", () => {
  const db = setup();
  assert.throws(
    () =>
      saveGoal(db, {
        metric: "monthly_revenue",
        starts: "0001-01-01",
        ends: "0010-12-01",
        cadence: "once",
        target: "1",
      }),
    /after 1999/,
  );
  assert.throws(
    () =>
      generateBriefing(db, {
        cadence: "annual",
        zone: "UTC",
        before: "0001-01-01",
        include_finance: "yes",
      }),
    /after 1999/,
  );
  db.close();
});

test("long subscription histories do not overflow the stack", () => {
  const events = Array.from({ length: 150000 }, (_, i) => ({
    product: "a",
    store: "s",
    original_transaction: "t" + i,
    event: "e" + i,
    type: "CANCELLATION",
    at: at("2026-03-01") + i,
    reason: null,
  }));
  assert.equal(
    subscriptionMetrics(events, "2026-03", at("2026-04-01")).cancellations,
    150000,
  );
});

test("the server survives malformed addresses and split characters", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prism-review-"));
  const port = 14341,
    token = "test-token-for-local-regression-only";
  const child = spawn(process.execPath, ["tests/server-child.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      PRISM_TOKEN: token,
      PRISM_DATA_DIR: dir,
    },
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  const send = async (method, path, chunks = []) => {
    const req = request({
      port,
      host: "127.0.0.1",
      method,
      path,
      headers: { Authorization: "Bearer " + token },
    });
    for (const chunk of chunks) {
      req.write(chunk);
      await new Promise((r) => setTimeout(r, 40));
    }
    req.end();
    const [res] = await once(req, "response");
    let text = "";
    for await (const c of res.setEncoding("utf8")) text += c;
    return { status: res.statusCode, text };
  };
  try {
    await once(child.stdout, "data");
    assert.equal((await send("GET", "//")).status, 400);
    assert.equal((await send("GET", "/livez")).status, 204);
    const body = Buffer.from(
      JSON.stringify({
        account: "Main",
        csv: "date,description,amount\n2026-03-01,Café,5.00",
      }),
    );
    // Split inside the two bytes of the accented letter.
    const cut = body.indexOf(0xc3) + 1;
    const parts = [body.subarray(0, cut), body.subarray(cut)];
    const saved = await send("POST", "/api/action/bank-import", parts);
    assert.equal(saved.status, 200, saved.text);
    assert.match(saved.text, /1 imported/);
    const bank = await send(
      "GET",
      "/api/view?name=finance-bank&month=2026-03&product=",
    );
    assert.match(bank.text, /Café/);
  } finally {
    child.disconnect();
    await once(child, "exit");
    rmSync(dir, { recursive: true, force: true });
  }
});

const paid = (db, product, reference, cents, date) =>
  payout(db, { product, reference, cents, fees: 0, date });
const bankFile = (db, rows) =>
  importBank(db, {
    account: "Main",
    csv: "date,description,amount\n" + rows.join("\n"),
  });
test("reconciliation looks past the month and the selected product", () => {
  const db = setup();
  db.exec("INSERT INTO products VALUES('b','Other')");
  paid(db, "b", "B1", 50000, "2026-02-10");
  paid(db, "a", "A1", 100000, "2026-01-31");
  bankFile(db, ["2026-02-10,Other deposit,500.00", "2026-02-02,Late,1000.00"]);
  const a = reconcile(db, "2026-02", "a");
  // The deposit that belongs to the other product is not called unexplained.
  assert.deepEqual([a.loose.length, a.suggested.length], [0, 1]);
  const january = reconcile(db, "2026-01", "a");
  assert.equal(january.suggested[0].payout.reference, "A1");
  assert.equal(january.alone.length, 0);
  resolveLine(db, {
    id: january.suggested[0].line.id,
    resolution: "payout:a:A1",
  });
  // The payout counts once, in its own month.
  assert.equal(reconcile(db, "2026-01", "a").settled.cents, 100000);
  assert.equal(reconcile(db, "2026-02", "a").settled.cents, 0);
  assert.equal(reconcile(db, "2026-02", "a").matched.length, 1);
  db.close();
});
test("equal payouts are all offered, closest date first", () => {
  const db = setup();
  db.exec("INSERT INTO products VALUES('b','Other')");
  paid(db, "a", "A1", 10000, "2026-03-03");
  paid(db, "b", "B1", 10000, "2026-03-05");
  bankFile(db, ["2026-03-05,Deposit,100.00"]);
  const [s] = reconcile(db, "2026-03").suggested;
  assert.equal(s.payout.reference, "B1");
  assert.deepEqual(
    s.others.map((p) => p.reference),
    ["A1"],
  );
  const { visuals } = view(db, "finance-bank", "2026-03", "2026-04-20");
  const row = visuals.find((v) => v.type === "pairs").rows[0];
  assert.deepEqual(
    row.actions.map(([, preset]) => preset.resolution),
    ["payout:b:B1", "payout:a:A1"],
  );
  db.close();
});
test("a busy month still suggests its oldest deposit", () => {
  const db = setup();
  paid(db, "a", "A1", 7700, "2026-03-01");
  bankFile(db, [
    ...Array.from({ length: 130 }, (_, i) => `2026-03-20,D${i},1.00`),
    "2026-03-01,Oldest,77.00",
  ]);
  assert.equal(
    reconcile(db, "2026-03").suggested[0].line.description,
    "Oldest",
  );
  db.close();
});
test("ledger filters see the category and name of a recurring expense", () => {
  const db = setup();
  db.exec(`INSERT INTO recurring_expenses VALUES('t','a','Design tool',5000,'software','2026-03-01',NULL);
 INSERT INTO entries(id,product,kind,cents,date) VALUES('e','a','expense',5000,'2026-03-01');
 INSERT INTO recurring_posts VALUES('t','2026-03','e')`);
  for (const query of [{ category: "software" }, { q: "design" }])
    assert.equal(
      view(db, "finance-records", "2026-03", "2026-04-01", query).cards[0][1],
      1,
    );
  assert.equal(
    view(db, "finance-records", "2026-03", "2026-04-01", { category: "none" })
      .cards[0][1],
    0,
  );
  db.close();
});
