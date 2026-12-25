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
import { day, field, products } from "./view-kit.js";
const label = (goal, db) => goal.name + " · " + scopeName(db, goal.product);
// One column can hold dollars, counts and percentages.
export const typed = (value, unit) => (value === null ? null : [unit, value]);
export const goalsView = (db, context) => shared(() => goalPage(db, context));
export const goalSummary = (db, context) => shared(() => summary(db, context));
function goalPage(db, { product, now }) {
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
  const count = (...s) => rows.filter(([, e]) => s.includes(e.status)).length;
  const options = (list) => list.map((g) => [g.id, label(g, db)]);
  return {
    cards: rows.length
      ? [
          [
            "On track",
            count("on_track"),
            "n",
            "Progress keeps up with time passed",
          ],
          [
            "Behind",
            count("behind", "missed"),
            "n",
            "Progress trails time passed",
          ],
          ["Achieved", count("achieved"), "n", "Current period"],
          [
            "Unavailable",
            count("unavailable"),
            "n",
            "Missing data or baseline",
          ],
        ]
      : [],
    tables: [
      {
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
          [
            g.lower ? "Lower is better" : "",
            e.reason,
            e.missing ? e.missing + " months without data" : "",
          ]
            .filter(Boolean)
            .join(" · "),
        ]),
        empty: "No goals yet. Add one below.",
      },
      rows.length && {
        title: "What it takes · forecast",
        columns: [
          ["Goal"],
          ["Needed each month", "typed"],
          ["Needed monthly growth", "pct"],
          ["More subscriptions needed", "n"],
          ["Reached at current pace", "date"],
          ["Period ends"],
        ],
        rows: rows
          .filter(([, e]) => e.status !== "achieved")
          .map(([g, e]) => [
            g.name,
            typed(e.pace, g.unit),
            e.growth,
            e.subscribers,
            e.estimate,
            day(e.period.end - 1),
          ]),
        open: true,
        empty: "Every current goal is achieved.",
      },
      {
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
              ...Object.entries(metrics).map(([id, m]) => [
                id,
                m.name + (m.lower ? " · lower is better" : ""),
              ]),
              ["custom", "Custom measure"],
            ],
          }),
          field("target", "Target", "text", {
            hint: "Dollars, a number, or a percentage such as 5",
          }),
          field("cadence", "Repeats", "select", {
            options: Object.entries(cadences),
          }),
          field("starts", "Start date", "date", { value: day(now) }),
          field("ends", "Target date", "date", {
            required: false,
            hint: "Optional for a repeating goal",
          }),
          field("baseline", "Baseline", "text", {
            required: false,
            hint: "Leave empty to use the month before each period",
          }),
          field("name", "Name", "text", {
            required: false,
            maxlength: 100,
            hint: "Required for a custom measure",
          }),
          field("unit", "Custom unit", "select", {
            required: false,
            options: Object.entries(units),
          }),
          field("lower", "Custom direction", "select", {
            required: false,
            options: [
              ["no", "Higher is better"],
              ["yes", "Lower is better"],
            ],
          }),
        ],
        note: "Custom unit and direction apply only to a custom measure.",
      },
      custom.length && {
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
        note: "Empty fields stay as they are.",
      },
      (goals.length || archived.length) && {
        action: "goal-archive",
        title: "Archive or restore a goal",
        submit: "Archive or restore",
        fields: [
          field("goal", "Goal", "select", {
            options: [
              ...options(goals),
              ...archived.map((g) => [g.id, label(g, db) + " · archived"]),
            ],
          }),
        ],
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
    cards: rows.slice(0, 4).map(([g, e]) => [
      g.name,
      typed(e.value, g.unit),
      "typed",
      {
        text: statuses[e.status] + " · target",
        value: typed(g.target, g.unit),
        unit: "typed",
      },
    ]),
    tables: [],
    forms: [],
    notes: [],
    more: ["All goals", "Intelligence", "Goals"],
  };
}
export const goalActions = {
  "goal-save": saveGoal,
  "goal-change": changeGoal,
  "goal-archive": archiveGoal,
  "goal-checkin": checkIn,
};
