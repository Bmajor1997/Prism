import { sections } from "./detail-sections.js";
import {
  detailHistory,
  details,
  eventMap,
  requestDetails,
  saveEventMap,
  scheduleDetails,
  sources,
} from "./provider-details.js";
import { partOf, parts, sectionBlocks } from "./behavior-blocks.js";
import {
  providerNames,
  sourceBlock,
  sourceForms,
  sourceStatus,
} from "./report-status.js";
import { noText, phrasesOf, recurringTerms } from "./feedback.js";
import {
  earliest,
  latest,
  loadEvents,
  timelines,
} from "./subscription-metrics.js";
import { basisFor } from "./profit.js";
import { measure, metrics, report, shared } from "./metrics.js";
import { monthEnd, monthStart, ratio, shiftMonth } from "./money.js";
import { day, field, file, pageOf, products, title } from "./view-kit.js";
const length = 86400000;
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
export function historyTable(db, product) {
  const history = detailHistory(db, product);
  return (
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
    }
  );
}
// Saved sections with their errors, newest report always retained.
export function sectionTables(db, product, month, providers) {
  const map = eventMap(db, product);
  const mapped = sources(db, product).filter((s) =>
    providers.includes(s.provider),
  );
  const errors = [];
  let fresh = null;
  const many = mapped.length > 1;
  const visuals = [];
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
        const table = sectionTable(s, kind, row, map, many);
        if (s.provider !== "revenuecat")
          visuals.push(
            ...sectionBlocks(
              s.provider,
              kind,
              row,
              table,
              many ? " · " + providerNames[s.provider] : "",
              map,
            ),
          );
        return { ...table, group: partOf(s.provider, kind) };
      });
  });
  return { mapped, tables, visuals, errors, fresh };
}
export function behaviorView(db, { month, product, now }) {
  const providers = ["posthog", "posthogEU", "googleAnalytics", "googleSearch"];
  const map = eventMap(db, product);
  const { mapped, tables, visuals, errors, fresh } = sectionTables(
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
  const moved = (i) =>
    whole(use, month) && p?.[i]
      ? { change: (u[i] - p[i]) / p[i], text: "vs prior month" }
      : null;
  const change = (i) =>
    use && !whole(use, month)
      ? "Month so far"
      : p?.[i]
        ? ""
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
  // One source, or a change of provider would look like a change in use.
  const year = Array.from({ length: 12 }, (_, i) => shiftMonth(month, i - 11));
  const past = use
    ? year.map((m) => report(db, product, "usage", m, use.key)?.rows[0])
    : [];
  const features = map.features.map((event) => [
    map.featureLabels[event],
    ratio(seen.get(event)?.[2] ?? null, u?.[1] ?? null),
    seen.has(event)
      ? seen.get(event)[2].toLocaleString("en-US") + " people"
      : !events
        ? "Not loaded yet"
        : events.partial
          ? "Not in the saved sample"
          : "Not observed this month",
  ]);
  const checked = (event) =>
    !events
      ? ["Not checked yet", "neutral"]
      : seen.has(event)
        ? ["Observed", "good"]
        : events.partial
          ? ["Not in the saved sample", "neutral"]
          : ["Not observed this month", "warn"];
  const status = sourceStatus(db, product, month, providers, now);
  const observed = {
    checked: !!events,
    seen: (events?.rows ?? []).map((r) => [r[0], r[1]]),
  };
  const blocks = [
    past.filter(Boolean).length > 1 && {
      type: "trend",
      group: parts.overview,
      title: "Monthly active and new people",
      note:
        "From " +
        use.source +
        "." +
        (whole(use, month) ? "" : " The last month is still in progress."),
      labels: year,
      series: [
        { name: "Active people", values: past.map((r) => r?.[1] ?? null) },
        { name: "New people", values: past.map((r) => r?.[2] ?? null) },
      ],
      unit: "n",
    },
    ...visuals,
    features.length && {
      type: "bars",
      group: parts.steps,
      half: true,
      title: "Feature adoption",
      note: "The share of monthly active people who used each feature.",
      rows: features.toSorted((a, b) => (b[1] ?? -1) - (a[1] ?? -1)),
      unit: "pct",
      empty:
        events && u
          ? "None of these events were observed this month."
          : "Refresh the analytics source to see how many people use each feature.",
    },
    product && {
      type: "list",
      group: parts.steps,
      half: features.length > 0,
      title: "Funnel steps",
      note: "Steps count in this order, within 14 days. The last one is the conversion.",
      items: map.funnel.map((event, i) => ({
        name: i + 1 + ". " + map.labels[event],
        detail: event,
        status: checked(event),
      })),
      empty:
        "No funnel is set. Name the events that lead to a sale, in order, to see where people stop.",
    },
    status.length && sourceBlock(status, parts.sources),
  ].filter(Boolean);
  const own = (g) =>
    g === parts.overview ||
    (g === parts.steps && product) ||
    blocks.some((b) => b.group === g) ||
    tables.some((t) => t.group === g);
  return {
    fresh,
    groups: Object.values(parts).filter(own),
    visuals: blocks,
    alerts: mapped.length
      ? []
      : [
          "No analytics source is assigned here. Connect PostHog, Google Analytics or Search Console under Integrations, then assign it to this product.",
        ],
    cards: use
      ? [
          ["Monthly active people", u[1], "n", change(1), moved(1)],
          ["Weekly active people", u[3], "n", "Final 7 days of the period"],
          [
            "Average daily active people",
            average,
            "n",
            daily ? "Across days with activity" : "Daily report not loaded",
          ],
          ["New people", u[2], "n", change(2), moved(2)],
          [
            "Returning people",
            Math.max(0, u[1] - u[2]),
            "n",
            "Active people first seen earlier",
          ],
          ["Sessions", u[5], "n", change(5), moved(5)],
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
      { ...attentionTable(errors), group: parts.sources },
      named.length && {
        group: parts.steps,
        title: "Mapped events and feature adoption",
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
      { ...historyTable(db, product), group: parts.sources },
    ].filter((t) => t?.title),
    forms: [
      ...sourceForms(month),
      product && {
        group: parts.steps,
        primary: !map.funnel.length,
        wide: true,
        action: "event-map",
        title: "Set event names",
        submit: "Save event names",
        fields: [
          { name: "product", type: "hidden", value: product },
          {
            name: "funnel",
            type: "steps",
            item: "step",
            max: 8,
            label: "Funnel steps, in order",
            hint: "What people do on the way to a sale. The last step counts as the conversion.",
            value: map.funnel.map((e) => [map.labels[e], e]),
            ...observed,
          },
          {
            name: "features",
            type: "steps",
            item: "feature",
            max: 40,
            label: "Feature events",
            hint: "One event for each feature you want to follow.",
            value: map.features.map((e) => [map.featureLabels[e], e]),
            ...observed,
          },
        ],
        note: "Each application has its own event names. The report shows whether each one was observed.",
      },
    ].filter(Boolean),
    notes: [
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
  const wait = (i) => {
    const later =
      rows[i][3] === null && rows[i][5] === null && rows[i][7] === null;
    return later && Date.parse(rows[i][1]) + 14 * length > now
      ? "After figures need 14 full days, on " +
          day(Date.parse(rows[i][1]) + 14 * length) +
          "."
      : "";
  };
  const labelled = snap?.issues.some((i) => i.labels);
  const blockers = (snap?.issues ?? []).filter((i) =>
    i.labels?.some((l) => blocking.test(l)),
  );
  const inMonth = db
    .prepare(
      "SELECT count(*) n FROM development_events WHERE product=? AND published LIKE ?",
    )
    .get(product, month + "%").n;
  const shown = 6;
  return {
    fresh: snap?.synced,
    visuals: [
      {
        type: "timeline",
        title: "Releases",
        note:
          "Fourteen days before and after each one. Other changes at the same time can cause the same difference." +
          (rows.length > shown
            ? ` The latest ${shown} are shown. Release comparison lists all of them.`
            : ""),
        items: rows.slice(0, shown).map((r, i) => {
          const done = !wait(i);
          const pair = (name, k, unit) => [
            name,
            r[k],
            done ? r[k + 1] : "later",
            unit,
          ];
          return {
            title: r[0],
            date: r[1],
            url: releases[i].url,
            note: wait(i),
            compare: [
              pair("Revenue", 2, "usd"),
              pair("New subscriptions", 4, "n"),
              pair("Bug reports", 6, "n"),
            ],
          };
        }),
        empty: snap
          ? "No published releases have been synchronized."
          : "Connect a repository under Integrations → GitHub to see releases.",
      },
    ],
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
            labelled ? blockers.length : null,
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
        open: blockers.length > 0,
        columns: [["Issue"], ["Labels"], ["Updated"], ["Source", "link"]],
        rows: blockers.map((i) => [
          i.title,
          i.labels.join(", "),
          i.updated?.slice(0, 10) ?? "Unknown",
          i.url,
        ]),
        empty: !snap
          ? "Connect a repository to check its issues."
          : !labelled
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
    const labelled = snap?.issues.filter((i) => i.labels);
    const critical = labelled?.filter((i) =>
      i.labels.some((l) => blocking.test(l)),
    ).length;
    add(
      "Critical issues",
      !labelled?.length
        ? "Unavailable"
        : critical
          ? "Needs attention"
          : "None labelled",
      !snap
        ? "No repository connected"
        : !labelled.length
          ? "No open issue with label data"
          : critical +
            " labelled critical, urgent or blocking in " +
            labelled.length +
            " sampled issues",
      snap?.synced,
    );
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
  const tones = {
    "Needs attention": "bad",
    Observed: "warn",
    "Open items": "accent",
    Running: "accent",
    Unavailable: "neutral",
    "No runs found": "neutral",
  };
  // Where the records behind each signal are listed.
  const areas = [
    ["Stability", "Application errors", "Analytics"],
    ["Development activity", "Automated checks", "Development"],
    ["Critical issues", "Critical issues", "Development"],
    ["Customer feedback", "Customer feedback", "Feedback"],
    ["Subscriptions", "Billing issues", "Subscriptions"],
    ["Analytics availability", "Data connections", "Analytics"],
  ];
  const id = Object.fromEntries(products(db).map((p) => [p.name, p.id]));
  return {
    visuals: [
      {
        type: "signals",
        areas: areas.map(([name, signal, tab]) => ({
          name,
          items: rows
            .filter((r) => r[1] === signal)
            .map(([who, , status, detail, at]) => ({
              product: who,
              status,
              detail,
              at,
              tone: tones[status] ?? "good",
              go: ["Open", "Products", tab, id[who], month],
            })),
        })),
      },
    ],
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
const starText = (n) => n + (n === 1 ? " star" : " stars");
export function feedbackView(db, { month, product, query, now }) {
  const rows = db
    .prepare(
      "SELECT f.*,d.rating,d.version FROM feedback f LEFT JOIN feedback_details d ON d.feedback=f.id WHERE (?='' OR f.product=?)",
    )
    .all(product, product);
  const recent = rows.filter((r) => Date.parse(r.created) >= now - 90 * length);
  const rated = rows.filter((r) => r.rating);
  const inMonth = rows.filter((r) => r.created.startsWith(month));
  const versions = [...new Set(rated.map((r) => r.version || "Not provided"))];
  const pick = (name, list) =>
    list.includes(query.get(name)) ? query.get(name) : "";
  const q = (query.get("q") ?? "").trim().slice(0, 100),
    stars = pick("rating", ["1", "2", "3", "4", "5", "none"]),
    version = pick("version", versions),
    type = pick("type", ["bug", "feature", "support", "review"]),
    state = pick("state", ["open", "resolved"]);
  const topics = recurringTerms(recent.filter((r) => r.body !== noText));
  const topic = pick(
    "topic",
    topics.map(([phrase]) => phrase),
  );
  const matching = rows
    .filter(
      (r) =>
        (!q ||
          (r.title + "\n" + r.body).toLowerCase().includes(q.toLowerCase())) &&
        (!topic || phrasesOf(r).has(topic)) &&
        (!stars ||
          (stars === "none" ? !r.rating : r.rating === Number(stars))) &&
        (!version || (r.rating && (r.version || "Not provided") === version)) &&
        (!type || r.type === type) &&
        (!state || (r.status === "resolved") === (state === "resolved")),
    )
    .sort((a, b) => (a.created < b.created ? 1 : -1));
  const page = pageOf(query, "items", matching.length, 20);
  const year = Array.from({ length: 12 }, (_, i) => shiftMonth(month, i - 11));
  const first = rows.map((r) => r.created.slice(0, 7)).sort()[0];
  const perMonth = (match) =>
    year.map((m) =>
      // Months before the first record say nothing about feedback.
      !first || m < first
        ? null
        : rows.filter((r) => r.created.startsWith(m) && match(r)).length,
    );
  const average = (list) =>
    list.length ? list.reduce((n, r) => n + r.rating, 0) / list.length : null;
  const names = new Map(products(db).map((p) => [p.id, p.name]));
  const any = (label) => ["", label];
  const list = "Browse feedback";
  return {
    groups: ["Summary", list],
    filters: {
      group: list,
      reset: { items: 1 },
      fields: [
        field("q", "Search feedback", "search", {
          required: false,
          maxlength: 100,
          value: q,
        }),
        topics.length &&
          field("topic", "Topic", "select", {
            options: [
              any("All topics"),
              ...topics.map(([phrase]) => [phrase, title(phrase)]),
            ],
            value: topic,
          }),
        field("type", "Type", "select", {
          options: [
            any("All types"),
            ...["bug", "feature", "support", "review"].map((t) => [
              t,
              title(t),
            ]),
          ],
          value: type,
        }),
        field("rating", "Rating", "select", {
          options: [
            any("All ratings"),
            ...[5, 4, 3, 2, 1].map((n) => [String(n), starText(n)]),
            ["none", "Without a rating"],
          ],
          value: stars,
        }),
        field("version", "Version", "select", {
          options: [any("All versions"), ...versions.map((v) => [v, v])],
          value: version,
        }),
        field("state", "Status", "select", {
          options: [
            any("Open and resolved"),
            ["open", "Open"],
            ["resolved", "Resolved"],
          ],
          value: state,
        }),
      ].filter(Boolean),
    },
    visuals: [
      {
        type: "bars",
        half: true,
        title: "Rating distribution",
        note: "Imported reviews only, not the store's own rating.",
        rows: rated.length
          ? [5, 4, 3, 2, 1].map((n) => {
              const count = rated.filter((r) => r.rating === n).length;
              return [
                starText(n),
                count,
                ((count / rated.length) * 100).toFixed(0) + "%",
              ];
            })
          : [],
        unit: "n",
        empty: "No reviews are imported yet.",
      },
      {
        type: "bars",
        half: true,
        title: "Average rating by version",
        note: "Out of five.",
        rows: versions
          .map((v) => {
            const of = rated.filter((r) => (r.version || "Not provided") === v);
            return [v, average(of), of.length + " reviews"];
          })
          .slice(0, 8),
        unit: "n",
        empty: "No reviews are imported yet.",
      },
      {
        type: "trend",
        title: "Feedback over time",
        labels: year,
        series: [
          {
            name: "Reviews",
            kind: "bar",
            values: perMonth((r) => r.type === "review"),
          },
          {
            name: "Bugs",
            kind: "bar",
            values: perMonth((r) => r.type === "bug"),
          },
          {
            name: "Requests and questions",
            kind: "bar",
            values: perMonth((r) => ["feature", "support"].includes(r.type)),
          },
        ],
        unit: "n",
        empty: "No feedback is recorded yet.",
      },
      {
        type: "list",
        title: "Recurring topics",
        note: "Phrases in three or more items from the last 90 days. Repetition does not show severity or cause.",
        items: topics.slice(0, 8).map(([phrase, n, open, example]) => ({
          name: title(phrase),
          detail: `${n} items, ${open} open. For example: ${example}`,
          actions: [
            [
              "load",
              {
                topic: phrase,
                q: "",
                type: "",
                rating: "",
                version: "",
                state: "",
                items: 1,
                part: list,
              },
              "Show items",
            ],
          ],
        })),
        empty:
          "No phrase appears in three or more items from the last 90 days.",
      },
      {
        type: "list",
        group: list,
        title:
          matching.length.toLocaleString("en-US") +
          (matching.length === 1 ? " item" : " items"),
        items: matching.slice(page.offset, page.offset + 20).map((r) => ({
          name: r.title,
          text:
            r.body === noText
              ? ""
              : r.body.slice(0, 280) + (r.body.length > 280 ? "…" : ""),
          detail: [
            product ? "" : names.get(r.product),
            title(r.type),
            r.rating ? starText(r.rating) : "",
            r.version ? "Version " + r.version : "",
            r.created.slice(0, 10),
            r.source,
          ]
            .filter(Boolean)
            .join(" · "),
          status: [
            title(r.status),
            r.status === "resolved"
              ? "good"
              : ["high", "urgent"].includes(r.priority)
                ? "bad"
                : "neutral",
          ],
          go: product
            ? null
            : ["Open in inbox", "Products", "Feedback", r.product, month],
        })),
        pager: page.pager,
        empty: rows.length
          ? "Nothing matches these filters."
          : "No feedback is recorded yet.",
      },
    ],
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
        rows: topics,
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
function comparison(db, { month, query, now }) {
  const all = products(db);
  const ids = Object.keys(metrics);
  const previous = shiftMonth(month, -1);
  const chosen = Object.hasOwn(metrics, query.get("metric") ?? "")
    ? query.get("metric")
    : "monthly_revenue";
  // Part of a month always looks like a fall beside a whole one.
  const running = now < monthEnd(month);
  const read = (id, p, m) => measure(db, id, p.id, m, now).value;
  const compare = (id) => ({
    type: "bars",
    half: true,
    title: metrics[id].name,
    rows: all.map((p) => {
      const value = read(id, p, month),
        then = read(id, p, previous);
      return [
        p.name,
        value,
        value === null
          ? "No records for this month"
          : running && (metrics[id].flow || metrics[id].closes)
            ? "Month so far"
            : then
              ? `${value >= then ? "Up" : "Down"} ${Math.abs(((value - then) / then) * 100).toFixed(1)}% from the month before`
              : "No prior comparison",
      ];
    }),
    unit: metrics[id].unit,
    empty: "No product has records for this month.",
  });
  const year = Array.from({ length: 12 }, (_, i) => shiftMonth(month, i - 11));
  return {
    cards: [],
    filters: {
      fields: [
        field("metric", "Compare over time", "select", {
          options: ids.map((id) => [id, metrics[id].name]),
          value: chosen,
        }),
      ],
    },
    visuals: [
      // Three lines are the most that stay easy to tell apart.
      all.length <= 3
        ? {
            type: "trend",
            title: metrics[chosen].name,
            note: metrics[chosen].lower ? "Lower is better." : "",
            labels: year,
            series: all.map((p) => ({
              name: p.name,
              values: year.map((m) => read(chosen, p, m)),
            })),
            unit: metrics[chosen].unit,
            empty: "No product has records for this measure.",
          }
        : { ...compare(chosen), half: false },
      ...[
        "net_profit",
        "mrr",
        "paying_subscribers",
        "churn",
        "active_people",
        "engagement",
      ]
        .filter((id) => id !== chosen)
        .map(compare),
    ],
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
