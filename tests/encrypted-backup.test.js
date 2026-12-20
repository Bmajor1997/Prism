import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { encryptBackup, decryptBackup } from "../encrypted-backup.js";
import { seal, unseal } from "../security.js";

test("isolated encrypted backup restores tenant amounts and vault values and rejects incomplete or damaged archives", async () => {
  const root = mkdtempSync(join(tmpdir(), "prism-recovery-"));
  const data = join(root, "data"),
    archive = join(root, "archive"),
    recover = join(root, "restore");
  const key = randomBytes(32).toString("hex"),
    vault = randomBytes(32).toString("hex");
  try {
    mkdirSync(join(data, "tenants"), { recursive: true });
    for (const path of ["identity.sqlite", "tenants/fixture.sqlite"]) {
      const db = new DatabaseSync(join(data, path));
      db.exec("CREATE TABLE records(value TEXT,cents INTEGER)");
      db.prepare("INSERT INTO records VALUES(?,?)").run(
        seal("private", vault, "example"),
        13891,
      );
      db.close();
    }
    await assert.rejects(encryptBackup(data, join(data, "sub"), key));
    await encryptBackup(data, archive, key);
    for (const name of ["0.bin", "1.bin", "prism.v1"]) {
      const bytes = readFileSync(join(archive, name));
      assert.ok(
        !bytes.includes("SQLite format") &&
          !bytes.includes("fixture") &&
          !bytes.includes(key),
      );
    }
    await assert.rejects(decryptBackup(archive, recover, vault));
    const part = join(archive, "1.bin");
    renameSync(part, part + ".incomplete");
    await assert.rejects(decryptBackup(archive, recover, key));
    renameSync(part + ".incomplete", part);
    assert.equal(existsSync(recover), false);
    await decryptBackup(archive, recover, key);
    const db = new DatabaseSync(join(recover, "tenants/fixture.sqlite"));
    const row = db.prepare("SELECT * FROM records").get();
    assert.equal(row.cents, 13891);
    assert.equal(unseal(row.value, vault, "example"), "private");
    db.close();
    await assert.rejects(decryptBackup(archive, recover, key));
    const bytes = readFileSync(part);
    bytes[10] ^= 1;
    writeFileSync(part, bytes);
    await assert.rejects(decryptBackup(archive, join(root, "damaged"), key));
    assert.equal(existsSync(join(root, "damaged")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
