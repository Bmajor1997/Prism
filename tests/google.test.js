import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, createHash } from "node:crypto";
import { migrate } from "../database.js";
import { startGoogle, finishGoogle } from "../google.js";
import { directory, syncNext, changeAccount } from "../directory.js";

const key = randomBytes(32).toString("hex"),
  session = "cookie-digest",
  redirect = "https://prism.example/google/return";
const input = {
  client: "example-123.apps.googleusercontent.com",
  clientSecret: "test-only-client-secret",
  label: "Business",
};
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const url = new URL(startGoogle(key, session, redirect, input));
  const callback = { state: url.searchParams.get("state"), code: "fake-code" };
  return { db, url, callback };
}
const tokens = {
  token_type: "Bearer",
  scope: "https://www.googleapis.com/auth/firebase.readonly",
  access_token: "test-only-access-token",
  refresh_token: "test-only-refresh-token",
  expires_in: 60,
};
test("authorization binds state, redirect and browser session, exchanges PKCE once and renews before discovery", async () => {
  const { db, url, callback } = setup();
  assert.equal(url.origin, "https://accounts.google.com");
  assert.ok(!url.href.includes(input.clientSecret));
  let calls = 0;
  const request = async (endpoint, opts) => {
    calls++;
    assert.equal(endpoint, "https://oauth2.googleapis.com/token");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.body.get("client_secret"), input.clientSecret);
    assert.equal(
      createHash("sha256")
        .update(opts.body.get("code_verifier"))
        .digest("base64url"),
      url.searchParams.get("code_challenge"),
    );
    return Response.json(tokens);
  };
  for (const [identity, target, args] of [
    ["other", redirect, callback],
    [session, redirect + "x", callback],
    [session, redirect, { ...callback, state: "wrong" }],
  ]) {
    await assert.rejects(
      finishGoogle(db, key, identity, target, args, () => true, request),
    );
  }
  assert.equal(calls, 0);
  const finish = () =>
    finishGoogle(db, key, session, redirect, callback, () => true, request);
  await finish();
  await assert.rejects(finish());
  assert.equal(calls, 1);
  let refreshed = 0;
  await syncNext(db, key, {
    request: async (endpoint, opts) => {
      if (endpoint.includes("oauth2.")) {
        refreshed++;
        assert.equal(opts.body.get("refresh_token"), tokens.refresh_token);
        return Response.json({
          ...tokens,
          refresh_token: undefined,
          access_token: "test-fresh-access-value",
          expires_in: 3600,
        });
      }
      assert.equal(new URL(endpoint).hostname, "firebase.googleapis.com");
      assert.equal(
        opts.headers.Authorization,
        "Bearer test-fresh-access-value",
      );
      return Response.json({
        results: [{ projectId: "demo-project", state: "ACTIVE" }],
      });
    },
  });
  assert.equal(refreshed, 1);
  const [account] = directory(db, key).accounts;
  assert.equal(account.resources[0].resource, "demo-project");
  for (const value of [
    input.clientSecret,
    tokens.refresh_token,
    tokens.access_token,
    "test-fresh-access-value",
  ]) {
    assert.ok(!JSON.stringify(account).includes(value));
    assert.ok(
      !db
        .prepare("SELECT credential FROM provider_accounts")
        .get()
        .credential.includes(value),
    );
  }
  assert.throws(() =>
    changeAccount(db, key, {
      ...account,
      action: "rotate",
      secret: "invalid-replacement",
    }),
  );
  changeAccount(db, key, { ...account, action: "disconnect" });
  assert.equal(directory(db, key).accounts.length, 0);
  db.close();
});
test("expired state, missing scope, absent refresh token and revoked sessions never persist accounts", async () => {
  for (const mode of ["expired", "scope", "refresh", "revoked", "outage"]) {
    const { db, callback } = setup();
    let called = false;
    await assert.rejects(
      finishGoogle(
        db,
        key,
        session,
        redirect,
        callback,
        () => mode !== "revoked",
        async () => {
          called = true;
          if (mode === "outage") return new Response("", { status: 503 });
          return Response.json({
            ...tokens,
            scope: mode === "scope" ? "email" : tokens.scope,
            refresh_token:
              mode === "refresh" ? undefined : tokens.refresh_token,
          });
        },
        Date.now() + (mode === "expired" ? 610000 : 0),
      ),
    );
    assert.equal(called, mode !== "expired");
    assert.deepEqual(directory(db, key).accounts, []);
    db.close();
  }
});
