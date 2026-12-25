import { profitAndLoss as readPnl } from "./profit.js";
import {
  latest,
  loadEvents as readEvents,
  subscriptionMetrics as readSubscriptions,
} from "./subscription-metrics.js";
import { details, eventMap, sourceKey, sources } from "./provider-details.js";
import { ratio, shiftMonth } from "./money.js";

// Pages that read many metrics share the figures behind them. The scope ends
// with the synchronous action, so no figure outlives its page.
let memo = null;
export function shared(action) {
  if (memo) return action();
  memo = new Map();
  try {
    return action();
  } finally {
    memo = null;
  }
}
function once(read, ...key) {
  if (!memo) return read();
  const id = JSON.stringify(key);
  if (!memo.has(id)) memo.set(id, read());
  return memo.get(id);
}
const profitAndLoss = (db, month, product) =>
  once(() => readPnl(db, month, product), "pnl", month, product);
const loadEvents = (db, product) =>
  once(() => readEvents(db, product), "events", product);
const subscriptionMetrics = (db, product, month, now) =>
  once(
    () => readSubscriptions(loadEvents(db, product), month, now),
    "subscriptions",
    product,
    month,
    now,
  );

// One definition for every business metric used by goals, comparisons and
// briefings. A missing input gives a null value, never zero.
const none = { value: null, source: "Unavailable", asOf: null };
const pnl =
  (key, factor = 1) =>
  (db, product, month) => {
    const p = profitAndLoss(db, month, product);
    return {
      value: p[key] === null ? null : p[key] * factor,
      // A month without sales still has costs. Totals must not lose them.
      spent: p.revenue === null ? p.costs + p.fees : 0,
      source: "Finance records",
    };
  };
const subs = (pick) => (db, product, month, now) => {
  const events = loadEvents(db, product);
  const m = subscriptionMetrics(db, product, month, now);
  if (!m) return none;
  return {
    value: pick(m, () =>
      subscriptionMetrics(db, product, shiftMonth(month, -1), now),
    ),
    source: "RevenueCat events",
    asOf: latest(events),
  };
};
// PostHog answers first, then Google Analytics. Figures that are combined must
// name the source of the first one, or they would describe different people.
export const report = (db, product, kind, month, only = "") =>
  once(
    () => readReport(db, product, kind, month, only),
    "report",
    product,
    kind,
    month,
    only,
  );
function readReport(db, product, kind, month, only) {
  for (const source of sources(db, product)) {
    const key = sourceKey(source);
    if (
      !["posthog", "posthogEU", "googleAnalytics"].includes(source.provider) ||
      (only && only !== key)
    )
      continue;
    const row = details(db, source, month)[kind];
    if (row?.data)
      return {
        rows: row.data.rows,
        partial: row.data.partial,
        steps: row.data.steps,
        goal: row.data.goal,
        key,
        asOf: row.synced,
        posthog: source.provider !== "googleAnalytics",
        source:
          source.provider === "googleAnalytics"
            ? "Google Analytics"
            : "PostHog",
      };
  }
  return null;
}
const usage = (pick) => (db, product, month) => {
  const r = report(db, product, "usage", month);
  return r
    ? { value: pick(r.rows[0], r), source: r.source, asOf: r.asOf }
    : none;
};
// A product keeps one definition of a conversion. With funnel steps saved it is
// the people who finished them, otherwise the key events in Google Analytics.
function conversions(db, product, month) {
  const { funnel: steps } = eventMap(db, product);
  if (steps.length > 1) return finished(db, product, month, steps);
  const channels = report(db, product, "channels", month);
  return channels
    ? {
        value: channels.rows.reduce((n, r) => n + r[4], 0),
        source: "Google Analytics key events",
        asOf: channels.asOf,
      }
    : none;
}
function finished(db, product, month, steps) {
  const funnel = report(db, product, "funnel", month);
  // A report for earlier event names counted something else.
  if (funnel?.steps?.join("\n") === steps.join("\n"))
    return {
      value: funnel.rows
        .filter((r) => r[0] >= funnel.steps.length)
        .reduce((n, r) => n + r[1], 0),
      source: "PostHog funnel",
      asOf: funnel.asOf,
    };
  return none;
}
function stability(db, product, month) {
  const people = report(db, product, "usage", month),
    errors = people && report(db, product, "errors", month, people.key);
  // Someone can meet several errors, so summed people is an upper bound.
  // A shortened list leaves people out, so it cannot give that bound.
  if (!people?.posthog || !errors?.rows.length || errors.partial) return none;
  const affected = Math.min(
    people.rows[0][1],
    errors.rows.reduce((n, r) => n + r[3], 0),
  );
  return {
    value: 1 - ratio(affected, people.rows[0][1]),
    source: "PostHog errors, lower bound",
    asOf: errors.asOf,
  };
}
function annualRevenue(db, product, month) {
  const year = month.slice(0, 4);
  let value = null;
  for (let m = year + "-01"; m <= month; m = shiftMonth(m, 1)) {
    const { revenue } = profitAndLoss(db, m, product);
    if (revenue !== null) value = (value ?? 0) + revenue;
  }
  return { value, source: "Finance records" };
}
function acquisitionCost(db, product, month, now) {
  const { marketing } = profitAndLoss(db, month, product);
  const s = subscriptionMetrics(db, product, month, now);
  return {
    value: marketing && s?.new ? Math.round(marketing / s.new) : null,
    source: "Marketing costs and RevenueCat events",
  };
}

