import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { ingest } from "../revenuecat.js";
import { payout, remove_payout } from "../finance.js";
import {
  addUsage,
  createRecurring,
  postRecurring,
  remove_recurring,
  remove_usage,
  scheduleRecurring,
} from "../costs.js";
import { saveAllocation } from "../allocations.js";
import {
  performance,
  profitAndLoss,
  saveBasis,
  unitEconomics,
} from "../profit.js";
import { forecast, simulate } from "../planning.js";
import {
  addRecord,
  importRecords,
  removeRecord,
  saveRate,
} from "../records.js";
import { discrepancies, importBank, resolveLine } from "../bank.js";
import { parseCents, parseCSV } from "../money.js";
import { actions, readView, views } from "../views.js";
import { toCSV } from "../public/insight.js";
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App'),('b','Other')");
  return db;
}
const record = (db, extra) =>
  addRecord(db, {
    product: "a",
    type: "revenue:subscription",
    amount: "100",
    currency: "USD",
    date: "2026-03-05",
    ...extra,
  });
const sale = (id, price, extra = {}) => ({
  id,
  type: "INITIAL_PURCHASE",
  environment: "PRODUCTION",
  app_id: "app",
  store: "APP_STORE",
  product_id: "monthly",
  transaction_id: id,
  original_transaction_id: id,
  price,
  purchased_at_ms: Date.parse("2026-03-10T00:00:00Z"),
  expiration_at_ms: Date.parse("2026-04-10T00:00:00Z"),
  commission_percentage: 0.15,
  tax_percentage: 0.1,
  ...extra,
});

test("money text converts exactly and rejects ambiguous amounts", () => {
  assert.equal(parseCents("1,234.5"), 123450);
  assert.equal(parseCents("0.29"), 29);
  assert.equal(parseCents("(12.00)", { negative: true }), -1200);
  for (const bad of ["1,23", "1.234", "", "abc", "-5", "1e3"])
    assert.throws(() => parseCents(bad), undefined, bad);
  assert.deepEqual(parseCSV('A,b\r\n"x, ""y""",2\n', ["a", "b"]), [
    { a: 'x, "y"', b: "2" },
  ]);
});

test("overlapping manual and provider revenue is counted once from the selected source", () => {
  const db = setup();
  record(db, {});
  ingest(db, "a", sale("one", 100));
  ingest(db, "a", sale("two", 50, { type: "NON_RENEWING_PURCHASE" }));
  let p = profitAndLoss(db, "2026-03", "a");
  assert.equal(p.revenue, 10000);
  assert.equal(p.unresolved, true);
  saveBasis(db, { product: "a", basis: "provider" });
  p = profitAndLoss(db, "2026-03", "a");
  assert.equal(p.unresolved, false);
  assert.equal(p.revenue, 15000);
  assert.deepEqual(p.streams, {
    subscription: 10000,
    one_time: 5000,
    other: 0,
  });
  // Price less 10% tax and 15% commission.
  assert.deepEqual(
    [p.tax, p.net, p.fees, p.proceeds],
    [1500, 13500, 2250, 11250],
  );
  assert.equal(p.feeSource, "Provider estimate");
  payout(db, {
    product: "a",
    reference: "march",
    cents: 11000,
    fees: 2500,
    date: "2026-03-31",
  });
  p = profitAndLoss(db, "2026-03", "a");
  assert.deepEqual([p.fees, p.feeSource], [2500, "Payout statements"]);
  assert.equal(p.revenue, 15000);
  ingest(
    db,
    "a",
    sale("refund", -100, {
      type: "CANCELLATION",
      cancel_reason: "CUSTOMER_SUPPORT",
      transaction_id: "one",
    }),
  );
  p = profitAndLoss(db, "2026-03", "a");
  assert.deepEqual([p.refunds, p.tax, p.net], [10000, 500, 4500]);
  db.close();
});

