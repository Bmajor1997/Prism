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
test("shell assets stay within the mobile transfer budget", () => {
  const sizes = readdirSync("public")
    .filter((file) => /\.(js|html|svg|css)$/.test(file))
    .map((file) => gzipSync(readFileSync(join("public", file))).length);
  assert.ok(sizes.reduce((a, b) => a + b, 0) < 64 * 1024);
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
