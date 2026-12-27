// The workloads of check_performance.mjs. Only made-up records, and no provider is contacted.
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Starts a server of this repository and waits for its first answer. */
async function start(file, port, path, env) {
  const began = performance.now();
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, ...env },
    stdio: "ignore",
  });
  const ended = new Promise((done) => child.once("exit", done));
  for (;;) {
    if (child.exitCode !== null) throw new Error(`${file} did not start`);
    const answer = await fetch(`http://127.0.0.1:${port}${path}`).catch(
      () => null,
    );
    if (answer?.ok) break;
    await new Promise((done) => setTimeout(done, 5));
  }
  const took = performance.now() - began;
  return {
    took,
    stop: () => {
      child.kill();
      return ended;
    },
  };
}
const folder = () => mkdtempSync(join(tmpdir(), "performance-"));
const remove = (path) => rmSync(path, { recursive: true, force: true });
const PORT = 14388;
const TOKEN = "performance-test-token-for-regression";
const RECORDS = 20000;

/** A workspace with three products and a year of sales and costs. */
async function workspace() {
  const { migrate } = await import("../database.js");
  const { insertRecord } = await import("../records.js");
  const path = folder();
  const db = new DatabaseSync(join(path, "prism.sqlite"));
  migrate(db);
  const products = ["relish", "votic", "spectra"];
  for (const id of products)
    db.prepare("INSERT OR IGNORE INTO products VALUES (?,?)").run(id, id);
  db.exec("BEGIN");
  for (let i = 0; i < RECORDS; i++) {
    const day = new Date(Date.UTC(2025, 0, 1 + (i % 360)));
    const sale = i % 4 !== 0;
    insertRecord(db, {
      product: products[i % 3],
      kind: sale ? "revenue" : "expense",
      category: sale ? "subscription" : "hosting",
      date: day.toISOString().slice(0, 10),
      original: 100 + (i % 900),
      description: "Made-up record " + i,
    });
  }
  db.exec("COMMIT");
  db.close();
  return path;
}
const serve = (path) =>
  start("server.js", PORT, "/", {
    PORT: String(PORT),
    PRISM_TOKEN: TOKEN,
    PRISM_DATA_DIR: path,
  });
const read = (path) => async () => {
  const began = performance.now();
  const answer = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    headers: { authorization: "Bearer " + TOKEN },
  });
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
  await answer.arrayBuffer();
  return performance.now() - began;
};
const loads = (path) => async () => {
  const data = await workspace();
  const server = await serve(data);
  return {
    once: read(path),
    close: async () => {
      await server.stop();
      remove(data);
    },
  };
};
const data = "3 products, 20,000 made-up records over 360 days";

export const workloads = [
  {
    name: "Prism starts and answers",
    capability: "PRISM-ACCESS-001",
    data,
    unit: "ms",
    method: "Start server.js and wait for its first page",
    repeats: 12,
    prepare: async () => {
      const path = await workspace();
      return {
        once: async () => {
          const server = await serve(path);
          await server.stop();
          return server.took;
        },
        close: () => remove(path),
      };
    },
  },
  {
    name: "Home loads its records",
    capability: "PRISM-PRODUCT-001",
    data,
    unit: "ms",
    method: "GET /api/state over HTTP, whole answer read",
    repeats: 20,
    warm: 3,
    prepare: loads("/api/state"),
  },
  {
    name: "The profit report loads",
    capability: "PRISM-PROFIT-001",
    data,
    unit: "ms",
    method: "GET /api/performance for one month over HTTP, whole answer read",
    repeats: 20,
    warm: 3,
    prepare: loads("/api/performance?month=2025-06"),
  },
];
