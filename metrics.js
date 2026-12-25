import { profitAndLoss } from "./profit.js";
import { loadEvents, subscriptionMetrics } from "./subscription-metrics.js";
import { details, sources } from "./provider-details.js";
import { ratio, shiftMonth } from "./money.js";

// One definition for every business metric used by goals, comparisons and
// briefings. A missing input gives a null value, never zero.
const none = { value: null, source: "Unavailable", asOf: null };
const pnl =
  (key, factor = 1) =>
  (db, product, month) => {
    const p = profitAndLoss(db, month, product);
    return {
      value: p[key] === null ? null : p[key] * factor,
      source: "Finance records",
    };
  };
const subs = (pick) => (db, product, month, now) => {
  const events = loadEvents(db, product);
  const m = subscriptionMetrics(events, month, now);
  if (!m) return none;
  return {
    value: pick(m, () =>
      subscriptionMetrics(events, shiftMonth(month, -1), now),
    ),
    source: "RevenueCat events",
    asOf: Math.max(...events.map((e) => e.at)),
  };
};
// The first connected source with a saved report answers for a product.
export function report(db, product, kind, month) {
  for (const source of sources(db, product)) {
    if (!["posthog", "posthogEU", "googleAnalytics"].includes(source.provider))
      continue;
    const row = details(db, source, month)[kind];
    if (row?.data)
      return {
        rows: row.data.rows,
        partial: row.data.partial,
        steps: row.data.steps,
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
function conversions(db, product, month) {
  const funnel = report(db, product, "funnel", month);
  if (funnel?.steps)
    return {
      value: funnel.rows
        .filter((r) => r[0] >= funnel.steps.length)
        .reduce((n, r) => n + r[1], 0),
      source: "PostHog funnel",
      asOf: funnel.asOf,
    };
  const channels = report(db, product, "channels", month);
  return channels
    ? {
        value: channels.rows.reduce((n, r) => n + r[4], 0),
        source: "Google Analytics key events",
        asOf: channels.asOf,
      }
    : none;
}
function stability(db, product, month) {
  const people = report(db, product, "usage", month),
    errors = report(db, product, "errors", month);
  // Someone can meet several errors, so summed people is an upper bound.
  if (!people?.posthog || !errors || !errors.rows.length) return none;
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
  const s = subscriptionMetrics(loadEvents(db, product), month, now);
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
      return b?.active ? ratio(m.active - b.active, b.active) : null;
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