test("costs are classified and shared invoices count once in business totals", () => {
  const db = setup();
  record(db, {});
  record(db, { product: "b", amount: "50" });
  record(db, { type: "expense:hosting", amount: "10" });
  record(db, { type: "expense:marketing", amount: "20" });
  record(db, { type: "expense:store_fees", amount: "5" });
  const template = createRecurring(db, {
    product: "a",
    name: "Tool",
    cents: 700,
    category: "software",
    starts: "2026-03",
  });
  postRecurring(db, { id: template, product: "a", month: "2026-03" });
  addUsage(db, {
    category: "ai",
    supplier: "Model",
    cents: 1000,
    units: null,
    reference: "shared",
    date: "2026-03-02",
  });
  const { id } = db.prepare("SELECT id FROM cost_usage").get();
  saveAllocation(db, { id, shares: [{ product: "a", bps: 10000 }] });
  const a = profitAndLoss(db, "2026-03", "a"),
    all = profitAndLoss(db, "2026-03");
  assert.deepEqual(
    [a.fees, a.direct, a.marketing, a.operating, a.allocated],
    [500, 1000, 2000, 700, 1000],
  );
  assert.equal(a.grossProfit, 8500);
  assert.equal(a.profit, 4800);
  assert.equal(all.revenue, 15000);
  assert.equal(all.allocated, 1000);
  assert.equal(all.profit, 4800 + 5000);
  assert.equal(profitAndLoss(db, "2026-02").profit, null);
  const u = unitEconomics(a, {
    active: 10,
    new: 4,
    churn: 0.1,
    openingActive: 20,
    mrr: 10000,
  });
  assert.equal(u.contributionPerSubscriber, 850);
  // Fixed costs 37.00 at 8.50 contribution each.
  assert.equal(u.breakEvenSubscribers, 5);
  assert.equal(u.breakEvenRevenue, Math.ceil(3700 / 0.85));
  assert.equal(u.cac, 500);
  assert.equal(u.lifetime, 8500);
  assert.equal(unitEconomics(a, null).lifetime, null);
  db.close();
});

test("a shared cost is split between products and still counts once", () => {
  const db = setup();
  record(db, {});
  record(db, { product: "b", amount: "50" });
  addUsage(db, {
    category: "ai",
    supplier: "Model",
    cents: 1000,
    units: null,
    reference: "shared",
    date: "2026-03-02",
  });
  const { id } = db.prepare("SELECT id FROM cost_usage").get();
  saveAllocation(db, {
    id,
    shares: [
      { product: "a", bps: 7000 },
      { product: "b", bps: 3000 },
    ],
  });
  const allocated = (product) =>
    profitAndLoss(db, "2026-03", product).allocated;
  assert.deepEqual(
    [allocated("a"), allocated("b"), allocated()],
    [700, 300, 1000],
  );
  db.close();
});

test("a manual refund lowers net revenue and never doubles a provider refund", () => {
  const db = setup();
  record(db, {});
  record(db, { type: "expense:refunds", amount: "30" });
  const p = profitAndLoss(db, "2026-03", "a");
  assert.deepEqual(
    [p.revenue, p.refunds, p.net, p.costs],
    [10000, 3000, 7000, 0],
  );
  ingest(db, "a", sale("one", 100));
  saveBasis(db, { product: "a", basis: "provider" });
  assert.equal(profitAndLoss(db, "2026-03", "a").refunds, 0);
  db.close();
});

test("currency conversion needs a recent saved rate and keeps the original amount", () => {
  const db = setup();
  const euro = { currency: "EUR", amount: "10.00" };
  assert.throws(() => record(db, euro), /exchange rate/);
  const rate = { currency: "EUR", usd: "1.1", source: "ECB" };
  saveRate(db, { ...rate, date: "2026-01-01" });
  assert.throws(() => record(db, euro), /exchange rate/);
  saveRate(db, { ...rate, date: "2026-03-01" });
  record(db, euro);
  assert.equal(db.prepare("SELECT cents FROM entries").get().cents, 1100);
  const detail = db.prepare("SELECT * FROM entry_details").get();
  assert.deepEqual(
    [detail.original_currency, detail.original_cents, detail.rate],
    ["EUR", 1000, 1.1],
  );
  db.close();
});

