export function searchRecords(state, query, product = "") {
  const q = String(query).trim().toLocaleLowerCase();
  if (q.length < 2) return [];
  const groups = [
    ["products", "Products", "Application"],
    ["campaigns", "Marketing", "Campaign"],
    ["content", "Marketing", "Content"],
    ["creativeProjects", "Studio", "Creative project"],
    ["feedback", "Products", "Feedback"],
    ["research", "Intelligence", "Research"],
    ["experiments", "Intelligence", "Experiment"],
  ];
  const results = [];
  for (const [collection, page, type] of groups) {
    for (const record of state[collection] || []) {
      const owner = collection === "products" ? record.id : record.product;
      if (product && owner !== product) continue;
      const title = record.title || record.name || "";
      const text = [
        title,
        record.body,
        record.script,
        record.objective,
        record.hypothesis,
        record.metric,
        record.source,
      ]
        .filter((v) => typeof v === "string")
        .join(" ")
        .toLocaleLowerCase();
      if (text.includes(q))
        results.push({
          id: record.id,
          product: owner,
          title,
          page,
          type,
          rank: title.toLocaleLowerCase().startsWith(q) ? 0 : 1,
        });
    }
  }
  return results
    .sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title))
    .slice(0, 30);
}
export function compareProducts(products, entries, month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error("Invalid month");
  return products.map((product) => {
    const rows = entries.filter(
      (e) => e.product === product.id && e.date.startsWith(month),
    );
    if (!rows.length)
      return {
        id: product.id,
        name: product.name,
        revenue: null,
        expenses: null,
        profit: null,
      };
    const sum = (kind) =>
      rows.filter((e) => e.kind === kind).reduce((n, e) => n + e.cents, 0);
    return {
      id: product.id,
      name: product.name,
      revenue: sum("revenue"),
      expenses: sum("expense"),
      profit: sum("revenue") - sum("expense"),
    };
  });
}
