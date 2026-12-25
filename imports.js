import { importAds } from "./attribution.js";
import { importContacts } from "./audience.js";
import { importBank } from "./bank.js";
import { importReviews } from "./feedback.js";
import { importRecords } from "./records.js";
import { tallyRows } from "./money.js";

const importers = {
  "records-import": importRecords,
  "bank-import": importBank,
  "ads-import": importAds,
  "contacts-import": importContacts,
  "reviews-import": importReviews,
};
const listed = 50;
// Checks a file with the same code that saves it and then keeps nothing.
function preview(db, v) {
  if (!Object.hasOwn(importers, v.import)) throw Error("Choose what to import");
  const { results } = importers[v.import](db, v, { preview: true });
  const totals = new Map();
  for (const r of results) {
    if (!["new", "changed"].includes(r.status) || !r.total) continue;
    const currency = r.amount?.[0] ?? "";
    const key = r.total + "|" + currency;
    const t = totals.get(key) ?? {
      name: r.total,
      currency,
      count: 0,
      cents: 0,
    };
    t.count++;
    t.cents += r.amount?.[1] ?? 0;
    totals.set(key, t);
  }
  const wrong = results.filter((r) => r.status === "error");
  return {
    preview: {
      rows: results.length,
      ready: tallyRows(results, "new"),
      changed: tallyRows(results, "changed"),
      saved: tallyRows(results, "saved"),
      errors: wrong.length,
      totals: [...totals.values()],
      // Problems come first, because they stop the import.
      items: [...wrong, ...results.filter((r) => r.status !== "error")]
        .slice(0, listed)
        .map(({ row, status, name, detail, amount }) => ({
          row,
          status,
          name,
          detail,
          amount,
        })),
    },
  };
}
// The row results can hold addresses and bank text, so only the message returns.
export const importActions = {
  "import-preview": preview,
  ...Object.fromEntries(
    Object.entries(importers).map(([name, save]) => [
      name,
      (db, v) => ({ message: save(db, v).message }),
    ]),
  ),
};