// lower: a falling value is progress. flow: the month accumulates to a total.
// closes: only a finished month is comparable with another.
export const metrics = {
  monthly_revenue: {
    name: "Monthly gross revenue",
    unit: "usd",
    flow: true,
    read: pnl("revenue"),
  },
  annual_revenue: {
    name: "Annual gross revenue",
    unit: "usd",
    flow: true,
    year: true,
    read: annualRevenue,
  },
  mrr: {
    name: "Monthly recurring revenue",
    unit: "usd",
    read: subs((m) => m.mrr),
  },
  arr: {
    name: "Annual recurring revenue",
    unit: "usd",
    read: subs((m) => m.arr),
  },
  net_profit: {
    name: "Estimated operating profit",
    unit: "usd",
    flow: true,
    read: pnl("profit"),
  },
  profit_margin: {
    name: "Profit margin",
    closes: true,
    unit: "pct",
    read: pnl("margin"),
  },
  operating_expenses: {
    name: "Costs before fees",
    unit: "usd",
    flow: true,
    lower: true,
    // No recorded cost is not evidence of a free month.
    read(db, product, month) {
      const { costs } = profitAndLoss(db, month, product);
      return { value: costs || null, source: "Finance records" };
    },
  },
  paying_subscribers: {
    name: "Active paid subscriptions",
    unit: "n",
    read: subs((m) => m.active),
  },
  new_subscriptions: {
    name: "New subscriptions",
    unit: "n",
    flow: true,
    read: subs((m) => m.new),
  },
  subscriber_growth: {
    name: "Subscriber growth",
    closes: true,
    unit: "pct",
    read: subs((m, before) => {
      const b = before();
      // Before a full observed month, earlier subscribers are still appearing.
      return b?.covered && b.active
        ? ratio(m.active - b.active, b.active)
        : null;
    }),
  },
  retention: {
    name: "Subscriber retention",
    closes: true,
    unit: "pct",
    read: subs((m) => m.retention),
  },
  churn: {
    name: "Subscriber churn",
    closes: true,
    unit: "pct",
    lower: true,
    read: subs((m) => m.churn),
  },
  cancellations: {
    name: "Cancellations",
    unit: "n",
    flow: true,
    lower: true,
    read: subs((m) => m.cancellations),
  },
  acquisition_cost: {
    name: "Customer acquisition cost",
    closes: true,
    unit: "usd",
    lower: true,
    read: acquisitionCost,
  },
  marketing_conversions: {
    name: "Marketing conversions",
    unit: "n",
    flow: true,
    read: conversions,
  },
  app_stability: {
    name: "People without errors",
    closes: true,
    unit: "pct",
    read: stability,
  },
  active_people: {
    name: "Monthly active people",
    closes: true,
    unit: "n",
    read: usage((r) => r[1]),
  },
  new_people: {
    name: "New people",
    unit: "n",
    flow: true,
    read: usage((r) => r[2]),
  },
  engagement: {
    name: "Sessions per active person",
    closes: true,
    unit: "n",
    read: usage((r) => ratio(r[5], r[1])),
  },
};
export function measure(db, id, product, month, now = Date.now()) {
  const metric = metrics[id];
  const result = metric.read(db, product, month, now);
  return {
    asOf: null,
    ...result,
    value: Number.isFinite(result.value) ? result.value : null,
    unit: metric.unit,
  };
}
