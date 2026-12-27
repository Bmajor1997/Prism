import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clearSession,
  digest,
  equal,
  issueSession,
  passwordHash,
  sessionHandle,
  verify,
} from "../security.js";

const cookie_of = (set) => {
  const headers = {};
  set({ setHeader: (name, value) => (headers[name] = value) });
  return headers["Set-Cookie"];
};

test("equal accepts only the same text and treats nothing as empty", () => {
  assert.equal(equal("token", "token"), true);
  assert.equal(equal("token", "tokem"), false);
  assert.equal(equal("token", "token-longer"), false);
  assert.equal(equal(undefined, undefined), true);
  assert.equal(equal(undefined, "token"), false);
  assert.equal(equal("token", undefined), false);
  assert.equal(equal(undefined, "Stryker was here!"), false);
  assert.equal(equal("Stryker was here!", undefined), false);
});

test("a password has 12 to 256 characters and is kept as a salted hash", async () => {
  const message = { message: "Password must be 12–256 characters" };
  for (const refused of ["a".repeat(11), "a".repeat(257), 123456789012, null])
    await assert.rejects(passwordHash(refused), message);
  // Something with a length is still not text.
  await assert.rejects(passwordHash(Array(12).fill("a")), message);
  const short = "a".repeat(12),
    long = "a".repeat(256);
  const stored = await passwordHash(short);
  assert.match(stored, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.notEqual(await passwordHash(short), stored);
  assert.equal(await verify(short, stored), true);
  assert.equal(await verify("b".repeat(12), stored), false);
  assert.equal(await verify("short", stored), false);
  assert.equal(await verify(long, await passwordHash(long)), true);
  assert.equal(await verify(short, null), false);
  // Weaker or changed hashing would lock out every existing account.
  const kept =
    "00112233445566778899aabbccddeeff:74ecaa94e8e844dfafcff7606fddd564dff27eb57d07b3a133a94a76a79c7fbdfdd7bd9b0d73284e87738e26ecf394140d0fddaed8c1bacbc9ae90cad19c0f30";
  assert.equal(await verify("an-older-password", kept), true);
});

test("a session cookie holds a random handle, and only its digest and end are kept", () => {
  for (const hosted of [false, true]) {
    let kept;
    const before = Date.now();
    const cookie = cookie_of((res) =>
      issueSession(res, hosted, (...values) => (kept = values)),
    );
    const handle = /^prism_session=([0-9a-f]{64});/.exec(cookie)[1];
    assert.equal(
      cookie,
      `prism_session=${handle}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${hosted ? "; Secure" : ""}`,
    );
    assert.equal(kept[0], digest(handle));
    assert.ok(kept[1] >= before + 28800000 && kept[1] <= Date.now() + 28800000);
    assert.equal(
      cookie_of((res) => clearSession(res, hosted)),
      `prism_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${hosted ? "; Secure" : ""}`,
    );
  }
});

test("a handle is read only from one whole session cookie", () => {
  const handle = "0123456789abcdef".repeat(4);
  const read = (cookie) => sessionHandle({ headers: { cookie } });
  assert.equal(read(`prism_session=${handle}`), handle);
  assert.equal(read(`theme=dark;   prism_session=${handle} ; a=b`), handle);
  for (const refused of [
    undefined,
    "",
    "theme=dark",
    `other_prism_session=${handle}`,
    `prism_session=${handle}0`,
    `prism_session=${handle.slice(1)}`,
    `prism_session=x${handle}`,
    `prism_session=${handle.toUpperCase()}`,
    `prism_session=prism_session=${handle}`,
    `prism_session=${handle}; prism_session=${handle}`,
  ])
    assert.equal(read(refused), undefined, refused);
});