test("the same form sent twice adds one record, and never hides a changed one", () => {
  const db = setup();
  const sent = {
    type: "expense:software",
    description: "Hosting",
    form: "4f0e1f7e-3a36-4c3e-8d92-52a3f0a9c001",
  };
  const rows = () => db.prepare("SELECT cents FROM entries").all().length;
  for (let i = 0; i < 2; i++)
    assert.equal(record(db, sent).message, "Record saved");
  assert.equal(rows(), 1);
  for (const change of [
    { amount: "101" },
    { product: "b" },
    { type: "expense:ai" },
    { date: "2026-03-06" },
    { description: "Other" },
    { reference: "order-1" },
  ])
    assert.throws(() => record(db, { ...sent, ...change }), /already saved/);
  assert.throws(() => record(db, { ...sent, form: "x" }), /Invalid form ID/);
  assert.equal(rows(), 1);
  record(db, { ...sent, form: undefined });
  assert.equal(rows(), 2);
  db.close();
});
test("a form is refused while an earlier try is stored with other values", () => {
  const db = setup();
  const [first, other, unsent] = [1, 2, 3].map(
    (n) => "4f0e1f7e-3a36-4c3e-8d92-52a3f0a9c00" + n,
  );
  const rows = () => db.prepare("SELECT id FROM entries").all().length;
  const sent = { type: "expense:software", amount: "300", form: first };
  record(db, sent);
  record(db, { ...sent, amount: "400", form: other });
  const retry = (earlier) => record(db, { ...sent, earlier });
  assert.throws(() => retry([other]), /An earlier try .* already saved/);
  assert.throws(() => retry([unsent, other]), /already saved/);
  assert.throws(
    () => record(db, { ...sent, form: unsent, earlier: [other] }),
    /already saved/,
  );
  for (const earlier of [["x"], "x", {}])
    assert.throws(() => retry(earlier), /Invalid form ID/);
  // A try that never arrived is no reason to refuse.
  assert.equal(retry([unsent]).message, "Record saved");
  // The same record under the earlier ID is not stored again.
  record(db, { ...sent, form: unsent, earlier: [first] });
  assert.equal(rows(), 2);
  db.close();
});
test("imports are atomic, repeatable and keep genuine repeats", () => {
  const db = setup();
  const csv =
    "date,type,amount,category\n2026-03-01,expense,5.00,software\n03/01/2026,expense,5.00,software\n2026-03-01,expense,5.00,software\n";
  assert.match(importRecords(db, { product: "a", csv }).message, /^3 imported/);
  assert.match(
    importRecords(db, { product: "a", csv }).message,
    /^0 imported · 3/,
  );
  assert.throws(
    () =>
      importRecords(db, {
        product: "a",
        csv: "date,type,amount,category\n2026-03-02,expense,1,software\n2026-03-02,expense,x,software",
      }),
    /Row 3/,
  );
  assert.equal(db.prepare("SELECT count(*) n FROM entries").get().n, 3);
  db.close();
});

test("bank deposits confirm payouts without adding revenue", () => {
  const db = setup();
  payout(db, {
    product: "a",
    reference: "apple:march",
    cents: 5000,
    fees: 0,
    date: "2026-03-10",
  });
  const now = Date.parse("2026-04-10T00:00:00Z");
  assert.match(discrepancies(db, "2026-03", "a", now)[0].kind, /not checked/);
  const csv =
    "Date,Description,Amount\n2026-03-12,APPLE 123456789012,50.00\n2026-03-13,Hosting,-7.00";
  importBank(db, { account: "Main", csv });
  assert.match(importBank(db, { account: "Main", csv }).message, /^0 imported/);
  const [deposit, spend] = db
    .prepare("SELECT * FROM bank_lines ORDER BY date")
    .all();
  assert.equal(deposit.description, "APPLE ••••••••9012");
  assert.match(discrepancies(db, "2026-03", "a", now)[0].kind, /not found/);
  assert.throws(() =>
    resolveLine(db, { id: spend.id, resolution: "payout:a:apple:march" }),
  );
  resolveLine(db, { id: deposit.id, resolution: "payout:a:apple:march" });
  const expense = {
    id: spend.id,
    resolution: "expense",
    product: "a",
    category: "hosting",
  };
  resolveLine(db, expense);
  assert.throws(() => resolveLine(db, expense), /Already/);
  assert.deepEqual(discrepancies(db, "2026-03", "", now), []);
  const p = profitAndLoss(db, "2026-03", "a");
  assert.deepEqual([p.revenue, p.direct], [null, 700]);
  removeRecord(db, {
    id: db.prepare("SELECT id FROM entries").get().id,
    confirm: "remove",
  });
  assert.equal(discrepancies(db, "2026-03", "", now).length, 1);
  db.close();
});

