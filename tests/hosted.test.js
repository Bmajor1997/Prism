import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { seal, unseal } from "../security.js";
import { migrate } from "../database.js";
import { ingest, report } from "../revenuecat.js";
/** A port nothing uses. The mutation checks run copies of this file at the same time. */
async function free_port() {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}
test("vault binds ciphertext to context and rejects altered keys", () => {
  const key = "ab".repeat(32);
  const sealed = seal("private", key, "tenant-a");
  assert.ok(!sealed.includes("private"));
  assert.equal(unseal(sealed, key, "tenant-a"), "private");
  assert.throws(() => unseal(sealed, key, "tenant-b"));
  assert.throws(() => unseal(sealed, "cd".repeat(32), "tenant-a"));
});
test("RevenueCat ledger deduplicates events and transactions, separates refunds and excludes sandbox", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("p", "Product");
  const event = {
    id: "e",
    app_id: "app",
    environment: "PRODUCTION",
    type: "INITIAL_PURCHASE",
    transaction_id: "t",
    price: 12.34,
    purchased_at_ms: Date.UTC(2026, 11, 1),
  };
  ingest(db, "p", event);
  ingest(db, "p", event);
  ingest(db, "p", { ...event, id: "duplicate" });
  ingest(db, "p", { ...event, id: "sandbox", environment: "SANDBOX" });
  ingest(db, "p", {
    ...event,
    id: "refund",
    price: -12.34,
    type: "CANCELLATION",
    cancel_reason: "CUSTOMER_SUPPORT",
    event_timestamp_ms: Date.UTC(2026, 11, 2),
  });
  assert.deepEqual(report(db, "2026-12", "p").monthly, {
    gross: 1234,
    refunds: 1234,
    net: 0,
  });
  assert.equal(report(db, "2026-12", "other").rows.length, 0);
  db.close();
});
test("hosted accounts isolate every business database, revoke sessions on recovery and authenticate webhooks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "prism-hosted-"));
  const key = "ab".repeat(32);
  const port = await free_port();
  const child = spawn(process.execPath, ["tests/server-child.js"], {
    env: {
      ...process.env,
      PRISM_MODE: "hosted",
      PRISM_ORIGIN: "https://prism.example",
      PRISM_VAULT_KEY: key,
      PRISM_REGISTRATION_KEY: "test-registration-invite",
      PRISM_DATA_DIR: dir,
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("startup timeout")), 10000);
      child.stdout.once("data", () => {
        clearTimeout(timer);
        resolve();
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(Error("server exited"));
      });
    });
    const request = (path, body, cookie, extra = {}) =>
      fetch(`http://127.0.0.1:${port}` + path, {
        method: body ? "POST" : "GET",
        headers: {
          Origin: "https://prism.example",
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
          ...extra,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    const register = async (email) => {
      const r = await request("/api/auth/register", {
        email,
        password: "a-secure-test-password",
        invite: "test-registration-invite",
      });
      assert.equal(r.status, 201);
      return (await r.json()).recovery;
    };
    const recovery = await register("a@example.com");
    await register("b@example.com");
    const login = async (email) => {
      const r = await request("/api/auth/login", {
        email,
        password: "a-secure-test-password",
      });
      assert.equal(r.status, 200);
      assert.match(r.headers.get("set-cookie"), /Secure/);
      return r.headers.get("set-cookie").split(";")[0];
    };
    const a = await login("a@example.com"),
      b = await login("b@example.com");
    assert.equal((await request("/api/state")).status, 401);
    assert.equal(
      (await (await request("/api/state", null, a)).json()).profile,
      "a",
    );
    const other = await login("a@example.com");
    const revoke = "/api/sessions/revoke-others";
    assert.equal(
      (await request(revoke, {}, a, { Origin: "https://other.invalid" }))
        .status,
      403,
    );
    assert.equal((await request("/api/state", null, other)).status, 200);
    assert.deepEqual(await (await request(revoke, {}, a)).json(), {
      revoked: 1,
    });
    assert.equal((await request("/api/state", null, other)).status, 401);
    assert.equal((await request("/api/state", null, b)).status, 200);
    assert.deepEqual(await (await request(revoke, {}, a)).json(), {
      revoked: 0,
    });
    const client = {
      client: "example-123.apps.googleusercontent.com",
      clientSecret: "mock-secret-for-google",
      label: "Testing",
    };
    const started = await request("/api/google/start", client, a);
    assert.equal(started.status, 200);
    const authURL = new URL((await started.json()).url);
    assert.equal(
      authURL.searchParams.get("redirect_uri"),
      "https://prism.example/google/return",
    );
    assert.equal(
      (
        await request(
          "/api/google/finish",
          { state: authURL.searchParams.get("state"), code: "invalid" },
          b,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await request("/api/google/start", client, a, {
          Origin: "https://other.example",
        })
      ).status,
      403,
    );
    const accountPath = "/api/provider-account";
    const token = "test-only-directory-token";
    const result = await request(
      accountPath,
      {
        action: "connect",
        provider: "github",
        label: "Workspace A",
        secret: token,
        minutes: "60",
      },
      a,
    );
    assert.equal(result.status, 201);
    let connection;
    for (let i = 0; i < 40; i++) {
      const payload = await (await request("/api/state", null, a)).text();
      assert.ok(!payload.includes(token));
      connection = JSON.parse(payload).directory.accounts[0];
      if (connection?.last_success) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(connection.resources[0].name, "fixture/private");
    assert.equal(
      (await (await request("/api/state", null, b)).json()).directory.accounts
        .length,
      0,
    );
    assert.equal(
      (
        await request(
          accountPath,
          {
            action: "disconnect",
            id: connection.id,
            revision: connection.revision,
          },
          b,
        )
      ).status,
      400,
    );
    assert.equal(
      (await (await request("/api/state", null, a)).json()).directory.accounts
        .length,
      1,
    );
    const product = await (
      await request("/api/products", { name: "Private A" }, a)
    ).json();
    assert.equal(
      (await (await request("/api/state", null, b)).json()).products.length,
      0,
    );
    assert.equal(
      (
        await request(
          "/api/entries",
          {
            product: product.id,
            kind: "revenue",
            cents: 100,
            date: "2026-12-01",
          },
          b,
        )
      ).status,
      400,
    );
    const secret = "test-webhook-authorization-value-long-enough";
    const connected = await request(
      "/api/integrations/revenuecat",
      { product: product.id, app: "app-a", secret },
      a,
    );
    assert.equal(connected.status, 201);
    const endpoint = (await connected.json()).webhook;
    const event = {
      id: "event1",
      app_id: "app-a",
      environment: "PRODUCTION",
      type: "INITIAL_PURCHASE",
      transaction_id: "transaction1",
      price: 10,
      purchased_at_ms: Date.UTC(2026, 11, 1),
    };
    assert.equal(
      (await request(endpoint, { event }, null, { Authorization: "wrong" }))
        .status,
      401,
    );
    assert.equal(
      (await request(endpoint, { event }, null, { Authorization: secret }))
        .status,
      200,
    );
    assert.equal(
      (await request(endpoint, { event }, null, { Authorization: secret }))
        .status,
      200,
    );
    assert.equal(
      (await (await request("/api/report?month=2026-12", null, a)).json())
        .monthly.gross,
      1000,
    );
    assert.equal(
      (await (await request("/api/report?month=2026-12", null, b)).json()).rows
        .length,
      0,
    );
    const recovered = await request("/api/auth/recover", {
      email: "a@example.com",
      password: "a-new-secure-password",
      recovery,
    });
    assert.equal(recovered.status, 200);
    assert.equal((await request("/api/state", null, a)).status, 401);
    assert.equal(
      (
        await request("/api/auth/recover", {
          email: "a@example.com",
          password: "another-secure-password",
          recovery,
        })
      ).status,
      400,
    );
    const stored = new DatabaseSync(dir + "/identity.sqlite");
    assert.ok(
      !stored
        .prepare("SELECT secret FROM connectors")
        .get()
        .secret.includes(secret),
    );
    stored.close();
  } finally {
    if (child.connected) child.disconnect();
    if (child.exitCode === null && !child.signalCode)
      await new Promise((resolve) => child.once("exit", resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
