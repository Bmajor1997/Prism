import { sections } from "./detail-sections.js";
import {
  detailHistory,
  detailSchedules,
  details,
  eventMap,
  requestDetails,
  saveEventMap,
  scheduleDetails,
  sourceKey,
  sources,
} from "./provider-details.js";
import { noText, recurringTerms } from "./feedback.js";
import {
  earliest,
  latest,
  loadEvents,
  timelines,
} from "./subscription-metrics.js";
import { basisFor } from "./profit.js";
import { measure, metrics, report, shared } from "./metrics.js";
import { monthEnd, monthStart, ratio, shiftMonth } from "./money.js";
import { day, field, file, products, title } from "./view-kit.js";
const length = 86400000;
const providerNames = {
  posthog: "PostHog",
  posthogEU: "PostHog EU",
  googleAnalytics: "Google Analytics",
  googleSearch: "Search Console",
  revenuecat: "RevenueCat",
};

function funnelTable(data, map) {
  const reached = data.steps.map((_, i) =>
    data.rows.filter((r) => r[0] > i).reduce((n, r) => n + r[1], 0),
  );
  return {
    columns: [
      ["Step"],
      ["People", "n"],
      ["From first step", "pct"],
      ["From previous step", "pct"],
      ["Dropped", "n"],
    ],
    rows: data.steps.map((event, i) => [
      map.labels[event] ?? event,
      reached[i],
      ratio(reached[i], reached[0]),
      i ? ratio(reached[i], reached[i - 1]) : null,
      i ? reached[i - 1] - reached[i] : 0,
    ]),
  };
}
// Counts whole days, weeks or months so gaps between cohorts stay visible.
function periodIndex(date, unit) {
  if (unit === "month")
    return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  return Math.round(Date.parse(date) / length / (unit === "week" ? 7 : 1));
}
function cohortTable(data, unit) {
  const groups = new Map();
  let last = 0,
    end = 0;
  for (const [start, later, people] of data.rows) {
    if (!groups.has(start)) groups.set(start, []);
    groups.get(start)[later] = people;
    last = Math.max(last, later);
    end = Math.max(end, periodIndex(start, unit) + later);
  }
  return {
    columns: [
      ["Started"],
      ["People", "n"],
      ...Array.from({ length: last }, (_, i) => ["+" + (i + 1), "pct"]),
    ],
    rows: [...groups].map(([start, r]) => [
      start,
      r[0] ?? null,
      // Periods after the newest activity have not happened yet.
      ...Array.from({ length: last }, (_, i) =>
        periodIndex(start, unit) + i + 1 > end
          ? null
          : ratio(r[i + 1] ?? 0, r[0]),
      ),
    ]),
  };
}
function sectionTable(source, kind, row, map, many) {
  const def = sections[source.provider][kind];
  // A funnel counts the steps that were asked for, whatever they are now.
  const earlier =
    def.steps &&
    row.data &&
    row.data.steps?.join("\n") !== map.funnel.join("\n");
  // These lists always show the moment they were read.
  const read =
    def.current && row.synced ? " (read " + day(row.synced) + ")" : "";
  const name = (many ? providerNames[source.provider] + " · " : "") + def.title;
  const shape =
    def.steps && row.data
      ? funnelTable(row.data, map)
      : def.cohort && row.data
        ? cohortTable(row.data, def.cohort)
        : { columns: def.columns, rows: row.data?.rows ?? [] };
  return {
    title:
      name +
      read +
      (earlier ? " (earlier event names)" : "") +
      (row.data?.partial ? " (partial)" : ""),
    ...shape,
    empty: row.error || "Nothing recorded for this period.",
  };
}
export function connectionForms(db, product, month, providers) {
  const mapped = sources(db, product).filter((s) =>
    providers.includes(s.provider),
  );
  const available = mapped.filter((s) => s.available);
  const choose = (list) =>
    field("source", "Connected source", "select", {
      options: list.map((s) => [
        sourceKey(s),
        providerNames[s.provider] + " · " + s.name,
      ]),
    });
  return [
    available.length && {
      action: "details-refresh",
      title: "Refresh detailed reports",
      submit: "Queue refresh",
      fields: [
        choose(available),
        field("month", "Month", "month", { value: month }),
        field("confirm", "Send these aggregate read-only queries", "checkbox", {
          value: "aggregate",
        }),
      ],
      note: "Each refresh sends one query per section. Queries can count toward your provider plan.",
    },
    // A source that lost access can still have a schedule to stop.
    mapped.length && {
      action: "details-schedule",
      title: "Automatic detailed refresh",
      submit: "Save automatic refresh",
      fields: [
        choose(mapped),
        field("interval", "Frequency", "select", {
          options: [
            ["7", "Weekly"],
            ["1", "Daily"],
            ["stop", "Stop"],
          ],
        }),
        field(
          "confirm",
          "Authorize recurring queries for 30 days",
          "checkbox",
          { value: "authorize-30-days", required: false },
        ),
      ],
    },
  ].filter(Boolean);
}
export const attentionTable = (errors) =>
  errors.length && {
    title: "Sections needing attention",
    columns: [
      ["Source"],
      ["Section"],
      ["Reason"],
      ["Last good report", "date"],
    ],
    rows: errors,
  };
