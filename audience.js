import { randomUUID, createHash } from "node:crypto";
import { createContent } from "./marketing.js";
import { liftUnsubscribe } from "./email.js";
import { parseCSV, transaction } from "./money.js";
const bounded = (v, max) => typeof v === "string" && v.length <= max;
const validStatus = (v) =>
  ["pending", "subscribed", "unsubscribed"].includes(v);
function evidence(v) {
  if (
    !validStatus(v.status) ||
    !bounded(v.source, 500) ||
    (v.status === "subscribed" && !v.source.trim())
  )
    throw Error("Subscription requires explicit consent source");
}
export function addContact(db, v) {
  return transaction(db, () => insertContact(db, v));
}
function insertContact(db, v) {
  evidence(v);
  if (
    !bounded(v.email, 254) ||
    !/^([^\s@<>]+)@([a-z0-9.-]+)\.([a-z]{2,})$/i.test(v.email) ||
    !bounded(v.name, 200) ||
    !bounded(v.tags, 300)
  )
    throw Error("Invalid audience contact");
  const tags = [
    ...new Set(
      v.tags
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    ),
  ].sort();
  if (tags.length > 8 || tags.some((t) => !/^[-a-z0-9_]{1,30}$/.test(t)))
    throw Error("Use up to eight simple comma-separated tags");
  const id = randomUUID(),
    now = new Date().toISOString();
  if (db.prepare("SELECT count(*) n FROM audience_contacts").get().n >= 1000)
    throw Error("Audience quota reached");
  db.prepare("INSERT INTO audience_contacts VALUES (?,?,?,?,?,?,?)").run(
    id,
    v.product,
    v.email.trim().toLowerCase(),
    v.name,
    tags.join(","),
    v.status,
    now,
  );
  db.prepare("INSERT INTO consent_events VALUES (?,?,?,?,?)").run(
    randomUUID(),
    id,
    v.status,
    v.source,
    now,
  );
  return id;
}
// An import only adds people. It never changes a consent decision on record.
export function importContacts(db, v) {
  const rows = parseCSV(v.csv, ["email", "consent"]);
  return transaction(db, () => {
    let added = 0;
    rows.forEach((r, i) => {
      if (
        db
          .prepare(
            "SELECT 1 FROM audience_contacts WHERE product=? AND email=?",
          )
          .get(v.product, r.email.trim().toLowerCase())
      )
        return;
      try {
        insertContact(db, {
          product: v.product,
          email: r.email,
          name: r.name || "",
          tags: (r.tags || "").trim().split(/\s+/).join(","),
          status: r.consent.trim() ? "subscribed" : "pending",
          source: r.consent.trim(),
        });
        added++;
      } catch (e) {
        throw Error("Row " + (i + 2) + ": " + e.message, { cause: e });
      }
    });
    return {
      message:
        added +
        " imported · " +
        (rows.length - added) +
        " already in the audience",
    };
  });
}
export function updateConsent(db, v) {
  evidence(v);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (
      db
        .prepare(
          "UPDATE audience_contacts SET status=? WHERE id=? AND product=?",
        )
        .run(v.status, v.id, v.product).changes !== 1
    )
      throw Error("Contact not found");
    db.prepare("INSERT INTO consent_events VALUES (?,?,?,?,?)").run(
      randomUUID(),
      v.id,
      v.status,
      v.source,
      new Date().toISOString(),
    );
    if (v.status === "subscribed") {
      const { email } = db
        .prepare("SELECT email FROM audience_contacts WHERE id=?")
        .get(v.id);
      liftUnsubscribe(db, v.product, email);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function templateRevision({ id, product, name, subject, body }) {
  return createHash("sha256")
    .update(JSON.stringify([id, product, name, subject, body]))
    .digest("hex");
}
function validateTemplate(v) {
  if (
    !bounded(v.name, 200) ||
    !v.name.trim() ||
    !bounded(v.subject, 200) ||
    !v.subject.trim() ||
    !bounded(v.body, 4000) ||
    !v.body.trim()
  )
    throw Error("Invalid email template");
}
export function updateTemplate(db, v) {
  validateTemplate(v);
  db.exec("BEGIN IMMEDIATE");
  try {
    const old = db
      .prepare("SELECT * FROM email_templates WHERE id=? AND product=?")
      .get(v.id, v.product);
    if (!old || templateRevision(old) !== v.revision)
      throw Error("Template changed");
    db.prepare(
      "UPDATE email_templates SET name=?,subject=?,body=? WHERE id=? AND product=?",
    ).run(v.name.trim(), v.subject, v.body, v.id, v.product);
    db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
      "/api/audience/edit",
      new Date().toISOString(),
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function saveEmailTemplate(db, v) {
  validateTemplate(v);
  const id = randomUUID();
  db.prepare("INSERT INTO email_templates VALUES (?,?,?,?,?,?)").run(
    id,
    v.product,
    v.name.trim(),
    v.subject,
    v.body,
    new Date().toISOString(),
  );
  return id;
}
export function draftFromTemplate(db, v) {
  const template = db
    .prepare("SELECT * FROM email_templates WHERE id=? AND product=?")
    .get(v.id, v.product);
  if (
    !template ||
    (v.revision !== undefined && v.revision !== templateRevision(template))
  )
    throw Error("Template not found or changed");
  return createContent(db, {
    product: v.product,
    title: template.subject,
    body: template.body,
    platform: "email",
    campaign: "",
  });
}
export function segmentContacts(
  contacts,
  { product = "", tag = "", status = "" },
) {
  return contacts.filter(
    (c) =>
      (!product || c.product === product) &&
      (!status || c.status === status) &&
      (!tag || c.tags.split(",").includes(tag.toLowerCase())),
  );
}
