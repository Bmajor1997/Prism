import { DatabaseSync, backup } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { join, dirname, relative, isAbsolute, sep } from "node:path";
import { tmpdir } from "node:os";
import {
  lstatSync,
  realpathSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statfsSync,
  existsSync,
} from "node:fs";
import { encryptBackup, decryptBackup } from "./encrypted-backup.js";

function outside(root, path) {
  const diff = relative(root, path);
  return isAbsolute(diff) || diff === ".." || diff.startsWith(".." + sep);
}
function inventory(root, dir = root) {
  const list = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const item = lstatSync(path);
    if (item.isDirectory()) list.push(...inventory(root, path));
    else if (name.endsWith(".sqlite") && item.isFile())
      list.push(relative(root, path));
    else if (!item.isFile())
      throw Error("Use regular database files and directories only");
  }
  return list.sort();
}

// SQLite supplies a committed snapshot per database. Keep one identity
// connection open to detect concurrent mapping or account changes.
async function copyLive(root, stage) {
  const names = inventory(root);
  if (!names.includes("identity.sqlite") || !names.includes("prism.sqlite"))
    throw Error("Incomplete Prism directory");
  const bytes = names.reduce(
    (n, file) => n + lstatSync(join(root, file)).size,
    0,
  );
  const { bavail, bsize } = statfsSync(stage);
  if (bavail * bsize < bytes * 3 + 8 * 1024 ** 2)
    throw Error("Insufficient scratch space");
  const identity = new DatabaseSync(join(root, "identity.sqlite"), {
    readOnly: true,
  });
  try {
    const version = () =>
      identity.prepare("PRAGMA data_version").get().data_version;
    const before = version();
    for (const file of names) {
      const dest = join(stage, file);
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      const db =
        file === "identity.sqlite"
          ? identity
          : new DatabaseSync(join(root, file), { readOnly: true });
      try {
        await backup(db, dest, { rate: 128 });
      } finally {
        if (db !== identity) db.close();
      }
      const copy = new DatabaseSync(dest);
      try {
        copy.exec("PRAGMA journal_mode=DELETE");
      } finally {
        copy.close();
      }
    }
    if (
      before !== version() ||
      JSON.stringify(names) !== JSON.stringify(inventory(root))
    )
      throw Error("Workspace inventory changed. Retry backup.");
  } finally {
    identity.close();
  }
}

export async function onlineBackup(source, destination, key) {
  if (
    typeof key !== "string" ||
    !/^[a-f0-9]{64}$/.test(key) ||
    key === process.env.PRISM_VAULT_KEY
  )
    throw Error("Provide an independent backup key");
  const root = realpathSync(source),
    store = realpathSync(destination),
    temp = realpathSync(tmpdir());
  if (
    !outside(root, store) ||
    !outside(store, root) ||
    !outside(root, temp) ||
    !outside(store, temp)
  )
    throw Error("Separate data, archive and temporary directories required");
  const lockPath = join(store, ".prism-backup-lock");
  if (existsSync(lockPath) && !lstatSync(lockPath).isFile())
    throw Error("Invalid backup lock");
  const lock = new DatabaseSync(lockPath);
  try {
    // The OS releases this lock even if the scheduled process exits abruptly.
    lock.exec("BEGIN IMMEDIATE");
    const scratch = mkdtempSync(join(temp, "prism-online-"));
    try {
      const plain = join(scratch, "databases");
      mkdirSync(plain, { mode: 0o700 });
      await copyLive(root, plain);
      const name =
        "prism-" +
        new Date().toISOString().replaceAll(":", "-") +
        "-" +
        randomUUID();
      const pending = join(store, ".pending-" + name);
      await encryptBackup(plain, pending, key);
      const restored = await decryptBackup(
        pending,
        join(scratch, "verification"),
        key,
      );
      renameSync(pending, join(store, name));
      return {
        archive: name,
        databases: restored.length,
        verified: true,
        consistency: "per-database",
      };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  } finally {
    lock.close();
  }
}
