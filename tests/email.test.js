import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { seal } from "../security.js";
import {
  addContact,
  importContacts,
  saveEmailTemplate,
  updateConsent,
} from "../audience.js";
import {
  approveEmail,
  eligible,
  eraseContact,
  receiveEvent,
  reference,
  resolveReference,
  saveEmail,
  saveHook,
  saveSender,
  sendDueEmail,
  stopEmail,
  unsubscribe,
} from "../email.js";
import { readView } from "../views.js";
const vault = "b".repeat(64);
const options = { enabled: true, origin: "https://prism.example", vault };
const day = 86400000;
const secret =
  "whsec_" + Buffer.from("signing-secret-value").toString("base64");
function setup({ people = 3, ready = true } = {}) {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App'),('b','Other')");
  if (ready) {
    db.prepare(
      "INSERT INTO provider_accounts(id,provider,label,credential,minutes,due) VALUES('r','resend','M',?,60,0)",
    ).run(seal("re_secret", vault, "r:resend"));
    db.exec(
      "INSERT INTO provider_resources VALUES('r','d1','mail.example','',1);INSERT INTO provider_mappings VALUES('r','a','d1')",
    );
    saveSender(db, {
      product: "a",
      name: "App Team",
      address: "hi@mail.example",
      postal: "1 Road, Town",
    });
    saveHook(db, { product: "a", secret }, { vault });
  }
  const template = saveEmailTemplate(db, {
    product: "a",
    name: "News",
    subject: "Hello",
    body: "Hi <b>there</b>",
  });
  for (let i = 0; i < people; i++)
    addContact(db, {
      product: "a",
      email: `p${i}@example.com`,
      name: "",
      tags: i ? "vip" : "",
      status: "subscribed",
      source: "Form",
    });
  addContact(db, {
    product: "a",
    email: "pending@example.com",
    name: "",
    tags: "",
    status: "pending",
    source: "",
  });
  const draft = (extra) => {
    saveEmail(db, {
      product: "a",
      template,
      kind: "campaign",
      days: "0",
      segment: "",
      ...extra,
    });
    return db.prepare("SELECT id FROM emails ORDER BY rowid DESC").get().id;
  };
  return { db, draft };
}
const approve = (db, id, extra) =>
  approveEmail(
    db,
    { product: "a", id, confirm: "send", count: "3", ...extra },
    options,
  );
function mailer(log, respond) {
  let n = 0;
  return async (url, init) => {
    assert.equal(url, "https://api.resend.com/emails");
    log.push({
      key: init.headers["Idempotency-Key"],
      ...JSON.parse(init.body),
    });
    return (
      respond?.(log.length) ??
      new Response(JSON.stringify({ id: "msg-" + ++n }))
    );
  };
}
const send = (db, request, now = Date.now(), extra = {}) =>
  sendDueEmail(
    db,
    null,
    { ...options, ...extra },
    new AbortController().signal,
    { request, clock: () => now, wait: 0 },
  );
const statuses = (db) =>
  db
    .prepare("SELECT status FROM email_deliveries ORDER BY rowid")
    .all()
    .map((r) => r.status);
const contact = (db, email) =>
  db.prepare("SELECT * FROM audience_contacts WHERE email=?").get(email);

test("nothing is sent until the server, sender, consent and approval all allow it", async () => {
  const bare = setup({ ready: false });
  const id = bare.draft();
  assert.throws(
    () =>
      approveEmail(
        bare.db,
        { product: "a", id, confirm: "send", count: 3 },
        {},
      ),
    /switched off/,
  );
  assert.throws(() => approve(bare.db, id), /Save a sender/);
  bare.db.close();
  const { db, draft } = setup();
  const log = [];
  const e = draft();
  await send(db, mailer(log));
  assert.throws(() => approve(db, e, { confirm: undefined }), /Confirm/);
  assert.throws(() => approve(db, e, { count: "4" }), /3$/);
  approve(db, e);
  assert.throws(() => approve(db, e), /Only a draft/);
  await send(db, mailer(log), undefined, { enabled: false });
  assert.equal(log.length, 0);
  await send(db, mailer(log));
  assert.deepEqual(log.map((m) => m.to[0]).sort(), [
    "p0@example.com",
    "p1@example.com",
    "p2@example.com",
  ]);
  assert.ok(
    log.every(
      (m) =>
        m.headers["List-Unsubscribe-Post"] &&
        m.text.includes("1 Road, Town") &&
        !m.html.includes("<b>"),
    ),
  );
  await send(db, mailer(log));
  assert.equal(log.length, 3);
  assert.equal(
    db.prepare("SELECT status FROM emails").get().status,
    "finished",
  );
  db.close();
});

