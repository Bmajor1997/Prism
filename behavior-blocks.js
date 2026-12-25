import { sections } from "./detail-sections.js";

// Charts for saved analytics sections. Every chart reads one source, because
// people counted by two providers can never be added together.
export const parts = {
  overview: "Overview",
  steps: "Funnel and features",
  retention: "Retention",
  reach: "Acquisition",
  quality: "Quality",
  sources: "Data sources",
};
export function partOf(provider, kind) {
  if (provider === "googleSearch") return parts.reach;
  if (/retention/.test(kind)) return parts.retention;
  if (["funnel", "events", "flags", "experiments"].includes(kind))
    return parts.steps;
  if (["errors", "replays"].includes(kind)) return parts.quality;
  if (["usage", "daily", "sessions"].includes(kind)) return parts.overview;
  return parts.reach;
}
const column = (provider, kind, name) =>
  sections[provider][kind].columns.findIndex(([n]) => n === name);
const plural = (n, word) => n.toLocaleString("en-US") + " " + word;
// Adds rows that share a name, then keeps the largest.
function ranked(rows, name, value, note, unknown = "Direct or unknown") {
  const out = new Map();
  for (const r of rows) {
    const key = typeof name === "function" ? name(r) : r[name];
    const shown = key === "Not provided" ? unknown : key;
    const row = out.get(shown) ?? { n: 0, rows: [] };
    row.n += r[value];
    row.rows.push(r);
    out.set(shown, row);
  }
  return [...out]
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, 8)
    .map(([key, r]) => [key, r.n, note?.(r.rows, r.n) ?? ""]);
}
const share = (part, whole) => ((part / whole) * 100).toFixed(1) + "%";

export function sectionBlocks(provider, kind, row, table, suffix, map) {
  if (!row.data?.rows?.length) return [];
  const rows = row.data.rows,
    group = partOf(provider, kind);
  const partial = row.data.partial ? " The provider shortened this list." : "";
  const base = (title, note = "", half = true) => ({
    group,
    half,
    title: title + suffix,
    note: (note + partial).trim(),
  });
  const list = (title, name, value, note, about, unknown) => ({
    ...base(title, about),
    type: "bars",
    rows: ranked(rows, name, value, note, unknown),
    unit: "n",
  });
  const at = (name) => column(provider, kind, name);
  if (/retention/.test(kind)) {
    const unit = { daily: "Day", weekly: "Week", monthly: "Month" }[
      kind.split("_")[0]
    ];
    return [
      {
        ...base(
          sections[provider][kind].title,
          "People first seen in each period, and the share who came back later.",
          false,
        ),
        type: "heatmap",
        columns: [
          "First seen",
          "People",
          ...table.columns.slice(2).map((_, i) => unit + " " + (i + 1)),
        ],
        rows: table.rows.map(([start, ...r]) => [
          unit === "Month" ? start.slice(0, 7) : start,
          ...r,
        ]),
      },
    ];
  }
  if (kind === "daily") {
    const people =
      provider === "googleSearch"
        ? 1
        : at(sections[provider][kind].columns[1][0]);
    const other = provider === "googleSearch" ? 2 : at("Sessions");
    const names = sections[provider][kind].columns;
    const found = new Map(rows.map((r) => [r[0], r]));
    const dates = [...found.keys()].sort();
    // Providers do not promise an order, and a day without rows is a gap.
    const labels = [];
    for (
      let at = Date.parse(dates[0]);
      at <= Date.parse(dates.at(-1));
      at += 86400000
    )
      labels.push(new Date(at).toISOString().slice(0, 10));
    const draw = (i, title) => ({
      ...base(title),
      type: "trend",
      labels,
      series: [
        {
          name: names[i][0],
          values: labels.map((d) => found.get(d)?.[i] ?? null),
        },
      ],
      unit: "n",
    });
    return provider === "googleSearch"
      ? [draw(people, "Clicks from search each day")]
      : [
          draw(people, "People active each day"),
          draw(other, "Sessions each day"),
        ];
  }
  if (kind === "funnel") {
    const reached = table.rows.map((r) => r[1]);
    const done = rows.find((r) => r[0] === table.rows.length)?.[2];
    return [
      {
        ...base(
          "Funnel",
          (done
            ? `Half of the people who finished took ${time(done)} or less.`
            : "") +
            (row.data.steps.join("\n") === map.funnel.join("\n")
              ? ""
              : " These are the event names used at the last refresh."),
          false,
        ),
        type: "funnel",
        steps: table.rows.map(([name], i) => ({ name, people: reached[i] })),
        empty: "Nobody started this funnel in the period.",
      },
    ];
  }
  const converted = (label) => (list, n) => {
    const i = at(label);
    const c = list.reduce((sum, r) => sum + (r[i] ?? 0), 0);
    return list.every((r) => r[i] === null)
      ? ""
      : `${plural(c, label === "Key events" ? "key events" : "converted")}${label === "Key events" ? "" : " · " + share(c, n)}`;
  };
  // Conversions counted for another last step say nothing about this one.
  const reached =
    row.data.goal === undefined || row.data.goal === (map.funnel.at(-1) ?? null)
      ? converted("Converted people")
      : null;
  if (kind === "acquisition")
    return [
      list(
        "Where people first came from",
        // A visit without a campaign tag is named by the site it came from.
        (r) => (r[0] === "Not provided" ? r[3] : r[0]),
        4,
        reached,
        "Each person counts once, for the first visit PostHog recorded.",
      ),
      list("First-visit campaigns", 2, 4, reached, "", "No campaign named"),
    ];
  if (kind === "channels")
    return [list("Channels", 0, 1, converted("Key events"))];
  if (kind === "landing")
    return [list("Landing pages", 0, 1, converted("Key events"))];
  if (kind === "campaigns")
    return [
      list(
        "Campaign traffic",
        2,
        1,
        converted("Key events"),
        "",
        "No campaign named",
      ),
    ];
  if (kind === "places")
    return [
      list("Countries", 0, 2, null, "", "Unknown"),
      list(
        "Devices",
        1,
        2,
        null,
        "A person who used two devices counts under each.",
        "Unknown",
      ),
    ];
  if (kind === "countries" || kind === "devices") {
    const search = provider === "googleSearch";
    return [
      list(
        (search ? "Search clicks by " : "") +
          (kind === "devices"
            ? search
              ? "device"
              : "Devices"
            : search
              ? "country"
              : "Countries"),
        0,
        1,
      ),
    ];
  }
  if (kind === "queries" || kind === "pages")
    return [
      list(
        kind === "queries" ? "Search queries" : "Pages found in search",
        0,
        1,
        ([r]) => plural(r[2], "impressions"),
        "By clicks.",
      ),
    ];
  if (kind === "errors")
    return [
      list("Errors", 0, 3, (list) =>
        plural(
          list.reduce((n, r) => n + r[2], 0),
          "times",
        ),
      ),
      list("People affected by app version", 1, 3),
    ];
  return [];
}
function time(seconds) {
  if (seconds < 90) return Math.round(seconds) + " seconds";
  if (seconds < 5400) return Math.round(seconds / 60) + " minutes";
  if (seconds < 129600) return (seconds / 3600).toFixed(1) + " hours";
  return (seconds / 86400).toFixed(1) + " days";
}
