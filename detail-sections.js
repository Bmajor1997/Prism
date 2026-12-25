import { digest } from "./security.js";
import { monthEnd, monthStart, shiftMonth } from "./money.js";

// Fixed read-only requests for each provider. A section names its columns,
// builds one request and validates one response. Units match views.js.
const day = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const label = (v, max = 300) =>
  v === null || v === undefined || v === ""
    ? "Not provided"
    : String(v).slice(0, max);
const count = (v) => {
  const n = typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  if (!Number.isFinite(n) || n < 0) throw Error("Invalid count");
  return n;
};
const optional = (v) => (v === null || v === undefined ? null : count(v));

// ---- PostHog. Owner event names travel only as bound values.
const hog = (query, values = {}) => ({
  path: "/query/",
  body: { query: { kind: "HogQLQuery", query, values } },
});
const between = ({ start, end }) =>
  `timestamp >= toDateTime(${Math.floor(start / 1000)}) AND timestamp < toDateTime(${Math.floor(end / 1000)})`;
// Days, weeks and months are UTC here, as everywhere else in Prism.
const utc = "toTimeZone(timestamp, 'UTC')";
function table(columns, parse, limit = Infinity) {
  return (body) => {
    if (body.error || !Array.isArray(body.results)) throw Error("Bad result");
    return {
      rows: body.results.slice(0, limit).map((r) => {
        if (!Array.isArray(r)) throw Error("Bad row");
        const row = parse(r);
        if (row.length !== columns.length) throw Error("Bad row");
        return row;
      }),
      partial: body.hasMore === true || body.results.length > limit,
    };
  };
}
const section = (title, columns, request, parse, extra = {}) => ({
  title,
  columns,
  request,
  parse: table(columns, parse, extra.limit),
  ...extra,
});
// One row more than is kept shows whether the provider had more.
const top = (limit) => ` LIMIT ${limit + 1}`;
// Whole periods, so the oldest group is not cut off. ClickHouse weeks start on
// Sunday and the first day of 1970 was a Thursday.
const dayStart = (at) => Math.floor(at / day) * day;
const weekStart = (at) => (Math.floor((at / day + 4) / 7) * 7 - 4) * day;
const initial = (name) => `person.properties.$initial_${name}`;
function retention(unit, back) {
  const name = unit[0].toUpperCase() + unit.slice(1);
  return section(
    { day: "Daily", week: "Weekly", month: "Monthly" }[unit] + " retention",
    [["First seen"], [name + "s later", "n"], ["People", "n"]],
    (c) => {
      const range = between({ start: back(c), end: c.end });
      return hog(
        `SELECT toString(f.started), dateDiff('${unit}', f.started, e.period) AS later, uniqExact(e.person_id) FROM (SELECT DISTINCT person_id, toStartOf${name}(${utc}) AS period FROM events WHERE ${range}) AS e INNER JOIN (SELECT person_id, toStartOf${name}(min(${utc})) AS started FROM events WHERE ${range} AND person.created_at >= toDateTime(${Math.floor(back(c) / 1000)}) GROUP BY person_id) AS f ON e.person_id = f.person_id GROUP BY f.started, later ORDER BY f.started, later LIMIT 200`,
      );
    },
    ([a, b, n]) => [label(a).slice(0, 10), count(b), count(n)],
    { cohort: unit, mayEmpty: false },
  );
}
const listed = (body) => {
  if (!Array.isArray(body.results)) throw Error("Bad result");
  return { rows: body.results, partial: !!body.next };
};
const posthog = {
  usage: section(
    "Active people and sessions",
    [
      ["Period"],
      ["Active people", "n"],
      ["New people", "n"],
      ["Active in final 7 days", "n"],
      ["Active in final day", "n"],
      ["Sessions", "n"],
      ["Events", "n"],
    ],
    (c) =>
      hog(
        `SELECT uniqExact(person_id), uniqExactIf(person_id, person.created_at >= toDateTime(${c.start / 1000})), uniqExactIf(person_id, timestamp >= toDateTime(${Math.floor((c.end - 7 * day) / 1000)})), uniqExactIf(person_id, timestamp >= toDateTime(${Math.floor((c.end - day) / 1000)})), uniqExact(properties.$session_id), count() FROM events WHERE ${between(c)}`,
      ),
    (r) => ["Month", ...r.map(count)],
    // A month without a single event proves nothing about usage.
    { required: (rows) => rows[0]?.[6] > 0 },
  ),
  daily: section(
    "Daily activity",
    [["Date"], ["Active people", "n"], ["Sessions", "n"], ["Events", "n"]],
    (c) =>
      hog(
        `SELECT toString(toDate(${utc})) AS day, uniqExact(person_id), uniqExact(properties.$session_id), count() FROM events WHERE ${between(c)} GROUP BY day ORDER BY day LIMIT 40`,
      ),
    ([d, ...r]) => [label(d, 10), ...r.map(count)],
  ),
  sessions: section(
    "Session duration",
    [
      ["Period"],
      ["Sessions", "n"],
      ["Average seconds", "n"],
      ["Median seconds", "n"],
    ],
    (c) =>
      hog(
        `SELECT count(), avg($session_duration), quantile(0.5)($session_duration) FROM sessions WHERE $start_timestamp >= toDateTime(${c.start / 1000}) AND $start_timestamp < toDateTime(${Math.floor(c.end / 1000)})`,
      ),
    ([n, a, m]) => ["Month", count(n), optional(a), optional(m)],
  ),
  events: section(
    "Events observed",
    [["Event"], ["Times", "n"], ["People", "n"]],
    (c) =>
      hog(
        `SELECT event, count() AS times, uniqExact(person_id) FROM events WHERE ${between(c)} GROUP BY event ORDER BY times DESC${top(500)}`,
      ),
    ([e, n, p]) => [label(e), count(n), count(p)],
    { limit: 500 },
  ),
  funnel: section(
    "Funnel progress",
    [
      ["Step reached", "n"],
      ["People", "n"],
      ["Median seconds to finish", "n"],
    ],
    (c) => {
      const steps = c.map.funnel;
      const values = Object.fromEntries(steps.map((e, i) => ["step" + i, e]));
      const is = steps.map((_, i) => `event = {step${i}}`);
      return hog(
        `SELECT level, count(), medianIf(dateDiff('second', a, b), level = ${steps.length} AND b >= a) FROM (SELECT person_id, windowFunnel(1209600)(toDateTime(timestamp), ${is.join(", ")}) AS level, minIf(timestamp, ${is[0]}) AS a, minIf(timestamp, ${is.at(-1)}) AS b FROM events WHERE ${between(c)} AND (${is.join(" OR ")}) GROUP BY person_id) GROUP BY level ORDER BY level LIMIT 20`,
        values,
      );
    },
    ([level, n, t]) => [count(level), count(n), optional(t)],
    { needs: (c) => c.map.funnel.length > 1, steps: true },
  ),
  daily_retention: retention("day", (c) => dayStart(c.end) - 14 * day),
  weekly_retention: retention("week", (c) => weekStart(c.end) - 56 * day),
  monthly_retention: retention("month", (c) =>
    monthStart(shiftMonth(c.month, -5)),
  ),
  acquisition: section(
    "First-touch acquisition",
    [
      ["Source"],
      ["Medium"],
      ["Campaign"],
      ["Referrer"],
      ["People", "n"],
      ["Converted people", "n"],
    ],
    (c) => {
      const goal = c.map.funnel.at(-1);
      return hog(
        `SELECT ${initial("utm_source")} AS s, ${initial("utm_medium")} AS m, ${initial("utm_campaign")} AS c, ${initial("referring_domain")} AS r, uniqExact(person_id) AS people, ${goal ? "uniqExactIf(person_id, event = {goal})" : "null"} FROM events WHERE ${between(c)} GROUP BY s, m, c, r ORDER BY people DESC${top(200)}`,
        goal ? { goal } : {},
      );
    },
    ([s, m, c, r, n, g]) => [
      label(s),
      label(m),
      label(c),
      label(r),
      count(n),
      optional(g),
    ],
    { limit: 200, goal: true },
  ),
  places: section(
    "Countries and devices",
    [["Country"], ["Device"], ["People", "n"]],
    (c) =>
      hog(
        `SELECT properties.$geoip_country_code AS country, properties.$device_type AS device, uniqExact(person_id) AS people FROM events WHERE ${between(c)} GROUP BY country, device ORDER BY people DESC${top(200)}`,
      ),
    ([a, b, n]) => [label(a), label(b), count(n)],
    { limit: 200 },
  ),
  errors: section(
    "Errors",
    [["Error"], ["App version"], ["Times", "n"], ["People affected", "n"]],
    (c) =>
      hog(
        `SELECT coalesce(toString(properties.$exception_types), toString(properties.$exception_type)) AS kind, toString(properties.$app_version) AS version, count() AS times, uniqExact(person_id) FROM events WHERE event = '$exception' AND ${between(c)} GROUP BY kind, version ORDER BY times DESC${top(100)}`,
      ),
    ([k, v, n, p]) => [label(k), label(v), count(n), count(p)],
    { mayEmpty: true, limit: 100 },
  ),
  flags: {
    title: "Feature flags",
    columns: [["Flag"], ["Status"], ["Rollout"]],
    mayEmpty: true,
    current: true,
    request: () => ({ path: "/feature_flags/?limit=100" }),
    parse(body) {
      const { rows, partial } = listed(body);
      return {
        partial,
        rows: rows
          .filter((f) => !f.deleted)
          .map((f) => [
            label(f.key),
            f.active ? "Active" : "Inactive",
            (f.filters?.groups || [])
              .map((g) =>
                Number.isFinite(g.rollout_percentage)
                  ? g.rollout_percentage + "%"
                  : "100%",
              )
              .join(", ") || "Not provided",
          ]),
      };
    },
  },
  experiments: {
    title: "Experiments",
    columns: [["Experiment"], ["Flag"], ["Started"], ["Ended"]],
    mayEmpty: true,
    current: true,
    request: () => ({ path: "/experiments/?limit=100" }),
    parse(body) {
      const { rows, partial } = listed(body);
      return {
        partial,
        rows: rows.map((e) => [
          label(e.name),
          label(e.feature_flag_key),
          e.start_date ? label(e.start_date, 10) : "Not started",
          e.end_date ? label(e.end_date, 10) : "Running or not started",
        ]),
      };
    },
  },
  // Existing recordings only. Viewer identities and properties are discarded.
  replays: {
    title: "Recent session replays",
    columns: [
      ["Started"],
      ["Seconds", "n"],
      ["Console errors", "n"],
      ["Replay", "link"],
    ],
    mayEmpty: true,
    current: true,
    request: () => ({ path: "/session_recordings/?limit=20" }),
    parse(body, c) {
      const { rows } = listed(body);
      return {
        rows: rows.map((r) => {
          if (!/^[\w-]{1,100}$/.test(r.id)) throw Error("Bad recording");
          return [
            label(r.start_time, 16).replace("T", " "),
            optional(r.recording_duration),
            optional(r.console_error_count),
            `https://${c.host}/project/${c.resource}/replay/${r.id}`,
          ];
        }),
      };
    },
  },
};

