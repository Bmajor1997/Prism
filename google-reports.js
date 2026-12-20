import { digest } from "./security.js";
const metrics = [
  "activeUsers",
  "sessions",
  "engagedSessions",
  "screenPageViews",
  "eventCount",
  "keyEvents",
];

export function reportRequest(row, month) {
  const startDate = month + "-01";
  const end = new Date(startDate + "T00:00:00Z");
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const endDate = end.toISOString().slice(0, 10);
  if (row.provider === "googleAnalytics" && /^\d{1,25}$/.test(row.resource)) {
    return [
      "https://analyticsdata.googleapis.com/v1beta/properties/" +
        row.resource +
        ":runReport",
      {
        dateRanges: [{ startDate, endDate }],
        metrics: metrics.map((name) => ({ name })),
        returnPropertyQuota: true,
      },
    ];
  }
  if (row.provider === "googleSearch" && digest(row.name) === row.resource) {
    return [
      "https://www.googleapis.com/webmasters/v3/sites/" +
        encodeURIComponent(row.name) +
        "/searchAnalytics/query",
      { startDate, endDate, type: "web", dataState: "final" },
    ];
  }
  throw Error("Invalid resource");
}

export function normalizeReport(provider, body) {
  if (body.error || !Array.isArray(body.rows) || body.rows.length !== 1)
    throw Error("Missing report");
  const row = body.rows[0];
  if (provider === "googleSearch") {
    const { clicks, impressions, ctr, position } = row;
    if (
      !Number.isSafeInteger(clicks) ||
      !Number.isSafeInteger(impressions) ||
      impressions < 1 ||
      clicks < 0 ||
      clicks > impressions ||
      !Number.isFinite(ctr) ||
      ctr < 0 ||
      ctr > 1 ||
      !Number.isFinite(position) ||
      position < 1
    )
      throw Error("Invalid search results");
    return { clicks, impressions, ctr, position };
  }
  if (
    body.metadata?.subjectToThresholding ||
    !Array.isArray(body.metricHeaders) ||
    body.metricHeaders.length !== metrics.length ||
    !Array.isArray(row.metricValues) ||
    row.metricValues.length !== metrics.length
  )
    throw Error("Incomplete report");
  const values = Object.fromEntries(
    metrics.map((name, i) => {
      const raw = row.metricValues[i].value;
      if (
        body.metricHeaders[i].name !== name ||
        typeof raw !== "string" ||
        !/^\d+(\.\d+)?$/.test(raw) ||
        Number(raw) > Number.MAX_SAFE_INTEGER ||
        (name !== "keyEvents" && !Number.isSafeInteger(Number(raw)))
      )
        throw Error("Invalid metric");
      return [name, Number(raw)];
    }),
  );
  if (!values.eventCount) throw Error("No events observed");
  return values;
}
