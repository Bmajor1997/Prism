import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { exportReport } from "../finance.js";
test("statement separates overlapping providers, missing months, refunds and payouts across a year boundary", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec(`INSERT INTO products VALUES('a','A'),('b','B');
 INSERT INTO entries VALUES ('s','a','revenue',100,'2024-11-30'),('t','a','revenue',100,'2024-12-01'),('u','a','revenue',102,'2025-01-31'),('v','b','revenue',500,'2025-01-01'),('w','a','expense',10,'2025-01-02');
 INSERT INTO provider_ledger(product,event,transaction_id,kind,cents,date,currency,basis) VALUES('a','x','x','revenue',102,'2025-01-01','USD','provider'),('a','y','y','refund',11,'2025-01-02','USD','provider');
 INSERT INTO payouts VALUES('a','payout',88,3,'2025-01-07');`);
  const now = new Date("2025-02-07T01:00:00Z");
  const report = exportReport(db, "2025-01", "a", now);
  assert.equal(report.months.length, 12);
  assert.equal(report.months[0].period, "2024-02");
  assert.equal(report.months[0].manualRevenue, null);
  assert.equal(report.months[0].providerNetBeforeFees, null);
  assert.equal(report.manualChangeCents, 2);
  const jan = report.months.at(-1);
  assert.equal(jan.manualBalance, 92);
  assert.equal(jan.providerNetBeforeFees, 91);
  assert.equal(jan.paidOut, 88);
  assert.equal(jan.providerProfitEstimate, 78);
  assert.equal(report.forecast.manualRevenueEstimate, 101);
  assert.equal(
    exportReport(db, "2025-02", "a", now).forecast.period,
    "2025-02",
  );
  assert.equal(
    exportReport(db, "2025-02", "a", now).forecast.manualRevenueEstimate,
    101,
  );
  assert.equal(
    exportReport(db, "2025-02", "b", now).forecast.manualRevenueEstimate,
    null,
  );
  assert.equal(
    exportReport(db, "2025-01", "", now).months.at(-1).manualRevenue,
    602,
  );
  assert.throws(() => exportReport(db, "2025-01", "missing", now));
  assert.throws(() => exportReport(db, "2025-03", "a", now));
  db.exec(
    "INSERT INTO entries VALUES('z','a','revenue',9007199254740991,'2025-01-31')",
  );
  assert.throws(() => exportReport(db, "2025-01", "a", now));
  assert.equal(db.isTransaction, false);
  db.close();
});
