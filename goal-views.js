import {
  activeGoals,
  archiveGoal,
  cadences,
  changeGoal,
  checkIn,
  evaluate,
  saveGoal,
  scopeName,
  statuses,
  units,
} from "./goals.js";
import { metrics, shared } from "./metrics.js";
import { day, field, nameOf, products } from "./view-kit.js";
const label = (goal, db) => goal.name + " · " + scopeName(db, goal.product);
// One column can hold dollars, counts and percentages.
export const typed = (value, unit) => (value === null ? null : [unit, value]);
export const goalsView = (db, context) => shared(() => goalPage(db, context));
export const goalSummary = (db, context) => shared(() => summary(db, context));
const tones = {
  achieved: "good",
  on_track: "good",
  behind: "warn",
  missed: "bad",
};
// How a goal is measured decides what its progress bar means.
function kindOf(goal, e) {
  if (e.value === null) return "none";
  const flow = !!metrics[goal.metric]?.flow;
  if (goal.lower) return flow ? "limit" : "ceiling";
  return flow ? "total" : "level";
}
const span = (from, to) => dates(from) + " to " + dates(to);
const dates = (iso) =>
  new Date(iso).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
function card(db, g, e, history = []) {
  const kind = kindOf(g, e);
  const past = history.filter((r) => r.goal === g.id);
  return {
    name: g.name,
    scope: scopeName(db, g.product),
    badge: g.product && { id: g.product, name: nameOf(db, g.product) },
    measure:
      (metrics[g.metric]?.name ?? "Custom measure") +
      (g.lower ? " · lower is better" : ""),
    kind,
    status: e.status,
    statusName: statuses[e.status],
    tone: tones[e.status],
    value: typed(e.value, g.unit),
    target: typed(g.target, g.unit),
    baseline: typed(e.baseline, g.unit),
    progress: e.progress,
    elapsed: e.elapsed,
    // Only a total or a level is meant to grow with time.
    expected: ["total", "level"].includes(kind) ? e.elapsed : null,
    remaining: typed(e.remaining, g.unit),
    previous: typed(e.previous, g.unit),
    pace: typed(e.pace, g.unit),
    projected: typed(e.projected ?? null, g.unit),
    growth: e.growth,
    subscribers: e.subscribers,
    estimate: e.estimate,
    daysLeft: e.daysLeft,
    starts: Math.max(e.period.start, Date.parse(g.starts)),
    ends: e.period.end - 1,
    period: cadences[g.cadence],
    reason: [e.reason, e.missing ? e.missing + " months without data" : ""]
      .filter(Boolean)
      .join(" · "),
    history: past.slice(0, 6).map((r) => ({
      period: span(r.starts, r.ends),
      outcome: statuses[r.outcome],
      tone: tones[r.outcome],
      value: typed(r.value, r.unit),
      target: typed(r.target, r.unit),
    })),
    actions: g.archived
      ? [
          [
            "archive",
            { goal: g.id, lock: ["goal"], title: "Restore " + g.name },
            "Restore",
          ],
        ]
      : [
          g.metric === "custom" && [
            "checkin",
            {
              goal: g.id,
              lock: ["goal"],
              title: "Record a value for " + g.name,
            },
            "Record value",
          ],
          [
            "change",
            {
              goal: g.id,
              name: g.name,
              target: shown(g.target, g.unit),
              baseline: g.baseline === null ? "" : shown(g.baseline, g.unit),
              ends: g.ends ?? "",
              lock: ["goal"],
              title: "Edit " + g.name,
            },
            "Edit",
          ],
          [
            "archive",
            { goal: g.id, lock: ["goal"], title: "Archive " + g.name },
            "Archive",
          ],
        ].filter(Boolean),
  };
}
// The saved number written the way the owner types it.
const shown = (value, unit) =>
  unit === "usd"
    ? (value / 100).toFixed(2)
    : String(unit === "pct" ? Number((value * 100).toFixed(6)) : value);
