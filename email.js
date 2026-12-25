import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { digest, seal, unseal } from "./security.js";
import { configured } from "./directory.js";
import { boundedJSON } from "./provider-response.js";
import { bounded, required, transaction } from "./money.js";
const day = 86400000;
// A refused or unanswered request can be repeated safely while the provider
// remembers its idempotency key.
const keyLife = 23 * 3600000;

// ---- Signed public references. The server vault key never leaves the server.
const sign = (vault, purpose, value) =>
  createHmac("sha256", Buffer.from(vault, "hex"))
    .update("prism-" + purpose + "\0" + value)
    .digest("base64url")
    .slice(0, 32);
const same = (a, b) => {
  const x = Buffer.from(String(a)),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
export function reference(vault, purpose, tenant, id) {
  const value =
    (tenant || "legacy") + "." + Buffer.from(id).toString("base64url");
  return value + "." + sign(vault, purpose, value);
}
export function resolveReference(vault, purpose, text) {
  if (!configured(vault) || typeof text !== "string" || text.length > 600)
    return null;
  const [tenant, id, mark, extra] = text.split(".");
  if (extra !== undefined || !mark || !/^[\w-]+$/.test(tenant)) return null;
  if (!same(mark, sign(vault, purpose, tenant + "." + id))) return null;
  return {
    tenant: tenant === "legacy" ? null : tenant,
    id: Buffer.from(id, "base64url").toString("utf8"),
  };
}

// ---- Owner setup
export const delivery = (env) => ({
  enabled: env.PRISM_EMAIL_DELIVERY === "enabled",
  origin: env.PRISM_ORIGIN,
  vault: env.PRISM_VAULT_KEY,
});
// Every requirement by name, with what is missing or nothing when it is met.
export function readiness(db, product, options) {
  const sender = db
    .prepare("SELECT * FROM email_senders WHERE product=?")
    .get(product);
  return [
    [
      "Delivery switched on",
      !options.enabled &&
        "Email delivery is switched off on this server. The operator must set PRISM_EMAIL_DELIVERY=enabled.",
    ],
    [
      "Public address for unsubscribing",
      !publicOrigin(options.origin) &&
        "A public HTTPS address is required so recipients can unsubscribe. PRISM_ORIGIN must have no path or trailing slash.",
    ],
    [
      "Credential storage",
      !configured(options.vault) && "Provider storage is not configured.",
    ],
    ["Sender and postal address", !sender && "Save a sender for this product."],
    [
      "Verified sending domain",
      sender
        ? !senderAccount(db, sender) &&
          (senderAccount(db, sender, true)
            ? "Resend has not verified the sender's domain. Finish verification in Resend, then refresh the account."
            : "Connect a Resend account and assign the sender's domain to this product.")
        : null,
    ],
    [
      "Delivery events",
      sender
        ? !db
            .prepare("SELECT 1 FROM email_hooks WHERE product=?")
            .get(product) &&
          "Save the Resend webhook secret so bounces and complaints are recorded."
        : null,
    ],
  ].map(([name, problem]) => ({
    name,
    // Without a sender these two cannot be checked yet.
    waiting: problem === null,
    problem: problem || null,
  }));
}
export const blockers = (db, product, options) =>
  readiness(db, product, options)
    .map((r) => r.problem)
    .filter(Boolean);
function publicOrigin(text) {
  try {
    const url = new URL(text);
    return url.protocol === "https:" && url.origin === text;
  } catch {
    return false;
  }
}
function senderAccount(db, sender, pending = false) {
  return db
    .prepare(
      `SELECT a.*,r.name domain FROM provider_accounts a JOIN provider_mappings m ON m.account=a.id JOIN provider_resources r USING(account,resource)
 WHERE a.provider='resend' AND a.error IS NULL AND r.available=1 AND m.scope=? AND r.name=? AND (? OR r.detail='Verified domain')`,
    )
    .get(sender.product, sender.address.split("@")[1], Number(pending));
}
export function saveSender(db, v) {
  const address = String(v.address ?? "")
    .trim()
    .toLowerCase();
  if (
    !required(v.name, 100) ||
    /[<>"\r\n]/.test(v.name) ||
    !/^[a-z0-9._+-]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/.test(address) ||
    !required(v.postal, 300)
  )
    throw Error("Enter a sender name, address and postal address");
  db.prepare(
    "INSERT INTO email_senders VALUES (?,?,?,?) ON CONFLICT(product) DO UPDATE SET name=excluded.name,address=excluded.address,postal=excluded.postal",
  ).run(v.product, v.name.trim(), address, v.postal.trim());
  return { message: "Sender saved. Approved emails must be approved again" };
}
export function saveHook(db, v, { vault } = {}) {
  if (!configured(vault)) throw Error("Provider storage is not configured");
  if (!/^whsec_[A-Za-z0-9+/=]{16,200}$/.test(v.secret))
    throw Error("Enter the signing secret that starts with whsec_");
  db.prepare(
    "INSERT INTO email_hooks VALUES (?,?) ON CONFLICT(product) DO UPDATE SET secret=excluded.secret",
  ).run(v.product, seal(v.secret, vault, "email-hook:" + v.product));
  return { message: "Webhook secret saved" };
}

// ---- Suppression. Addresses are stored as digests, so removing a contact
// does not remove the record that they must not be emailed.
const suppressionKey = (product, email) =>
  digest("suppress\0" + product + "\0" + email.trim().toLowerCase());
// A bounce or complaint replaces an earlier unsubscribe, never the reverse.
export function suppress(db, product, email, reason) {
  db.prepare(
    "INSERT INTO email_suppressions VALUES (?,?,?,?) ON CONFLICT(product,key) DO UPDATE SET reason=excluded.reason WHERE reason='unsubscribed'",
  ).run(
    product,
    suppressionKey(product, email),
    reason,
    new Date().toISOString(),
  );
}
const suppressed = (db, product, email) =>
  !!db
    .prepare("SELECT 1 FROM email_suppressions WHERE product=? AND key=?")
    .get(product, suppressionKey(product, email));
function stopContact(db, contact, source, reason) {
  suppress(db, contact.product, contact.email, reason);
  if (contact.status !== "unsubscribed") {
    db.prepare(
      "UPDATE audience_contacts SET status='unsubscribed' WHERE id=?",
    ).run(contact.id);
    db.prepare(
      "INSERT INTO consent_events VALUES (?,?,'unsubscribed',?,?)",
    ).run(randomUUID(), contact.id, source, new Date().toISOString());
  }
  db.prepare(
    "UPDATE email_deliveries SET status='skipped',reason=? WHERE contact=? AND status='queued'",
  ).run(reason, contact.id);
}
export const optOut = (db, contact, source) =>
  stopContact(db, contact, source, "unsubscribed");
// New explicit consent can lift a past unsubscribe, never a bounce or complaint.
export function liftUnsubscribe(db, product, email) {
  db.prepare(
    "DELETE FROM email_suppressions WHERE product=? AND key=? AND reason='unsubscribed'",
  ).run(product, suppressionKey(product, email));
}
export function unsubscribe(db, id) {
  const contact = db
    .prepare("SELECT * FROM audience_contacts WHERE id=?")
    .get(id);
  transaction(db, () => {
    if (contact) return optOut(db, contact, "Unsubscribe link");
    // The person may have been removed and added again since this email.
    db.prepare(
      "INSERT OR IGNORE INTO email_suppressions SELECT product,key,'unsubscribed',? FROM email_erased WHERE contact=?",
    ).run(new Date().toISOString(), String(id));
  });
}
export function eraseContact(db, v) {
  if (v.confirm !== "erase") throw Error("Confirm the removal");
  return transaction(db, () => {
    const contact = db
      .prepare("SELECT * FROM audience_contacts WHERE id=? AND product=?")
      .get(v.id, v.product);
    if (!contact) throw Error("Contact not found");
    if (contact.status === "unsubscribed")
      suppress(db, contact.product, contact.email, "unsubscribed");
    db.prepare("INSERT OR IGNORE INTO email_erased VALUES (?,?,?)").run(
      contact.id,
      contact.product,
      suppressionKey(contact.product, contact.email),
    );
    for (const table of ["email_deliveries", "consent_events"])
      db.prepare(`DELETE FROM ${table} WHERE contact=?`).run(contact.id);
    db.prepare("DELETE FROM audience_contacts WHERE id=?").run(contact.id);
    return { message: "Contact and their history removed" };
  });
}

// ---- Emails
const kinds = ["campaign", "welcome", "reengage"];
export function eligible(db, product, segment) {
  return db
    .prepare(
      "SELECT * FROM audience_contacts WHERE product=? AND status='subscribed' ORDER BY created,id",
    )
    .all(product)
    .filter(
      (c) =>
        (!segment || c.tags.split(",").includes(segment)) &&
        !suppressed(db, product, c.email),
    );
}
// Why each person can or cannot be emailed. The first group is exactly the
// people that eligible() returns.
export const states = {
  subscribed: "Subscribed",
  pending: "Pending consent",
  unsubscribed: "Unsubscribed",
  suppressed: "Suppressed",
  bounced: "Permanent bounce",
  complained: "Spam complaint",
};
export function audience(db, product) {
  const blocked = new Map(
    db
      .prepare("SELECT key,reason FROM email_suppressions WHERE product=?")
      .all(product)
      .map((r) => [r.key, r.reason]),
  );
  const people = db
    .prepare(
      "SELECT id,email,name,tags,status,created FROM audience_contacts WHERE product=?",
    )
    .all(product)
    .map((c) => {
      const key = suppressionKey(product, c.email),
        reason = blocked.get(key);
      blocked.delete(key);
      return {
        ...c,
        tags: c.tags.split(",").filter(Boolean),
        state: ["bounced", "complained"].includes(reason)
          ? reason
          : c.status === "subscribed" && reason
            ? "suppressed"
            : c.status,
      };
    });
  // Addresses kept only as digests after their contact was removed.
  return { people, kept: blocked.size };
}
export const tally = (people, segment) => {
  const counts = Object.fromEntries(Object.keys(states).map((k) => [k, 0]));
  for (const p of people)
    if (!segment || p.tags.includes(segment)) counts[p.state]++;
  return counts;
};
export function discardEmail(db, v) {
  if (
    !db
      .prepare("DELETE FROM emails WHERE id=? AND product=? AND status='draft'")
      .run(v.id, v.product).changes
  )
    throw Error("Only a draft can be discarded");
  return { message: "Draft discarded" };
}
export const placeholder = /\{\{[^{}]*\}\}/g;
export const personal = (text, name) =>
  text.replaceAll(
    "{{name}}",
    () => name.replace(/\s+/g, " ").trim() || "there",
  );
export function saveEmail(db, v) {
  const template = db
    .prepare("SELECT * FROM email_templates WHERE id=? AND product=?")
    .get(v.template, v.product);
  const segment = String(v.segment ?? "")
    .trim()
    .toLowerCase();
  const days = Number(v.days || 0);
  if (!template) throw Error("Choose a template from this product");
  if (!kinds.includes(v.kind)) throw Error("Choose an email type");
  if (segment && !/^[-a-z0-9_]{1,30}$/.test(segment))
    throw Error("Enter one tag for the segment");
  if (
    !Number.isInteger(days) ||
    days < (v.kind === "reengage" ? 14 : 0) ||
    days > 365
  )
    throw Error(
      v.kind === "reengage"
        ? "Wait at least 14 days before re-engagement"
        : "Enter 0 to 365 days",
    );
  if (
    v.campaign &&
    !db
      .prepare("SELECT 1 FROM campaigns WHERE id=? AND product=?")
      .get(v.campaign, v.product)
  )
    throw Error("Campaign belongs to another product");
  db.prepare(
    `INSERT INTO emails(id,product,campaign,kind,name,subject,body,segment,days,created) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    v.product,
    v.campaign || null,
    v.kind,
    template.name,
    template.subject,
    template.body,
    segment,
    days,
    new Date().toISOString(),
  );
  return { message: "Email saved as a draft. Nothing has been sent" };
}
const fingerprint = (db, e) => {
  const sender = db
    .prepare("SELECT * FROM email_senders WHERE product=?")
    .get(e.product);
  return digest(
    JSON.stringify([e.kind, e.subject, e.body, e.segment, e.days, sender]),
  );
};
// Approval names the exact audience size the owner saw. A changed audience,
// sender or message needs a new decision.
export function approveEmail(db, v, options, now = Date.now()) {
  return transaction(db, () => {
    const e = db
      .prepare("SELECT * FROM emails WHERE id=? AND product=?")
      .get(v.id, v.product);
    if (!e || e.status !== "draft") throw Error("Only a draft can be approved");
    const missing = blockers(db, e.product, options);
    if (missing.length) throw Error(missing[0]);
    const unknown = (e.subject + e.body)
      .match(placeholder)
      ?.find((p) => p !== "{{name}}");
    if (unknown)
      throw Error(unknown + " cannot be filled in. Only {{name}} is supported");
    if (v.confirm !== "send")
      throw Error("Confirm delivery to real recipients");
    const people = eligible(db, e.product, e.segment);
    if (e.kind === "campaign") {
      if (!people.length) throw Error("Nobody in this audience has consented");
      if (Number(v.count) !== people.length)
        throw Error("Enter the current number of recipients: " + people.length);
    }
    let starts = now;
    if (v.starts) {
      starts = Date.parse(v.starts + (/Z$/.test(v.starts) ? "" : "Z"));
      if (!Number.isFinite(starts) || starts < now - 60000)
        throw Error("Choose a future UTC time");
    }
    db.prepare(
      "UPDATE emails SET status='approved',approved=?,starts=?,fingerprint=? WHERE id=?",
    ).run(now, starts, fingerprint(db, e), e.id);
    if (e.kind === "campaign") {
      const add = db.prepare(
        "INSERT INTO email_deliveries(id,email,contact,due) VALUES (?,?,?,?)",
      );
      for (const p of people) add.run(randomUUID(), e.id, p.id, starts);
    }
    return {
      message:
        e.kind === "campaign"
          ? "Approved for " + people.length + " recipients"
          : "Sequence approved for future eligible contacts",
    };
  });
}
export function stopEmail(db, v) {
  return transaction(db, () => {
    const changed = db
      .prepare(
        "UPDATE emails SET status='stopped' WHERE id=? AND product=? AND status='approved'",
      )
      .run(v.id, v.product).changes;
    if (!changed) throw Error("This email is not active");
    const n = db
      .prepare(
        "UPDATE email_deliveries SET status='skipped',reason='stopped' WHERE email=? AND status='queued'",
      )
      .run(v.id).changes;
    return { message: "Stopped. " + n + " unsent messages were cancelled" };
  });
}

// An import can describe consent from years ago, so it starts no sequence.
export const importedConsent = "Imported: ";
// Welcome emails follow consent given after approval. Re-engagement needs an
// earlier delivered email and no recorded open or click since the cut-off.
function enqueueSequences(db, now) {
  for (const e of db
    .prepare(
      "SELECT * FROM emails WHERE status='approved' AND kind<>'campaign' AND starts<=?",
    )
    .all(now)) {
    // Without tracking, everyone would look inactive.
    if (
      e.kind === "reengage" &&
      !db
        .prepare(
          "SELECT 1 FROM email_deliveries d JOIN emails m ON m.id=d.email WHERE m.product=? AND (d.opened IS NOT NULL OR d.clicked IS NOT NULL) LIMIT 1",
        )
        .get(e.product)
    )
      continue;
    const people = eligible(db, e.product, e.segment);
    const known = new Set(
      db
        .prepare("SELECT contact FROM email_deliveries WHERE email=?")
        .all(e.id)
        .map((r) => r.contact),
    );
    for (const p of people) {
      if (known.has(p.id)) continue;
      let due;
      if (e.kind === "welcome") {
        const at = Date.parse(
          db
            .prepare(
              "SELECT min(created) t FROM consent_events WHERE contact=? AND status='subscribed' AND source NOT LIKE ?",
            )
            .get(p.id, importedConsent + "%").t,
        );
        if (!(at > e.approved)) continue;
        due = at + e.days * day;
      } else {
        const h = db
          .prepare(
            "SELECT min(sent) first,max(max(sent,COALESCE(opened,0),COALESCE(clicked,0))) last,max(max(COALESCE(opened,0),COALESCE(clicked,0))) seen FROM email_deliveries WHERE contact=? AND status IN ('sent','delivered')",
          )
          .get(p.id);
        const quiet = now - e.days * day;
        if (!h.first || h.first > quiet || (h.seen ?? 0) > quiet) continue;
        due = now;
      }
      db.prepare(
        "INSERT OR IGNORE INTO email_deliveries(id,email,contact,due) VALUES (?,?,?,?)",
      ).run(randomUUID(), e.id, p.id, due);
    }
  }
}
function claimNext(db, now) {
  return transaction(db, () => {
    // A request cut off by a restart is repeated with the same key, or closed
    // as unknown when the provider may no longer recognize that key.
    db.prepare(
      "UPDATE email_deliveries SET status=CASE WHEN first_attempt>? THEN 'queued' ELSE 'unknown' END,reason=CASE WHEN first_attempt>? THEN reason ELSE 'Outcome unknown after an interruption' END WHERE status='sending' AND attempt<?",
    ).run(now - keyLife, now - keyLife, now - 120000);
    // A message in flight while its email was stopped must not wait forever.
    db.prepare(
      "UPDATE email_deliveries SET status='skipped',reason='stopped' WHERE status='queued' AND email IN (SELECT id FROM emails WHERE status='stopped')",
    ).run();
    const row = db
      .prepare(
        `SELECT d.id delivery,d.first_attempt,d.attempts,e.*,c.id contact,c.email recipient,c.name person,c.status consent FROM email_deliveries d
 JOIN emails e ON e.id=d.email JOIN audience_contacts c ON c.id=d.contact
 WHERE d.status='queued' AND d.due<=? AND e.status='approved' ORDER BY d.due,d.id LIMIT 1`,
      )
      .get(now);
    if (!row) return null;
    const stop = (status, reason) => {
      db.prepare(
        "UPDATE email_deliveries SET status=?,reason=? WHERE id=?",
      ).run(status, reason, row.delivery);
      return { skipped: true };
    };
    if (
      row.consent !== "subscribed" ||
      suppressed(db, row.product, row.recipient)
    )
      return stop("skipped", "No current consent");
    if (row.first_attempt && row.first_attempt < now - keyLife)
      return stop("unknown", "Not confirmed within one day");
    if (row.kind === "campaign" && row.starts < now - 7 * day)
      return stop("failed", "Not sent within seven days of the start time");
    if (fingerprint(db, row) !== row.fingerprint) {
      db.prepare("UPDATE emails SET status='stopped' WHERE id=?").run(row.id);
      db.prepare(
        "UPDATE email_deliveries SET status='skipped',reason='Sender changed after approval' WHERE email=? AND status='queued'",
      ).run(row.id);
      return { skipped: true };
    }
    db.prepare(
      "UPDATE email_deliveries SET status='sending',attempt=?,first_attempt=COALESCE(first_attempt,?),attempts=attempts+1 WHERE id=?",
    ).run(now, now, row.delivery);
    return row;
  });
}
const escape = (s) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const linked = (text) =>
  text
    .split(/(https:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]])/)
    .map((part, i) =>
      i % 2 ? `<a href="${escape(part)}">${escape(part)}</a>` : escape(part),
    )
    .join("");
export const why = "You receive this because you subscribed.";
export function compose(db, row, tenant, options) {
  const sender = db
    .prepare("SELECT * FROM email_senders WHERE product=?")
    .get(row.product);
  const link =
    options.origin +
    "/email/unsubscribe/" +
    reference(options.vault, "unsubscribe", tenant, row.contact);
  const body = personal(row.body, row.person ?? "");
  // Commas and similar characters would otherwise split the address.
  const name = /[^\p{L}\p{N} !#$%&'*+/=?^_`{|}~-]/u.test(sender.name)
    ? `"${sender.name.replace(/[\\"]/g, "\\$&")}"`
    : sender.name;
  return {
    from: `${name} <${sender.address}>`,
    // Events name this message even when its receipt was lost.
    tags: [{ name: "prism", value: row.delivery }],
    to: [row.recipient],
    subject: personal(row.subject, row.person ?? ""),
    text: `${body}\n\n--\n${why}\nUnsubscribe: ${link}\n${sender.postal}`,
    html: `<!doctype html><html><body><div style="white-space:pre-wrap">${linked(body)}</div><hr><p>${why} <a href="${escape(link)}">Unsubscribe</a></p><p>${escape(sender.postal)}</p></body></html>`,
    headers: {
      "List-Unsubscribe": `<${link}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}
export async function sendDueEmail(
  db,
  tenant,
  options,
  signal,
  { request = fetch, clock = Date.now, wait = 600, batch = 10 } = {},
) {
  if (!options.enabled || !configured(options.vault) || signal.aborted)
    return false;
  transaction(db, () => enqueueSequences(db, clock()));
  let worked = false;
  for (let i = 0; i < batch && !signal.aborted; i++) {
    const now = clock();
    const row = claimNext(db, now);
    if (!row) break;
    if (row.skipped) {
      worked = true;
      continue;
    }
    const set = (status, extra = {}) =>
      db
        .prepare(
          "UPDATE email_deliveries SET status=?,provider=COALESCE(?,provider),sent=COALESCE(?,sent),reason=?,due=COALESCE(?,due) WHERE id=? AND status='sending'",
        )
        .run(
          status,
          extra.provider ?? null,
          extra.sent ?? null,
          extra.reason ?? null,
          extra.due ?? null,
          row.delivery,
        );
    const retry = (reason, delay) =>
      set("queued", {
        reason,
        due: now + (delay ?? Math.min(3600000, 60000 * 2 ** row.attempts)),
      });
    // Nothing was accepted, so the key's lifetime has not started. The rest of
    // the product waits too, because the next message would be refused as well.
    const refused = (reason, delay) => {
      retry(reason, delay);
      db.prepare("UPDATE email_deliveries SET first_attempt=? WHERE id=?").run(
        row.first_attempt,
        row.delivery,
      );
      const until = db
        .prepare("SELECT due FROM email_deliveries WHERE id=?")
        .get(row.delivery).due;
      db.prepare(
        "UPDATE email_deliveries SET due=? WHERE status='queued' AND due<? AND email IN (SELECT id FROM emails WHERE product=? AND status='approved')",
      ).run(until, until, row.product);
    };
    const missing = blockers(db, row.product, options);
    const sender = db
      .prepare("SELECT * FROM email_senders WHERE product=?")
      .get(row.product);
    const account = sender && senderAccount(db, sender);
    if (missing.length || !account) {
      refused("Sender is not ready");
      break;
    }
    try {
      const response = await request("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        headers: {
          Authorization:
            "Bearer " +
            unseal(account.credential, options.vault, account.id + ":resend"),
          "Content-Type": "application/json",
          "Idempotency-Key": row.delivery,
        },
        body: JSON.stringify(compose(db, row, tenant, options)),
      });
      if (response.ok) {
        const { id } = await boundedJSON(response);
        if (typeof id !== "string" || !id || id.length > 200)
          throw Error("Invalid receipt");
        set("sent", { provider: id, sent: now });
      } else {
        const { name } = await boundedJSON(response).catch(() => ({}));
        if (response.status === 429) {
          const after = Number(response.headers.get("retry-after"));
          refused(
            "Resend is busy",
            after > 0 ? Math.min(after * 1000, 3600000) : undefined,
          );
          break;
        }
        if ([401, 403].includes(response.status)) {
          refused("Resend refused this key or domain", 3600000);
          break;
        }
        // The key was used with other content, so an earlier copy was accepted.
        if (response.status === 409 && name === "invalid_idempotent_request") {
          set("unknown", { reason: "Resend already received this message" });
          worked = true;
          continue;
        }
        if (response.status >= 500 || [408, 409].includes(response.status)) {
          retry("Resend is busy");
          break;
        }
        set("failed", { reason: "Resend rejected the message" });
      }
      worked = true;
    } catch {
      retry("No confirmed answer from Resend");
      break;
    }
    if (wait) await new Promise((done) => setTimeout(done, wait));
  }
  db.prepare(
    `UPDATE emails SET status='finished' WHERE status='approved' AND kind='campaign' AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.email=emails.id AND d.status IN ('queued','sending'))`,
  ).run();
  return worked;
}

// ---- Signed provider events
export function receiveEvent(
  db,
  product,
  headers,
  raw,
  vault,
  now = Date.now(),
) {
  const hook = db
    .prepare("SELECT secret FROM email_hooks WHERE product=?")
    .get(product);
  const id = headers["svix-id"],
    stamp = headers["svix-timestamp"],
    marks = headers["svix-signature"];
  if (
    !hook ||
    !bounded(id, 200) ||
    !id ||
    !/^\d{10}$/.test(stamp ?? "") ||
    typeof marks !== "string" ||
    marks.length > 2000 ||
    Math.abs(now / 1000 - Number(stamp)) > 300
  )
    return false;
  const secret = unseal(hook.secret, vault, "email-hook:" + product);
  const expected = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(`${id}.${stamp}.${raw}`)
    .digest("base64");
  if (!marks.split(" ").some((m) => same(m, "v1," + expected))) return false;
  const event = JSON.parse(raw);
  return transaction(db, () => {
    const data = event.data ?? {},
      message = String(data.email_id);
    const tag = Array.isArray(data.tags)
      ? data.tags.find((t) => t?.name === "prism")?.value
      : data.tags?.prism;
    const d = db
      .prepare(
        "SELECT d.*,e.product FROM email_deliveries d JOIN emails e ON e.id=d.email WHERE e.product=? AND (d.provider=? OR (d.provider IS NULL AND d.id=?))",
      )
      .get(product, message, String(tag));
    const at = Date.parse(event.created_at) || now;
    // An event can outrun the answer that carries this message's identifier.
    // Mail from other senders on the same account is acknowledged at once.
    if (
      !d &&
      !tag &&
      now - at < 600000 &&
      db
        .prepare(
          "SELECT 1 FROM email_deliveries d JOIN emails e ON e.id=d.email WHERE e.product=? AND d.provider IS NULL AND (d.status='sending' OR d.first_attempt IS NOT NULL AND d.status='queued') LIMIT 1",
        )
        .get(product)
    )
      return "later";
    if (
      !db
        .prepare("INSERT OR IGNORE INTO email_receipts VALUES (?,?,?)")
        .run(product, id, now).changes
    )
      return true;
    const permanent = data.bounce?.type !== "Transient";
    if (!d) {
      // The delivery may be gone because its contact was removed. The address
      // must still be left alone.
      const final =
        event.type === "email.complained"
          ? "complained"
          : event.type === "email.bounced" && permanent
            ? "bounced"
            : null;
      const sender = db
        .prepare("SELECT address FROM email_senders WHERE product=?")
        .get(product)?.address;
      const from = String(data.from ?? "").toLowerCase();
      if (final && sender && (from === sender || from.endsWith(`<${sender}>`)))
        for (const email of [data.to].flat().slice(0, 50)) {
          if (!bounded(email, 254)) continue;
          const person = db
            .prepare(
              "SELECT * FROM audience_contacts WHERE product=? AND email=?",
            )
            .get(product, email.trim().toLowerCase());
          if (person) stopContact(db, person, "Resend report", final);
          else suppress(db, product, email, final);
        }
      return true;
    }
    if (d.provider === null)
      db.prepare(
        "UPDATE email_deliveries SET provider=?,sent=COALESCE(sent,?),status='sent',reason=NULL WHERE id=?",
      ).run(message, at, d.id);
    const contact = db
      .prepare("SELECT * FROM audience_contacts WHERE id=?")
      .get(d.contact);
    // Events can arrive in any order. A bounce or complaint is final.
    const status = (value, reason = null) =>
      db
        .prepare(
          "UPDATE email_deliveries SET status=?,reason=? WHERE id=? AND status NOT IN ('bounced','complained')",
        )
        .run(value, reason, d.id);
    if (event.type === "email.delivered") status("delivered");
    else if (event.type === "email.opened")
      db.prepare(
        "UPDATE email_deliveries SET opened=max(COALESCE(opened,0),?) WHERE id=?",
      ).run(at, d.id);
    else if (event.type === "email.clicked") {
      // Leaving is not a sign of interest.
      if (!String(data.click?.link).includes("/email/unsubscribe/"))
        db.prepare(
          "UPDATE email_deliveries SET clicked=max(COALESCE(clicked,0),?) WHERE id=?",
        ).run(at, d.id);
    } else if (event.type === "email.bounced") {
      status("bounced", permanent ? "Permanent bounce" : "Temporary bounce");
      if (permanent && contact)
        stopContact(db, contact, "Resend bounce report", "bounced");
    } else if (event.type === "email.complained") {
      db.prepare(
        "UPDATE email_deliveries SET status='complained',reason='Spam complaint' WHERE id=?",
      ).run(d.id);
      if (contact)
        stopContact(db, contact, "Resend complaint report", "complained");
    } else if (
      event.type === "email.failed" ||
      event.type === "email.suppressed"
    )
      status("failed", "Resend could not deliver the message");
    return true;
  });
}
export const page = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><link rel="stylesheet" href="/style.css"></head><body><main class="panel"><h1>${title}</h1>${body}</main></body></html>`;
