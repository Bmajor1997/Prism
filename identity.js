import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import { digest, equal, passwordHash, verify } from "./security.js";
export function identity(directory, hosted) {
  const db = new DatabaseSync(directory + "/identity.sqlite");
  db.exec(
    `CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,recovery TEXT NOT NULL);CREATE TABLE IF NOT EXISTS login_sessions(hash TEXT PRIMARY KEY,user TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS connectors(id TEXT PRIMARY KEY,tenant TEXT NOT NULL,product TEXT NOT NULL,secret TEXT NOT NULL,app TEXT NOT NULL,UNIQUE(tenant,product));PRAGMA foreign_keys=ON;`,
  );
  const attempts = new Map();
  const cookie = (res, value, age) =>
    res.setHeader(
      "Set-Cookie",
      `prism_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${hosted ? "; Secure" : ""}`,
    );
  return {
    db,
    tenant(req) {
      const value = req.headers.cookie?.match(
        /(?:^|; )prism_session=([a-f0-9]{64})(?:;|$)/,
      )?.[1];
      return value
        ? db
            .prepare(
              "SELECT user FROM login_sessions WHERE hash=? AND expires>?",
            )
            .get(digest(value), Date.now())?.user
        : null;
    },
    async handle(req, res, path, body) {
      if (
        ![
          "/api/auth/register",
          "/api/auth/login",
          "/api/auth/recover",
          "/api/auth/logout",
        ].includes(path)
      )
        return false;
      if (path === "/api/auth/logout") {
        const value = req.headers.cookie?.match(
          /prism_session=([a-f0-9]{64})/,
        )?.[1];
        if (value)
          db.prepare("DELETE FROM login_sessions WHERE hash=?").run(
            digest(value),
          );
        cookie(res, "", 0);
        res.end("{}");
        return true;
      }
      const ip = req.socket.remoteAddress;
      const bucket = attempts.get(ip) || { n: 0, end: Date.now() + 60000 };
      if (bucket.end < Date.now()) {
        bucket.n = 0;
        bucket.end = Date.now() + 60000;
      }
      attempts.set(ip, bucket);
      if (++bucket.n > 10) {
        res.writeHead(429);
        res.end("{}");
        return true;
      }
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254)
        throw Error("Invalid account");
      if (path === "/api/auth/register") {
        if (
          !process.env.PRISM_REGISTRATION_KEY ||
          !equal(body.invite, process.env.PRISM_REGISTRATION_KEY)
        )
          throw Error("Registration unavailable");
        const id = randomUUID(),
          recovery = randomBytes(32).toString("hex");
        const hash = await passwordHash(body.password);
        db.prepare("INSERT INTO users VALUES (?,?,?,?)").run(
          id,
          email,
          hash,
          digest(recovery),
        );
        res.writeHead(201);
        res.end(JSON.stringify({ recovery }));
        return true;
      }
      const user = db.prepare("SELECT * FROM users WHERE email=?").get(email);
      if (path === "/api/auth/recover") {
        if (!user || !equal(digest(String(body.recovery || "")), user.recovery))
          throw Error("Invalid account");
        const hash = await passwordHash(body.password);
        const recovery = randomBytes(32).toString("hex");
        db.exec("BEGIN IMMEDIATE");
        try {
          const changed = db
            .prepare(
              "UPDATE users SET password=?,recovery=? WHERE id=? AND recovery=?",
            )
            .run(hash, digest(recovery), user.id, user.recovery);
          if (changed.changes !== 1) throw Error("Recovery code already used");
          db.prepare("DELETE FROM login_sessions WHERE user=?").run(user.id);
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
        res.end(JSON.stringify({ recovery }));
        return true;
      }
      const dummy = "00000000000000000000000000000000:" + "0".repeat(128);
      const valid = await verify(body.password, user?.password || dummy);
      if (!user || !valid) {
        res.writeHead(401);
        res.end("{}");
        return true;
      }
      if (
        db.prepare("SELECT password FROM users WHERE id=?").get(user.id)
          ?.password !== user.password
      )
        throw Error("Account changed; sign in again");
      const secret = randomBytes(32).toString("hex");
      db.prepare("DELETE FROM login_sessions WHERE expires<?").run(Date.now());
      db.prepare("INSERT INTO login_sessions VALUES (?,?,?)").run(
        digest(secret),
        user.id,
        Date.now() + 8 * 3600000,
      );
      cookie(res, secret, 28800);
      res.end("{}");
      return true;
    },
  };
}
