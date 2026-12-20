import {
  mkdirSync,
  openSync,
  closeSync,
  readSync,
  constants,
  readdirSync,
  lstatSync,
  copyFileSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { resolve, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
function hash(path) {
  const digest = createHash("sha256"),
    file = openSync(path, "r"),
    buffer = Buffer.alloc(256 * 1024);
  try {
    for (;;) {
      const bytes = readSync(file, buffer);
      if (!bytes) return digest.digest("hex");
      digest.update(buffer.subarray(0, bytes));
    }
  } finally {
    closeSync(file);
  }
}
function files(root, dir = root) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n),
      s = lstatSync(p);
    if (
      s.isSymbolicLink() ||
      (!s.isDirectory() && !s.isFile()) ||
      n.includes("\\")
    )
      throw Error("Only regular files and directories supported");
    return s.isDirectory()
      ? files(root, p)
      : [relative(root, p).replaceAll("\\", "/")];
  });
}
export function snapshot(source, target) {
  source = resolve(source);
  target = resolve(target);
  if (
    existsSync(target) ||
    target.startsWith(source + "/") ||
    target.startsWith(source + "\\")
  )
    throw Error("Destination must be new and outside source");
  const list = files(source);
  if (list.some((n) => n.endsWith("-wal") || n.endsWith("-journal")))
    throw Error("Stop server and checkpoint databases before backup");
  mkdirSync(resolve(target, ".."), { recursive: true, mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  const manifest = [];
  for (const file of list) {
    if (!file.endsWith(".sqlite")) continue;
    const src = join(source, file);
    const db = new DatabaseSync(src, { readOnly: true });
    try {
      if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
        throw Error("Database corrupt");
    } finally {
      db.close();
    }
    const dest = join(target, file);
    mkdirSync(resolve(dest, ".."), { recursive: true });
    copyFileSync(src, dest, constants.COPYFILE_EXCL);
    manifest.push({ file, sha256: hash(dest) });
  }
  if (!manifest.length) throw Error("No databases");
  writeFileSync(
    join(target, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  return manifest;
}
export function restore(source, target) {
  const manifest = JSON.parse(
    readFileSync(join(source, "manifest.json"), "utf8"),
  );
  if (!Array.isArray(manifest) || !manifest.length)
    throw Error("Invalid manifest");
  const declared = manifest.map((item) => item.file).sort();
  const actual = files(source)
    .filter((n) => n.endsWith(".sqlite"))
    .sort();
  if (JSON.stringify(declared) !== JSON.stringify(actual))
    throw Error("Backup inventory mismatch");
  for (const item of manifest) {
    const p = resolve(source, item.file);
    if (
      !p.startsWith(resolve(source) + "\\") &&
      !p.startsWith(resolve(source) + "/")
    )
      throw Error("Unsafe manifest path");
    if (hash(p) !== item.sha256) throw Error("Backup checksum mismatch");
  }
  return snapshot(source, target);
}
