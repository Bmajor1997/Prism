import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("authenticated API persists records, rejects invalid inputs and enforces product references", async () => {
  const dir = await mkdtemp(join(tmpdir(), "prism-test-"));
  const token = "test-token-for-local-regression-only";
  const child = spawn(process.execPath, ["tests/server-child.js"], {
    env: {
      ...process.env,
      PORT: "14311",
      PRISM_VAULT_KEY: "ac".repeat(32),
      PRISM_TOKEN: token,
      PRISM_DATA_DIR: dir,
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
    const request = (path, body, auth = token, origin) =>
      fetch("http://127.0.0.1:14311" + path, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + auth,
          "Content-Type": "application/json",
          ...(origin ? { Origin: origin } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    for (const path of ["/livez", "/readyz"])
      assert.equal((await request(path, null, "")).status, 204);
    assert.equal((await request("/api/state", null, "wrong")).status, 401);
    assert.equal((await request("/api/auth/login", {})).status, 404);
    const login = await request("/api/session", {});
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const sessionRequest = (path) =>
      fetch("http://127.0.0.1:14311" + path, { headers: { Cookie: cookie } });
    assert.equal((await sessionRequest("/api/state")).status, 200);
    const second = (await request("/api/session", {})).headers
      .get("set-cookie")
      .split(";")[0];
    const endpoint = "http://127.0.0.1:14311/api/sessions/revoke-others";
    assert.equal(
      (
        await request(
          "/api/sessions/revoke-others",
          {},
          token,
          "http://127.0.0.1:14311",
        )
      ).status,
      403,
    );
    const revoke = await fetch(endpoint, {
      method: "POST",
      headers: { Cookie: cookie, Origin: "http://127.0.0.1:14311" },
    });
    assert.deepEqual(await revoke.json(), { revoked: 1 });
    assert.equal(
      (
        await fetch("http://127.0.0.1:14311/api/state", {
          headers: { Cookie: second },
        })
      ).status,
      401,
    );
    assert.equal((await sessionRequest("/api/state")).status, 200);
    const logout = await fetch("http://127.0.0.1:14311/api/logout", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    assert.equal(logout.status, 200);
    assert.equal((await sessionRequest("/api/state")).status, 401);
    const initial = await (await request("/api/state")).json();
    assert.equal(initial.products.length, 3);
    assert.equal(
      (await request("/api/products", { name: "Fourth" })).status,
      201,
    );
    assert.equal(
      (
        await request(
          "/api/products",
          { name: "Blocked" },
          token,
          "https://attacker.invalid",
        )
      ).status,
      403,
    );
    const saved = {
      product: "relish",
      project: "first-project",
      accessToken: "synthetic-google-credential",
    };
    assert.equal((await request("/api/integrations/firebase", saved)).ok, true);
    const snapshot = await (await request("/api/state")).json();
    assert.ok(!JSON.stringify(snapshot).includes(saved.accessToken));
    const [firebase] = snapshot.firebase;
    assert.equal(firebase.project, saved.project);
    assert.ok(!("credential" in firebase));
    const remove = {
      product: saved.product,
      project: saved.project,
      revision: firebase.revision,
      confirm: "disconnect",
    };
    assert.equal(
      (
        await request("/api/integrations/firebase-disconnect", {
          ...remove,
          product: "votic",
        })
      ).status,
      400,
    );
    assert.equal(
      (await request("/api/integrations/firebase-disconnect", remove)).ok,
      true,
    );
    assert.deepEqual((await (await request("/api/state")).json()).firebase, []);
    const entry = {
      product: "relish",
      kind: "revenue",
      cents: 12345,
      date: "2026-12-18",
    };
    assert.equal((await request("/api/entries", entry)).status, 201);
    // The same form sent again, as after a lost answer, is stored once.
    const again = {
      ...entry,
      kind: "expense",
      cents: 100,
      form: "0b5f6f0a-6f7e-4a53-9d0e-0d6a8a7d1c11",
    };
    const ids = [];
    for (let i = 0; i < 2; i++) {
      const answer = await request("/api/entries", again);
      assert.equal(answer.status, 201);
      ids.push((await answer.json()).id);
    }
    assert.deepEqual(ids, [again.form, again.form]);
    const changed = await request("/api/entries", { ...again, cents: 200 });
    assert.equal(changed.status, 400);
    assert.match((await changed.json()).error, /already saved/);
    assert.equal(
      (await request("/api/entries", { ...again, form: "1" })).status,
      400,
    );
    for (const patch of [
      { cents: -1 },
      { cents: 1.5 },
      { product: "missing" },
      { kind: "invalid" },
      { date: "2026-02-30" },
    ])
      assert.equal(
        (await request("/api/entries", { ...entry, ...patch })).status,
        400,
      );
    // A notification is read, and dismissed, through the address the page uses.
    const urgent = await request("/api/feedback/create", {
      product: "relish",
      type: "bug",
      priority: "urgent",
      title: "Checkout fails",
      body: "It stops at the last step.",
      source: "Email",
    });
    assert.ok(urgent.ok);
    const notice = async () =>
      (await (await request("/api/state")).json()).notifications.find((n) =>
        n.title.includes("Checkout fails"),
      );
    const { key, product } = await notice();
    for (const [action, read, dismissed] of [
      ["read", 1, 0],
      ["unread", 0, 0],
      ["dismiss", 0, 1],
    ]) {
      assert.ok(
        (await request("/api/notifications", { key, product, action })).ok,
      );
      const now = await notice();
      assert.deepEqual([now.read, now.dismissed], [read, dismissed]);
    }
    assert.equal(
      (await request("/api/campaigns", { product: "relish", name: "Launch" }))
        .status,
      201,
    );
    const state = await (await request("/api/state")).json();
    assert.deepEqual(
      state.entries.map((e) => e.cents),
      [12345, 100],
    );
    assert.equal(state.campaigns.length, 1);
    const campaign = state.campaigns[0];
    assert.equal(
      (
        await request("/api/campaign-status", {
          id: campaign.id,
          product: campaign.product,
          status: "active",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await request("/api/campaign-status", {
          id: campaign.id,
          product: "votic",
          status: "completed",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request("/api/campaign-status", {
          id: campaign.id,
          product: campaign.product,
          status: "published",
        })
      ).status,
      400,
    );
    assert.equal(
      (await (await request("/api/state")).json()).campaigns[0].status,
      "active",
    );
    const home = await request("/");
    assert.match(
      home.headers.get("content-security-policy"),
      /frame-ancestors 'none'/,
    );
    assert.equal((await request("/server.js")).status, 404);
    let limited;
    for (let i = 0; i < 121; i++) {
      const attempt = await request("/api/no-such-action", {});
      if (attempt.status === 429) {
        limited = attempt;
        break;
      }
      assert.equal(attempt.status, 404);
    }
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    assert.equal((await request("/api/state")).status, 200);
  } finally {
    if (child.connected) child.disconnect();
    if (child.exitCode === null && !child.signalCode)
      await new Promise((resolve) => child.once("exit", resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
