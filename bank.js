import { digest } from "./security.js";
import { financials } from "./finance.js";
import { insertRecord } from "./records.js";
import {
  csvDate,
  importRows,
  parseCSV,
  parseCents,
  required,
  tallyRows,
  transaction,
  monthStart,
  monthEnd,
} from "./money.js";
const day = 86400000;
// Card and account numbers are often written with separators.
const mask = (text) =>
  text.replace(/\d(?:[ ./-]?\d){7,}/g, (run) =>
    run.replace(/\d(?=(?:[ ./-]?\d){4})/g, "•"),
  );
export function importBank(db, v, { preview, now = new Date() } = {}) {
  if (!required(v.account, 60)) throw Error("Name the bank account");
  const account = mask(v.account.trim());
  const currency = (v.currency || "USD").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw Error("Invalid currency");
  const rows = parseCSV(v.csv, ["date", "description", "amount"]);
  const repeats = new Map();
  const results = importRows(db, rows, { preview }, (r) => {
    const date = csvDate(r.date),
      cents = parseCents(r.amount, { negative: true, currency });
    if (r.description.length > 300) throw Error("Description too long");
    const description = mask(r.description);
    const key = JSON.stringify([account, currency, date, cents, description]);
    const n = (repeats.get(key) || 0) + 1;
    repeats.set(key, n);
    const { changes } = db
      .prepare(
        "INSERT OR IGNORE INTO bank_lines(id,account,date,description,cents,currency,imported) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        digest(key + "#" + n),
        account,
        date,
        description,
        cents,
        currency,
        now.toISOString(),
      );
    return {
      status: changes ? "new" : "saved",
      name: description,
      detail: date,
      total: cents < 0 ? "Money out" : "Money in",
      amount: [currency, cents],
    };
  });
  const added = tallyRows(results, "new");
  return {
    results,
    message:
      added + " imported · " + (rows.length - added) + " duplicates skipped",
  };
}
export const unmatchedPayouts = (db) =>
  db
    .prepare(
      `SELECT p.*,p.rowid FROM payouts p WHERE NOT EXISTS
 (SELECT 1 FROM bank_lines b WHERE b.state='payout' AND b.target_product=p.product AND b.target=p.reference)`,
    )
    .all();
// Suggestions need the exact amount and a date within five days.
export function suggestions(db, line, payouts = unmatchedPayouts(db)) {
  if (line.currency !== "USD" || line.cents <= 0) return [];
  return payouts.filter(
    (p) =>
      p.cents === line.cents &&
      Math.abs(Date.parse(p.date) - Date.parse(line.date)) <= 5 * day,
  );
}
// Pairs open deposits with payouts across every product, closest dates first.
// The selected product only decides what is shown, so another product's deposit
// is never presented as unexplained.
export function reconcile(db, month, product = "") {
  const edge = (time) => new Date(time).toISOString().slice(0, 10);
  const mine = (p) => !product || p.product === product;
  const now = (r) => r.date.startsWith(month);
  const lines = db
    .prepare(
      "SELECT * FROM bank_lines WHERE state='open' AND cents>0 AND date>=? AND date<=? ORDER BY date DESC,id",
    )
    .all(edge(monthStart(month) - 5 * day), edge(monthEnd(month) + 4 * day));
  const open = unmatchedPayouts(db);
  const byAmount = Map.groupBy(open, (p) => p.cents);
  const fits = new Map(
    lines.map((l) => [l.id, suggestions(db, l, byAmount.get(l.cents) ?? [])]),
  );
  const apart = (l, p) => Math.abs(Date.parse(l.date) - Date.parse(p.date));
  const chosen = new Map(),
    taken = new Set();
  for (const [l, p] of lines
    .flatMap((l) => fits.get(l.id).map((p) => [l, p]))
    .sort((a, b) => apart(...a) - apart(...b)))
    if (!chosen.has(l.id) && !taken.has(p.rowid)) {
      chosen.set(l.id, p);
      taken.add(p.rowid);
    }
  const shown = lines.filter((l) => {
    const options = fits.get(l.id);
    return (
      (now(l) || options.some((p) => now(p) && mine(p))) &&
      (!options.length || options.some(mine))
    );
  });
  const possible = new Set([...fits.values()].flat().map((p) => p.rowid));
  const waiting = open.filter((p) => now(p) && mine(p));
  const joined = `FROM bank_lines b JOIN payouts p ON p.product=b.target_product AND p.reference=b.target
 WHERE b.state='payout' AND (?='' OR p.product=?)`;
  return {
    suggested: shown
      .filter((l) => chosen.has(l.id))
      .map((line) => ({
        line,
        payout: chosen.get(line.id),
        others: fits.get(line.id).filter((p) => p !== chosen.get(line.id)),
      })),
    // Every payout that fits is already suggested for a closer deposit.
    crowded: shown
      .filter((l) => !chosen.has(l.id) && fits.get(l.id).length)
      .map((line) => ({ line, others: fits.get(line.id) })),
    loose: shown.filter((l) => !fits.get(l.id).length),
    waiting,
    alone: waiting.filter((p) => !taken.has(p.rowid)),
    fits: (p) => possible.has(p.rowid),
    matched: db
      .prepare(
        `SELECT b.id,b.date,b.description,b.cents,b.account,p.date paid,p.reference,p.product,p.cents due ${joined}
 AND (b.date LIKE ? OR p.date LIKE ?) ORDER BY b.date DESC LIMIT 100`,
      )
      .all(product, product, month + "%", month + "%"),
    // Counted by payout month, so no payout is in two months.
    settled: db
      .prepare(
        `SELECT count(*) n,COALESCE(sum(p.cents),0) cents ${joined} AND p.date LIKE ?`,
      )
      .get(product, product, month + "%"),
  };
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
    if (Date.parse(p.date) + 7 * day < now) {
      // Deposits can arrive up to five days after the payout date.
      const checked =
        covered.a !== null &&
        Date.parse(p.date) + 5 * day >= Date.parse(covered.a) &&
        p.date <= covered.b;
      issues.push({
        product: p.product,
        kind: checked ? "Payout not found in bank" : "Payout not checked",
        detail:
          p.reference +
          (checked ? "" : " · No bank statement covers this date"),
        cents: p.cents,
      });
    }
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