test("consent withdrawn or a sender changed after approval stops delivery", async () => {
  const { db, draft } = setup();
  approve(db, draft());
  unsubscribe(db, contact(db, "p0@example.com").id);
  updateConsent(db, {
    product: "a",
    id: contact(db, "p1@example.com").id,
    status: "unsubscribed",
    source: "Asked",
  });
  const log = [];
  await send(db, mailer(log));
  assert.deepEqual(
    log.map((m) => m.to[0]),
    ["p2@example.com"],
  );
  approve(db, draft(), { count: "1" });
  saveSender(db, {
    product: "a",
    name: "Someone Else",
    address: "hi@mail.example",
    postal: "x",
  });
  await send(db, mailer(log));
  assert.equal(log.length, 1);
  assert.equal(
    db.prepare("SELECT status FROM emails ORDER BY rowid DESC").get().status,
    "stopped",
  );
  const again = draft();
  approve(db, again, { count: "1" });
  assert.match(stopEmail(db, { product: "a", id: again }).message, /1 unsent/);
  await send(db, mailer(log));
  assert.equal(log.length, 1);
  db.close();
});

test("retries reuse one key and stop when the provider would forget it", async () => {
  const { db, draft } = setup({ people: 1 });
  approve(db, draft(), { count: "1" });
  // Read the clock last so the approved message is already due.
  const now = Date.now();
  const log = [];
  await send(
    db,
    mailer(log, () => new Response("", { status: 503 })),
    now,
  );
  await send(db, mailer(log), now + 1000);
  assert.equal(log.length, 1, "waits before retrying");
  await send(
    db,
    async (...args) => {
      await mailer(log)(...args);
      throw Error("connection lost");
    },
    now + 3600000,
  );
  assert.deepEqual(statuses(db), ["queued"]);
  assert.equal(new Set(log.map((m) => m.key)).size, 1);
  await send(db, mailer(log), now + day);
  assert.equal(log.length, 2);
  assert.deepEqual(statuses(db), ["failed"]);
  db.exec(
    `UPDATE email_deliveries SET status='sending',attempt=${now},first_attempt=${now};UPDATE emails SET status='approved'`,
  );
  await send(db, mailer(log), now + 2 * day);
  assert.deepEqual(statuses(db), ["unknown"]);
  assert.equal(log.length, 2);
  db.close();
});

const event = (
  db,
  type,
  data,
  { id = type, at = Date.now(), key = secret, product = "a" } = {},
) => {
  const raw = JSON.stringify({
    type,
    created_at: new Date(at).toISOString(),
    data,
  });
  const stamp = String(Math.floor(at / 1000));
  const mark = createHmac("sha256", Buffer.from(key.slice(6), "base64"))
    .update(`${id}.${stamp}.${raw}`)
    .digest("base64");
  return receiveEvent(
    db,
    product,
    {
      "svix-id": id,
      "svix-timestamp": stamp,
      "svix-signature": "v1,bad v1," + mark,
    },
    raw,
    vault,
  );
};
test("signed events suppress bounces and complaints and ignore forgeries", async () => {
  const { db, draft } = setup();
  approve(db, draft());
  assert.equal(event(db, "email.delivered", { email_id: "msg-1" }), "later");
  await send(db, mailer([]));
  assert.equal(
    event(
      db,
      "email.bounced",
      { email_id: "msg-1" },
      { key: "whsec_" + Buffer.from("other-secret-value").toString("base64") },
    ),
    false,
  );
  assert.equal(
    event(
      db,
      "email.bounced",
      { email_id: "msg-1" },
      { at: Date.now() - 600000 },
    ),
    false,
  );
  assert.equal(
    event(db, "email.bounced", {
      email_id: "msg-1",
      bounce: { type: "Permanent" },
    }),
    true,
  );
  assert.equal(
    event(db, "email.delivered", { email_id: "msg-1" }, { id: "late" }),
    true,
  );
  assert.equal(event(db, "email.complained", { email_id: "msg-2" }), true);
  assert.equal(event(db, "email.opened", { email_id: "msg-3" }), true);
  assert.deepEqual(statuses(db).sort(), ["bounced", "complained", "sent"]);
  assert.equal(eligible(db, "a", "").length, 1);
  // Fresh consent cannot lift a bounce, but can lift an unsubscribe.
  const back = (c) =>
    updateConsent(db, {
      product: "a",
      id: c.id,
      status: "subscribed",
      source: "New form",
    });
  const bounced = db
    .prepare(
      "SELECT c.* FROM audience_contacts c JOIN email_deliveries d ON d.contact=c.id WHERE d.status='bounced'",
    )
    .get();
  back(bounced);
  assert.equal(eligible(db, "a", "").length, 1);
  const good = eligible(db, "a", "")[0];
  unsubscribe(db, good.id);
  assert.equal(eligible(db, "a", "").length, 0);
  back(good);
  assert.equal(eligible(db, "a", "").length, 1);
  const v = readView(
    db,
    new URLSearchParams({ name: "email", month: "2026-03", product: "a" }),
    Date.now(),
    { options, tenant: null },
  );
  for (const t of v.tables)
    for (const r of t.rows) assert.equal(r.length, t.columns.length, t.title);
  assert.ok(
    !JSON.stringify(v).includes("signing-secret") &&
      !JSON.stringify(v).includes("re_secret"),
  );
  db.close();
});

