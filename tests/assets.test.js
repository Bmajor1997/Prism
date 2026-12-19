import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { uploadAsset, assetBytes } from "../assets.js";
test("asset uploads decode, strip metadata and export bounded presets while rejecting active/malformed content", async () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  const input = await sharp({
    create: { width: 20, height: 10, channels: 3, background: "#216857" },
  })
    .png()
    .toBuffer();
  const v = {
    product: "a",
    name: "Brand asset",
    tags: "launch",
    base64: input.toString("base64"),
  };
  const id = await uploadAsset(db, v);
  const metadata = await sharp(await assetBytes(db, id)).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.width, 20);
  assert.equal(metadata.exif, undefined);
  const square = await sharp(await assetBytes(db, id, "square")).metadata();
  assert.equal(square.width, 1080);
  assert.equal(square.height, 1080);
  await assert.rejects(
    uploadAsset(db, {
      ...v,
      base64: Buffer.from('<svg onload="alert(1)"></svg>').toString("base64"),
    }),
  );
  await assert.rejects(uploadAsset(db, { ...v, base64: "not base64" }));
  await assert.rejects(assetBytes(db, "other"));
  await assert.rejects(assetBytes(db, id, "invalid"));
  db.close();
});
