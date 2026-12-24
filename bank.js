import { digest } from "./security.js";
import { financials } from "./finance.js";
import { insertRecord } from "./records.js";
import {
  csvDate,
  parseCSV,
  parseCents,
  required,
  transaction,
  monthStart,
  monthEnd,
} from "./money.js";
const day = 86400000;
export function importBank(db, v, now = new Date()) {
  if (!required(v.account, 60)) throw Error("Name the bank account");
  const account = v.account.trim();
  const currency = (v.currency || "USD").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw Error("Invalid currency");
  const rows = parseCSV(v.csv, ["date", "description", "amount"]);
  return transaction(db, () => {
    const repeats = new Map();
    let added = 0;
    rows.forEach((r, i) => {
      try {
        const date = csvDate(r.date),
          cents = parseCents(r.amount, { negative: true });
        if (r.description.length > 300) throw Error("Description too long");
        if (/\d{9,}/.test(r.description.replace(/[ -]/g, "")))
          r.description = r.description.replace(/\d(?=(?:[ -]?\d){4})/g, "•");
        const key = JSON.stringify([
          account,
          currency,
          date,
          cents,
          r.description,
        ]);
        const n = (repeats.get(key) || 0) + 1;
        repeats.set(key, n);
        added += Number(
          db
            .prepare(
              "INSERT OR IGNORE INTO bank_lines(id,account,date,description,cents,currency,imported) VALUES(?,?,?,?,?,?,?)",
            )
            .run(
              digest(key + "#" + n),
              account,
              date,
              r.description,
              cents,
              currency,
              now.toISOString(),
            ).changes,
        );
      } catch (e) {
        throw Error("Row " + (i + 2) + ": " + e.message, { cause: e });
      }
    });
    return {
      message:
        added + " imported · " + (rows.length - added) + " duplicates skipped",
    };
  });
}
const unmatchedPayouts = (db) =>
  db
    .prepare(
      `SELECT p.*,p.rowid FROM payouts p WHERE NOT EXISTS
 (SELECT 1 FROM bank_lines b WHERE b.state='payout' AND b.target_product=p.product AND b.target=p.reference)`,
    )
    .all();
// Suggestions need the exact amount and a date within five days.
export function suggestions(db, line) {
  if (line.currency !== "USD" || line.cents <= 0) return [];
  return unmatchedPayouts(db).filter(
    (p) =>
      p.cents === line.cents &&
      Math.abs(Date.parse(p.date) - Date.parse(line.date)) <= 5 * day,
  );
}
export function resolveLine(db, v) {
  return transaction(db, () => {
    const line = db
      .prepare("SELECT * FROM bank_lines WHERE id=?")
      .get(String(v.id));
    if (!line) throw Error("Bank transaction not found");
    const set = (state, product, target) =>
      db
        .prepare(
          "UPDATE bank_lines SET state=?,target_product=?,target=? WHERE id=?",
        )
        .run(state, product, target, line.id);
    const [action, product, ...rest] = String(v.resolution).split(":");
    if (action === "reopen" && line.state !== "entry") {
      set("open", null, null);
      return { message: "Transaction reopened" };
    }
    if (line.state !== "open") throw Error("Already resolved");
    if (action === "ignore") set("ignored", null, null);
    else if (action === "payout") {
      const reference = rest.join(":");
      if (
        !suggestions(db, line).some(
          (p) => p.product === product && p.reference === reference,
        )
      )
        throw Error("Payout no longer matches");
      set("payout", product, reference);
    } else if (action === "expense" && line.cents < 0) {
      if (!db.prepare("SELECT 1 FROM products WHERE id=?").get(v.product))
        throw Error("Choose a product");
      const id = insertRecord(db, {
        product: v.product,
        kind: "expense",
        category: v.category,
        date: line.date,
        currency: line.currency,
        original: -line.cents,
        description: line.description,
        reference: digest("bank:" + line.id),
      });
      if (!id) throw Error("Already recorded");
      set("entry", v.product, id);
    } else throw Error("Choose a valid resolution");
    return { message: "Transaction resolved" };
  });
}
export function discrepancies(db, month, product = "", now = Date.now()) {
  const from = new Date(monthStart(month)).toISOString().slice(0, 10),
    to = new Date(monthEnd(month)).toISOString().slice(0, 10);
  const within = (r) => r.date >= from && r.date < to;
  const mine = (r) => !product || r.product === product;
  const issues = [];
  const covered = db
    .prepare("SELECT min(date) a,max(date) b FROM bank_lines")
    .get();
  for (const p of unmatchedPayouts(db).filter((p) => within(p) && mine(p)))
    if (Date.parse(p.date) + 7 * day < now)
      issues.push({
        product: p.product,
        kind: covered.a ? "Payout not found in bank" : "Payout not checked",
        detail:
          p.reference +
          (covered.a ? "" : " · No bank statement has been imported"),
        cents: p.cents,
      });
  for (const c of financials(db, month, product).checks)
    if (c.status === "mismatch")
      issues.push({
        product: c.product,
        kind: "Provider statement differs",
        detail: c.source,
        cents:
          c.actualGross -
          c.actualRefunds -
          (c.expected_gross - c.expected_refunds),
      });
  if (!product)
    for (const b of db
      .prepare("SELECT * FROM bank_lines WHERE state='open'")
      .all()
      .filter(within))
      issues.push({
        product: null,
        kind: "Bank transaction unresolved",
        detail: b.account + " · " + b.description,
        cents: b.currency === "USD" ? b.cents : null,
      });
  return issues;
}
