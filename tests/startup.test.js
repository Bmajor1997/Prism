import { test } from "node:test";
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import {
  mkdtempSync,
  existsSync,
  rmSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";

test("production refuses unsafe configuration before migrations and redacts input", () => {
  const root = mkdtempSync(join(tmpdir(), "prism-startup-"));
  try {
    const dir = join(root, "workspace");
    for (const override of [
      { PRISM_MODE: "local" },
      { PRISM_MODE: "hostde" },
      { PRISM_ORIGIN: "http://prism.invalid" },
      { PRISM_ORIGIN: "https://user:never-print@prism.invalid" },
      { PRISM_ORIGIN: "https://prism.invalid/subpath" },
      { PRISM_VAULT_KEY: "never-print" },
      { PORT: "70000" },
    ]) {
      const result = spawnSync(process.execPath, ["server.js"], {
        timeout: 4000,
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_ENV: "production",
          PRISM_MODE: "hosted",
          PRISM_ORIGIN: "https://prism.invalid",
          PRISM_VAULT_KEY: "cd".repeat(32),
          PRISM_DATA_DIR: dir,
          ...override,
        },
      });
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /Invalid Prism mode|Hosted mode requires|Invalid port/,
      );
      assert.doesNotMatch(result.stderr, /never-print/);
      assert.equal(existsSync(dir), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
// Modules loaded only when their tab opens are budgeted separately.
const deferred = [
  "editor.js",
  "handoff.js",
  "insight.js",
  "insight.css",
  "blocks.js",
  "charts.js",
  "format.js",
  "forms.js",
  "simulate.js",
  "boards.js",
  "links.js",
  "outbox.js",
  "calendar.js",
  "simulator.js",
];
test("shell assets stay within the mobile transfer budget", () => {
  const size = (file) => gzipSync(readFileSync(join("public", file))).length;
  const files = readdirSync("public").filter((file) =>
    /\.(js|html|svg|css)$/.test(file),
  );
  const shell = files.filter((file) => !deferred.includes(file));
  assert.ok(shell.reduce((n, file) => n + size(file), 0) < 58 * 1024);
  const sources = shell.map((file) => readFileSync(join("public", file)));
  for (const file of deferred) {
    assert.ok(size(file) < 10 * 1024);
    assert.ok(!sources.some((s) => s.includes(`from "./${file}"`)));
  }
});
test("the container image includes every server module", () => {
  const image = readFileSync("Dockerfile", "utf8");
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const [, next] of source.matchAll(/from "\.\/([\w-]+\.js)"/g))
      visit(next);
  };
  visit("server.js");
  assert.deepEqual(
    [...seen].filter((file) => !image.includes(" " + file + " ")),
    [],
  );
});
test("shutdown completes while a proxy holds an unused connection", async () => {
  const root = mkdtempSync(join(tmpdir(), "prism-stop-"));
  const child = fork("tests/server-child.js", {
    silent: true,
    env: {
      ...process.env,
      PORT: "14377",
      PRISM_MODE: "local",
      PRISM_TOKEN: "test-only-shutdown-token-value",
      PRISM_DATA_DIR: root,
    },
  });
  let socket;
  try {
    await once(child.stdout, "data");
    socket = connect(14377, "127.0.0.1");
    socket.on("error", () => {});
    await once(socket, "connect");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const exit = once(child, "exit", { signal: AbortSignal.timeout(9000) });
    child.disconnect();
    assert.deepEqual(await exit, [0, null]);
  } finally {
    socket?.destroy();
    child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
});
