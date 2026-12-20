import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  addContact,
  updateConsent,
  saveEmailTemplate,
  templateRevision,
  updateTemplate,
  draftFromTemplate,
  segmentContacts,
} from "../audience.js";
function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  for (const p of ["a", "b"])
    db.prepare("INSERT INTO products VALUES (?,?)").run(p, p);
  return db;
}
test("audience consent requires evidence, deduplicates email per product and retains unsubscribe history", () => {
  const db = setup();
  const v = {
    product: "a",
    email: "USER@example.com",
    name: "User",
    tags: "Beta, launch,beta",
    status: "pending",
    source: "",
  };
  const id = addContact(db, v);
  assert.throws(() => addContact(db, { ...v, email: "user@example.com" }));
  assert.throws(() =>
    updateConsent(db, {
      id,
      product: "b",
      status: "subscribed",
      source: "Consent form",
    }),
  );
  assert.throws(() =>
    updateConsent(db, { id, product: "a", status: "subscribed", source: "" }),
  );
  updateConsent(db, {
    id,
    product: "a",
    status: "subscribed",
    source: "Form v1",
  });
  updateConsent(db, {
    id,
    product: "a",
    status: "unsubscribed",
    source: "Support request",
  });
  const contacts = db.prepare("SELECT * FROM audience_contacts").all();
  assert.equal(contacts[0].email, "user@example.com");
  assert.equal(
    segmentContacts(contacts, { tag: "beta", status: "subscribed" }).length,
    0,
  );
  assert.equal(
    segmentContacts(contacts, { tag: "beta", status: "unsubscribed" }).length,
    1,
  );
  assert.equal(db.prepare("SELECT count(*) n FROM consent_events").get().n, 3);
  db.close();
});
test("email templates create product-scoped draft content without recipients or sending", () => {
  const db = setup();
  const id = saveEmailTemplate(db, {
    product: "a",
    name: "Launch",
    subject: "Meet our app",
    body: "Welcome to a new perspective.",
  });
  assert.throws(() => draftFromTemplate(db, { id, product: "b" }));
  const content = draftFromTemplate(db, { id, product: "a" });
  const row = db
    .prepare("SELECT * FROM marketing_content WHERE id=?")
    .get(content);
  assert.equal(row.platform, "email");
  assert.equal(row.status, "draft");
  assert.equal(row.title, "Meet our app");
  db.close();
});
test("template edits reject stale and foreign revisions and preserve existing drafts", () => {
  const db = setup();
  const product = "a";
  const id = saveEmailTemplate(db, {
    product,
    name: "Launch",
    subject: "First",
    body: "Original",
  });
  const row = () =>
    db.prepare("SELECT * FROM email_templates WHERE id=?").get(id);
  const revision = templateRevision(row());
  const draft = draftFromTemplate(db, { id, product, revision });
  const edit = { ...row(), revision, body: "Hi {{name}}" };
  assert.throws(() => updateTemplate(db, { ...edit, product: "b" }));
  assert.throws(() => updateTemplate(db, { ...edit, subject: "" }));
  updateTemplate(db, edit);
  assert.throws(() => updateTemplate(db, { ...edit, body: "Overwrite" }));
  assert.throws(() => draftFromTemplate(db, { id, product, revision }));
  assert.equal(row().body, edit.body);
  assert.equal(
    db.prepare("SELECT body FROM marketing_content WHERE id=?").get(draft).body,
    "Original",
  );
  assert.equal(
    db
      .prepare("SELECT count(*) n FROM audit WHERE action='/api/audience/edit'")
      .get().n,
    1,
  );
  db.close();
});
