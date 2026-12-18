import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { validDate } from "./domain.js";
const dataDir = process.env.PRISM_DATA_DIR || "data";
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(dataDir + "/prism.sqlite");
db.exec(
  `PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE); CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),kind TEXT CHECK(kind IN ('revenue','expense')) NOT NULL,cents INTEGER NOT NULL CHECK(cents>=0),date TEXT NOT NULL); CREATE TABLE IF NOT EXISTS campaigns(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),name TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'draft');`,
);
for (const name of ["Relish", "Votic", "Spectra"])
  db.prepare("INSERT OR IGNORE INTO products VALUES (?,?)").run(
    name.toLowerCase(),
    name,
  );
const token = process.env.PRISM_TOKEN;
if (!token || token.length < 24)
  throw Error("Set PRISM_TOKEN to at least 24 characters");
const server = http.createServer(async (req, res) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname.startsWith("/api/")) {
      const supplied = Buffer.from(
        (req.headers.authorization || "").replace(/^Bearer /, ""),
      );
      const expected = Buffer.from(token);
      if (
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
      ) {
        res.writeHead(401);
        return res.end("Unauthorized");
      }
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && url.pathname === "/api/state") {
        const products = db.prepare("SELECT * FROM products").all();
        const entries = db.prepare("SELECT * FROM entries").all();
        const campaigns = db.prepare("SELECT * FROM campaigns").all();
        return res.end(JSON.stringify({ products, entries, campaigns }));
      }
      if (req.method === "POST") {
        if (
          req.headers.origin &&
          req.headers.origin !== `http://${req.headers.host}`
        ) {
          res.writeHead(403);
          return res.end("{}");
        }
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 8192) throw Error("Request too large");
        }
        const v = JSON.parse(body);
        const id = randomUUID();
        if (url.pathname === "/api/products") {
          if (
            typeof v.name !== "string" ||
            !v.name.trim() ||
            v.name.length > 80
          )
            throw Error("Invalid product name");
          db.prepare("INSERT INTO products VALUES (?,?)").run(
            id,
            v.name.trim(),
          );
        } else if (url.pathname === "/api/campaigns") {
          if (
            typeof v.name !== "string" ||
            !v.name.trim() ||
            v.name.length > 200
          )
            throw Error("Invalid campaign");
          db.prepare(
            "INSERT INTO campaigns(id,product,name) VALUES (?,?,?)",
          ).run(id, v.product, v.name.trim());
        } else if (url.pathname === "/api/campaign-status") {
          if (!["draft", "active", "completed"].includes(v.status))
            throw Error("Invalid status");
          const changed = db
            .prepare("UPDATE campaigns SET status=? WHERE id=? AND product=?")
            .run(v.status, v.id, v.product);
          if (changed.changes !== 1)
            throw Error("Campaign not found for product");
        } else if (url.pathname === "/api/entries") {
          if (
            !Number.isSafeInteger(v.cents) ||
            v.cents < 0 ||
            !validDate(v.date)
          )
            throw Error("Invalid amount or date");
          db.prepare("INSERT INTO entries VALUES (?,?,?,?,?)").run(
            id,
            v.product,
            v.kind,
            v.cents,
            v.date,
          );
        } else {
          res.writeHead(404);
          return res.end("{}");
        }
        res.writeHead(201);
        return res.end(JSON.stringify({ id }));
      }
      res.writeHead(404);
      return res.end("{}");
    }
    const file = {
      "/": "index.html",
      "/app.js": "app.js",
      "/style.css": "style.css",
    }[url.pathname];
    if (!file) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader(
      "Content-Type",
      file.endsWith("css")
        ? "text/css"
        : file.endsWith("js")
          ? "text/javascript"
          : "text/html",
    );
    res.end(readFileSync("public/" + file));
  } catch (e) {
    res.writeHead(400);
    res.end(
      JSON.stringify({
        error: "Invalid request. Check values and product association.",
      }),
    );
  }
});
server.listen(Number(process.env.PORT || 4310), "127.0.0.1", () =>
  console.log("Prism ready"),
);
process.on("SIGTERM", () =>
  server.close(() => {
    db.close();
    process.exit(0);
  }),
);
