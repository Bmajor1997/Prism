import { snapshot, restore } from "../backup.js";
import { encryptBackup, decryptBackup } from "../encrypted-backup.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [command, source, target, stopped] = process.argv.slice(2);
const actions = {
  backup: snapshot,
  restore,
  encrypt: encryptBackup,
  decrypt: decryptBackup,
};
if (
  !Object.hasOwn(actions, command) ||
  !source ||
  !target ||
  stopped !== "--server-stopped"
)
  throw Error(
    "Usage: node scripts/backup.js backup|restore|encrypt|decrypt source NEW-destination --server-stopped",
  );
const key = process.env.PRISM_BACKUP_KEY;
if (key && key === process.env.PRISM_VAULT_KEY)
  throw Error("Use independent backup and vault keys");
const result = await actions[command](source, target, key);
if (command === "encrypt") {
  const scratch = mkdtempSync(join(tmpdir(), "prism-verify-"));
  try {
    await decryptBackup(target, join(scratch, "restored"), key);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
console.log(JSON.stringify({ databases: result.length, verified: true }));
