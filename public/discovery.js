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
// Product rows from the profit statement, in the order the products are listed.
export function compareProducts(products, rows) {
  return products.map(({ id, name }) => {
    const row = rows.find((r) => r.product === id);
    return {
      id,
      name,
      revenue: row?.revenue ?? null,
      expenses: row?.costs ?? null,
      profit: row?.profit ?? null,
    };
  });
}