const filters = {
  "": "All active goals",
  attention: "Behind or not reached",
  achieved: "Achieved",
  archived: "Archived",
};
function goalPage(db, { product, now, query }) {
  const goals = activeGoals(db, product);
  const rows = goals.map((g) => [
    g,
    evaluate(db, g, now, undefined, { previous: true }),
  ]);
  const archived = db
    .prepare(
      "SELECT * FROM goals WHERE archived IS NOT NULL AND (?='' OR product=?) ORDER BY archived DESC",
    )
    .all(product, product);
  const history = db
    .prepare(
      "SELECT r.*,g.name,g.unit,g.product FROM goal_results r JOIN goals g ON g.id=r.goal WHERE (?='' OR g.product=?) ORDER BY r.ends DESC,g.name LIMIT 200",
    )
    .all(product, product);
  const custom = goals.filter((g) => g.metric === "custom");
  const is = (...s) => rows.filter(([, e]) => s.includes(e.status));
  const options = (list) => list.map((g) => [g.id, label(g, db)]);
  const show = Object.hasOwn(filters, query?.get("show") ?? "")
    ? (query?.get("show") ?? "")
    : "";
  const chosen =
    show === "archived"
      ? archived.map((g) => [
          g,
          evaluate(db, g, Math.min(now, g.archived), undefined, {}),
        ])
      : show === "attention"
        ? is("behind", "missed")
        : show === "achieved"
          ? is("achieved")
          : rows;
  const soon = rows
    .filter(([, e]) => !["achieved", "missed"].includes(e.status) && e.daysLeft)
    .sort((a, b) => a[1].period.end - b[1].period.end)[0];
  return {
    cards: rows.length
      ? [
          [
            "Active goals",
            rows.length,
            "n",
            soon
              ? `Next deadline in ${soon[1].daysLeft} ${soon[1].daysLeft === 1 ? "day" : "days"} · ${soon[0].name}`
              : "No open deadlines",
          ],
          ["On track", is("on_track").length, "n", "Keeping up with time"],
          [
            "Behind",
            is("behind", "missed").length,
            "n",
            "Behind time or over a limit",
          ],
          ["Achieved", is("achieved").length, "n", "Current period"],
          [
            "Unavailable",
            is("unavailable").length,
            "n",
            "Missing data or baseline",
          ],
        ]
      : [],
    filters: (rows.length || archived.length) && {
      fields: [
        field("show", "Show", "select", {
          required: false,
          options: Object.entries(filters),
          value: show,
        }),
      ],
    },
    visuals: [
      {
        type: "goals",
        items: chosen.map(([g, e]) => card(db, g, e, history)),
      },
      !chosen.length && {
        type: "list",
        title: rows.length || archived.length ? filters[show] : "No goals yet",
        items: [],
        empty:
          rows.length || archived.length
            ? "No goals match this filter."
            : "Set a target for revenue, subscriptions, churn or any number you track. Prism compares it with your records and shows whether you are on pace.",
      },
    ].filter(Boolean),
    tables: [
      rows.length && {
        title: "Current goals",
        columns: [
          ["Goal"],
          ["Scope"],
          ["Status"],
          ["Actual", "typed"],
          ["Target", "typed"],
          ["Progress", "pct"],
          ["Remaining", "typed"],
          ["Days left", "n"],
          ["Previous period", "typed"],
          ["Needed each month", "typed"],
          ["Needed monthly growth", "pct"],
          ["More subscriptions needed", "n"],
          ["Reached at current pace", "date"],
          ["Period ends"],
          ["Detail"],
        ],
        rows: rows.map(([g, e]) => [
          g.name,
          scopeName(db, g.product),
          statuses[e.status],
          typed(e.value, g.unit),
          typed(g.target, g.unit),
          e.progress,
          typed(e.remaining, g.unit),
          e.daysLeft,
          typed(e.previous, g.unit),
          typed(e.pace, g.unit),
          e.growth,
          e.subscribers,
          e.estimate,
          day(e.period.end - 1),
          [
            g.lower ? "Lower is better" : "",
            e.reason,
            e.missing ? e.missing + " months without data" : "",
          ]
            .filter(Boolean)
            .join(" · "),
        ]),
      },
      (rows.length || history.length) && {
        title: "Goal history",
        columns: [
          ["Goal"],
          ["Scope"],
          ["Period"],
          ["Outcome"],
          ["Actual", "typed"],
          ["Target", "typed"],
          ["First reached", "date"],
        ],
        rows: history.map((r) => [
          r.name,
          scopeName(db, r.product),
          r.starts + " to " + r.ends,
          statuses[r.outcome],
          typed(r.value, r.unit),
          typed(r.target, r.unit),
          r.reached,
        ]),
        empty: "Results appear when a goal is reached or its period ends.",
      },
    ],
    forms: [
      {
        action: "goal-save",
        title: "Add a goal",
        submit: "Save goal",
        primary: true,
        steps: ["Measure", "Target", "Timing"],
        fields: [
          product
            ? { name: "product", type: "hidden", value: product }
            : field("product", "Scope", "select", {
                required: false,
                options: [
                  ["", "Whole business"],
                  ...products(db).map((p) => [p.id, p.name]),
                ],
              }),
          field("metric", "Measure", "select", {
            options: [
              ...Object.entries(metrics).map(([id, m]) => [id, m.name]),
              ["custom", "Custom measure"],
            ],
            about: Object.fromEntries([
              ...Object.entries(metrics).map(([id, m]) => [id, explain(m)]),
              [
                "custom",
                "A number you record yourself. Prism does not measure it.",
              ],
            ]),
          }),
          field("name", "Name", "text", {
            required: false,
            maxlength: 100,
            hint: "Leave empty to use the measure's name. A custom measure needs one",
          }),
          field("unit", "Custom unit", "select", {
            required: false,
            options: Object.entries(units),
            when: { metric: ["custom"] },
          }),
          field("lower", "Custom direction", "select", {
            required: false,
            options: [
              ["no", "Higher is better"],
              ["yes", "Lower is better"],
            ],
            when: { metric: ["custom"] },
          }),
          field("target", "Target", "text", {
            hint: "Dollars, a number, or a percentage such as 5",
            in: 1,
          }),
          field("baseline", "Baseline", "text", {
            required: false,
            hint: "Where you started. Leave empty to use the month before each period",
            in: 1,
          }),
          field("cadence", "Repeats", "select", {
            options: Object.entries(cadences),
            value: "monthly",
            in: 2,
          }),
          field("starts", "Start date", "date", { value: day(now), in: 2 }),
          field("ends", "Target date", "date", {
            required: false,
            hint: "Optional for a repeating goal",
            in: 2,
          }),
        ],
      },
      custom.length && {
        key: "checkin",
        action: "goal-checkin",
        title: "Record a custom value",
        submit: "Record value",
        fields: [
          field("goal", "Custom goal", "select", { options: options(custom) }),
          field("date", "Date", "date", { value: day(now) }),
          field("value", "Value so far", "text"),
        ],
      },
      goals.length && {
        key: "change",
        row: true,
        action: "goal-change",
        title: "Change a goal",
        submit: "Update goal",
        fields: [
          field("goal", "Goal to change", "select", {
            options: options(goals),
          }),
          field("name", "New name", "text", {
            required: false,
            maxlength: 100,
          }),
          field("target", "New target", "text", { required: false }),
          field("baseline", "New baseline", "text", { required: false }),
          field("ends", "New target date", "date", { required: false }),
        ],
        note: "Results already recorded keep the target they had. Empty fields stay as they are.",
      },
      (goals.length || archived.length) && {
        key: "archive",
        row: true,
        action: "goal-archive",
        title: "Archive or restore a goal",
        submit: "Confirm",
        fields: [
          field("goal", "Goal", "select", {
            options: [
              ...options(goals),
              ...archived.map((g) => [g.id, label(g, db) + " · archived"]),
            ],
          }),
        ],
        note: "Archiving hides a goal and stops its results. Its history is kept, and you can restore it.",
      },
    ].filter(Boolean),
    notes: [
      "Actual values come from the same records as the other reports and use whole calendar months in UTC. A total that starts or ends within a month counts that whole month.",
      "Totals such as revenue add up through the period. Levels such as recurring revenue move from the baseline to the target. Limits such as costs show how much is used. Limits and rates are judged when the period ends.",
      "On track means progress is at least the share of time passed. The forecast repeats the average pace so far and needs 14 days. It is an estimate, not a promise.",
      "More subscriptions needed divides the remaining recurring revenue by the current average per subscription.",
      "Results can change for 35 days after a period ends because sales and costs arrive late. After that they stay fixed.",
    ],
  };
}
const explain = (m) =>
  (m.flow
    ? m.lower
      ? "Adds up through the period and should stay under your limit."
      : "Adds up through the period until it reaches your target."
    : m.lower
      ? "Should be at or below your target when the period ends."
      : m.closes
        ? "A rate, judged when the period ends."
        : "Moves from where it stands today to your target.") +
  " Read from your Prism records.";
function summary(db, { product, now }) {
  const order = [
    "behind",
    "missed",
    "on_track",
    "open",
    "achieved",
    "unavailable",
    "upcoming",
  ];
  const rows = activeGoals(db, product)
    .map((g) => [g, evaluate(db, g, now)])
    .sort((a, b) => order.indexOf(a[1].status) - order.indexOf(b[1].status));
  return {
    cards: [],
    visuals: [
      {
        type: "goals",
        compact: true,
        items: rows.slice(0, 4).map(([g, e]) => card(db, g, e)),
      },
    ],
    tables: [],
    forms: [],
    notes: [],
    more: [
      rows.length > 4 ? `All ${rows.length} goals` : "All goals",
      "Intelligence",
      "Goals",
    ],
  };
}
export const goalActions = {
  "goal-save": saveGoal,
  "goal-change": changeGoal,
  "goal-archive": archiveGoal,
  "goal-checkin": checkIn,
};
