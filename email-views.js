import {
  approveEmail,
  blockers,
  discardEmail,
  eligible,
  eraseContact,
  reference,
  saveEmail,
  saveHook,
  saveSender,
  stopEmail,
} from "./email.js";
import {} from "./audience.js";
import { ratio } from "./money.js";
import { field, file, products, title } from "./view-kit.js";
const names = {
  campaign: "One-time email",
  welcome: "Welcome sequence",
  reengage: "Re-engagement",
};

export function emailView(db, { product, options, tenant }) {
  const rows = db
    .prepare(
      `SELECT e.*,count(d.id) total,sum(d.status='queued') queued,sum(d.sent IS NOT NULL) sent,sum(d.status='delivered') delivered,
 sum(d.status='bounced') bounced,sum(d.status='complained') complained,sum(d.status IN ('failed','unknown')) failed,sum(d.status='skipped') skipped,
 sum(d.opened IS NOT NULL) opened,sum(d.clicked IS NOT NULL) clicked
 FROM emails e LEFT JOIN email_deliveries d ON d.email=e.id WHERE (?='' OR e.product=?) GROUP BY e.id ORDER BY e.created DESC LIMIT 100`,
    )
    .all(product, product);
  const all = db
    .prepare(
      `SELECT sum(d.sent IS NOT NULL) sent,sum(d.status='delivered') delivered,sum(d.status IN ('bounced','complained')) lost,
 sum(d.opened IS NOT NULL) opened,sum(d.clicked IS NOT NULL) clicked FROM email_deliveries d JOIN emails e ON e.id=d.email WHERE (?='' OR e.product=?)`,
    )
    .get(product, product);
  const sum = (key) => all[key] ?? 0;
  // The list below is shortened. Decisions must reach every open email.
  const open = db
    .prepare(
      "SELECT * FROM emails WHERE product=? AND status IN ('draft','approved') ORDER BY created DESC",
    )
    .all(product);
  const sent = sum("sent");
  const contacts = db
    .prepare("SELECT * FROM audience_contacts WHERE (?='' OR product=?)")
    .all(product, product);
  const missing = product ? blockers(db, product, options) : [];
  const history = rows.filter((r) => r.total);
  const problems = db
    .prepare(
      `SELECT c.email,e.name,d.status,d.reason,d.attempt FROM email_deliveries d JOIN emails e ON e.id=d.email JOIN audience_contacts c ON c.id=d.contact
 WHERE (?='' OR e.product=?) AND d.status IN ('bounced','complained','failed','unknown') ORDER BY d.attempt DESC LIMIT 100`,
    )
    .all(product, product);
  const tags = new Map();
  for (const c of contacts)
    for (const t of c.tags.split(",").filter(Boolean)) {
      const row = tags.get(t) ?? [0, 0];
      row[0]++;
      if (c.status === "subscribed") row[1]++;
      tags.set(t, row);
    }
  const hidden = { name: "product", type: "hidden", value: product };
  const pick = (list, label = "Email") =>
    field("id", label, "select", {
      options: list.map((r) => [
        r.id,
        `${r.name} · ${names[r.kind]} · “${r.subject.slice(0, 60)}” · saved ${r.created.slice(0, 16).replace("T", " ")} UTC`,
      ]),
    });
  const drafts = open.filter((r) => r.status === "draft"),
    active = open.filter((r) => r.status === "approved");
  const templates = db
    .prepare(
      "SELECT id,name FROM email_templates WHERE product=? ORDER BY name",
    )
    .all(product);
  const campaigns = db
    .prepare("SELECT id,name FROM campaigns WHERE product=? ORDER BY name")
    .all(product);
  const sender = db
    .prepare("SELECT * FROM email_senders WHERE product=?")
    .get(product);
  return {
    cards: [
      [
        "Subscribed contacts",
        contacts.filter((c) => c.status === "subscribed").length,
        "n",
        contacts.length + " contacts in total",
      ],
      ["Accepted by Resend", sent, "n", "All emails"],
      [
        "Delivered",
        ratio(sum("delivered"), sent),
        "pct",
        "Of accepted messages",
      ],
      [
        "Opened",
        ratio(sum("opened"), sent),
        "pct",
        "Needs open tracking in Resend",
      ],
      [
        "Clicked",
        ratio(sum("clicked"), sent),
        "pct",
        "Needs click tracking in Resend",
      ],
      [
        "Bounced or complained",
        ratio(sum("lost"), sent),
        "pct",
        "These people are not emailed again",
      ],
    ],
    tables: [
      missing.length && {
        title: "Before email can be sent",
        columns: [["Step"], ["What is needed"]],
        rows: missing.map((m, i) => [String(i + 1), m]),
      },
      {
        title: "Emails and sequences",
        open: true,
        columns: [
          ["Email"],
          ["Type"],
          ["Status"],
          ["Segment"],
          ["Eligible now", "n"],
          ["Waiting", "n"],
          ["Starts", "date"],
        ],
        rows: rows.map((r) => [
          r.name,
          names[r.kind],
          title(r.status),
          r.segment || "Everyone",
          eligible(db, r.product, r.segment).length,
          r.queued ?? 0,
          r.starts,
        ]),
      },
      drafts.length && {
        title: "Drafts to review",
        open: true,
        columns: [
          ["Email"],
          ["Type"],
          ["Subject"],
          ["Message"],
          ["Segment"],
          ["Eligible now", "n"],
          ["Saved", "date"],
        ],
        rows: drafts.map((r) => [
          r.name,
          names[r.kind],
          r.subject,
          r.body,
          r.segment || "Everyone",
          eligible(db, r.product, r.segment).length,
          r.created,
        ]),
      },
      history.length && {
        title: "Delivery results",
        columns: [
          ["Email"],
          ["Accepted", "n"],
          ["Delivered", "n"],
          ["Opened", "n"],
          ["Clicked", "n"],
          ["Bounced", "n"],
          ["Complaints", "n"],
          ["Failed or unknown", "n"],
          ["Skipped", "n"],
        ],
        rows: history.map((r) => [
          r.name,
          r.sent,
          r.delivered,
          r.opened,
          r.clicked,
          r.bounced,
          r.complained,
          r.failed,
          r.skipped,
        ]),
      },
      problems.length && {
        title: "Delivery problems",
        columns: [
          ["Contact"],
          ["Email"],
          ["Status"],
          ["Reason"],
          ["Last attempt", "date"],
        ],
        rows: problems.map((p) => [
          p.email,
          p.name,
          title(p.status),
          p.reason ?? "",
          p.attempt,
        ]),
      },
      {
        title: "Audience segments",
        columns: [["Tag"], ["Contacts", "n"], ["Subscribed", "n"]],
        rows: [...tags].sort().map(([t, r]) => [t, ...r]),
      },
    ],
    forms: product
      ? [
          templates.length && {
            action: "email-create",
            title: "Prepare an email or sequence step",
            submit: "Save email draft",
            fields: [
              hidden,
              field("kind", "Type", "select", {
                options: Object.entries(names),
              }),
              field("template", "Template", "select", {
                options: templates.map((t) => [t.id, t.name]),
              }),
              field("segment", "Segment tag", "text", {
                required: false,
                hint: "Leave empty for every subscribed contact",
              }),
              field("days", "Days to wait", "number", {
                value: "0",
                min: 0,
                max: 365,
                hint: "Welcome: days after consent. Re-engagement: days without an open or click",
              }),
              campaigns.length &&
                field("campaign", "Marketing campaign", "select", {
                  required: false,
                  options: [
                    ["", "None"],
                    ...campaigns.map((c) => [c.id, c.name]),
                  ],
                }),
            ].filter(Boolean),
            note: "Add several welcome emails with different waits to build a sequence. The template text is copied, so later edits do not change this email. {{name}} becomes the contact's name, or “there” when no name is saved.",
          },
          drafts.length && {
            action: "email-approve",
            title: "Approve for delivery",
            submit: "Approve delivery",
            fields: [
              hidden,
              pick(drafts),
              field("count", "Number of recipients", "number", {
                required: false,
                min: 0,
                hint: "For one-time emails, enter the eligible number shown above",
              }),
              field("starts", "Start time (UTC)", "datetime-local", {
                required: false,
                hint: "Leave empty to start now",
              }),
              field(
                "confirm",
                "Send to real recipients who consented",
                "checkbox",
                { value: "send" },
              ),
            ],
          },
          drafts.length && {
            action: "email-discard",
            title: "Discard a draft",
            submit: "Discard draft",
            fields: [hidden, pick(drafts, "Draft")],
          },
          active.length && {
            action: "email-stop",
            title: "Stop an active email",
            submit: "Stop email",
            fields: [hidden, pick(active, "Active email")],
          },
          {
            action: "email-sender",
            title: "Set the sender",
            submit: "Save sender",
            fields: [
              hidden,
              field("name", "Sender name", "text", {
                value: sender?.name,
                maxlength: 100,
              }),
              field("address", "Sender address", "email", {
                value: sender?.address,
                hint: "Must use a domain verified in Resend",
              }),
              field("postal", "Postal address", "text", {
                value: sender?.postal,
                maxlength: 300,
                hint: "Shown in every email. Many countries require it",
              }),
            ],
          },
          options.origin &&
            options.vault && {
              action: "email-hook",
              title: "Record delivery events",
              submit: "Save webhook secret",
              fields: [
                hidden,
                field("secret", "Resend signing secret", "password"),
              ],
              note:
                "In Resend, add a webhook for delivered, opened, clicked, bounced, complained and failed events with this address: " +
                options.origin +
                "/webhooks/resend/" +
                reference(options.vault, "webhook", tenant, product),
            },
          {
            action: "contacts-import",
            import: "contacts-import",
            columns: ["email", "consent"],
            optional: ["name", "tags"],
            title: "Import contacts",
            submit: "Import contacts",
            fields: [hidden, file("Contacts CSV")],
            note: "Separate tags with spaces. Consent describes when and how the person agreed. Rows without it, or that say no, stay pending and are never emailed. “Unsubscribed” or “opted out” records an opt-out. Imported people do not start a welcome sequence.",
          },
          contacts.length && {
            action: "contact-erase",
            title: "Remove a contact",
            submit: "Remove contact",
            fields: [
              hidden,
              field("id", "Contact", "select", {
                options: contacts.slice(0, 1000).map((c) => [c.id, c.email]),
              }),
              field(
                "confirm",
                "Permanently remove this contact and their history",
                "checkbox",
                { value: "erase" },
              ),
            ],
          },
        ].filter(Boolean)
      : [],
    notes: [
      !product &&
        "Choose a product to prepare or approve email. " +
          products(db).length +
          " products are available.",
      "Only contacts with recorded consent are emailed. Consent is checked again immediately before each message.",
      "Every message carries an unsubscribe link and your postal address. Permanent bounces and complaints stop future email to that person.",
      "Approval applies to one version of the message, audience and sender. Changing the sender stops approved emails.",
      "Opens are often undercounted or inflated by mail applications. Treat them as a rough signal.",
      "Resend may charge for volume above your plan. Prism does not change your plan.",
    ],
  };
}
export const emailActions = {
  "email-create": saveEmail,
  "email-approve": (db, v, c) => approveEmail(db, v, c.options),
  "email-stop": stopEmail,
  "email-discard": discardEmail,
  "email-sender": saveSender,
  "email-hook": saveHook,
  "contact-erase": eraseContact,
};
