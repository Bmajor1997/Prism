import { validDate } from "./domain.js";
export const validMonth = (m) =>
  typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) && m >= "0002-01";
export function shiftMonth(month, delta) {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}
export const monthStart = (month) => Date.parse(month + "-01T00:00:00Z");
export const monthEnd = (month) => monthStart(shiftMonth(month, 1));
export const bounded = (v, max) => typeof v === "string" && v.length <= max;
export const required = (v, max) => bounded(v, max) && !!v.trim();
export function safe(value) {
  if (!Number.isSafeInteger(value)) throw Error("Amount exceeds safe cents");
  return value;
}
// Decimal text to integer cents without passing through binary fractions.
// A symbol must agree with the currency, or euros would be saved as dollars.
const symbols = {
  $: "USD CAD AUD NZD SGD HKD TWD MXN ARS CLP COP UYU DOP BRL BBD BMD BND BSD BZD CUP CVE FJD GYD JMD KYD LRD MOP NAD NIO SBD SRD TOP TTD WST XCD".split(
    " ",
  ),
  "€": ["EUR"],
  "£": ["GBP", "EGP", "GIP", "FKP", "SHP"],
};
export function parseCents(value, { negative = false, currency = "USD" } = {}) {
  for (const [symbol, codes] of Object.entries(symbols))
    if (String(value ?? "").includes(symbol) && !codes.includes(currency))
      throw Error(
        "This amount uses " + symbol + " but the currency is " + currency,
      );
  let text = String(value ?? "")
    .trim()
    .replace(/[$€£\s]/g, "");
  let sign = 1;
  if (/^\(.*\)$/.test(text)) {
    sign = -1;
    text = text.slice(1, -1);
  }
  if (/^[-+]/.test(text)) {
    if (text[0] === "-") sign *= -1;
    text = text.slice(1);
  }
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(text) || text.length > 18)
    throw Error("Invalid amount");
  const [whole, part = ""] = text.replaceAll(",", "").split(".");
  const cents = sign * safe(Number(whole) * 100 + Number(part.padEnd(2, "0")));
  if (cents < 0 && !negative) throw Error("Amount must not be negative");
  return cents === 0 ? 0 : cents;
}
// A form sends the same ID again when its first answer was lost. Returns that
// record's ID when it is already stored, so it is never counted twice. "earlier"
// holds the IDs of all that form's tries, as another one may have been stored.
export function savedBefore(db, v, matches) {
  if (v.form === undefined) return null;
  const earlier = v.earlier ?? [];
  if (
    !Array.isArray(earlier) ||
    ![v.form, ...earlier].every((id) =>
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id),
    )
  )
    throw Error("Invalid form ID");
  const find = db.prepare(
    "SELECT e.*,d.category,d.description,d.original_currency,d.original_cents,d.campaign,d.reference FROM entries e LEFT JOIN entry_details d ON d.entry=e.id WHERE e.id=?",
  );
  const row = find.get(v.form);
  if (row && !matches(row))
    throw Error(
      "This form was already saved with other values. Reload to see that record before saving again",
    );
  const tries = earlier.map((id) => find.get(id)).filter(Boolean);
  if (!tries.every(matches))
    throw Error(
      "An earlier try from this form was already saved with other values. Reload to see that record before saving again",
    );
  return (row ?? tries[0])?.id ?? null;
}
export const ratio = (a, b) =>
  a === null || b === null || !(b > 0) ? null : a / b;
export function transaction(db, action) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
// Runs an import row by row. A real import saves every row or none. A preview
// tries each row, reports what would happen and takes everything back.
export function importRows(db, rows, { preview = false, finish } = {}, save) {
  const run = () => {
    const results = rows.map((r, i) => {
      const row = i + 2;
      if (preview) db.exec("SAVEPOINT import_row");
      try {
        return { row, ...save(r, i) };
      } catch (e) {
        if (!preview)
          throw Error("Row " + row + ": " + e.message, { cause: e });
        db.exec("ROLLBACK TO import_row");
        return { row, status: "error", detail: reason(e) };
      } finally {
        if (preview) db.exec("RELEASE import_row");
      }
    });
    finish?.(results);
    return results;
  };
  if (!preview) return transaction(db, run);
  db.exec("BEGIN IMMEDIATE");
  try {
    return run();
  } finally {
    db.exec("ROLLBACK");
  }
}
// Database errors can carry internal detail.
export const reason = (e) =>
  e.constructor === Error && !e.code ? e.message : "This row cannot be saved";
export const tallyRows = (results, status) =>
  results.filter((r) => r.status === status).length;
// RFC 4180 records with a required header row. Unknown columns are ignored.
export function parseCSV(text, columns, limit = 1000) {
  if (!required(text, 262144)) throw Error("Provide CSV content");
  const rows = [[]];
  let cell = "",
    quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === ",") {
      rows.at(-1).push(cell);
      cell = "";
    } else if (c === "\n") {
      rows.at(-1).push(cell.replace(/\r$/, ""));
      cell = "";
      rows.push([]);
    } else cell += c;
  }
  if (quoted) throw Error("Unclosed quote in CSV");
  rows.at(-1).push(cell.replace(/\r$/, ""));
  const [header, ...body] = rows.filter((r) => r.some((c) => c.trim()));
  const names = header.map((h) => h.trim().toLowerCase());
  if (names.length > 50) throw Error("Use at most 50 CSV columns");
  const missing = columns.filter((c) => !names.includes(c));
  if (missing.length) throw Error("Missing CSV column: " + missing.join(", "));
  if (!body.length || body.length > limit)
    throw Error("Import between 1 and " + limit + " rows");
  return body.map((r, line) => {
    // An unquoted 1,200.00 would otherwise be read as 1.
    if (r.slice(names.length).some((c) => c.trim()))
      throw Error("Row " + (line + 2) + ": more values than columns");
    return Object.fromEntries(names.map((n, i) => [n, (r[i] ?? "").trim()]));
  });
}
export function csvDate(value) {
  if (validDate(value)) return value;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso =
    us && `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  if (!iso || !validDate(iso))
    throw Error("Use YYYY-MM-DD or MM/DD/YYYY dates");
  return iso;
}