export function connectionTables(db, product) {
  const schedules = detailSchedules(db, product);
  const history = detailHistory(db, product);
  return [
    history.length && {
      title: "Refresh history",
      columns: [
        ["Requested", "date"],
        ["Source"],
        ["Month"],
        ["Status"],
        ["Saved", "n"],
        ["Failed", "n"],
      ],
      rows: history.map((j) => [
        j.created,
        providerNames[j.provider] + " · " + j.name,
        j.month,
        j.note ??
          (j.finished
            ? "Finished"
            : JSON.parse(j.pending).length + " sections waiting"),
        j.saved,
        j.failed,
      ]),
    },
    schedules.length && {
      title: "Automatic refresh",
      columns: [["Every"], ["Next", "date"], ["Authorized until", "date"]],
      rows: schedules.map((s) => [
        s.days === 1 ? "Day" : "Week",
        s.due,
        s.expires,
      ]),
    },
  ];
}
// Saved sections with their errors, newest report always retained.
export function sectionTables(db, product, month, providers) {
  const map = eventMap(db, product);
  const mapped = sources(db, product).filter((s) =>
    providers.includes(s.provider),
  );
  const errors = [];
  let fresh = null;
  const tables = mapped.flatMap((s) => {
    const saved = details(db, s, month);
    return Object.keys(sections[s.provider])
      .filter((kind) => saved[kind])
      .map((kind) => {
        const row = saved[kind];
        if (row.synced) fresh = Math.max(fresh ?? 0, row.synced);
        if (row.error)
          errors.push([
            providerNames[s.provider],
            sections[s.provider][kind].title,
            row.error,
            row.synced,
          ]);
        return sectionTable(s, kind, row, map, mapped.length > 1);
      });
  });
  return { mapped, tables, errors, fresh };
}
export function behaviorView(db, { month, product, now }) {
  const providers = ["posthog", "posthogEU", "googleAnalytics", "googleSearch"];
  const map = eventMap(db, product);
  const { mapped, tables, errors, fresh } = sectionTables(
    db,
    product,
    month,
    providers,
  );
  const use = report(db, product, "usage", month),
    before = shiftMonth(month, -1),
    prior = use && report(db, product, "usage", before, use.key),
    daily = use && report(db, product, "daily", month, use.key);
  const u = use?.rows[0];
  // Part of a month always looks like a fall beside a whole one.
  const whole = (r, m) => r && Math.min(r.asOf, now) >= monthEnd(m);
  const p = whole(prior, before) ? prior.rows[0] : null;
  const change = (i) =>
    use && !whole(use, month)
      ? "Month so far"
      : p?.[i]
        ? (((u[i] - p[i]) / p[i]) * 100).toFixed(1) + "% vs prior month"
        : "No prior comparison";
  const average = daily?.rows.length
    ? daily.rows.reduce((n, r) => n + r[1], 0) / daily.rows.length
    : null;
  const events = report(db, product, "events", month, use?.key);
  const named = [...new Set([...map.funnel, ...map.features])];
  const seen = new Map(events?.rows.map((r) => [r[0], r]));
  const history = Array.from({ length: 12 }, (_, i) => shiftMonth(month, -i))
    .map((m) => [m, report(db, product, "usage", m)])
    .filter(([, r]) => r)
    .map(([m, r]) => [
      m,
      r.rows[0][1],
      r.rows[0][2],
      r.rows[0][3],
      r.rows[0][5],
      r.source,
    ]);
  return {
    fresh,
    cards: use
      ? [
          ["Monthly active people", u[1], "n", change(1)],
          ["Weekly active people", u[3], "n", "Final 7 days of the period"],
          [
            "Average daily active people",
            average,
            "n",
            daily ? "Across days with activity" : "Daily report not loaded",
          ],
          ["New people", u[2], "n", change(2)],
          [
            "Returning people",
            Math.max(0, u[1] - u[2]),
            "n",
            "Active people first seen earlier",
          ],
          ["Sessions", u[5], "n", change(5)],
          ["Sessions per person", ratio(u[5], u[1]), "n", use.source],
          [
            "Daily to monthly ratio",
            ratio(average, u[1]),
            "pct",
            "How often people return",
          ],
        ]
      : [],
    tables: [
      attentionTable(errors),
      named.length && {
        title: "Mapped events and feature adoption",
        open: true,
        columns: [
          ["Name"],
          ["Event"],
          ["Use"],
          ["Times", "n"],
          ["People", "n"],
          ["Adoption", "pct"],
          ["Check"],
        ],
        rows: named.map((event) => {
          const r = seen.get(event);
          return [
            [
              ...new Set(
                [map.labels[event], map.featureLabels[event]].filter(Boolean),
              ),
            ].join(" · "),
            event,
            !map.featureLabels[event]
              ? "Funnel"
              : map.labels[event]
                ? "Funnel and feature"
                : "Feature",
            r?.[1] ?? null,
            r?.[2] ?? null,
            ratio(r?.[2] ?? null, u?.[1] ?? null),
            !events
              ? "Not checked yet"
              : r
                ? "Observed"
                : events.partial
                  ? "Not in the saved sample"
                  : "Not observed this month",
          ];
        }),
      },
      ...tables,
      history.length > 1 && {
        title: "Usage history",
        columns: [
          ["Month"],
          ["Active people", "n"],
          ["New people", "n"],
          ["Final 7 days", "n"],
          ["Sessions", "n"],
          ["Source"],
        ],
        rows: history,
      },
      ...connectionTables(db, product),
    ],
    forms: [
      ...connectionForms(db, product, month, providers),
      product && {
        action: "event-map",
        title: "Set event names",
        submit: "Save event names",
        fields: [
          { name: "product", type: "hidden", value: product },
          field("funnel", "Funnel steps, in order", "textarea", {
            required: false,
            value: map.funnel.map((e) => map.labels[e] + " = " + e).join("\n"),
            hint: "One per line: Name = event_name. The final step counts as the conversion",
          }),
          field("features", "Feature events", "textarea", {
            required: false,
            value: map.features
              .map((e) => map.featureLabels[e] + " = " + e)
              .join("\n"),
          }),
        ],
        note: "Each application has its own event names. The report shows whether each one was observed.",
      },
    ].filter(Boolean),
    notes: [
      !mapped.length &&
        "No analytics source is assigned here. Connect PostHog, Google Analytics or Search Console under Integrations, then assign it to this product.",
      "People are the provider's anonymous or identified profiles. One person using two devices can count twice.",
      "New people were first seen by the provider this month. When two sources are connected, the cards use PostHog and never add them together.",
      "Funnel steps must happen in order within 14 days and inside the selected month. Retention follows people first seen in the period shown and counts any event as a return.",
      "First-touch sources come from the first visit PostHog recorded. Partial tables were shortened or thresholded by the provider.",
      "Replay links open recordings that already exist in PostHog. Prism does not enable recording.",
    ],
  };
}

