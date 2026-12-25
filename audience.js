import { randomUUID, createHash } from "node:crypto";
import { createContent } from "./marketing.js";
import { importedConsent, liftUnsubscribe, optOut } from "./email.js";
import { importRows, parseCSV, tallyRows, transaction } from "./money.js";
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
// Text in the consent column can also say that somebody refused or left.
const refusal =
  /^(no|n|false|0|none|never|n\/a|-+|declined|refused|denied|pending|unknown|inactive|(un|not ?|non ?)confirmed|non ?(subscri|confirm|consent|opt).*|(no|not|non|never|without|do not|don'?t)\b.*|(non|not|never)subscribed.*)$/i;
const departure =
  /^(unsubscribe|opt(ed)? ?out|withdr[ae]w|revoked|removed|complained|bounced|(cleaned|suppressed|blocked|abuse|spam( complaint)?)$)/i;
// An import adds people and applies opt-outs. It never adds consent to a
// person who is already on record.
export function importContacts(db, v, { preview } = {}) {
  const rows = parseCSV(v.csv, ["email", "consent"]);
  const results = importRows(db, rows, { preview }, (r) => {
    // Mailing tools write NEVER_SUBSCRIBED and opted-out for the same words.
    const consent = r.consent.trim(),
      // "Non-profit" describes a list and is no answer by itself.
      // What stays unclear is read as no consent.
      words = consent
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\s_-]+/g, " ")
        .trim()
        .replace(/^non ?profits?\b[^\p{L}\p{N}]*/iu, ""),
      leaving = departure.test(words);
    const known = db
      .prepare("SELECT * FROM audience_contacts WHERE product=? AND email=?")
      .get(v.product, r.email.trim().toLowerCase());
    if (known) {
      const left = leaving && known.status !== "unsubscribed";
      if (left) optOut(db, known, importedConsent + consent.slice(0, 480));
      return {
        status: left ? "changed" : "saved",
        name: r.email,
        detail: left ? "Opts out" : "Stays " + known.status,
      };
    }
    const agreed = !!words && !leaving && !refusal.test(words);
    const status = leaving ? "unsubscribed" : agreed ? "subscribed" : "pending";
    insertContact(db, {
      product: v.product,
      email: r.email,
      name: r.name || "",
      tags: (r.tags || "").trim().split(/\s+/).join(","),
      status,
      source: consent && importedConsent + consent,
    });
    return {
      status: "new",
      name: r.email,
      detail: {
        subscribed: "Subscribed, with recorded consent",
        pending: "Pending, no clear consent",
        unsubscribed: "Unsubscribed",
      }[status],
      total: {
        subscribed: "Subscribed",
        pending: "Pending",
        unsubscribed: "Unsubscribed",
      }[status],
      agreed,
    };
  });
  const added = tallyRows(results, "new"),
    left = tallyRows(results, "changed");
  return {
    results,
    message:
      added +
      " imported · " +
      (rows.length - added) +
      " already in the audience · " +
      results.filter((r) => r.agreed).length +
      " with consent" +
      (left ? " · " + left + " opted out" : ""),
  };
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