// ---- Google Analytics
function ga(title, dimensions, metrics, extra = {}) {
  const columns = [
    ...(dimensions.length ? dimensions.map(([, n]) => [n]) : [["Period"]]),
    ...metrics.map(([, n, unit = "n"]) => [n, unit]),
  ];
  return {
    title,
    columns,
    request: (c) => ({
      body: {
        dateRanges: [{ startDate: iso(c.start), endDate: iso(c.end - 1) }],
        dimensions: dimensions.map(([name]) => ({ name })),
        metrics: metrics.map(([name]) => ({ name })),
        limit: 1000,
      },
    }),
    parse(body) {
      const rows = body.rows ?? [];
      const names = body.metricHeaders?.map((h) => h.name).join();
      if (
        !Array.isArray(rows) ||
        (rows.length && names !== metrics.map(([n]) => n).join())
      )
        throw Error("Bad report");
      return {
        partial:
          (body.rowCount ?? 0) > rows.length ||
          body.metadata?.subjectToThresholding === true,
        rows: rows.map((r) => [
          ...(dimensions.length
            ? r.dimensionValues.map((v, i) =>
                dimensions[i][0] === "date"
                  ? label(v.value).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3")
                  : label(v.value),
              )
            : ["Month"]),
          ...r.metricValues.map((v) => count(v.value)),
        ]),
      };
    },
    ...extra,
  };
}
const people = ["activeUsers", "Active users"],
  sessions = ["sessions", "Sessions"],
  engaged = ["engagedSessions", "Engaged sessions"],
  conversions = ["keyEvents", "Key events"];
