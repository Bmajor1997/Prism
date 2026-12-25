import {
  approveEmail,
  audience,
  discardEmail,
  eraseContact,
  personal,
  placeholder,
  readiness,
  reference,
  saveEmail,
  saveHook,
  saveSender,
  states,
  stopEmail,
  tally,
  why,
} from "./email.js";
import { ratio } from "./money.js";
import { day, field, file, nameOf, products, title } from "./view-kit.js";
const names = {
  campaign: "One-time email",
  welcome: "Welcome sequence",
  reengage: "Re-engagement",
};
const [campaigns, automations, audiences, templates, results, setup] = [
  "Campaigns",
  "Automations",
  "Audiences",
  "Templates",
  "Delivery",
  "Sender",
];
const statusOf = {
  draft: ["Draft", "neutral"],
  approved: ["Approved", "accent"],
  finished: ["Finished", "good"],
  stopped: ["Stopped", "warn"],
};
const people = (n) =>
  n.toLocaleString("en-US") + (n === 1 ? " person" : " people");
const wait = (n) => (n === 1 ? "1 day" : n + " days");
// The message as text only. The browser never receives markup to run.
const proof = (e, sender) => {
  const unknown = (e.subject + e.body)
    .match(placeholder)
    ?.find((p) => p !== "{{name}}");
  return {
    from: sender ? `${sender.name} <${sender.address}>` : null,
    subject: personal(e.subject, ""),
    body: personal(e.body, ""),
    footer: [why + " Unsubscribe", sender?.postal ?? "Your postal address"],
    named: (e.subject + e.body).includes("{{name}}"),
    problem: unknown
      ? unknown + " cannot be filled in. Only {{name}} is supported."
      : null,
  };
};
const counted = (counts) => ({
  type: "facts",
  title: "This audience today",
  rows: Object.entries(counts).map(([k, n]) => [
    k === "subscribed" ? "Eligible" : states[k] + " · left out",
    n,
    "n",
  ]),
});
const rate = (part, whole) =>
  ((part / whole) * 100).toFixed(1) + "% of accepted";
