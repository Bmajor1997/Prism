// A view is data only: cards, tables, forms and notes. The browser renders
// every view the same way. Column units: usd (cents), pct, n, date or text.
export const title = (s) =>
  s === "ai"
    ? "AI"
    : s.charAt(0).toUpperCase() + s.slice(1).replaceAll("_", " ");
export const field = (name, label, type = "text", extra = {}) => ({
  name,
  label,
  type,
  required: true,
  ...extra,
});
export const choices = (rows) =>
  rows.map((r) => (Array.isArray(r) ? r : [r, title(r)]));
export const products = (db) =>
  db.prepare("SELECT id,name FROM products ORDER BY name").all();
export const productField = (db, product, extra = {}) =>
  product
    ? { name: "product", type: "hidden", value: product }
    : field("product", "Product", "select", {
        options: products(db).map((p) => [p.id, p.name]),
        ...extra,
      });
export const nameOf = (db, id) =>
  products(db).find((p) => p.id === id)?.name ?? "Business";
export const file = (label) =>
  field("csv", label, "file", { hint: "Up to 1,000 rows and 250 KB" });
// Long lists are shown in pages, and the totals above them always cover all rows.
export const pageSize = 200;
export function pageOf(query, name, total, pageSize = 200) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(
    pages,
    Math.max(1, Math.trunc(Number(query.get(name))) || 1),
  );
  const from = (page - 1) * pageSize;
  return {
    offset: from,
    label:
      pages > 1
        ? ` (${from + 1}–${Math.min(total, from + pageSize)} of ${total})`
        : "",
    pager: pages > 1 ? { name, page, pages } : null,
    form: (view, title) =>
      pages > 1 && {
        view,
        title,
        submit: "Show these rows",
        fields: [
          field(name, "Rows", "select", {
            value: String(page),
            options: Array.from({ length: pages }, (_, i) => [
              String(i + 1),
              `${i * pageSize + 1}–${Math.min(total, (i + 1) * pageSize)}`,
            ]),
          }),
        ],
      },
  };
}
export const day = (ms) => new Date(ms).toISOString().slice(0, 10);
export const monthName = (month) =>
  new Date(month + "-01").toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  });
export const usdText = (cents) =>
  (cents < 0 ? "-$" : "$") +
  (Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
