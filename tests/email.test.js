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
  audience,
  blockers,
  compose,
  discardEmail,
  eligible,
  eraseContact,
  readiness,
  receiveEvent,
  reference,
  resolveReference,
  saveEmail,
  saveHook,
  saveSender,
  sendDueEmail,
  stopEmail,
  suppress,
  tally,
  unsubscribe,
} from "../email.js";
import { actions, readView } from "../views.js";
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
      "INSERT INTO provider_resources VALUES('r','d1','mail.example','Verified domain',1);INSERT INTO provider_mappings VALUES('r','a','d1')",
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
  assert.deepEqual(statuses(db), ["unknown"]);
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
  // Events for other mail on the account are acknowledged. Only a message in
  // flight makes the provider try again.
  const early = () =>
    event(db, "email.delivered", { email_id: "msg-1" }, { id: "early" + n++ });
  let n = 0;
  assert.equal(early(), true);
  db.exec("UPDATE email_deliveries SET status='sending' WHERE rowid=1");
  assert.equal(early(), "later");
  db.exec("UPDATE email_deliveries SET status='queued'");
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

const person = (db, email, extra) =>
  addContact(db, {
    product: "a",
    email,
    name: "",
    tags: "",
    status: "subscribed",
    source: "Form",
    ...extra,
  });
const consent = (db, email) =>
  updateConsent(db, {
    product: "a",
    id: contact(db, email).id,
    status: "subscribed",
    source: "New form",
  });

test("a complaint after an unsubscribe is final", async () => {
  const { db, draft } = setup({ people: 1 });
  approve(db, draft(), { count: "1" });
  await send(db, mailer([]));
  unsubscribe(db, contact(db, "p0@example.com").id);
  event(db, "email.complained", { email_id: "msg-1" });
  consent(db, "p0@example.com");
  assert.equal(eligible(db, "a", "").length, 0);
  db.close();
});

test("removed people and lost receipts still opt out", async () => {
  const { db, draft } = setup({ people: 2 });
  approve(db, draft(), { count: "2" });
  const log = [];
  await send(db, async (...a) => {
    await mailer(log)(...a);
    throw Error("answer lost");
  });
  const [mail] = log;
  // The tag finds the message although no receipt was stored.
  event(db, "email.complained", {
    email_id: "lost",
    tags: { prism: mail.tags[0].value },
  });
  assert.equal(contact(db, mail.to[0]).status, "unsubscribed");
  const other = eligible(db, "a", "")[0];
  eraseContact(db, { product: "a", id: other.id, confirm: "erase" });
  person(db, other.email);
  assert.equal(eligible(db, "a", "").length, 1);
  unsubscribe(db, other.id);
  assert.equal(eligible(db, "a", "").length, 0);
  consent(db, other.email);
  assert.equal(eligible(db, "a", "").length, 1);
  // A report without a known message counts only for this product's sender.
  const report = { email_id: "gone", to: [other.email] };
  event(
    db,
    "email.complained",
    { ...report, from: "x@else.example" },
    { id: "1" },
  );
  assert.equal(eligible(db, "a", "").length, 1);
  event(
    db,
    "email.complained",
    { ...report, from: "App Team <hi@mail.example>" },
    { id: "2" },
  );
  assert.equal(eligible(db, "a", "").length, 0);
  db.close();
});

test("imports treat refusals and opt-outs as such", () => {
  const { db } = setup({ people: 1 });
  const csv =
    "email,consent\na@x.example,No\nb@x.example,unsubscribed\nc@x.example,Checkout form\np0@example.com,opted out";
  assert.match(
    importContacts(db, { product: "a", csv }).message,
    /3 imported · 1 already .* 1 with consent · 1 opted out/,
  );
  assert.deepEqual(
    eligible(db, "a", "").map((c) => c.email),
    ["c@x.example"],
  );
  assert.equal(contact(db, "a@x.example").status, "pending");
  assert.equal(contact(db, "b@x.example").status, "unsubscribed");
  db.close();
});

