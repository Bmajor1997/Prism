import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  realpathSync,
  statfsSync,
  createReadStream,
  createWriteStream,
} from "node:fs";
import {
  resolve,
  join,
  relative,
  dirname,
  basename,
  isAbsolute,
} from "node:path";
import { tmpdir } from "node:os";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { snapshot, restore } from "./backup.js";
import { seal, unseal } from "./security.js";
const context = "prism.offline.v1";
const validName = (name) =>
  typeof name === "string" &&
  /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.sqlite$/.test(name);

function destination(source, target) {
  const root = realpathSync(source);
  if (lstatSync(source).isSymbolicLink())
    throw Error("Use the actual source directory");
  const path = resolve(
    realpathSync(dirname(resolve(target))),
    basename(resolve(target)),
  );
  const diff = relative(root, path);
  if (
    !diff ||
    (!isAbsolute(diff) && !diff.startsWith("../") && !diff.startsWith("..\\"))
  )
    throw Error("Choose a new destination outside the source");
  return path;
}
function regular(path) {
  const info = lstatSync(path);
  if (!info.isFile()) throw Error("Expected a regular file");
  return info.size;
}
function validKey(key) {
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key))
    throw Error("A separate 32-byte hexadecimal backup key is required");
}
function capacity(path, bytes) {
  const { bavail, bsize } = statfsSync(path);
  if (bavail * bsize < bytes + 8 * 1024 * 1024)
    throw Error("Insufficient free space");
}
const output = (file) => createWriteStream(file, { mode: 0o600, flags: "wx" });

export async function encryptBackup(source, target, key) {
  validKey(key);
  target = destination(source, target);
  const stage = mkdtempSync(join(tmpdir(), "prism-snapshot-"));
  try {
    const rows = snapshot(source, join(stage, "plain"));
    const dataKey = randomBytes(32);
    const entries = [];
    const size = rows.reduce(
      (sum, row) => sum + regular(join(stage, "plain", row.file)),
      0,
    );
    capacity(dirname(target), size);
    mkdirSync(target, { mode: 0o700 });
    for (const [index, row] of rows.entries()) {
      if (!validName(row.file)) throw Error("Unsupported database name");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
      cipher.setAAD(Buffer.from(context + "/" + row.file));
      await pipeline(
        createReadStream(join(stage, "plain", row.file)),
        cipher,
        output(join(target, index + ".bin")),
      );
      entries.push({
        ...row,
        iv: iv.toString("hex"),
        tag: cipher.getAuthTag().toString("hex"),
      });
    }
    const manifest = seal(
      JSON.stringify({ entries, key: dataKey.toString("hex") }),
      key,
      context,
    );
    if (manifest.length > 8 * 1024 * 1024) throw Error("Inventory too large");
    writeFileSync(join(target, "prism.v1"), manifest, {
      mode: 0o600,
      flag: "wx",
    });
    return rows;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function decryptBackup(source, target, key) {
  validKey(key);
  target = destination(source, target);
  const manifest = join(source, "prism.v1");
  if (regular(manifest) > 8 * 1024 * 1024) throw Error("Inventory too large");
  const encoded = readFileSync(manifest, "utf8");
  const parts = encoded.split(".");
  if (
    parts.length !== 3 ||
    Buffer.from(parts[0], "base64").length !== 12 ||
    Buffer.from(parts[1], "base64").length !== 16
  )
    throw Error("Invalid envelope");
  const data = JSON.parse(unseal(encoded, key, context));
  validKey(data.key);
  const entries = data.entries;
  if (
    !Array.isArray(entries) ||
    !entries.length ||
    entries.length + 1 !== readdirSync(source).length
  )
    throw Error("Invalid inventory");
  const size = entries.reduce((sum, entry, index) => {
    if (
      !validName(entry.file) ||
      !/^[a-f0-9]{32}$/.test(entry.tag) ||
      !/^[a-f0-9]{24}$/.test(entry.iv)
    )
      throw Error("Invalid entry");
    return sum + regular(join(source, index + ".bin"));
  }, 0);
  capacity(tmpdir(), size);
  capacity(dirname(target), size);
  const stage = mkdtempSync(join(tmpdir(), "prism-decrypt-"));
  try {
    for (const [index, entry] of entries.entries()) {
      const path = join(stage, entry.file);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const decipher = createDecipheriv(
        "aes-256-gcm",
        Buffer.from(data.key, "hex"),
        Buffer.from(entry.iv, "hex"),
      );
      decipher.setAAD(Buffer.from(context + "/" + entry.file));
      decipher.setAuthTag(Buffer.from(entry.tag, "hex"));
      await pipeline(
        createReadStream(join(source, index + ".bin")),
        decipher,
        output(path),
      );
    }
    writeFileSync(
      join(stage, "manifest.json"),
      JSON.stringify(entries.map(({ file, sha256 }) => ({ file, sha256 }))),
      { mode: 0o600 },
    );
    return restore(stage, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