test("forecasts need three consecutive months and widen with noise", () => {
  assert.equal(forecast([100, null, 100, 100]), null);
  assert.deepEqual(forecast([100, 200, 300])[0], {
    low: 400,
    expected: 400,
    high: 400,
    basedOn: 3,
  });
  const noisy = forecast([100, 300, 100, 300]);
  assert.ok(
    noisy[0].high > noisy[0].expected && noisy[0].low < noisy[0].expected,
  );
  assert.equal(forecast([300, 200, 100])[2].expected, 0);
});
test("simulation compares scenarios from owner inputs only", () => {
  const input = {
    monthly: 1000,
    annual: 9600,
    annualShare: 50,
    subscribers: 100,
    added: 10,
    churn: 10,
    fee: 10,
    variable: 100,
    fixed: 50000,
    months: 1,
  };
  const s = simulate(input);
  // (1000 × 50% + 800 × 50%) × 90% − 100
  assert.equal(s.contribution, 710);
  assert.equal(s.breakEven, 71);
  assert.equal(s.rows[1].subscribers, 100);
  assert.equal(s.rows[1].profit, 21000);
  assert.ok(
    s.rows[0].total < s.rows[1].total && s.rows[1].total < s.rows[2].total,
  );
  assert.ok(Math.abs(s.discount - 0.2) < 1e-9);
  assert.throws(() => simulate({ ...input, churn: "" }), /churn/);
  assert.throws(() => simulate({ ...input, months: 37 }), /months/);
});

test("every report renders for empty and populated workspaces", () => {
  const db = setup();
  const check = (product) => {
    for (const name of Object.keys(views)) {
      const v = readView(
        db,
        new URLSearchParams({ name, month: "2026-03", product }),
        Date.parse("2026-04-02T00:00:00Z"),
      );
      for (const t of v.tables)
        for (const row of t.rows) {
          assert.equal(row.length, t.columns.length, name + " " + t.title);
          assert.ok(!row.some((c) => Number.isNaN(c)), name + " " + t.title);
        }
      for (const f of v.forms)
        assert.ok(f.view || Object.hasOwn(actions, f.action));
    }
  };
  check("");
  check("a");
  record(db, {});
  ingest(db, "a", sale("one", 100));
  check("");
  check("a");
  assert.throws(() =>
    readView(
      db,
      new URLSearchParams({ name: "constructor", month: "2026-03" }),
    ),
  );
  assert.throws(() =>
    readView(
      db,
      new URLSearchParams({
        name: "subscriptions",
        month: "2026-03",
        product: "x",
      }),
    ),
  );
  db.close();
});
test("exported tables cannot carry spreadsheet formulas", () => {
  const csv = toCSV({
    columns: [["Name"], ["Total", "usd"], ["Rate", "pct"]],
    rows: [
      ["=HYPERLINK(1)", -1250, null],
      ['a,"b"', 5, 0.5],
    ],
  });
  assert.equal(
    csv,
    `Name,Total,Rate\r\n'=HYPERLINK(1),-12.50,\r\n"a,""b""",0.05,0.5`,
  );
});

test("summary cards and the profit statement agree for manual, RevenueCat and mixed products", () => {
  const db = setup();
  const month = "2026-03";
  const card = (id) =>
    performance(db, month).rows.find((r) => r.product === id);
  const agrees = () => {
    for (const id of ["", "a", "b"]) {
      const p = profitAndLoss(db, month, id);
      const c = card(id);
      assert.deepEqual(
        [c.revenue, c.profit, c.margin, c.costs],
        [p.revenue, p.profit, p.margin, p.costs + p.fees || null],
        id,
      );
    }
  };
  // Costs alone never make a loss: without a revenue source profit is unknown.
  addUsage(db, {
    product: "b",
    category: "hosting",
    supplier: "Host",
    cents: 2000,
    units: null,
    reference: "1",
    date: "2026-03-02",
  });
  agrees();
  assert.deepEqual([card("b").profit, card("b").costs], [null, 2000]);
  assert.equal(card("").profit, null);
  // RevenueCat only.
  ingest(db, "b", sale("one", 100));
  agrees();
  assert.equal(card("b").revenue, 10000);
  assert.equal(card("b").profit, 10000 - 1000 - 1500 - 2000);
  // One product with manual sales beside one with RevenueCat sales.
  record(db, {});
  record(db, { date: "2026-02-05", amount: "80" });
  record(db, { date: "2025-12-31", amount: "7" });
  agrees();
  assert.equal(card("").revenue, 20000);
  assert.deepEqual(
    [card("a").previousRevenue, card("a").annualRevenue],
    [8000, 18000],
  );
  assert.deepEqual(
    performance(db, month)
      .sales.filter((r) => r.date.startsWith(month))
      .map((r) => [r.product, r.cents]),
    [
      ["a", 10000],
      ["b", 10000],
    ],
  );
  // Both sources describe the same sale, so only the chosen one is counted.
  ingest(db, "a", sale("two", 50));
  assert.equal(card("a").unresolved, true);
  saveBasis(db, { product: "a", basis: "provider" });
  agrees();
  assert.equal(card("a").revenue, 5000);
});