test("imported people do not start a welcome sequence", async () => {
  const { db, draft } = setup({ people: 0 });
  const e = draft({ kind: "welcome" });
  approve(db, e, { count: undefined });
  db.exec("UPDATE emails SET approved=approved-5000,starts=starts-5000");
  importContacts(db, {
    product: "a",
    csv: "email,consent\nold@x.example,Checkout 2023",
  });
  person(db, "new@x.example");
  const log = [];
  await send(db, mailer(log), Date.now() + 1000);
  assert.deepEqual(
    log.map((m) => m.to[0]),
    ["new@x.example"],
  );
  db.close();
});

test("a refused message waits without using up its key or blocking other work", async () => {
  const { db, draft } = setup();
  approve(db, draft());
  const now = Date.now(),
    log = [];
  const limited = mailer(log, () => new Response("{}", { status: 429 }));
  assert.equal(await send(db, limited, now), false);
  assert.equal(await send(db, limited, now + 1000), false);
  assert.equal(log.length, 1, "the whole product waits");
  assert.equal(await send(db, limited, now + 2 * day), false);
  assert.equal(await send(db, mailer(log), now + 3 * day), true);
  assert.deepEqual(new Set(statuses(db)), new Set(["sent"]));
  approve(db, draft());
  await send(db, limited, now + 30 * day);
  assert.ok(
    statuses(db)
      .slice(3)
      .every((s) => s === "failed"),
  );
  db.close();
});

test("a conflicting key is never reported as rejected", async () => {
  const { db, draft } = setup({ people: 1 });
  approve(db, draft(), { count: "1" });
  const answer = (name) => () =>
    new Response(JSON.stringify({ name }), { status: 409 });
  const now = Date.now();
  await send(db, mailer([], answer("concurrent_idempotent_requests")), now);
  assert.deepEqual(statuses(db), ["queued"]);
  await send(
    db,
    mailer([], answer("invalid_idempotent_request")),
    now + 3600000,
  );
  assert.deepEqual(statuses(db), ["unknown"]);
  db.close();
});

test("a message in flight when its email stops does not wait forever", async () => {
  const { db, draft } = setup({ people: 1 });
  const id = draft();
  approve(db, id, { count: "1" });
  await send(db, async () => {
    stopEmail(db, { product: "a", id });
    return new Response("{}", { status: 503 });
  });
  await send(db, mailer([]));
  assert.deepEqual(statuses(db), ["skipped"]);
  db.close();
});

test("activity uses the latest open or click and ignores leaving", async () => {
  const { db, draft } = setup({ people: 1 });
  approve(db, draft(), { count: "1" });
  await send(db, mailer([]));
  const seen = () =>
    db.prepare("SELECT opened,clicked FROM email_deliveries").get();
  const first = Date.now() - 120000;
  event(db, "email.opened", { email_id: "msg-1" }, { id: "1", at: first });
  event(
    db,
    "email.opened",
    { email_id: "msg-1" },
    { id: "2", at: first + 60000 },
  );
  assert.equal(seen().opened, first + 60000);
  const click = (link, id) =>
    event(db, "email.clicked", { email_id: "msg-1", click: { link } }, { id });
  click("https://prism.example/email/unsubscribe/x", "3");
  assert.equal(seen().clicked, null);
  click("https://shop.example", "4");
  assert.ok(seen().clicked);
  // Opened long ago but clicked recently is not inactive.
  const now = Date.now();
  db.prepare("UPDATE email_deliveries SET sent=?,opened=?,clicked=?").run(
    now - 40 * day,
    now - 40 * day,
    now - day,
  );
  approve(db, draft({ kind: "reengage", days: "30" }), { count: undefined });
  const log = [];
  await send(db, mailer(log), Date.now() + 1000);
  assert.equal(log.length, 0);
  db.close();
});

