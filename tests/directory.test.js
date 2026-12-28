import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { migrate } from "../database.js";
import { changeAccount, directory, syncNext } from "../directory.js";
const key = randomBytes(32).toString("hex"),
  secret = "test-only-directory-token";
const connect = {
  action: "connect",
  provider: "github",
  secret,
  label: "Tools",
  minutes: 60,
};
function setup(provider = "github", file = ":memory:") {
  const db = new DatabaseSync(file);
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','First'),('b','Second')");
  changeAccount(db, key, { ...connect, provider });
  return db;
}
const repo = { id: 23, full_name: "example/private", private: true };
const current = (db) => directory(db, key).accounts[0];
test("read-only paginated discovery never forwards credentials to pagination links", async () => {
  const db = setup();
  let pages = 0;
  await syncNext(db, key, {
    request: async (url, options) => {
      assert.equal(new URL(url).hostname, "api.github.com");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer " + secret);
      pages++;
      return Response.json([repo], {
        headers:
          pages === 1
            ? { link: '<https://example.invalid>; rel="next"' }
            : { "x-ratelimit-remaining": "3" },
      });
    },
  });
  assert.equal(pages, 2);
  const a = current(db);
  assert.equal(a.remaining, 3);
  assert.equal(a.resources.length, 1);
  assert.equal(JSON.stringify(directory(db, key)).includes(secret), false);
  assert.equal(
    db
      .prepare("SELECT credential FROM provider_accounts")
      .get()
      .credential.includes(secret),
    false,
  );
  for (const scope of ["a", "b", "", "a"])
    changeAccount(db, key, { ...a, action: "map", scope, resource: "23" });
  assert.equal(current(db).mappings.length, 3);
  assert.throws(() =>
    changeAccount(db, key, {
      ...a,
      action: "map",
      scope: "other",
      resource: "23",
    }),
  );
  assert.throws(() =>
    changeAccount(db, key, {
      ...a,
      action: "map",
      scope: "a",
      resource: "999",
    }),
  );
  assert.throws(() => changeAccount(db, key, { ...a, action: "sync" }));
  changeAccount(db, key, { ...a, action: "disconnect" });
  assert.equal(directory(db, key).accounts.length, 0);
  assert.equal(
    db.prepare("SELECT count(*) n FROM provider_mappings").get().n,
    0,
  );
  db.close();
});
test("active leases serialize workers, stale success and failure cannot affect rotated credentials", async () => {
  for (const status of [200, 401]) {
    const db = setup();
    const a = current(db);
    await syncNext(db, key, {
      request: async () => {
        assert.equal(
          await syncNext(db, key, {
            request: () => {
              throw Error("duplicate");
            },
          }),
          false,
        );
        changeAccount(db, key, {
          ...a,
          action: "rotate",
          secret: "other-directory-token",
        });
        return Response.json([repo], { status });
      },
    });
    assert.equal(current(db).revision, 2);
    assert.equal(current(db).error, null);
    assert.equal(current(db).last_success, null);
    assert.equal(current(db).resources.length, 0);
    assert.throws(() => changeAccount(db, key, { ...a, action: "disconnect" }));
    db.close();
  }
});
test("durable due times survive restart and incomplete responses preserve last good inventory", async () => {
  const root = mkdtempSync(join(tmpdir(), "prism-directory-")),
    file = join(root, "test.sqlite");
  let db = setup("resend", file);
  try {
    db.exec("UPDATE provider_accounts SET lease_until=1,claim='interrupted'");
    db.close();
    db = new DatabaseSync(file);
    migrate(db);
    let now = Date.now() + 100;
    const clock = () => now;
    await syncNext(db, key, {
      clock,
      request: async () =>
        Response.json({
          data: [{ name: "example.invalid", id: "domain", status: "verified" }],
          has_more: false,
        }),
    });
    const previous = current(db);
    assert.equal(previous.resources[0].detail, "Verified domain");
    for (const response of [
      Response.json({ data: "malformed" }),
      new Response(secret, { status: 429 }),
      new Response(secret, { status: 403 }),
      new Response(secret, { status: 503 }),
    ]) {
      now = current(db).due + 1;
      await syncNext(db, key, { clock, request: async () => response });
      assert.deepEqual(current(db).resources, previous.resources);
      assert.equal(current(db).last_success, previous.last_success);
      assert.ok(current(db).due > now);
      assert.ok(current(db).error);
      assert.ok(!JSON.stringify(current(db)).includes(secret));
    }
  } finally {
    db.close();
    rmSync(root, { force: true, recursive: true });
  }
});
test("regional projects stay on their fixed host and missing vault blocks storage", async () => {
  for (const [provider, host] of [
    ["posthog", "us.posthog.com"],
    ["posthogEU", "eu.posthog.com"],
    ["revenuecat", "api.revenuecat.com"],
  ]) {
    const db = setup(provider);
    assert.throws(() => changeAccount(db, null, { ...connect, label: "New" }));
    let count = 0;
    await syncNext(db, key, {
      request: async (url) => {
        assert.equal(new URL(url).hostname, host);
        const rows = [{ id: "proj" + ++count, name: "Project" }];
        const next =
          count === 1
            ? "https://other.invalid/?offset=1&starting_after=proj1"
            : null;
        return Response.json(
          provider === "revenuecat"
            ? { items: rows, next_page: next }
            : { results: rows, next },
        );
      },
    });
    assert.equal(current(db).resources.length, 2);
    db.close();
  }
});

