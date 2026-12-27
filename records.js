import { randomUUID } from "node:crypto";
import { validDate } from "./domain.js";
import { categories, correct } from "./costs.js";
import { digest } from "./security.js";
import {
  bounded,
  csvDate,
  importRows,
  parseCSV,
  parseCents,
  required,
  safe,
  savedBefore,
  tallyRows,
  transaction,
} from "./money.js";
export const revenueTypes = ["subscription", "one_time", "other"];
const day = 86400000;
const title = (s) =>
  s.charAt(0).toUpperCase() + s.slice(1).replaceAll("_", " ");

export function saveRate(db, v) {
  const usd = Number(v.usd);
  if (
    !/^[A-Z]{3}$/.test(v.currency) ||
    v.currency === "USD" ||
    !validDate(v.date) ||
    !(usd > 0 && usd < 1e6) ||
    !required(v.source, 200)
  )
    throw Error("Enter a currency code, date, USD value and source");
  db.prepare(
    "INSERT INTO exchange_rates VALUES(?,?,?,?) ON CONFLICT(currency,date) DO UPDATE SET usd=excluded.usd,source=excluded.source",
  ).run(v.currency, v.date, usd, v.source.trim());
}
// A conversion needs a saved rate from the preceding 35 days.
export function convert(db, cents, currency, date) {
  if (currency === "USD") return { cents, rate: 1, source: null };
  const row = db
    .prepare(
      "SELECT * FROM exchange_rates WHERE currency=? AND date<=? AND date>=? ORDER BY date DESC LIMIT 1",
    )
    .get(
      currency,
      date,
      new Date(Date.parse(date) - 35 * day).toISOString().slice(0, 10),
    );
  if (!row) throw Error("Save a " + currency + " exchange rate first");
  return {
    cents: safe(Math.round(cents * row.usd)),
    rate: row.usd,
    source: row.source + " · " + row.date,
  };
}
export function insertRecord(db, v) {
  const allowed = v.kind === "revenue" ? revenueTypes : categories;
  const currency = v.currency || "USD";
  if (
    !["revenue", "expense"].includes(v.kind) ||
    !allowed.includes(v.category) ||
    !validDate(v.date) ||
    !/^[A-Z]{3}$/.test(currency) ||
    !bounded(v.description ?? "", 300) ||
    !Number.isSafeInteger(v.original) ||
    v.original <= 0
  )
    throw Error("Check type, category, date and amount");
  if (
    v.campaign &&
    !db
      .prepare("SELECT 1 FROM campaigns WHERE id=? AND product=?")
      .get(v.campaign, v.product)
  )
    throw Error("Campaign belongs to another product");
  if (
    v.reference &&
    (db
      .prepare("SELECT 1 FROM entry_details WHERE reference=?")
      .get(v.reference) ||
      // Records saved before the type and category were part of the reference.
      db
        .prepare(
          "SELECT 1 FROM entry_details d JOIN entries e ON e.id=d.entry WHERE d.reference=? AND e.kind=? AND d.category=?",
        )
        .get(v.earlier ?? "", v.kind, v.category))
  )
    return null;
  const usd = convert(db, v.original, currency, v.date);
  const id = v.form ?? randomUUID();
  db.prepare("INSERT INTO entries VALUES (?,?,?,?,?)").run(
    id,
    v.product,
    v.kind,
    usd.cents,
    v.date,
  );
  db.prepare("INSERT INTO entry_details VALUES (?,?,?,?,?,?,?,?,?)").run(
    id,
    v.category,
    (v.description ?? "").trim(),
    v.reference || null,
    currency,
    v.original,
    usd.rate,
    usd.source,
    v.campaign || null,
  );
  return id;
}
export function addRecord(db, v) {
  const [kind, category] = String(v.type).split(":");
  return transaction(db, () => {
    const original = parseCents(v.amount, { currency: v.currency || "USD" });
    const named = v.reference
      ? references(v.product, kind, category, v.reference.trim())
      : {};
    const saved = savedBefore(
      db,
      v,
      (row) =>
        row.product === v.product &&
        row.kind === kind &&
        row.category === category &&
        row.date === v.date &&
        row.original_cents === original &&
        row.original_currency === (v.currency || "USD") &&
        row.description === (v.description ?? "").trim() &&
        row.campaign === (v.campaign || null) &&
        row.reference === (named.reference ?? null),
    );
    if (saved) return { message: "Record saved" };
    const id = insertRecord(db, {
      ...v,
      kind,
      category,
      original,
      ...named,
    });
    if (!id) throw Error("This reference is already recorded");
    return { message: "Record saved" };
  });
}
// A sale, its fee and its refund can share one order number.
const references = (product, kind, category, reference) => {
  if (!required(reference, 200)) throw Error("Invalid reference");
  const key = (...parts) => digest(JSON.stringify(parts));
  return {
    reference: key(product, kind, category, reference),
    earlier: key(product, reference),
  };
};
// Rows without a reference are identified by content and repeat position, so
// importing the same file again adds nothing.
export function importRecords(db, v, { preview } = {}) {
  const rows = parseCSV(v.csv, ["date", "type", "amount", "category"]);
  const repeats = new Map();
  const results = importRows(db, rows, { preview }, (r) => {
    const type = r.type.toLowerCase();
    const content = JSON.stringify([
      r.date,
      type,
      r.amount,
      r.category,
      r.currency,
      r.description,
    ]);
    const n = (repeats.get(content) || 0) + 1;
    repeats.set(content, n);
    const category = r.category.toLowerCase().replaceAll(" ", "_");
    const currency = (r.currency || "USD").toUpperCase();
    const date = csvDate(r.date),
      original = parseCents(r.amount, { currency });
    const id = insertRecord(db, {
      product: v.product,
      kind: type,
      category,
      date,
      currency,
      description: r.description || "",
      original,
      ...references(
        v.product,
        type,
        category,
        r.reference || digest(content + "#" + n),
      ),
    });
    return {
      status: id ? "new" : "saved",
      name: r.description || title(category),
      detail: date + " · " + title(category),
      total: title(type),
      amount: [currency, original],
    };
  });
  const added = tallyRows(results, "new");
  return {
    results,
    message:
      added + " imported · " + (rows.length - added) + " duplicates skipped",
  };
}
export const adReference = (campaign, channel, date) =>
  digest(JSON.stringify(["ads", campaign, channel, date]));