// "Non-blocking" and "unblocked" say the opposite.
const blocking =
  /(?<!\b(?:non|not|un)[-_ ]?)block|critical|urgent|\bp0\b|\bsev-?[01]\b/i;
function snapshot(db, product) {
  const row = db
    .prepare("SELECT * FROM development_snapshots WHERE product=?")
    .get(product);
  return row && { ...JSON.parse(row.payload), synced: Date.parse(row.synced) };
}
export function releasesView(db, { month, product, now }) {
  if (!product) return choose;
  const snap = snapshot(db, product);
  const releases = db
    .prepare(
      "SELECT * FROM development_events WHERE product=? AND published IS NOT NULL ORDER BY published DESC LIMIT 30",
    )
    .all(product);
  const { basis } = basisFor(db, product);
  const sales =
    basis === "provider"
      ? "SELECT sum(cents) n FROM provider_ledger WHERE kind='revenue' AND product=? AND date>=? AND date<?"
      : "SELECT sum(cents) n FROM entries WHERE kind='revenue' AND product=? AND date>=? AND date<?";
  const revenue = db.prepare(sales);
  const events = loadEvents(db, product);
  const starts = timelines(events)
    .filter((s) => s.observedStart && s.paid[0])
    .map((s) => s.paid[0].start);
  const covered = earliest(events);
  const feedback = db.prepare(
    "SELECT count(*) n FROM feedback WHERE type='bug' AND product=? AND created>=? AND created<?",
  );
  const firstFeedback = Date.parse(
    db
      .prepare("SELECT min(created) at FROM feedback WHERE product=?")
      .get(product).at,
  );
  // A period before anyone could report a bug says nothing about bugs.
  const bugs = (a, b) =>
    firstFeedback <= a ? feedback.get(product, day(a), day(b)).n : null;
  const rows = releases.map((r) => {
    const at = Date.parse(r.published.slice(0, 10));
    const before = at - 14 * length,
      after = at + 14 * length;
    const done = after <= now;
    const sum = (a, b) => revenue.get(product, day(a), day(b)).n;
    const fresh = (a, b) =>
      covered <= a ? starts.filter((t) => t >= a && t < b).length : null;
    return [
      r.title,
      day(at),
      sum(before, at),
      done ? sum(at, after) : null,
      fresh(before, at),
      done ? fresh(at, after) : null,
      bugs(before, at),
      done ? bugs(at, after) : null,
    ];
  });
  const blockers = (snap?.issues ?? []).filter((i) =>
    i.labels?.some((l) => blocking.test(l)),
  );
  const inMonth = db
    .prepare(
      "SELECT count(*) n FROM development_events WHERE product=? AND published LIKE ?",
    )
    .get(product, month + "%").n;
  return {
    fresh: snap?.synced,
    cards: snap
      ? [
          ["Releases this month", inMonth, "n", "Published on GitHub"],
          [
            "Open pull requests",
            snap.pulls.length,
            "n",
            snap.pulls.filter((p) => p.draft).length + " drafts, latest 20",
          ],
          [
            "Open issues sampled",
            snap.issues.length,
            "n",
            "Most recently updated",
          ],
          [
            "Labelled blockers",
            snap.issues.some((i) => i.labels) ? blockers.length : null,
            "n",
            "Blocking, critical, urgent or P0",
          ],
        ]
      : [],
    tables: [
      {
        title: "Release comparison",
        columns: [
          ["Release"],
          ["Date"],
          ["Revenue, 14 days before", "usd"],
          ["Revenue, 14 days after", "usd"],
          ["New subscriptions before", "n"],
          ["New subscriptions after", "n"],
          ["Bug reports before", "n"],
          ["Bug reports after", "n"],
        ],
        rows,
        empty: "No published releases have been synchronized.",
      },
      {
        title: "Blockers",
        columns: [["Issue"], ["Labels"], ["Updated"], ["Source", "link"]],
        rows: blockers.map((i) => [
          i.title,
          i.labels.join(", "),
          i.updated?.slice(0, 10) ?? "Unknown",
          i.url,
        ]),
        empty: !snap
          ? "Connect a repository to check its issues."
          : !snap.issues.some((i) => i.labels)
            ? "Labels are not loaded yet. Synchronize the repository again."
            : "No sampled open issue has a blocking label.",
      },
      {
        title: "Workflow runs",
        columns: [["Workflow"], ["Branch"], ["Status"], ["Source", "link"]],
        rows: (snap?.workflows ?? []).map((w) => [
          w.title,
          w.branch ?? "Unknown",
          title(w.conclusion ?? w.status),
          w.url,
        ]),
      },
      {
        title: "Version history",
        columns: [["Version"], ["Published"], ["Source", "link"]],
        rows: releases.map((r) => [r.title, r.published.slice(0, 10), r.url]),
      },
    ],
    forms: [],
    notes: [
      !snap &&
        "Connect a repository under Integrations → GitHub to load releases, pull requests, issues and workflow runs.",
      "Before and after figures show timing only. Pricing, marketing, seasons and other releases can cause the same change.",
      "The after columns stay unavailable until 14 full days have passed.",
      "GitHub access is read-only and covers the most recent page of each list.",
    ],
  };
}
const choose = {
  cards: [],
  tables: [],
  forms: [],
  notes: ["Choose a product to open this report."],
};
export function healthView(db, { month, product, now }) {
  const rows = [];
  for (const p of products(db).filter((p) => !product || p.id === product)) {
    const add = (signal, status, detail, at) =>
      rows.push([p.name, signal, status, detail, at ?? null]);
    const people = measure(db, "app_stability", p.id, month, now);
    const errors = report(db, p.id, "errors", month);
    add(
      "Application errors",
      !errors
        ? "Unavailable"
        : errors.rows.length
          ? "Observed"
          : "None recorded",
      !errors
        ? "No error report for this month"
        : errors.rows.reduce((n, r) => n + r[2], 0).toLocaleString("en-US") +
            " errors" +
            (people.value === null
              ? ""
              : " · at least " +
                (people.value * 100).toFixed(1) +
                "% of people without errors"),
      errors?.asOf,
    );
    const snap = snapshot(db, p.id);
    const failed = db
      .prepare("SELECT error FROM integrations WHERE product=?")
      .get(p.id)?.error;
    add(
      "Automated checks",
      failed
        ? "Needs attention"
        : !snap
          ? "Unavailable"
          : ({
              attention: "Needs attention",
              in_progress: "Running",
              unknown: "No runs found",
            }[snap.health] ?? "No failures observed"),
      failed
        ? "The last synchronization failed" +
            (snap ? ". The saved result can be out of date" : "")
        : snap
          ? snap.repository
          : "No repository connected",
      snap?.synced,
    );
    const open = db
      .prepare(
        "SELECT count(*) n,sum(priority IN ('high','urgent')) urgent FROM feedback WHERE product=? AND status<>'resolved' AND id NOT IN (SELECT feedback FROM feedback_details)",
      )
      .get(p.id);
    add(
      "Customer feedback",
      open.urgent ? "Needs attention" : open.n ? "Open items" : "None open",
      open.n + " open · " + (open.urgent ?? 0) + " high or urgent",
    );
    const events = loadEvents(db, p.id);
    const billing = events.filter(
      (e) =>
        e.type === "BILLING_ISSUE" &&
        e.at >= monthStart(month) &&
        e.at < monthEnd(month),
    ).length;
    const from = earliest(events);
    const seen = events.length && from < monthEnd(month);
    add(
      "Billing issues",
      !seen ? "Unavailable" : billing ? "Observed" : "None recorded",
      !events.length
        ? "No subscription events"
        : !seen
          ? "Events start on " + day(from)
          : billing +
            (from > monthStart(month) ? " since " + day(from) : " this month"),
      events.length ? latest(events) : null,
    );
    const failing = sources(db, p.id).filter(
      (s) =>
        s.account_error ||
        !s.available ||
        Object.values(details(db, s, month)).some((r) => r.error),
    );
    const linked = sources(db, p.id).length;
    add(
      "Data connections",
      failing.length
        ? "Needs attention"
        : linked
          ? "No failures observed"
          : "Unavailable",
      linked
        ? failing.length + " of " + linked + " need attention"
        : "No analytics source assigned",
    );
  }
  const attention = rows.filter((r) => r[2] === "Needs attention").length;
  return {
    cards: [
      [
        "Signals needing attention",
        attention,
        "n",
        "Across " + rows.length + " checks",
      ],
      [
        "Signals unavailable",
        rows.filter((r) => r[2] === "Unavailable").length,
        "n",
        "Not connected or not loaded",
      ],
    ],
    tables: [
      {
        title: "Observed signals",
        columns: [
          ["Product"],
          ["Signal"],
          ["Status"],
          ["Detail"],
          ["Source time", "date"],
        ],
        rows,
      },
    ],
    forms: [],
    notes: [
      "Prism lists observed signals and does not calculate a health score. An unavailable signal is not a healthy one.",
      "People affected by several errors can be counted more than once, so the share without errors is a minimum.",
    ],
  };
}
export function feedbackView(db, { month, product, now }) {
  const rows = db
    .prepare(
      "SELECT f.*,d.rating,d.version FROM feedback f LEFT JOIN feedback_details d ON d.feedback=f.id WHERE (?='' OR f.product=?)",
    )
    .all(product, product);
  const recent = rows.filter((r) => Date.parse(r.created) >= now - 90 * length);
  const rated = rows.filter((r) => r.rating);
  const inMonth = rows.filter((r) => r.created.startsWith(month));
  const versions = [...new Set(rated.map((r) => r.version || "Not provided"))];
  return {
    cards: [
      ["Feedback this month", inMonth.length, "n", "By date recorded"],
      [
        "Open items",
        rows.filter((r) => r.status !== "resolved" && !r.rating).length,
        "n",
        "All dates, without imported reviews",
      ],
      [
        "Average rating",
        rated.length
          ? rated.reduce((n, r) => n + r.rating, 0) / rated.length
          : null,
        "n",
        rated.length + " imported reviews, not the store average",
      ],
    ],
    tables: [
      {
        title: "Recurring topics",
        columns: [["Phrase"], ["Items", "n"], ["Open", "n"], ["Example"]],
        rows: recurringTerms(recent.filter((r) => r.body !== noText)),
        empty:
          "No phrase appears in three or more items from the last 90 days.",
      },
      {
        title: "Feedback by type",
        columns: [["Type"], ["This month", "n"], ["Open", "n"], ["All", "n"]],
        rows: ["bug", "feature", "support", "review"].map((t) => {
          const of = rows.filter((r) => r.type === t);
          return [
            title(t),
            of.filter((r) => r.created.startsWith(month)).length,
            of.filter((r) => r.status !== "resolved").length,
            of.length,
          ];
        }),
      },
      {
        title: "Ratings by version",
        columns: [
          ["Version"],
          ["Reviews", "n"],
          ["Average", "n"],
          ["One or two stars", "n"],
        ],
        rows: versions.map((v) => {
          const of = rated.filter((r) => (r.version || "Not provided") === v);
          return [
            v,
            of.length,
            of.reduce((n, r) => n + r.rating, 0) / of.length,
            of.filter((r) => r.rating < 3).length,
          ];
        }),
      },
    ],
    forms: product
      ? [
          {
            action: "reviews-import",
            import: "reviews-import",
            columns: ["id", "date", "rating", "title", "body"],
            optional: ["version"],
            title: "Import reviews",
            submit: "Import reviews",
            fields: [
              { name: "product", type: "hidden", value: product },
              field("source", "Source", "text", { value: "App Store" }),
              file("Reviews CSV"),
            ],
            note: "Leave out reviewer names. Existing ids are skipped.",
          },
        ]
      : [],
    notes: [
      "Recurring topics count two-word phrases in feedback titles and text. They show repetition, not severity or cause.",
      "Reviews are imported from files you export. Prism does not connect to the App Store or Google Play.",
    ],
  };
}
export const comparisonView = (db, context) =>
  shared(() => comparison(db, context));