const googleAnalytics = {
  usage: ga(
    "Active users and sessions",
    [],
    [
      people,
      ["newUsers", "New users"],
      ["active7DayUsers", "Active in final 7 days"],
      ["active1DayUsers", "Active in final day"],
      sessions,
      ["averageSessionDuration", "Average seconds"],
      ["engagementRate", "Engagement rate", "pct"],
    ],
    { required: (rows) => rows.length === 1 },
  ),
  daily: ga(
    "Daily activity",
    [["date", "Date"]],
    [people, ["newUsers", "New users"], sessions, engaged],
  ),
  events: ga(
    "Events observed",
    [["eventName", "Event"]],
    [
      ["eventCount", "Times"],
      ["totalUsers", "People"],
    ],
  ),
  channels: ga(
    "Acquisition channels",
    [["sessionDefaultChannelGroup", "Channel"]],
    [people, sessions, engaged, conversions],
  ),
  campaigns: ga(
    "Campaign traffic",
    [
      ["sessionSource", "Source"],
      ["sessionMedium", "Medium"],
      ["sessionCampaignName", "Campaign"],
    ],
    [people, sessions, conversions],
  ),
  landing: ga(
    "Landing pages",
    [["landingPage", "Landing page"]],
    [people, sessions, conversions],
  ),
  countries: ga("Countries", [["country", "Country"]], [people, sessions]),
  devices: ga("Devices", [["deviceCategory", "Device"]], [people, sessions]),
};