export function emailView(db, { product, options, tenant, now }) {
  const rows = db
    .prepare(
      `SELECT e.*,count(d.id) total,sum(d.status='queued') queued,sum(d.sent IS NOT NULL) sent,sum(d.status='delivered') delivered,sum(d.status='sent') accepted,
 sum(d.status='bounced') bounced,sum(d.status='complained') complained,sum(d.status='failed') failed,sum(d.status='unknown') unknown,sum(d.status='sending') sending,sum(d.status='skipped') skipped,
 sum(d.opened IS NOT NULL) opened,sum(d.clicked IS NOT NULL) clicked
 FROM emails e LEFT JOIN email_deliveries d ON d.email=e.id WHERE (?='' OR e.product=?)
 AND (e.status IN ('draft','approved') OR e.id IN (SELECT id FROM emails WHERE (?='' OR product=?) ORDER BY created DESC LIMIT 100))
 GROUP BY e.id ORDER BY e.created DESC`,
    )
    .all(product, product, product, product);
  const all = db
    .prepare(
      `SELECT sum(d.sent IS NOT NULL) sent,sum(d.status='delivered') delivered,sum(d.status IN ('bounced','complained')) lost,
 sum(d.opened IS NOT NULL) opened,sum(d.clicked IS NOT NULL) clicked FROM email_deliveries d JOIN emails e ON e.id=d.email WHERE (?='' OR e.product=?)`,
    )
    .get(product, product);
  const sum = (key) => all[key] ?? 0;
  const sent = sum("sent");
  const checks = product ? readiness(db, product, options) : [];
  const missing = checks.filter((c) => c.problem);
  const history = rows.filter((r) => r.total);
  const outcomes = db
    .prepare(
      "SELECT d.status,count(*) n FROM email_deliveries d JOIN emails e ON e.id=d.email WHERE (?='' OR e.product=?) GROUP BY 1",
    )
    .all(product, product);
  const outcome = (...names) =>
    outcomes
      .filter((o) => names.includes(o.status))
      .reduce((n, o) => n + o.n, 0);
  // One reading of each audience serves every count on the page.
  const everyone = new Map(
    products(db)
      .filter((p) => !product || p.id === product)
      .map((p) => [p.id, audience(db, p.id)]),
  );
  const reach = (r) => tally(everyone.get(r.product).people, r.segment);
  const contacts = db
    .prepare(
      "SELECT id,email FROM audience_contacts WHERE product=? ORDER BY email",
    )
    .all(product);
  const listed = [...everyone.values()].flatMap((a) => a.people);
  const total = tally(listed);
  const problems = db
    .prepare(
      `SELECT c.email,e.name,d.status,d.reason,d.attempt FROM email_deliveries d JOIN emails e ON e.id=d.email JOIN audience_contacts c ON c.id=d.contact
 WHERE (?='' OR e.product=?) AND d.status IN ('bounced','complained','failed','unknown') ORDER BY d.attempt DESC LIMIT 100`,
    )
    .all(product, product);
  const tags = [...new Set(listed.flatMap((p) => p.tags))].sort();
  const hidden = { name: "product", type: "hidden", value: product };
  const drafts = rows.filter((r) => r.status === "draft"),
    active = rows.filter((r) => r.status === "approved");
  const saved = db
    .prepare(
      "SELECT * FROM email_templates WHERE (?='' OR product=?) ORDER BY name",
    )
    .all(product, product);
  const plans = db
    .prepare("SELECT id,name FROM campaigns WHERE product=? ORDER BY name")
    .all(product);
  const senders = new Map(
    db
      .prepare("SELECT * FROM email_senders")
      .all()
      .map((r) => [r.product, r]),
  );
  const sender = senders.get(product);
  const owner = (r) => (product ? [] : [nameOf(db, r.product)]);
  const segment = (r) => (r.segment ? "Tagged " + r.segment : "Everyone");
  // Buttons carry the email they act on, so nobody picks it from a list.
  const decisions = (r) =>
    !product
      ? []
      : r.status === "draft"
        ? [
            [
              "email-approve",
              { id: r.id, lock: ["id"], title: "Review " + r.name },
              "Review and approve",
            ],
            [
              "email-discard",
              { id: r.id, lock: ["id"], title: "Discard " + r.name },
              "Discard",
            ],
          ]
        : r.status === "approved"
          ? [
              [
                "email-stop",
                { id: r.id, lock: ["id"], title: "Stop " + r.name },
                "Stop",
              ],
            ]
          : [];
  const card = (r) => ({
    name: r.name,
    detail: [...owner(r), names[r.kind], segment(r)].join(" · "),
    status:
      r.status === "approved" && r.kind === "campaign"
        ? r.starts > now
          ? ["Scheduled", "accent"]
          : ["Sending", "accent"]
        : statusOf[r.status],
    message: proof(r, senders.get(r.product)),
    facts: [
      r.status === "draft" &&
        r.kind === "campaign" && ["Eligible now", reach(r).subscribed, "n"],
      r.status === "draft" && ["Saved", r.created, "date"],
      r.starts && [r.starts > now ? "Starts" : "Started", r.starts, "date"],
      r.total > 0 && ["Accepted by Resend", r.sent, "n"],
      r.total > 0 && ["Confirmed delivered", r.delivered, "n"],
      r.queued > 0 && ["Waiting", r.queued, "n"],
      r.bounced + r.complained > 0 && [
        "Bounced or complained",
        r.bounced + r.complained,
        "n",
      ],
      r.failed > 0 && ["Failed", r.failed, "n"],
      r.unknown > 0 && ["Unknown", r.unknown, "n"],
    ].filter(Boolean),
    actions: decisions(r),
  });
  // A sequence is read from its first step to its last.
  const flows = [...everyone.keys()].flatMap((id) =>
    ["welcome", "reengage"].flatMap((kind) => {
      const steps = rows
        .filter((r) => r.product === id && r.kind === kind)
        .sort((a, b) => a.days - b.days || a.created.localeCompare(b.created));
      if (!steps.length) return [];
      return [
        {
          type: "flow",
          group: automations,
          title: names[kind] + (product ? "" : " · " + nameOf(db, id)),
          note:
            kind === "welcome"
              ? "Each person receives each step once. Only consent given after a step's approval counts, and imported people do not start it."
              : "Each person receives it once, and only when an open or click was ever recorded for this product.",
          trigger:
            kind === "welcome"
              ? "Someone gives consent"
              : "Someone stops opening and clicking",
          steps: steps.map((r) => ({
            ...card(r),
            wait: r.days
              ? wait(r.days) +
                (kind === "welcome" ? " after consent" : " quiet")
              : "At once",
          })),
        },
      ];
    }),
  );
  const broadcasts = rows.filter((r) => r.kind === "campaign");
  const bySegment = Object.fromEntries(
    ["", ...tags].map((t) => [t, counted(tally(listed, t))]),
  );
  const panel = (name, by, panels, where, otherwise) => ({
    name,
    type: "panel",
    required: false,
    by,
    panels,
    in: where,
    otherwise,
  });
  const message = (r) => ({
    type: "proof",
    ...proof(r, senders.get(r.product)),
  });
  return {
    groups: [campaigns, automations, audiences, templates, results, setup],
    alerts: missing.length
      ? [
          `Email cannot be sent for this product yet. ${missing.length === 1 ? "One requirement is" : missing.length + " requirements are"} open under Sender. Drafts can still be prepared.`,
        ]
      : [],
    visuals: [
      {
        type: "emails",
        group: campaigns,
        title: "One-time emails",
        note: "Each one is sent once, to the exact people counted when you approve it.",
        items: broadcasts.map(card),
        empty: product
          ? saved.length
            ? "No one-time email yet. Prepare one from a template."
            : "Save a template first. It becomes the text of an email."
          : "No one-time email has been prepared.",
      },
      ...(flows.length
        ? flows
        : [
            {
              type: "list",
              group: automations,
              title: "Sequences",
              items: [],
              empty:
                "No sequence yet. Prepare an email and choose Welcome sequence or Re-engagement.",
            },
          ]),
      {
        type: "bars",
        half: true,
        group: audiences,
        title: "Who can be emailed",
        note: "Only subscribed people are ever emailed.",
        unit: "n",
        rows: Object.entries(states).map(([k, name]) => [name, total[k], ""]),
        empty: "No contact is saved yet.",
      },
      tags.length && {
        type: "bars",
        half: true,
        group: audiences,
        title: "Eligible people by tag",
        note: "One person can have several tags.",
        unit: "n",
        rows: tags
          .map((t) => {
            const c = tally(listed, t),
              n = Object.values(c).reduce((a, b) => a + b, 0);
            return [t, c.subscribed, `of ${people(n)}`];
          })
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12),
      },
      {
        type: "emails",
        group: templates,
        title: "Templates",
        note: "A template has no recipients and is never sent. Its text is copied when you prepare an email.",
        items: saved.map((t) => ({
          name: t.name,
          detail: [...owner(t), "Saved " + day(Date.parse(t.created))].join(
            " · ",
          ),
          status: ["Template", "neutral"],
          message: proof(t, senders.get(t.product)),
          facts: [],
          actions: product
            ? [
                [
                  "email-create",
                  { template: t.id, title: "Prepare " + t.name },
                  "Prepare an email",
                ],
              ]
            : [],
        })),
        empty: "No template yet. Write one under Email templates below.",
      },
      {
        type: "bars",
        half: true,
        group: results,
        title: "Where every message stands",
        note: "Only Resend can confirm a delivery. Accepted is not delivered.",
        unit: "n",
        rows: [
          [
            "Confirmed delivered",
            outcome("delivered"),
            "The recipient's server took it",
          ],
          ["Accepted by Resend", outcome("sent"), "Not confirmed yet"],
          ["Waiting to be sent", outcome("queued", "sending"), ""],
          ["Bounced", outcome("bounced"), ""],
          ["Spam complaint", outcome("complained"), "Never emailed again"],
          ["Failed", outcome("failed"), "Not sent"],
          [
            "Unknown",
            outcome("unknown"),
            "May have been sent, so never repeated",
          ],
          ["Skipped", outcome("skipped"), "Left out before sending"],
        ],
        empty: "Nothing has been sent from Prism.",
      },
      sent > 0 && {
        type: "bars",
        half: true,
        group: results,
        title: "After Resend accepted them",
        note: "Mail applications hide or invent opens, so read them as a rough signal.",
        unit: "n",
        rows: [
          ["Accepted", sent, ""],
          ["Delivered", sum("delivered"), rate(sum("delivered"), sent)],
          ["Opened", sum("opened"), rate(sum("opened"), sent)],
          ["Clicked", sum("clicked"), rate(sum("clicked"), sent)],
        ],
      },
      product && {
        type: "list",
        half: true,
        group: setup,
        title: "Before email can be sent",
        items: checks.map((c) => ({
          name: c.name,
          detail:
            c.problem ??
            (c.waiting ? "Checked after a sender is saved." : undefined),
          status: c.problem
            ? ["Needed", "warn"]
            : c.waiting
              ? ["Not checked", "neutral"]
              : ["Ready", "good"],
        })),
      },
      ...(product ? [sender] : [...senders.values()]).map((r) => ({
        type: "facts",
        half: true,
        group: setup,
        title: product ? "Sender" : "Sender · " + nameOf(db, r.product),
        rows: [
          ["Name", r?.name ?? "Not saved yet"],
          ["Address", r?.address ?? "Not saved yet"],
          ["Postal address", r?.postal ?? "Not saved yet"],
        ],
      })),
    ].filter(Boolean),
    cards: [
      [
        "Eligible people",
        total.subscribed,
        "n",
        "Of " + people(listed.length) + " saved",
      ],
      [
        "Drafts to review",
        drafts.length,
        "n",
        "Nothing is sent without approval",
      ],
      ["Active emails", active.length, "n", "Approved and not finished"],
      [
        "Delivered",
        ratio(sum("delivered"), sent),
        "pct",
        "Of messages Resend accepted",
      ],
      [
        "Subscribed",
        total.subscribed,
        "n",
        "Consent recorded and not withdrawn",
        undefined,
        { group: audiences },
      ],
      [
        "Left out",
        listed.length - total.subscribed,
        "n",
        "Kept on record and never emailed",
        undefined,
        { group: audiences },
      ],
      [
        "Kept after removal",
        [...everyone.values()].reduce((n, a) => n + a.kept, 0),
        "n",
        "Removed people who must not be emailed again",
        undefined,
        { group: audiences },
      ],
      [
        "Accepted by Resend",
        sent,
        "n",
        "All emails",
        undefined,
        { group: results },
      ],
      [
        "Delivered",
        ratio(sum("delivered"), sent),
        "pct",
        "Confirmed by Resend",
        undefined,
        { group: results },
      ],
      [
        "Bounced or complained",
        ratio(sum("lost"), sent),
        "pct",
        "Permanent ones are not emailed again",
        undefined,
        { group: results },
      ],
    ],
    tables: [
      {
        title: "Emails and sequences",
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
          reach(r).subscribed,
          r.queued ?? 0,
          r.starts,
        ]),
      },
      history.length && {
        title: "Delivery results",
        group: results,
        columns: [
          ["Email"],
          ["Accepted", "n"],
          ["Delivered", "n"],
          ["Opened", "n"],
          ["Clicked", "n"],
          ["Bounced", "n"],
          ["Complaints", "n"],
          ["Accepted, not confirmed", "n"],
          ["Failed", "n"],
          ["Unknown", "n"],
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
          r.accepted,
          r.failed,
          r.unknown,
          r.skipped,
        ]),
      },
      problems.length && {
        title: "Delivery problems",
        group: results,
        note: "The 100 most recent. A failed message was not sent. An unknown one may have been, so Prism never sends it again.",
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
        group: audiences,
        columns: [["Tag"], ...Object.values(states).map((n) => [n, "n"])],
        rows: tags.map((t) => [t, ...Object.values(tally(listed, t))]),
      },
    ],
    forms: product
      ? [
          saved.length && {
            key: "email-create",
            action: "email-create",
            title: "Prepare an email",
            submit: "Save as draft",
            primary: true,
            wide: true,
            steps: ["Message", "Audience", "Timing", "Check"],
            fields: [
              hidden,
              field("template", "Template", "select", {
                options: saved.map((t) => [t.id, t.name]),
              }),
              panel(
                "message",
                "template",
                Object.fromEntries(saved.map((t) => [t.id, message(t)])),
                0,
              ),
              field("segment", "Segment tag", "text", {
                required: false,
                in: 1,
                suggest: tags,
                hint: "Leave empty for every subscribed contact",
                none: "Everyone who subscribed",
              }),
              panel("audience", "segment", bySegment, 1, {
                type: "facts",
                title: "Nobody has this tag yet",
                rows: [["Eligible", 0, "n"]],
              }),
              field("kind", "Type", "select", {
                in: 2,
                options: Object.entries(names),
                about: {
                  campaign: "Sent once to everyone who is eligible",
                  welcome:
                    "Sent to each person after they give consent. Add several with different waits to build a sequence",
                  reengage:
                    "Sent once to each person who has not opened or clicked for a while",
                },
              }),
              field("days", "Days to wait", "number", {
                in: 2,
                when: { kind: ["welcome", "reengage"] },
                value: "0",
                min: 0,
                max: 365,
                hint: "Welcome: days after consent. Re-engagement: at least 14 days without an open or click",
              }),
              plans.length &&
                field("campaign", "Marketing campaign", "select", {
                  in: 2,
                  required: false,
                  options: [["", "None"], ...plans.map((c) => [c.id, c.name])],
                }),
              { name: "summary", type: "summary", in: 3, label: "Your draft" },
            ].filter(Boolean),
            note: "Saving a draft sends nothing. The template text is copied, so later edits do not change this email.",
          },
          drafts.length && {
            key: "email-approve",
            action: "email-approve",
            row: true,
            title: "Approve for delivery",
            submit: "Approve delivery",
            wide: true,
            steps: ["Message", "Audience", "Delivery", "Approval"],
            fields: [
              hidden,
              { name: "id", type: "hidden", value: "" },
              panel(
                "message",
                "id",
                Object.fromEntries(drafts.map((r) => [r.id, message(r)])),
                0,
              ),
              panel(
                "audience",
                "id",
                Object.fromEntries(
                  drafts.map((r) => [
                    r.id,
                    {
                      ...counted(reach(r)),
                      note:
                        segment(r) +
                        ". " +
                        {
                          campaign: "Every eligible person receives it once.",
                          welcome:
                            "None of these people receive it now. It starts for each person who gives consent after you approve it.",
                          reengage: `Only eligible people without an open or click for ${wait(r.days)} receive it.`,
                        }[r.kind],
                    },
                  ]),
                ),
                1,
              ),
              field("starts", "Start time (UTC)", "datetime-local", {
                in: 2,
                required: false,
                hint: "Leave empty to start now",
              }),
              panel(
                "delivery",
                "id",
                Object.fromEntries(
                  drafts.map((r) => [
                    r.id,
                    {
                      type: "facts",
                      title: "How it is sent",
                      rows: [
                        ["Type", names[r.kind]],
                        r.kind !== "campaign" && ["Wait", wait(r.days)],
                        ["Sender", sender && proof(r, sender).from],
                        [
                          "Ready to send",
                          missing.length
                            ? "No. Finish the steps under Sender first"
                            : "Yes",
                        ],
                      ].filter(Boolean),
                    },
                  ]),
                ),
                2,
              ),
              field("count", "Number of recipients", "number", {
                in: 3,
                when: {
                  id: drafts
                    .filter((r) => r.kind === "campaign")
                    .map((r) => r.id),
                },
                min: 0,
                hint: "Type the eligible number from the Audience step. If it changes before you approve, Prism asks again",
              }),
              field(
                "confirm",
                "Send to real recipients who consented",
                "checkbox",
                { value: "send", in: 3 },
              ),
            ],
          },
          drafts.length && {
            key: "email-discard",
            action: "email-discard",
            row: true,
            title: "Discard a draft",
            submit: "Discard draft",
            note: "The draft is deleted. Nothing was sent from it.",
            fields: [hidden, { name: "id", type: "hidden", value: "" }],
          },
          active.length && {
            key: "email-stop",
            action: "email-stop",
            row: true,
            title: "Stop an active email",
            submit: "Stop email",
            note: "Messages that are still waiting are cancelled. Messages already sent cannot be taken back, and a stopped email cannot be started again.",
            fields: [hidden, { name: "id", type: "hidden", value: "" }],
          },
          {
            group: setup,
            action: "email-sender",
            title: sender ? "Change the sender" : "Set the sender",
            note:
              sender && active.length
                ? "Changing the sender stops every approved email. Each one needs a new approval."
                : undefined,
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
              group: setup,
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
            group: audiences,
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
            group: audiences,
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
