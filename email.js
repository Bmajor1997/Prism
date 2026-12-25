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
export function blockers(db, product, options) {
  const sender = db
    .prepare("SELECT * FROM email_senders WHERE product=?")
    .get(product);
  return [
    !options.enabled &&
      "Email delivery is switched off on this server. The operator must set PRISM_EMAIL_DELIVERY=enabled.",
    !/^https:\/\//.test(options.origin || "") &&
      "A public HTTPS address is required so recipients can unsubscribe.",
    !configured(options.vault) && "Provider storage is not configured.",
    !sender && "Save a sender for this product.",
    sender &&
      !senderAccount(db, sender) &&
      "Connect a Resend account and assign the sender's domain to this product.",
    sender &&
      !db.prepare("SELECT 1 FROM email_hooks WHERE product=?").get(product) &&
      "Save the Resend webhook secret so bounces and complaints are recorded.",
  ].filter(Boolean);
}
function senderAccount(db, sender) {
  return db
    .prepare(
      `SELECT a.*,r.name domain FROM provider_accounts a JOIN provider_mappings m ON m.account=a.id JOIN provider_resources r USING(account,resource)
 WHERE a.provider='resend' AND a.error IS NULL AND r.available=1 AND m.scope=? AND r.name=?`,
    )
    .get(sender.product, sender.address.split("@")[1]);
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
export function suppress(db, product, email, reason) {
  db.prepare("INSERT OR IGNORE INTO email_suppressions VALUES (?,?,?,?)").run(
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
  // An erased contact is already excluded from every future audience.
  if (contact)
    transaction(db, () =>
      stopContact(db, contact, "Unsubscribe link", "unsubscribed"),
    );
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
              "SELECT min(created) t FROM consent_events WHERE contact=? AND status='subscribed'",
            )
            .get(p.id).t,
        );
        if (!(at > e.approved)) continue;
        due = at + e.days * day;
      } else {
        const h = db
          .prepare(
            "SELECT min(sent) first,max(max(sent,COALESCE(opened,0),COALESCE(clicked,0))) last,max(COALESCE(opened,clicked)) seen FROM email_deliveries WHERE contact=? AND status IN ('sent','delivered')",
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
    const row = db
      .prepare(
        `SELECT d.id delivery,d.first_attempt,d.attempts,e.*,c.id contact,c.email recipient,c.status consent FROM email_deliveries d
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
      return stop("failed", "Not delivered within one day");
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
export function compose(db, row, tenant, options) {
  const sender = db
    .prepare("SELECT * FROM email_senders WHERE product=?")
    .get(row.product);
  const link =
    options.origin +
    "/email/unsubscribe/" +
    reference(options.vault, "unsubscribe", tenant, row.contact);
  const reason = "You receive this because you subscribed.";
  return {
    from: `${sender.name} <${sender.address}>`,
    to: [row.recipient],
    subject: row.subject,
    text: `${row.body}\n\n--\n${reason}\nUnsubscribe: ${link}\n${sender.postal}`,
    html: `<!doctype html><html><body><div style="white-space:pre-wrap">${escape(row.body)}</div><hr><p>${reason} <a href="${escape(link)}">Unsubscribe</a></p><p>${escape(sender.postal)}</p></body></html>`,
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
    worked = true;
    if (row.skipped) continue;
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
    const missing = blockers(db, row.product, options);
    const sender = db
      .prepare("SELECT * FROM email_senders WHERE product=?")
      .get(row.product);
    const account = sender && senderAccount(db, sender);
    if (missing.length || !account) {
      retry("Sender is not ready");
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
        await response.body?.cancel();
        if (response.status === 429 || response.status >= 500) {
          const after = Number(response.headers.get("retry-after"));
          retry(
            "Resend is busy",
            after > 0 ? Math.min(after * 1000, 3600000) : undefined,
          );
          break;
        }
        if ([401, 403].includes(response.status)) {
          retry("Resend refused this key or domain", 3600000);
          break;
        }
        set("failed", { reason: "Resend rejected the message" });
      }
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
    const d = db
      .prepare(
        "SELECT d.*,e.product FROM email_deliveries d JOIN emails e ON e.id=d.email WHERE d.provider=? AND e.product=?",
      )
      .get(String(event.data?.email_id), product);
    const at = Date.parse(event.created_at) || now;
    // An event can outrun the answer that carries this message's identifier.
    if (!d && now - at < 600000) return "later";
    if (
      !db
        .prepare("INSERT OR IGNORE INTO email_receipts VALUES (?,?,?)")
        .run(product, id, now).changes ||
      !d
    )
      return true;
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
        "UPDATE email_deliveries SET opened=COALESCE(opened,?) WHERE id=?",
      ).run(at, d.id);
    else if (event.type === "email.clicked")
      db.prepare(
        "UPDATE email_deliveries SET clicked=COALESCE(clicked,?) WHERE id=?",
      ).run(at, d.id);
    else if (event.type === "email.bounced") {
      const permanent = event.data.bounce?.type !== "Transient";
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