export function deleteEntry(db, id) {
  db.prepare(
    "UPDATE bank_lines SET state='open',target=NULL,target_product=NULL WHERE state='entry' AND target=?",
  ).run(id);
  return db.prepare("DELETE FROM entries WHERE id=?").run(id).changes;
}
export function removeRecord(db, v) {
  return correct(db, v, "record/remove/" + v.id, () => {
    // Only this month's posting goes. Its template can post the month again.
    db.prepare("DELETE FROM recurring_posts WHERE entry=?").run(v.id);
    // An imported advertising day goes with its cost, so that the report can be
    // imported again and no channel shows a cost Finance does not have.
    const saved = db
      .prepare(
        "SELECT d.campaign,d.reference,e.date FROM entries e JOIN entry_details d ON d.entry=e.id WHERE e.id=?",
      )
      .get(v.id);
    if (saved?.campaign && saved.reference)
      for (const r of db
        .prepare("SELECT * FROM ad_reports WHERE campaign=? AND date=?")
        .all(saved.campaign, saved.date))
        if (adReference(r.campaign, r.channel, r.date) === saved.reference)
          db.prepare(
            "DELETE FROM ad_reports WHERE campaign=? AND channel=? AND date=?",
          ).run(r.campaign, r.channel, r.date);
    if (!deleteEntry(db, v.id)) throw Error("Record not found");
    return "Record removed";
  });
}
