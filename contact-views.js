import { addContact, updateConsent } from "./audience.js";
import { audience, eraseContact, states, tally } from "./email.js";
import {
  field,
  file,
  nameOf,
  pageOf,
  productField,
  products,
  title,
} from "./view-kit.js";

const tones = {
  subscribed: "good",
  pending: "neutral",
  unsubscribed: "neutral",
  suppressed: "warn",
  bounced: "bad",
  complained: "bad",
};
// What each state means for the next email to this person.
const meaning = {
  subscribed: "Can be emailed.",
  pending: "Not emailed until consent is recorded.",
  unsubscribed: "Opted out. Not emailed.",
  suppressed:
    "Opted out after an earlier email. New consent is needed before the next one.",
  bounced: "The address was refused for good. Consent does not change that.",
  complained: "Reported an email as spam. Consent does not change that.",
};
const blocked = ["suppressed", "bounced", "complained"];
const orders = {
  new: ["Newest first", (a, b) => b.created.localeCompare(a.created)],
  old: ["Oldest first", (a, b) => a.created.localeCompare(b.created)],
  email: ["By address", (a, b) => a.email.localeCompare(b.email)],
};
const consent = [
  ["pending", "Pending"],
  ["subscribed", "Subscribed"],
  ["unsubscribed", "Unsubscribed"],
];
const perPage = 25;
export function contactsView(db, { product, query }) {
  const everyone = products(db)
    .filter((p) => !product || p.id === product)
    .flatMap((p) =>
      audience(db, p.id).people.map((c) => ({ ...c, product: p.id })),
    );
  const total = tally(everyone);
  const tags = [...new Set(everyone.flatMap((c) => c.tags))].sort();
  const text = (query.get("q") ?? "").slice(0, 100).trim(),
    wanted = text.toLowerCase();
  const pick = (name, allowed) =>
    allowed.includes(query.get(name)) ? query.get(name) : "";
  const state = pick("state", [...Object.keys(states), "blocked"]),
    tag = pick("tag", tags),
    order = pick("order", Object.keys(orders)) || "new";
  const found = everyone
    .filter(
      (c) =>
        (!wanted ||
          c.email.includes(wanted) ||
          c.name.toLowerCase().includes(wanted)) &&
        (!state ||
          c.state === state ||
          (state === "blocked" && blocked.includes(c.state))) &&
        (!tag || c.tags.includes(tag)),
    )
    .sort((a, b) => orders[order][1](a, b) || a.email.localeCompare(b.email));
  const page = pageOf(query, "contacts", found.length, perPage);
  const history = db.prepare(
    "SELECT status,source,created FROM consent_events WHERE contact=? ORDER BY created DESC,rowid DESC",
  );
  const sent = db.prepare(
    "SELECT e.name,d.status,coalesce(d.attempt,d.due) at FROM email_deliveries d JOIN emails e ON e.id=d.email WHERE d.contact=? AND d.status NOT IN ('queued','skipped') ORDER BY 3 DESC LIMIT 1",
  );
  const filtered = !!(text || state || tag);
  return {
    cards: [
      ["Can be emailed", total.subscribed, "n", states.subscribed],
      ["Pending consent", total.pending, "n", "No clear consent yet"],
      ["Unsubscribed", total.unsubscribed, "n", "Left by their own choice"],
      [
        "Blocked",
        blocked.reduce((n, k) => n + total[k], 0),
        "n",
        "Bounces, spam complaints and suppressed addresses",
      ],
    ],
    filters: everyone.length
      ? {
          reset: { contacts: 1 },
          fields: [
            field("q", "Search name or address", "search", {
              required: false,
              maxlength: 100,
              value: text,
            }),
            field("state", "State", "select", {
              required: false,
              options: [
                ["", "Every state"],
                ...Object.entries(states),
                ["blocked", "All blocked"],
              ],
              value: state,
            }),
            tags.length &&
              field("tag", "Tag", "select", {
                required: false,
                options: [["", "Every tag"], ...tags.map((t) => [t, t])],
                value: tag,
              }),
            field("order", "Order", "select", {
              options: Object.entries(orders).map(([k, [name]]) => [k, name]),
              value: order,
            }),
          ].filter(Boolean),
        }
      : undefined,
    visuals: [
      {
        type: "people",
        title:
          found.length === 1
            ? "1 contact"
            : found.length.toLocaleString("en-US") + " contacts",
        pager: page.pager,
        items: found.slice(page.offset, page.offset + perPage).map((c) => {
          const events = history.all(c.id),
            [last] = events,
            mail = sent.get(c.id);
          const preset = { id: c.id, product: c.product };
          return {
            name: c.name.trim() || c.email,
            detail: [
              c.name.trim() && c.email,
              !product && nameOf(db, c.product),
            ]
              .filter(Boolean)
              .join(" · "),
            tags: c.tags,
            status: [states[c.state], tones[c.state]],
            meaning: meaning[c.state],
            evidence: last?.source || "No source recorded",
            last: mail && [mail.name, title(mail.status), mail.at],
            history: events.map((e) => [
              title(e.status),
              e.source || "No source recorded",
              e.created,
            ]),
            actions: [
              [
                "contact-consent",
                {
                  ...preset,
                  status: c.status,
                  title: "Record consent for " + c.email,
                },
                "Record consent",
              ],
              [
                "contact-erase",
                { ...preset, title: "Remove " + c.email },
                "Remove",
              ],
            ],
          };
        }),
        empty: filtered
          ? "Nobody matches these filters."
          : "No contact is saved yet. Add one person or import a file.",
      },
    ],
    tables: [
      {
        title: "Contacts" + page.label,
        pager: page.pager,
        columns: [
          ["Address"],
          ["Name"],
          ["State"],
          ["Tags"],
          ["Product"],
          ["Added", "date"],
        ],
        rows: found
          .slice(page.offset, page.offset + perPage)
          .map((c) => [
            c.email,
            c.name,
            states[c.state],
            c.tags.join(" "),
            nameOf(db, c.product),
            c.created,
          ]),
      },
    ],
    forms: [
      {
        action: "contact-add",
        title: "Add a contact",
        submit: "Add contact",
        primary: true,
        note: "Saving a contact sends nothing by itself. A person saved as subscribed can receive a welcome email you have approved.",
        fields: [
          productField(db, product),
          field("email", "Email address", "email", { maxlength: 254 }),
          field("name", "Name", "text", { required: false, maxlength: 200 }),
          field("tags", "Tags", "text", {
            required: false,
            maxlength: 300,
            hint: "Up to eight, separated by commas. For example launch,beta",
          }),
          field("status", "Consent", "select", { options: consent }),
          field("source", "Where the consent is recorded", "text", {
            required: false,
            maxlength: 500,
            hint: "Needed for subscribed people. For example a signup form and date",
          }),
        ],
      },
      product && {
        action: "contacts-import",
        import: "contacts-import",
        columns: ["email", "consent"],
        optional: ["name", "tags"],
        title: "Import contacts",
        submit: "Import contacts",
        fields: [
          { name: "product", type: "hidden", value: product },
          file("Contacts CSV"),
        ],
        note: "Separate tags with spaces. Consent describes when and how the person agreed. Rows without it, or that say no, stay pending and are never emailed. “Unsubscribed” or “opted out” records an opt-out. Imported people do not start a welcome sequence.",
      },
      {
        key: "contact-consent",
        action: "contact-consent",
        row: true,
        title: "Record consent",
        submit: "Record consent",
        note: "This adds to the history and replaces nothing. New consent can lift an unsubscribe, never a bounce or a spam complaint.",
        fields: [
          { name: "id", type: "hidden", value: "" },
          { name: "product", type: "hidden", value: product },
          field("status", "New consent", "select", { options: consent }),
          field("source", "Where it is recorded", "text", {
            required: false,
            maxlength: 500,
            hint: "Needed for subscribed people",
          }),
        ],
      },
      {
        key: "contact-erase",
        action: "contact-erase",
        row: true,
        danger: true,
        title: "Remove a contact",
        submit: "Remove contact",
        note: "Prism keeps only a one-way digest of an address that must not be emailed again.",
        fields: [
          { name: "id", type: "hidden", value: "" },
          { name: "product", type: "hidden", value: product },
          field(
            "confirm",
            "Permanently remove this contact and their history",
            "checkbox",
            { value: "erase" },
          ),
        ],
      },
    ],
    notes: [
      !product && "Choose a product to import a file.",
      "Consent is your recorded evidence. Prism cannot check that a person agreed or that an address works.",
      "Consent and blocks are checked again before every message.",
      "Prism keeps up to 1,000 contacts across all products.",
    ],
  };
}
export const contactActions = {
  "contact-add": (db, v) => {
    addContact(db, v);
    return { message: "Contact added. Nothing was sent" };
  },
  "contact-consent": (db, v) => {
    updateConsent(db, v);
    return { message: "Consent recorded" };
  },
  "contact-erase": eraseContact,
};
