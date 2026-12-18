export function metrics(entries, product, month) {
  const scoped = entries.filter((e) => !product || e.product === product);
  const total = (rows, kind) =>
    rows.filter((e) => e.kind === kind).reduce((n, e) => n + e.cents, 0);
  const monthly = scoped.filter((e) => e.date.startsWith(month));
  return {
    monthly: total(monthly, "revenue"),
    annual: total(
      scoped.filter((e) => e.date.startsWith(month.slice(0, 4))),
      "revenue",
    ),
    profit: total(monthly, "revenue") - total(monthly, "expense"),
  };
}

export function validDate(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
