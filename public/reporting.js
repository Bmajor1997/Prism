const day = 86400000;
export function validReportingDate(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function monthRange(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw Error("Choose a reporting month");
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + 1);
  date.setUTCDate(0);
  return { start: month + "-01", end: date.toISOString().slice(0, 10) };
}
function bucket(date, grain) {
  if (grain === "annual") return date.slice(0, 4);
  if (grain === "monthly") return date.slice(0, 7);
  if (grain === "weekly") {
    const d = new Date(date + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  return date;
}
export function revenueReport(
  entries,
  { product = "", start, end, grain = "daily" },
) {
  if (
    !validReportingDate(start) ||
    !validReportingDate(end) ||
    end < start ||
    !["daily", "weekly", "monthly", "annual"].includes(grain)
  )
    throw Error("Choose valid dates and chart granularity");
  const first = Date.parse(start),
    last = Date.parse(end),
    days = (last - first) / day + 1;
  if (days > 3660) throw Error("Choose a range of ten years or less");
  const buckets = new Map();
  for (let t = first; t <= last; t += day) {
    const date = new Date(t).toISOString().slice(0, 10),
      key = bucket(date, grain);
    if (!buckets.has(key))
      buckets.set(key, { label: key, cents: null, records: 0 });
  }
  if (buckets.size > 400)
    throw Error("Choose weekly, monthly or annual reporting for this range");
  const rows = entries.filter(
    (e) => e.kind === "revenue" && (!product || e.product === product),
  );
  const current = rows.filter((e) => e.date >= start && e.date <= end);
  for (const row of current) {
    const item = buckets.get(bucket(row.date, grain));
    if (item) {
      item.cents = (item.cents ?? 0) + row.cents;
      item.records++;
    }
  }
  const previousStart = new Date(first - days * day).toISOString().slice(0, 10),
    previousEnd = new Date(first - day).toISOString().slice(0, 10);
  const previous = rows.filter(
    (e) => e.date >= previousStart && e.date <= previousEnd,
  );
  const total = current.length
      ? current.reduce((n, e) => n + e.cents, 0)
      : null,
    previousTotal = previous.length
      ? previous.reduce((n, e) => n + e.cents, 0)
      : null;
  return {
    start,
    end,
    previousStart,
    previousEnd,
    grain,
    total,
    previousTotal,
    change:
      total !== null && previousTotal !== null ? total - previousTotal : null,
    percent:
      total !== null && previousTotal > 0
        ? ((total - previousTotal) / previousTotal) * 100
        : null,
    buckets: [...buckets.values()],
    coverage:
      "Revenue from each product's selected source, before refunds; missing buckets are unavailable, not zero. Previous period has the same number of days.",
  };
}
