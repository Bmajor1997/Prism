import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../database.js";
import { snapshot, restore } from "../backup.js";
import { seal, unseal } from "../security.js";
import { importHistory, payout, financials } from "../finance.js";
import { firebaseProject } from "../firebase.js";
test("restored databases retain financial data and decrypt credentials; corrupted backups fail", () => {
  const root = mkdtempSync(join(tmpdir(), "prism-restore-"));
  try {
    const source = join(root, "source");
    mkdirSync(source);
    const db = new DatabaseSync(join(source, "identity.sqlite"));
    db.exec("CREATE TABLE secrets(value TEXT)");
    const key = "ab".repeat(32);
    db.prepare("INSERT INTO secrets VALUES (?)").run(
      seal("webhook-private", key, "connector"),
    );
    db.close();
    const business = new DatabaseSync(join(source, "business.sqlite"));
    migrate(business);
    business
      .prepare("INSERT INTO products VALUES (?,?)")
      .run("a", "Restored Product");
    business
      .prepare("INSERT INTO entries VALUES (?,?,?,?,?)")
      .run("e", "a", "revenue", 12345, "2026-12-18");
    business.close();
    snapshot(source, join(root, "backup"));
    restore(join(root, "backup"), join(root, "restored"));
    const restored = new DatabaseSync(join(root, "restored/identity.sqlite"));
    assert.equal(
      unseal(
        restored.prepare("SELECT value FROM secrets").get().value,
        key,
        "connector",
      ),
      "webhook-private",
    );
    restored.close();
    const restoredBusiness = new DatabaseSync(
      join(root, "restored/business.sqlite"),
    );
    assert.equal(
      restoredBusiness.prepare("SELECT cents FROM entries").get().cents,
      12345,
    );
    restoredBusiness.close();
    writeFileSync(join(root, "backup/identity.sqlite"), "corrupted");
    assert.throws(
      () => restore(join(root, "backup"), join(root, "bad")),
      /checksum/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("history import is atomic and repeatable; payouts do not double count revenue; reconciliation recomputes", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "P");
  const event = {
    id: "e",
    app_id: "app",
    environment: "PRODUCTION",
    type: "INITIAL_PURCHASE",
    transaction_id: "t",
    price: 10,
    purchased_at_ms: Date.UTC(2026, 11, 1),
  };
  assert.equal(importHistory(db, "p", [event]).inserted, 1);
  assert.equal(importHistory(db, "p", [event]).inserted, 0);
  assert.throws(() =>
    importHistory(db, "p", [
      { ...event, id: "other", transaction_id: "other" },
      { ...event, id: "bad", price: null },
    ]),
  );
  assert.equal(db.prepare("SELECT count(*) n FROM provider_ledger").get().n, 1);
  payout(db, {
    product: "p",
    reference: "statement",
    cents: 800,
    fees: 200,
    date: "2026-12-18",
  });
  db.prepare("INSERT INTO entries VALUES (?,?,?,?,?)").run(
    "expense",
    "p",
    "expense",
    100,
    "2026-12-02",
  );
  db.prepare("INSERT INTO reconciliations VALUES (?,?,?,?,?,?)").run(
    "p",
    "2026-12",
    1000,
    0,
    "statement",
    "2026-12-18",
  );
  const r = financials(db, "2026-12", "p");
  assert.equal(r.estimatedProfitBeforeTax, 700);
  assert.equal(r.paidOut, 800);
  assert.equal(r.checks[0].status, "matched");
  assert.equal(
    financials(db, "2026-12", "other").estimatedProfitBeforeTax,
    null,
  );
  db.close();
});
test("Firebase metadata adapter restricts URL and handles expired tokens", async () => {
  let calls = 0;
  const request = async (url) => {
    calls++;
    assert.equal(
      url,
      "https://firebase.googleapis.com/v1beta1/projects/project-id",
    );
    return {
      ok: true,
      json: async () => ({
        projectId: "project-id",
        state: "ACTIVE",
        displayName: "Project",
      }),
    };
  };
  assert.equal(
    (await firebaseProject("project-id", "token", request)).state,
    "ACTIVE",
  );
  await assert.rejects(firebaseProject("../../bad", "token", request));
  assert.equal(calls, 1);
  await assert.rejects(
    firebaseProject("project-id", "expired", async () => ({ ok: false })),
  );
});
