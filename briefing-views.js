import {
  cadences,
  deleteBriefing,
  generateBriefing,
  markBriefing,
  removeSchedule,
  saveSchedule,
  sections,
} from "./briefings.js";
import { validDate } from "./domain.js";
import { scopeName } from "./goals.js";
import { choices, day, field, pageOf, products, title } from "./view-kit.js";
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
const spoken = (iso, options) =>
  new Date(iso).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
    ...options,
  });
// "November 2026" reads better than two dates that span one whole month.
function periodName({ cadence, starts, ends }) {
  if (starts === ends) return spoken(starts);
  if (cadence === "monthly") return spoken(starts, { day: undefined });
  if (cadence === "annual") return starts.slice(0, 4);
  if (cadence === "quarterly")
    return `Q${Math.floor(Number(starts.slice(5, 7)) / 3) + 1} ${starts.slice(0, 4)}`;
  return `${spoken(starts, { year: undefined })} to ${spoken(ends)}`;
}
// Headline figures come from the saved tables, so they always agree.
function figures(body) {
  const pick = [
    ["Net revenue"],
    ["Estimated operating profit"],
    ["Monthly recurring revenue"],
    ["Active paid subscriptions"],
  ];
  return pick.flatMap(([name]) => {
    const row = body.tables
      .filter((t) => t.columns[1]?.[0] === "This period")
      .flatMap((t) => t.rows)
      .find((r) => r[0] === name);
    return row?.[1]
      ? [
          [
            name,
            row[1],
            "typed",
            row[3] === null ? "No comparable earlier period" : "",
            { change: row[3], text: "from the period before" },
          ],
        ]
      : [];
  });
}
const parts = ["Briefing", "Archive", "Schedules"];
export function briefingsView(db, { product, query }) {
  const cadence = cadences.includes(query.get("cadence"))
    ? query.get("cadence")
    : "";
  const only = product || (query.get("scope") ?? "").slice(0, 200);
  const date = (name) =>
    validDate(query.get(name) ?? "") ? query.get(name) : "";
  const since = date("since"),
    until = date("until");
  const unread = query.get("state") === "unread";
  const where = `FROM briefings WHERE (?='' OR product IS nullif(?,'business')) AND (?='' OR cadence=?) AND (?='' OR ends>=?) AND (?='' OR starts<=?)${unread ? " AND read=0" : ""}`;
  const values = [only, cadence, since, until].flatMap((v) => [v, v]);
  const page = pageOf(
    query,
    "briefings",
    db.prepare("SELECT count(*) n " + where).get(...values).n,
    25,
  );
  const rows = db
    .prepare(
      `SELECT id,product,cadence,starts,ends,created,read,schedule ${where} ORDER BY created DESC,rowid DESC LIMIT 25 OFFSET ?`,
    )
    .all(...values, page.offset);
  const total = db
    .prepare("SELECT count(*) n FROM briefings WHERE (?='' OR product=?)")
    .get(product, product).n;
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
  const by = (tone) =>
    (body?.findings ?? [])
      .filter((f) => (f[3] ?? "") === tone)
      .map((f) => f.slice(0, 3));
  // Two short comparisons fit beside each other. Everything else needs the width.
  const wide = (t) =>
    t.columns[1]?.[0] !== "This period" || body.tables.length < 2;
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
      when: s ? undefined : { cadence: ["weekly"] },
      ...(s && s.cadence !== "weekly" && { type: "hidden" }),
      value: String(s?.weekday ?? 1),
    }),
    s ? { ...zoneField, value: s.zone, zone: false } : zoneField,
  ];
  const when = (s) =>
    (s.cadence === "weekly" ? weekdays[s.weekday] + "s at " : "At ") +
    clock(s.hour) +
    ", " +
    s.zone;
  const opened = query.get("id") && !query.get("archive");
  return {
    groups: parts,
    group: opened ? parts[0] : undefined,
    cards: [],
    visuals: [
      full
        ? {
            type: "article",
            kind: title(full.cadence) + " briefing",
            title: periodName(full),
            scope: scopeName(db, full.product),
            created: full.created,
            zone: full.zone,
            read: !!full.read,
            // Briefings saved before summaries existed have none.
            summary: body.summary ?? [],
            figures: figures(body),
            good: by("good"),
            bad: by("bad"),
            other: by(""),
            sections: body.tables
              .map((t, i) => ({
                title: t.title,
                table: i + 1,
                wide: wide(t),
                rows: t.rows.length,
              }))
              .filter((s) => s.rows || s.title === "Missing information"),
          }
        : {
            type: "list",
            title: "No briefings yet",
            items: [],
            empty:
              "A briefing summarizes revenue, subscriptions, goals and anything that needs attention for one period. Generate one now or add a schedule.",
          },
      {
        type: "list",
        group: "Archive",
        title: "Saved briefings" + page.label,
        pager: page.pager && { ...page.pager, with: { archive: 1 } },
        items: rows.map((r) => ({
          name: `${title(r.cadence)} · ${periodName(r)}`,
          detail:
            scopeName(db, r.product) +
            " · " +
            (r.schedule ? "Scheduled" : "Generated by hand"),
          unread: !r.read,
          status: [r.read ? "Read" : "Unread", r.read ? "neutral" : "accent"],
          at: r.created,
          actions: [
            ["load", { id: r.id, archive: "" }, "Open"],
            [
              "delete",
              { id: r.id, lock: ["id"], title: "Delete " + name(r) },
              "Delete",
            ],
          ],
        })),
        empty: total
          ? "No briefings match these filters."
          : "No briefings yet. Generate one or add a schedule.",
      },
      {
        type: "list",
        group: "Schedules",
        title: "Briefing schedules",
        items: schedules.map((s) => ({
          name: title(s.cadence) + " · " + scopeName(db, s.product),
          detail:
            when(s) +
            " · " +
            (s.last ? "Last written " + day(s.last) : "Nothing written yet"),
          error: s.error,
          status: s.error ? ["Failed, will retry", "bad"] : ["Active", "good"],
          at: s.next,
          actions: [
            ["schedule:" + s.id, {}, "Change"],
            [
              "unschedule",
              {
                schedule: s.id,
                lock: ["schedule"],
                title: `Remove ${s.cadence} schedule · ${scopeName(db, s.product)}`,
              },
              "Remove",
            ],
          ],
        })),
        empty:
          "No schedules yet. A schedule writes a briefing by itself after each period.",
      },
    ],
    filters: total > 1 && {
      group: "Archive",
      reset: { briefings: 1, archive: 1 },
      fields: [
        field("cadence", "Frequency", "select", {
          required: false,
          options: [["", "All frequencies"], ...choices(cadences)],
          value: cadence,
        }),
        !product &&
          field("scope", "Product", "select", {
            required: false,
            options: [
              ["", "All briefings"],
              ["business", "Whole business"],
              ...products(db).map((p) => [p.id, p.name]),
            ],
            value: only,
          }),
        field("since", "From", "date", { required: false, value: since }),
        field("until", "To", "date", { required: false, value: until }),
        field("state", "State", "select", {
          required: false,
          options: [
            ["", "Read and unread"],
            ["unread", "Unread"],
          ],
          value: unread ? "unread" : "",
        }),
      ].filter(Boolean),
    },
    tables: full
      ? [
          {
            title: "Findings",
            columns: [["Finding"], ["Evidence"], ["Open", "go"]],
            rows: body.findings.map((f) => f.slice(0, 3)),
            empty: "No notable changes were found in the recorded data.",
          },
          ...body.tables.map((t) => ({ ...t, open: false })),
        ]
      : [],
    forms: [
      {
        action: "briefing-generate",
        title: "Generate a briefing now",
        submit: "Generate briefing",
        primary: true,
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
      full && {
        action: "briefing-mark",
        title: full.read ? "Mark unread" : "Mark read",
        direct: true,
        submit: full.read ? "Mark unread" : "Mark read",
        fields: [
          { name: "id", type: "hidden", value: full.id },
          { name: "read", type: "hidden", value: full.read ? "no" : "yes" },
        ],
      },
      {
        action: "briefing-schedule",
        group: "Schedules",
        primary: true,
        title: "Schedule briefings",
        submit: "Save schedule",
        fields: [scope, frequency, ...delivery(), ...include],
        note: "Saving the same scope and period again replaces that schedule. Monthly, quarterly and annual briefings arrive on the first day after the period.",
      },
      ...schedules.map((s) => ({
        key: "schedule:" + s.id,
        row: true,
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
      {
        key: "unschedule",
        row: true,
        danger: true,
        action: "briefing-unschedule",
        title: "Remove a briefing schedule",
        submit: "Remove schedule",
        note: "Briefings already written are kept.",
        fields: [{ name: "schedule", type: "hidden", value: "" }],
      },
      {
        key: "delete",
        row: true,
        danger: true,
        action: "briefing-delete",
        title: "Delete a briefing",
        submit: "Delete briefing",
        fields: [
          { name: "id", type: "hidden", value: "" },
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
