import {
  cadences,
  deleteBriefing,
  generateBriefing,
  markBriefing,
  removeSchedule,
  saveSchedule,
  sections,
} from "./briefings.js";
import { scopeName } from "./goals.js";
import {
  choices,
  field,
  pageOf,
  pageSize,
  products,
  title,
} from "./view-kit.js";
const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const clock = (hour) => String(hour).padStart(2, "0") + ":00";
export function briefingsView(db, { product, query }) {
  const page = pageOf(
    query,
    "briefings",
    db
      .prepare("SELECT count(*) n FROM briefings WHERE (?='' OR product=?)")
      .get(product, product).n,
  );
  const rows = db
    .prepare(
      `SELECT id,product,cadence,starts,ends,created,read,schedule FROM briefings WHERE (?='' OR product=?) ORDER BY created DESC,rowid DESC LIMIT ${pageSize} OFFSET ?`,
    )
    .all(product, product, page.offset);
  const full = db
    .prepare(
      "SELECT * FROM briefings WHERE (?='' OR product=?) ORDER BY id=? DESC,created DESC,rowid DESC LIMIT 1",
    )
    .get(product, product, query.get("id") ?? "");
  const body = full && JSON.parse(full.body);
  const schedules = db
    .prepare(
      "SELECT * FROM briefing_schedules WHERE (?='' OR product=?) ORDER BY next",
    )
    .all(product, product);
  const name = (r) =>
    `${title(r.cadence)} · ${scopeName(db, r.product)} · ${r.starts === r.ends ? r.starts : r.starts + " to " + r.ends}`;
  const heading = full && name(full);
  const zone = schedules[0]?.zone ?? full?.zone ?? "UTC";
  const scope = product
    ? { name: "product", type: "hidden", value: product }
    : field("product", "Scope", "select", {
        required: false,
        options: [
          ["", "Whole business"],
          ...products(db).map((p) => [p.id, p.name]),
        ],
      });
  const included = (chosen) =>
    Object.entries(sections).map(([k, n]) =>
      field("include_" + k, n, "checkbox", {
        value: "yes",
        required: false,
        checked: !chosen || chosen.includes(k),
      }),
    );
  const include = included();
  const frequency = field("cadence", "Period", "select", {
    options: choices(cadences),
    value: "weekly",
  });
  const zoneField = field("zone", "Time zone", "text", {
    value: zone,
    // Only a zone nobody chose yet is filled in from this device.
    zone: !schedules.length && !full,
    hint: "For example Europe/London",
  });
  const delivery = (s) => [
    field("hour", "Delivery hour", "select", {
      options: Array.from({ length: 24 }, (_, h) => [String(h), clock(h)]),
      value: String(s?.hour ?? 8),
    }),
    field("weekday", "Weekday for weekly briefings", "select", {
      options: weekdays.map((d, i) => [String(i), d]),
      value: String(s?.weekday ?? 1),
    }),
    s ? { ...zoneField, value: s.zone, zone: false } : zoneField,
  ];
  const list = rows.map((r) => [r.id, name(r) + (r.read ? "" : " · unread")]);
  return {
    cards: [],
    tables: [
      full && {
        title: "Findings · " + heading,
        columns: [["Finding"], ["Evidence"], ["Open", "go"]],
        rows: body.findings,
        empty: "No notable changes were found in the recorded data.",
      },
      ...(body?.tables ?? []),
      {
        title: "Briefing history" + page.label,
        columns: [["Briefing"], ["Origin"], ["Generated", "date"], ["State"]],
        rows: rows.map((r) => [
          name(r),
          r.schedule ? "Scheduled" : "Manual or removed schedule",
          r.created,
          r.read ? "Read" : "Unread",
        ]),
        empty: "No briefings yet. Generate one or add a schedule.",
      },
      schedules.length && {
        title: "Briefing schedules",
        columns: [
          ["Schedule"],
          ["Delivery"],
          ["Next", "date"],
          ["Last", "date"],
          ["Status"],
        ],
        rows: schedules.map((s) => [
          title(s.cadence) + " · " + scopeName(db, s.product),
          (s.cadence === "weekly" ? weekdays[s.weekday] + " " : "") +
            clock(s.hour) +
            " " +
            s.zone,
          s.next,
          s.last,
          s.error ?? "Active",
        ]),
      },
    ],
    forms: [
      rows.length > 1 && {
        view: true,
        title: "Open another briefing",
        submit: "Open briefing",
        fields: [
          field("id", "Briefing", "select", {
            options: list,
            value: full.id,
          }),
        ],
      },
      page.form(true, "Show older briefings"),
      full && {
        action: "briefing-mark",
        title: full.read
          ? "Mark this briefing unread"
          : "Mark this briefing read",
        submit: full.read ? "Mark unread" : "Mark read",
        fields: [{ name: "id", type: "hidden", value: full.id }],
      },
      {
        action: "briefing-generate",
        title: "Generate a briefing now",
        submit: "Generate briefing",
        fields: [
          scope,
          frequency,
          field("before", "Last period ending before", "date", {
            required: false,
            hint: "Leave empty for the latest finished period",
          }),
          zoneField,
          ...include,
        ],
      },
      {
        action: "briefing-schedule",
        title: "Schedule briefings",
        submit: "Save schedule",
        fields: [scope, frequency, ...delivery(), ...include],
        note: "Saving the same scope and period again replaces that schedule. Monthly, quarterly and annual briefings arrive on the first day after the period.",
      },
      ...schedules.map((s) => ({
        action: "briefing-schedule",
        title:
          "Change " + s.cadence + " schedule · " + scopeName(db, s.product),
        submit: "Update schedule",
        fields: [
          { name: "product", type: "hidden", value: s.product ?? "" },
          { name: "cadence", type: "hidden", value: s.cadence },
          ...delivery(s),
          ...included(JSON.parse(s.include)),
        ],
      })),
      schedules.length && {
        action: "briefing-unschedule",
        title: "Remove a briefing schedule",
        submit: "Remove schedule",
        fields: [
          field("schedule", "Schedule", "select", {
            options: schedules.map((s) => [
              s.id,
              title(s.cadence) + " · " + scopeName(db, s.product),
            ]),
          }),
        ],
      },
      rows.length && {
        action: "briefing-delete",
        title: "Delete a briefing",
        submit: "Delete briefing",
        fields: [
          field("id", "Briefing to delete", "select", { options: list }),
          field("confirm", "Delete this briefing permanently", "checkbox", {
            value: "delete",
          }),
        ],
      },
    ].filter(Boolean),
    notes: [
      "Briefings are written by fixed rules from records Prism already holds. No artificial intelligence or paid service is used.",
      "Findings compare recorded figures. They do not claim what caused a change.",
      "A saved briefing keeps the figures known when it was generated. Generate it again to include later records.",
      "Campaign and usage figures cover the whole calendar month named in their title, because providers report them by month.",
      "Subscriptions and releases follow the briefing's time zone. Money uses the date on each record, and providers date sales in UTC.",
      "Daily and weekly costs appear on the day they were recorded, so a monthly bill can make one day look expensive.",
      "Briefings arrive in Prism and its notifications only. They are not emailed. If the server was off, the latest finished period is written when it starts.",
    ],
  };
}
export const briefingActions = {
  "briefing-generate": generateBriefing,
  "briefing-schedule": saveSchedule,
  "briefing-unschedule": removeSchedule,
  "briefing-mark": markBriefing,
  "briefing-delete": deleteBriefing,
};
