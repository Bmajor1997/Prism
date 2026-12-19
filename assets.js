import sharp from "sharp";
import { randomUUID } from "node:crypto";
export async function uploadAsset(db, v) {
  if (
    typeof v.name !== "string" ||
    !v.name.trim() ||
    v.name.length > 200 ||
    typeof v.tags !== "string" ||
    v.tags.length > 300 ||
    typeof v.base64 !== "string" ||
    v.base64.length > 2800000 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(v.base64)
  )
    throw Error("Invalid image upload");
  const buffer = Buffer.from(v.base64, "base64");
  if (buffer.length > 2 * 1024 * 1024 || buffer.toString("base64") !== v.base64)
    throw Error("Image must be at most 2 MiB");
  const input = sharp(buffer, {
    limitInputPixels: 16000000,
    failOn: "warning",
    animated: false,
  });
  const metadata = await input.metadata();
  if (!["png", "jpeg", "webp"].includes(metadata.format) || metadata.pages > 1)
    throw Error("Only static PNG, JPEG and WebP supported");
  const { data, info } = await input
    .rotate()
    .resize(2048, 2048, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 85 })
    .toBuffer({ resolveWithObject: true });
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    const stored = db
      .prepare(
        "SELECT count(*) n,COALESCE(sum(bytes),0) bytes FROM media_assets",
      )
      .get();
    if (stored.n >= 100 || stored.bytes + data.length > 50 * 1024 * 1024)
      throw Error("Tenant asset quota reached");
    db.prepare("INSERT INTO media_assets VALUES (?,?,?,?,?,?,?,?,?)").run(
      id,
      v.product,
      v.name.trim(),
      v.tags,
      info.width,
      info.height,
      data.length,
      data,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return id;
}
export async function assetBytes(db, id, preset) {
  const row = db.prepare("SELECT data FROM media_assets WHERE id=?").get(id);
  if (!row) throw Error("Asset not found");
  const image = Buffer.from(row.data);
  if (!preset || preset === "original") return image;
  const size = {
    square: [1080, 1080],
    portrait: [1080, 1920],
    landscape: [1920, 1080],
  }[preset];
  if (!size) throw Error("Invalid export preset");
  return sharp(image)
    .resize(size[0], size[1], { fit: "cover", position: "centre" })
    .webp({ quality: 85 })
    .toBuffer();
}