// ---- Search Console
const search = (title, dimension, name) => ({
  title,
  columns: [
    [name],
    ["Clicks", "n"],
    ["Impressions", "n"],
    ["Click rate", "pct"],
    ["Average position", "n"],
  ],
  request: (c) => ({
    body: {
      startDate: iso(c.start),
      endDate: iso(c.end - 1),
      dimensions: [dimension],
      rowLimit: 1000,
      type: "web",
      dataState: "final",
    },
  }),
  parse(body) {
    const rows = body.rows ?? [];
    if (body.error || !Array.isArray(rows)) throw Error("Bad report");
    return {
      partial: rows.length === 1000,
      rows: rows.map((r) => [
        label(r.keys[0]),
        count(r.clicks),
        count(r.impressions),
        count(r.ctr),
        count(r.position),
      ]),
    };
  },
});
const googleSearch = {
  daily: search("Daily search activity", "date", "Date"),
  queries: search("Search queries", "query", "Query"),
  pages: search("Search pages", "page", "Page"),
  countries: search("Search countries", "country", "Country"),
  devices: search("Search devices", "device", "Device"),
};

// ---- RevenueCat. Aggregate charts only. Customer records are never requested.
const points = (body, c) => {
  if (body.object !== "chart_data" || !Array.isArray(body.values))
    throw Error("Bad chart");
  const measures = (body.measures?.length ? body.measures : [{}]).map((m) => ({
    name: label(m.display_name ?? body.display_name, 80),
    unit: label(m.unit ?? body.yaxis, 20),
  }));
  const out = new Map();
  for (const v of body.values) {
    const flat = Array.isArray(v);
    const at = flat ? v[0] : v.cohort;
    if (!Number.isFinite(at)) throw Error("Bad chart period");
    const month = iso(at < 1e11 ? at * 1000 : at).slice(0, 7);
    const row = out.get(month) ?? {
      values: measures.map(() => null),
      incomplete: false,
    };
    const set = (i, n) => {
      if (i >= measures.length) return;
      if (n !== null && !Number.isFinite(n)) throw Error("Bad chart value");
      row.values[i] = n;
    };
    if (flat) v.slice(1).forEach((n, i) => set(i, n));
    else {
      if (!Number.isInteger(v.measure ?? 0)) throw Error("Bad chart value");
      set(v.measure ?? 0, v.value ?? null);
      row.incomplete ||= v.incomplete === true;
    }
    out.set(month, row);
  }
  // Only one of the two answer formats marks a month that has not ended.
  const last = out.get(c.month);
  if (last && c.end < monthEnd(c.month)) last.incomplete = true;
  const rows = [];
  for (const [month, { values, incomplete }] of [...out].sort())
    values.forEach((n, i) => {
      if (n !== null)
        rows.push([
          month,
          measures[i].name,
          n,
          measures[i].unit,
          incomplete ? "Incomplete" : "Final",
        ]);
    });
  return { rows };
};
const chart = (title, name) => ({
  title,
  chart: name,
  columns: [["Month"], ["Measure"], ["Value", "n"], ["Unit"], ["Status"]],
  request: (c) => ({
    path:
      `/charts/${name}?` +
      new URLSearchParams({
        resolution: c.resolution,
        start_date: shiftMonth(c.month, -11) + "-01",
        end_date: iso(c.end - 1),
        currency: "USD",
      }),
  }),
  parse: points,
});
const revenuecat = {
  overview: {
    title: "Current overview",
    columns: [["Metric"], ["Value", "n"], ["Unit"], ["Period"]],
    current: true,
    request: () => ({ path: "/metrics/overview?currency=USD" }),
    parse(body) {
      if (!Array.isArray(body.metrics) || body.currency !== "USD")
        throw Error("Bad overview");
      return {
        rows: body.metrics.map((m) => [
          label(m.name),
          count(m.value),
          label(m.unit, 20),
          m.period === "P28D" ? "Last 28 days" : "Now",
        ]),
      };
    },
  },
  mrr: chart("Monthly recurring revenue history", "mrr"),
  actives: chart("Active subscriptions history", "actives"),
  actives_new: chart("New subscriptions history", "actives_new"),
  churn: chart("Churn history", "churn"),
  revenue: chart("Revenue history", "revenue"),
  refund_rate: chart("Refund history", "refund_rate"),
  trial_conversion_rate: chart(
    "Trial conversion history",
    "trial_conversion_rate",
  ),
};

export const sections = {
  posthog,
  posthogEU: posthog,
  googleAnalytics,
  googleSearch,
  revenuecat,
};
export function endpoint(row, request) {
  const { provider, resource } = row;
  if (provider.startsWith("posthog") && /^\d{1,16}$/.test(resource))
    return `https://${hostOf(provider)}/api/projects/${resource}${request.path}`;
  if (provider === "googleAnalytics" && /^\d{1,25}$/.test(resource))
    return `https://analyticsdata.googleapis.com/v1beta/properties/${resource}:runReport`;
  if (provider === "googleSearch" && digest(row.name) === resource)
    return `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(row.name)}/searchAnalytics/query`;
  if (provider === "revenuecat" && /^[\w-]{1,100}$/.test(resource))
    return `https://api.revenuecat.com/v2/projects/${resource}${request.path}`;
  throw Error("Unsupported resource");
}
export const hostOf = (provider) =>
  provider === "posthogEU" ? "eu.posthog.com" : "us.posthog.com";
export function range(month, now) {
  return {
    month,
    start: monthStart(month),
    end: Math.min(monthEnd(month), now),
  };
}