test("messages carry names, links and a valid sender", () => {
  const { db } = setup({ people: 0 });
  saveSender(db, {
    product: "a",
    name: "Acme, Inc.",
    address: "hi@mail.example",
    postal: "1 Road",
  });
  const row = {
    product: "a",
    contact: "c",
    delivery: "d",
    recipient: "x@example.com",
    person: "Ana <b>",
    subject: "Hi {{name}}",
    body: "Hi {{name}}, see https://shop.example/a?b=1&c=2.",
  };
  const mail = compose(db, row, null, options);
  assert.equal(mail.from, '"Acme, Inc." <hi@mail.example>');
  assert.equal(mail.subject, "Hi Ana <b>");
  assert.ok(mail.html.includes("Ana &lt;b&gt;"));
  assert.ok(
    mail.html.includes('<a href="https://shop.example/a?b=1&amp;c=2">'),
  );
  assert.equal(
    compose(db, { ...row, person: "" }, null, options).subject,
    "Hi there",
  );
  db.close();
});

test("approval needs a verified domain, a clean origin and known placeholders", () => {
  const { db, draft } = setup({ people: 1 });
  const id = draft();
  assert.throws(
    () =>
      approveEmail(
        db,
        { product: "a", id, confirm: "send", count: "1" },
        { ...options, origin: "https://prism.example/" },
      ),
    /trailing slash/,
  );
  db.exec("UPDATE provider_resources SET detail='Verification pending'");
  assert.throws(() => approve(db, id, { count: "1" }), /not verified/);
  db.exec(
    "UPDATE provider_resources SET detail='Verified domain';UPDATE emails SET body='{{first}}'",
  );
  assert.throws(() => approve(db, id, { count: "1" }), /\{\{first\}\}/);
  discardEmail(db, { product: "a", id });
  assert.throws(() => approve(db, id, { count: "1" }), /Only a draft/);
  db.close();
});