function comparison(db, { month, now }) {
  const all = products(db);
  const ids = Object.keys(metrics);
  const previous = shiftMonth(month, -1);
  return {
    cards: [],
    tables: Object.entries({
      "Finance and subscriptions": ids.slice(
        0,
        ids.indexOf("marketing_conversions"),
      ),
      "Usage and quality": ids.slice(ids.indexOf("marketing_conversions")),
    }).flatMap(([name, group]) => [
      {
        title: name,
        columns: [
          ["Product"],
          ...group.map((id) => [metrics[id].name, metrics[id].unit]),
        ],
        rows: all.map((p) => [
          p.name,
          ...group.map((id) => measure(db, id, p.id, month, now).value),
        ]),
      },
      {
        title: name + ", prior month",
        columns: [
          ["Product"],
          ...group.map((id) => [metrics[id].name, metrics[id].unit]),
        ],
        rows: all.map((p) => [
          p.name,
          ...group.map((id) => measure(db, id, p.id, previous, now).value),
        ]),
      },
    ]),
    forms: [],
    notes: [
      "Every product uses the same definitions. Products can use different sources, so check each product before comparing small differences.",
      month >= day(now).slice(0, 7) &&
        "The selected month is still in progress.",
    ],
  };
}
export const productActions = {
  "event-map": saveEventMap,
  "details-refresh": requestDetails,
  "details-schedule": scheduleDetails,
};