import {
  refreshDirectoryAlerts,
  updateNotification,
} from "../notifications.js";
test("directory alerts follow product mappings, acknowledge once and recur after recovery", async () => {
  const db = setup();
  let time = Date.now() + 1000;
  const run = async (response) => {
    time += 3600001;
    assert.equal(
      await syncNext(db, key, {
        clock: () => time,
        request: async () => response,
      }),
      true,
    );
  };
  const alerts = () => db.prepare("SELECT * FROM notifications").all();
  await run(Response.json([repo]));
  const account = current(db);
  for (const scope of ["", "a"])
    changeAccount(db, key, {
      ...account,
      scope,
      resource: "23",
      action: "map",
    });
  const denied = () => new Response(secret, { status: 401 });
  await run(denied());
  assert.equal(alerts().length, 1);
  const [alert] = alerts();
  assert.equal(alert.product, "a");
  assert.equal(alert.severity, "critical");
  assert.ok(!alert.title.includes(secret));
  updateNotification(db, alert.key, "a", "dismiss");
  await run(denied());
  assert.equal(alerts()[0].dismissed, 1);
  assert.equal(alerts()[0].updated, alert.updated);
  await run(Response.json([repo]));
  assert.equal(alerts()[0].active, 0);
  refreshDirectoryAlerts(db, time + 7200001);
  assert.equal(alerts()[0].dismissed, 0);
  assert.match(alerts()[0].title, /overdue/);
  updateNotification(db, alert.key, "a", "dismiss");
  await run(denied());
  assert.equal(alerts()[0].active, 1);
  assert.equal(alerts()[0].dismissed, 0);
  changeAccount(db, key, {
    ...account,
    action: "unmap",
    scope: "a",
    resource: "23",
  });
  assert.equal(alerts()[0].active, 0);
  db.close();
});

test("cancellation fences delayed provider responses and cannot cancel a newer discovery", async () => {
  const db = setup();
  let now = Date.now() + 1;
  const clock = () => now;
  let finish, signal;
  const first = syncNext(db, key, {
    clock,
    request: async (url, options) => {
      signal = options.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const active = current(db);
  const cancel = { ...active, action: "cancel", run: active.runs[0].id };
  assert.equal(active.runs[0].outcome, "Running");
  changeAccount(db, key, cancel, now);
  assert.ok(signal.aborted);
  finish(Response.json([repo]));
  await first;
  assert.equal(current(db).runs[0].outcome, "Cancelled");
  assert.equal(current(db).resources.length, 0);
  now = current(db).due;
  await syncNext(db, key, {
    clock,
    request: async () => {
      assert.throws(() => changeAccount(db, key, cancel, now));
      return Response.json([repo]);
    },
  });
  assert.equal(current(db).runs[0].items, 1);
  changeAccount(
    db,
    key,
    { ...active, action: "interval", minutes: "360" },
    now,
  );
  assert.equal(current(db).due, now + 360 * 60000);
  assert.throws(() =>
    changeAccount(db, key, { ...active, action: "interval", minutes: 1 }, now),
  );
  db.close();
});
test("reclaim marks old attempts interrupted, bounds redacted history and respects rate limits", async () => {
  const db = setup();
  let now = Date.now() + 1;
  const clock = () => now;
  const old = syncNext(db, key, {
    clock,
    request: async () => {
      now += 61000;
      await syncNext(db, key, {
        clock,
        request: async () => Response.json([repo]),
      });
      return Response.json([]);
    },
  });
  await old;
  assert.deepEqual(
    current(db).runs.map((r) => r.outcome),
    ["Completed", "Interrupted"],
  );
  for (let n = 0; n < 21; n++) {
    now = current(db).due;
    await syncNext(db, key, {
      clock,
      request: async () =>
        new Response(secret, {
          status: 429,
          headers: { "Retry-After": "7200" },
        }),
    });
  }
  const row = current(db);
  assert.equal(row.runs.length, 20);
  assert.equal(row.runs[0].reason, "Rate limited");
  assert.equal(row.due, now + 7200000);
  assert.equal(row.resources.length, 1);
  assert.ok(!JSON.stringify(row).includes(secret));
  assert.throws(() =>
    changeAccount(db, key, { ...row, action: "sync" }, now + 600000),
  );
  changeAccount(
    db,
    key,
    { ...row, action: "rotate", secret: "test-new-directory-key" },
    now,
  );
  assert.deepEqual(current(db).runs, []);
  db.close();
});

test("quota exhaustion between pages honors the reset without committing partial results", async () => {
  const db = setup();
  const now = Date.now();
  const reset = Math.ceil(now / 1000) + 7200;
  let calls = 0;
  await syncNext(db, key, {
    clock: () => now,
    request: async () => {
      calls++;
      return Response.json([repo], {
        headers: {
          link: '<https://api.github.com/user/repos?page=2>; rel="next"',
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
        },
      });
    },
  });
  const account = current(db);
  assert.equal(calls, 1);
  assert.equal(account.remaining, 0);
  assert.equal(account.due, reset * 1000);
  assert.deepEqual(account.resources, []);
  db.close();
});

test("publishing status follows each platform and product", async () => {
  const { otherServices } = await import("../public/connections.js");
  for (const [platform, label] of [
    ["youtube", "YouTube"],
    ["instagram", "Instagram"],
    ["tiktok", "TikTok"],
  ]) {
    const state = {
      products: [
        { id: "a", name: "Alpha" },
        { id: "b", name: "Beta" },
      ],
      social: [{ product: "a", platform, name: "A channel", error: null }],
    };
    const card = (product) =>
      otherServices(state, product)
        .split("<h4>" + label + "</h4>")[1]
        .split("</article>")[0];
    assert.match(card("a"), /Alpha · A channel · .*Connected/);
    assert.match(card("b"), /Disconnected/);
    assert.doesNotMatch(card("b"), /A channel/);
    state.social[0].error = "Reconnect required";
    assert.match(card("a"), /Reconnect required/);
    assert.doesNotMatch(card("a"), /Connected/);
  }
});