test("an old sequence stays visible and stoppable", async () => {
  const { db, draft } = setup({ people: 1 });
  approve(db, draft({ kind: "welcome" }), { count: undefined });
  for (let i = 0; i < 101; i++) draft();
  db.exec("UPDATE emails SET created='2020-01-01' WHERE status='approved'");
  const v = readView(
    db,
    new URLSearchParams({ name: "email", month: "2026-03", product: "a" }),
    Date.now(),
    { options, tenant: null },
  );
  assert.ok(v.forms.some((f) => f.action === "email-stop"));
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
      (
        await fetch(link.slice(0, -1) + (link.endsWith("_") ? "-" : "_"), {
          method: "POST",
        })
      ).status,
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

test("the page groups every person by the reason they can or cannot be emailed", () => {
  const { db } = setup({ people: 3 });
  const people = db.prepare("SELECT * FROM audience_contacts").all();
  suppress(db, "a", people[0].email, "bounced");
  suppress(db, "a", people[1].email, "unsubscribed");
  suppress(db, "a", "gone@example.com", "complained");
  const found = audience(db, "a");
  const counts = tally(found.people, "");
  assert.deepEqual(
    [counts.subscribed, counts.bounced, counts.suppressed, found.kept],
    [1, 1, 1, 1],
  );
  assert.equal(counts.subscribed, eligible(db, "a", "").length);
  assert.equal(tally(found.people, "nobody").subscribed, 0);
  db.close();
});
test("requirements name what is missing without calling the unknown ready", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App')");
  const checks = readiness(db, "a", {});
  const by = Object.fromEntries(checks.map((c) => [c.name, c]));
  assert.ok(by["Sender and postal address"].problem);
  assert.equal(by["Verified sending domain"].problem, null);
  assert.equal(by["Verified sending domain"].waiting, true);
  assert.deepEqual(
    blockers(db, "a", {}),
    checks.map((c) => c.problem).filter(Boolean),
  );
  db.close();
});
test("approval still needs the exact number, and only for a one-time email", () => {
  const { db, draft } = setup({ people: 2 });
  const once = draft(),
    welcome = draft({ kind: "welcome" });
  const v = readView(
    db,
    new URLSearchParams({ name: "email", month: "2026-03", product: "a" }),
    Date.now(),
    { options, tenant: null },
  );
  const form = v.forms.find((f) => f.key === "email-approve");
  const count = form.fields.find((f) => f.name === "count");
  const { panels } = form.fields.find((f) => f.name === "audience");
  assert.match(panels[welcome].note, /None of these people receive it now/);
  assert.match(panels[once].note, /Every eligible person/);
  // The number is never filled in for the owner.
  assert.equal(count.value, undefined);
  assert.equal(count.required, true);
  assert.deepEqual(count.when.id, [once]);
  assert.ok(!count.when.id.includes(welcome));
  assert.equal(
    form.fields.find((f) => f.name === "confirm").checked,
    undefined,
  );
  assert.throws(
    () =>
      approveEmail(db, { product: "a", id: once, confirm: "send" }, options),
    /current number of recipients: 2/,
  );
  db.close();
});

test("contacts are searched, filtered and paged with the reason for each", () => {
  const { db } = setup({ people: 59 });
  const look = (extra = {}, product = "a") =>
    readView(
      db,
      new URLSearchParams({
        name: "contacts",
        month: "2026-03",
        product,
        ...extra,
      }),
      Date.now(),
      { options, tenant: null },
    );
  const people = (v) => v.visuals[0].items;
  const [one, two] = db.prepare("SELECT * FROM audience_contacts").all();
  suppress(db, "a", one.email, "complained");
  suppress(db, "a", two.email, "unsubscribed");
  const all = look();
  assert.equal(people(all).length, 25);
  assert.equal(all.visuals[0].pager.pages, 3);
  assert.equal(people(look({ contacts: 3 })).length, 10);
  assert.deepEqual(
    all.cards.map((c) => c[1]),
    [57, 1, 0, 2],
  );
  const found = people(look({ q: one.email.toUpperCase() }));
  assert.deepEqual(
    found.map((c) => c.status[0]),
    ["Spam complaint"],
  );
  assert.equal(people(look({ state: "blocked" })).length, 2);
  assert.equal(people(look({ state: "suppressed" })).length, 1);
  assert.equal(people(look({ q: "%" })).length, 0, "no wildcard");
  // Consent recorded here lifts an unsubscribe and never a complaint.
  for (const c of [one, two])
    actions["contact-consent"](db, {
      product: "a",
      id: c.id,
      status: "subscribed",
      source: "Signed form",
    });
  assert.deepEqual(
    look().cards.map((c) => c[1]),
    [58, 1, 0, 1],
  );
  assert.throws(
    () =>
      actions["contact-consent"](db, {
        product: "a",
        id: one.id,
        status: "subscribed",
        source: "",
      }),
    /./,
  );
  assert.equal(people(look({}, "")).length, 25);
  db.close();
});

test("status words from mailing tools never become consent", () => {
  const { db } = setup({ people: 0 });
  const words = {
    NEVER_SUBSCRIBED: "pending",
    not_subscribed: "pending",
    nonsubscribed: "pending",
    "Non-subscribed": "pending",
    unconfirmed: "pending",
    "---": "pending",
    "do not email": "pending",
    opted_out: "unsubscribed",
    "Opted-Out": "unsubscribed",
    cleaned: "unsubscribed",
    "Signup form 2026-01-04": "subscribed",
    "Notice at the shop, signed": "subscribed",
    "Spam-free newsletter form": "subscribed",
    "Non-profit newsletter signup, 2026-03-01": "subscribed",
    "non consenting": "pending",
    non: "pending",
    "Non-member": "pending",
    "Non-profits newsletter signup": "subscribed",
    "Non-profit 同意": "subscribed",
    "Don\u2019t email": "pending",
    "Don't email": "pending",
    "Non-profit, not subscribed": "pending",
    "Nonprofit - declined": "pending",
    spam: "unsubscribed",
  };
  const list = Object.entries(words);
  importContacts(db, {
    product: "a",
    csv:
      "email,consent\n" +
      list.map(([w], i) => `x${i}@example.com,"${w}"`).join("\n"),
  });
  for (const [i, [word, status]] of list.entries())
    assert.equal(
      db
        .prepare("SELECT status FROM audience_contacts WHERE email=?")
        .get(`x${i}@example.com`).status,
      status,
      word,
    );
  // An opt-out in either spelling also reaches a person already on record.
  importContacts(db, {
    product: "a",
    csv: "email,consent\nx10@example.com,opted_out",
  });
  assert.equal(audience(db, "a").people.length, 25);
  assert.equal(eligible(db, "a", "").length, 5);
  db.close();
});
