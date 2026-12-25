import { esc } from "./ui.js";

// One place formats every value, so the same measure reads alike everywhere.
export const usd = (cents, currency = "USD") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
    cents / 100,
  );
const date = (v, options) =>
  new Date(v).toLocaleDateString("en-US", { timeZone: "UTC", ...options });
export const formats = {
  usd,
  n: (v) => v.toLocaleString("en-US", { maximumFractionDigits: 2 }),
  pct: (v) => (v * 100).toFixed(1) + "%",
  x: (v) => v.toFixed(2) + "×",
  money: ([currency, cents]) => usd(cents, currency),
  date: (v) =>
    new Date(v).toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }),
  day: (v) => date(v, { month: "short", day: "numeric", year: "numeric" }),
  typed: ([unit, v]) => show(v, unit),
};
export const show = (value, unit) =>
  value === null || value === undefined
    ? "Unavailable"
    : (formats[unit]?.(value) ?? String(value));
export const missing = (value, unit) =>
  value === null ||
  value === undefined ||
  (unit === "typed" && value[1] === null);
// Short text for chart axes, where every digit costs space.
export function short(value, unit) {
  if (unit === "pct")
    return (
      (value * 100).toLocaleString("en-US", { maximumFractionDigits: 1 }) + "%"
    );
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
    ...(unit === "usd" && { style: "currency", currency: "USD" }),
  }).format(unit === "usd" ? value / 100 : value);
}
// "2026-12" and "2026-12-05" are the labels reports use for time.
export function period(label, full = false) {
  if (/^\d{4}-\d\d$/.test(label))
    return full
      ? date(label + "-01", { month: "long", year: "numeric" })
      : date(label + "-01", { month: "short" }) +
          (label.endsWith("-01") ? " " + label.slice(2, 4) : "");
  if (/^\d{4}-\d\d-\d\d$/.test(label))
    return date(label, {
      month: "short",
      day: "numeric",
      ...(full && { year: "numeric" }),
    });
  return label;
}
export function ago(at, now = Date.now()) {
  const s = (at - now) / 1000;
  const [n, unit] =
    Math.abs(s) < 3600
      ? [s / 60, "minute"]
      : Math.abs(s) < 86400
        ? [s / 3600, "hour"]
        : [s / 86400, "day"];
  return new Intl.RelativeTimeFormat("en-US", { numeric: "auto" }).format(
    Math.round(n),
    unit,
  );
}
export const hash = ([, page, section, product, month]) =>
  "#" +
  new URLSearchParams({
    page,
    section,
    ...(product && { product }),
    ...(month && { month }),
  });
export const act = (name, preset, text, style = "quiet") =>
  `<button type="button" class="${style}" data-act="${esc(name)}" data-preset="${esc(JSON.stringify(preset))}">${esc(text)}</button>`;
export const load = (query, text, style = "quiet", attributes = "") =>
  `<button type="button" class="${style}" data-load="${esc(JSON.stringify(query))}"${attributes}>${esc(text)}</button>`;
export const pager = (p, title) =>
  p
    ? `<nav class="pager" aria-label="${esc(title)} pages">${[-1, 1].map((step) => load({ ...p.with, [p.name]: p.page + step }, step < 0 ? "Previous" : "Next", "quiet", p.page + step < 1 || p.page + step > p.pages ? " disabled" : "")).join(`<span>Page ${p.page} of ${p.pages}</span>`)}</nav>`
    : "";
export const cell = (value, unit) =>
  unit === "act"
    ? value
      ? act(...value)
      : ""
    : unit === "go"
      ? `<a href="${esc(hash(value))}">${esc(value[0])}</a>`
      : unit === "link" && /^https:\/\//.test(value)
        ? `<a href="${esc(value)}" target="_blank" rel="noreferrer">Open source</a>`
        : esc(show(value, unit));

export function exportCell(value, unit) {
  if (value === null || value === undefined) return "";
  if (unit === "usd") return (value / 100).toFixed(2);
  if (unit === "typed") return exportCell(value[1], value[0]);
  if (unit === "go") return exportCell(value[0]);
  if (unit === "money") return value[0] + " " + (value[1] / 100).toFixed(2);
  if (unit === "date") return new Date(value).toISOString();
  if (typeof value === "number") return String(value);
  // Spreadsheet programs run cells that begin with these characters.
  const text = /^[=+\-@\t\r]/.test(value) ? "'" + value : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
export function toCSV(table) {
  // Buttons are not data.
  const kept = table.columns
    .map((c, i) => i)
    .filter((i) => table.columns[i][1] !== "act");
  const pick = (list) => kept.map((i) => list[i]);
  table = { columns: pick(table.columns), rows: table.rows.map(pick) };
  return [
    table.columns.map(([name]) => exportCell(name)),
    ...table.rows.map((r) =>
      r.map((v, i) => exportCell(v, table.columns[i][1])),
    ),
  ]
    .map((r) => r.join(","))
    .join("\r\n");
}