test("welcome and re-engagement contact each eligible person once", async () => {
  const { db, draft } = setup({ people: 1 });
  const now = Date.now();
  const log = [];
  const welcome = draft({ kind: "welcome", days: "2" });
  approve(db, welcome, { count: undefined });
  await send(db, mailer(log), now + 5 * day);
  assert.equal(log.length, 0, "earlier subscribers are not backfilled");
  addContact(db, {
    product: "a",
    email: "new@example.com",
    name: "",
    tags: "",
    status: "subscribed",
    source: "Form",
  });
  db.prepare("UPDATE consent_events SET created=? WHERE contact=?").run(
    new Date(now + 2000).toISOString(),
    contact(db, "new@example.com").id,
  );
  await send(db, mailer(log), now + day);
  assert.equal(log.length, 0);
  await send(db, mailer(log), now + 2 * day + 5000);
  await send(db, mailer(log), now + 3 * day);
  assert.deepEqual(
    log.map((m) => m.to[0]),
    ["new@example.com"],
  );
  const quiet = draft({ kind: "reengage", days: "30" });
  approve(db, quiet, { count: undefined });
  await send(db, mailer(log), now + 60 * day);
  assert.equal(log.length, 1, "no tracking means no inactivity claim");
  db.prepare("UPDATE email_deliveries SET opened=?").run(now + 3 * day);
  await send(db, mailer(log), now + 20 * day);
  assert.equal(log.length, 1);
  await send(db, mailer(log), now + 60 * day);
  await send(db, mailer(log), now + 200 * day);
  assert.equal(log.length, 2);
  assert.throws(() => draft({ kind: "reengage", days: "3" }), /14 days/);
  db.close();
});

test("public links accept only signatures for their own purpose", () => {
  const link = reference(vault, "unsubscribe", "tenant-1", "contact");
  assert.deepEqual(resolveReference(vault, "unsubscribe", link), {
    tenant: "tenant-1",
    id: "contact",
  });
  assert.equal(resolveReference(vault, "webhook", link), null);
  assert.equal(
    resolveReference(
      vault,
      "unsubscribe",
      link.replace("tenant-1", "tenant-2"),
    ),
    null,
  );
  assert.equal(resolveReference(undefined, "unsubscribe", link), null);
  assert.equal(resolveReference(vault, "unsubscribe", "../x.y.z"), null);
});

test("contact imports keep decisions and erasure keeps the opt-out", () => {
  const { db } = setup({ people: 1 });
  unsubscribe(db, contact(db, "p0@example.com").id);
  const csv =
    "email,consent,tags\nP0@example.com,Form 2026,vip\nnew@example.com,Checkout form,vip beta\nmaybe@example.com,,\n";
  assert.match(
    importContacts(db, { product: "a", csv }).message,
    /^2 imported · 1/,
  );
  assert.equal(contact(db, "p0@example.com").status, "unsubscribed");
  assert.equal(contact(db, "maybe@example.com").status, "pending");
  assert.equal(contact(db, "new@example.com").tags, "beta,vip");
  eraseContact(db, {
    product: "a",
    id: contact(db, "p0@example.com").id,
    confirm: "erase",
  });
  assert.ok(
    !JSON.stringify(
      db.prepare("SELECT * FROM email_suppressions").all(),
    ).includes("p0@"),
  );
  importContacts(db, {
    product: "a",
    csv: "email,consent\np0@example.com,Again",
  });
  assert.ok(!eligible(db, "a", "").some((c) => c.email === "p0@example.com"));
  db.close();
});

test("the public unsubscribe route needs a signature and a submitted form", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prism-email-"));
  const child = spawn(process.execPath, ["--no-warnings", "server.js"], {
    env: {
      ...process.env,
      PORT: "14378",
      PRISM_TOKEN: "x".repeat(30),
      PRISM_DATA_DIR: dir,
      PRISM_VAULT_KEY: vault,
      PRISM_ORIGIN: "https://prism.example",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await once(child.stdout, "data");
    const db = new DatabaseSync(join(dir, "prism.sqlite"));
    const id = addContact(db, {
      product: "votic",
      email: "p@example.com",
      name: "",
      tags: "",
      status: "subscribed",
      source: "Form",
    });
    const base = "http://127.0.0.1:14378";
    const link =
      base + "/email/unsubscribe/" + reference(vault, "unsubscribe", null, id);
    const status = () =>
      db.prepare("SELECT status FROM audience_contacts").get().status;
    assert.equal(
      (await fetch(link.slice(0, -1) + "_", { method: "POST" })).status,
      404,
    );
    const shown = await fetch(link);
    assert.equal(shown.status, 200);
    assert.ok(!(await shown.text()).includes("p@example.com"));
    assert.equal(status(), "subscribed");
    assert.equal((await fetch(link, { method: "POST" })).status, 200);
    assert.equal(status(), "unsubscribed");
    const hook = base + "/webhooks/resend/";
    assert.equal(
      (await fetch(hook + "legacy.x.y", { method: "POST", body: "{}" })).status,
      401,
    );
    assert.equal(
      (
        await fetch(hook + reference(vault, "webhook", null, "votic"), {
          method: "POST",
          body: "{}",
        })
      ).status,
      401,
    );
    db.close();
  } finally {
    child.kill();
    await once(child, "exit");
    rmSync(dir, { recursive: true, force: true });
  }
});
