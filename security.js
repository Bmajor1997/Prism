import {
  randomBytes,
  createHash,
  timingSafeEqual,
  scrypt,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { promisify } from "node:util";
const derive = promisify(scrypt);
export const digest = (s) => createHash("sha256").update(s).digest("hex");
export function equal(a, b) {
  const x = Buffer.from(a || ""),
    y = Buffer.from(b || "");
  return x.length === y.length && timingSafeEqual(x, y);
}
export async function passwordHash(
  password,
  salt = randomBytes(16).toString("hex"),
) {
  if (
    typeof password !== "string" ||
    password.length < 12 ||
    password.length > 256
  )
    throw Error("Password must be 12–256 characters");
  const hash = await derive(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 3,
    maxmem: 64 * 1024 * 1024,
  });
  return salt + ":" + hash.toString("hex");
}
export async function verify(password, stored) {
  try {
    return equal(await passwordHash(password, stored.split(":")[0]), stored);
  } catch {
    return false;
  }
}
export function seal(value, key, context) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data]
    .map((b) => b.toString("base64"))
    .join(".");
}
export function unseal(value, key, context) {
  const [iv, tag, data] = value.split(".").map((v) => Buffer.from(v, "base64"));
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString("utf8");
}

// Cookies carry only a random, opaque handle. Never serialize credentials or account
// data. The database sees a separate digest and enforces the lifetime independently.
export function issueSession(res, hosted, persist) {
  const handle = digest(randomBytes(32));
  const lifetime = 8 * 60 * 60;
  persist(digest(handle), Date.now() + lifetime * 1000);
  res.setHeader(
    "Set-Cookie",
    `prism_session=${handle}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${lifetime}${hosted ? "; Secure" : ""}`,
  );
}
export function sessionHandle(req) {
  const cookies = (req.headers.cookie || "")
    .split(";")
    .map((s) => s.trim())
    .filter((c) => c.startsWith("prism_session="));
  if (cookies.length !== 1) return;
  return /^prism_session=([a-f0-9]{64})$/.exec(cookies[0])?.[1];
}
export function clearSession(res, hosted) {
  res.setHeader(
    "Set-Cookie",
    "prism_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" +
      (hosted ? "; Secure" : ""),
  );
}
