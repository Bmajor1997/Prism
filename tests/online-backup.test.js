import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { onlineBackup } from "../online-backup.js";
import { decryptBackup } from "../encrypted-backup.js";

test("online rotation verifies committed WAL data, rejects overlap and retains earlier archives", async () => {
  const root = mkdtempSync(join(tmpdir(), "prism-test-"));
  const data = join(root, "data"),
    out = join(root, "archives"),
    key = randomBytes(32).toString("hex");
  mkdirSync(out);
  mkdirSync(join(data, "tenants"), { recursive: true });
  const db = new DatabaseSync(join(data, "tenants", "one.sqlite"));
  try {
    db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE ledger(cents INTEGER); INSERT INTO ledger VALUES(101); BEGIN IMMEDIATE; UPDATE ledger SET cents=555",
    );
    await assert.rejects(onlineBackup(data, out, key), /Incomplete/);
    for (const file of ["identity.sqlite", "prism.sqlite"]) {
      const handle = new DatabaseSync(join(data, file));
      handle.exec("CREATE TABLE links(id INTEGER)");
      handle.close();
    }
    await assert.rejects(onlineBackup(data, data, key), /Separate/);
    const first = onlineBackup(data, out, key);
    await assert.rejects(onlineBackup(data, out, key), /locked/);
    const result = await first;
    assert.equal(result.databases, 3);
    db.exec("COMMIT");
    const second = await onlineBackup(data, out, key);
    assert.notEqual(result.archive, second.archive);
    for (const [report, cents] of [
      [result, 101],
      [second, 555],
    ]) {
      const restored = join(root, String(cents));
      await decryptBackup(join(out, report.archive), restored, key);
      const check = new DatabaseSync(join(restored, "tenants", "one.sqlite"), {
        readOnly: true,
      });
      try {
        assert.equal(
          check.prepare("SELECT cents FROM ledger").get().cents,
          cents,
        );
      } finally {
        check.close();
      }
    }
    assert.equal(
      readdirSync(out).filter((n) => n.startsWith("prism-")).length,
      2,
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