test("usage costs, payouts and recurring expenses can be removed and entered again", () => {
  const db = setup();
  const month = "2026-03";
  record(db, {});
  const statement = () => JSON.stringify(profitAndLoss(db, month));
  const before = statement();
  const audit = () =>
    db.prepare("SELECT action FROM audit ORDER BY id DESC LIMIT 1").get()
      ?.action;
  const confirm = "remove";

  const invoice = {
    product: "",
    category: "hosting",
    supplier: "Host",
    cents: 4000,
    units: null,
    reference: "INV-1",
    date: "2026-03-02",
  };
  addUsage(db, invoice);
  const { id } = db.prepare("SELECT id FROM cost_usage").get();
  saveAllocation(db, { id, shares: [{ product: "a", bps: 10000 }] });
  assert.throws(() => remove_usage(db, { id }), /Confirm/);
  assert.notEqual(statement(), before);
  remove_usage(db, { id, confirm });
  assert.equal(statement(), before);
  assert.equal(audit(), "usage/remove/" + id);
  assert.throws(() => remove_usage(db, { id, confirm }), /not found/);
  assert.equal(audit(), "usage/remove/" + id);
  addUsage(db, { ...invoice, cents: 40 });

  const paid = {
    product: "a",
    reference: "P-1",
    cents: 9000,
    fees: 500,
    date: "2026-03-20",
  };
  payout(db, paid);
  importBank(db, {
    account: "Checking",
    csv: "date,description,amount\n2026-03-21,Store,90.00",
  });
  const line = db.prepare("SELECT id FROM bank_lines").get().id;
  resolveLine(db, { id: line, resolution: "payout:a:P-1" });
  assert.throws(() => remove_payout(db, paid), /Confirm/);
  remove_payout(db, { ...paid, confirm });
  assert.equal(audit(), "payout/remove/a/P-1");
  assert.deepEqual(
    { ...db.prepare("SELECT state,target FROM bank_lines").get() },
    { state: "open", target: null },
  );
  payout(db, { ...paid, fees: 5 });
  remove_payout(db, { ...paid, confirm });

  const plan = {
    product: "a",
    name: "Servers",
    cents: 700,
    category: "hosting",
    starts: "2026-02",
  };
  const template = createRecurring(db, plan);
  const quiet = statement();
  const posted = postRecurring(db, { id: template, product: "a", month }).id;
  removeRecord(db, { id: posted, confirm });
  assert.equal(statement(), quiet);
  assert.equal(audit(), "record/remove/" + posted);
  // The month can be posted again, and keeps its category without its template.
  assert.equal(
    postRecurring(db, { id: template, product: "a", month }).duplicate,
    false,
  );
  scheduleRecurring(
    db,
    { id: template, product: "a", action: "enable", confirm: "yes" },
    new Date("2026-03-10"),
  );
  const kept = statement();
  assert.throws(
    () => remove_recurring(db, { id: template, product: "b", confirm }),
    /not found/,
  );
  remove_recurring(db, { id: template, product: "a", confirm });
  assert.equal(statement(), kept);
  assert.equal(audit(), "recurring/remove/" + template);
  for (const table of [
    "recurring_expenses",
    "recurring_posts",
    "recurring_schedules",
  ])
    assert.equal(db.prepare("SELECT count(*) n FROM " + table).get().n, 0);
  createRecurring(db, plan);
});

test("Records lists each usage cost and payout with a way to remove it", () => {
  const db = setup();
  addUsage(db, {
    product: "a",
    category: "ai",
    supplier: "Host",
    cents: 100,
    units: null,
    reference: "INV-1",
    date: "2026-03-02",
  });
  payout(db, {
    product: "a",
    reference: "P-1",
    cents: 9000,
    fees: 500,
    date: "2026-03-20",
  });
  const view = readView(
    db,
    new URLSearchParams({ name: "finance-records", month: "2026-03" }),
  );
  for (const [name, action] of [
    ["Usage costs this month", "usage-remove"],
    ["Payouts this month", "payout-remove"],
  ]) {
    const [key, preset] = view.tables
      .find((t) => t.title === name)
      .rows[0].at(-1);
    assert.equal(view.forms.find((f) => f.key === key).action, action);
    actions[action](db, { ...preset, confirm: "remove" });
  }
  assert.equal(db.prepare("SELECT count(*) n FROM cost_usage").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM payouts").get().n, 0);
});
