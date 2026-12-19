export function splitCents(cents, shares) {
  if (
    !Number.isSafeInteger(cents) ||
    cents < 0 ||
    !Array.isArray(shares) ||
    !shares.length ||
    shares.length > 100 ||
    shares.some(
      (s) =>
        typeof s.product !== "string" ||
        !s.product ||
        !Number.isInteger(s.bps) ||
        s.bps < 1 ||
        s.bps > 10000,
    ) ||
    new Set(shares.map((s) => s.product)).size !== shares.length ||
    shares.reduce((n, s) => n + s.bps, 0) !== 10000
  )
    throw Error("Allocation must total 100 percent across unique products");
  const rows = shares.map((s) => {
    const numerator = BigInt(cents) * BigInt(s.bps);
    return {
      ...s,
      cents: Number(numerator / 10000n),
      remainder: Number(numerator % 10000n),
    };
  });
  let remaining = cents - rows.reduce((n, r) => n + r.cents, 0);
  const order = [...rows].sort(
    (a, b) =>
      b.remainder - a.remainder ||
      (a.product < b.product ? -1 : a.product > b.product ? 1 : 0),
  );
  for (let i = 0; i < remaining; i++) order[i].cents++;
  return rows.map(({ product, bps, cents }) => ({ product, bps, cents }));
}
export function saveAllocation(db, v) {
  const cost = db
    .prepare("SELECT * FROM cost_usage WHERE id=? AND product IS NULL")
    .get(v.id);
  if (!cost) throw Error("Only shared Prism costs can be allocated");
  splitCents(cost.cents, v.shares);
  for (const share of v.shares)
    if (!db.prepare("SELECT 1 FROM products WHERE id=?").get(share.product))
      throw Error("Product not found");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM shared_allocations WHERE cost=?").run(v.id);
    for (const share of v.shares)
      db.prepare("INSERT INTO shared_allocations VALUES (?,?,?)").run(
        v.id,
        share.product,
        share.bps,
      );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function allocationSummary(db, month) {
  const costs = db
    .prepare("SELECT * FROM cost_usage WHERE product IS NULL AND date LIKE ?")
    .all(month + "%");
  const rows = costs.flatMap((cost) => {
    const shares = db
      .prepare(
        "SELECT product,bps FROM shared_allocations WHERE cost=? ORDER BY product",
      )
      .all(cost.id);
    return shares.length
      ? splitCents(cost.cents, shares).map((s) => ({
          ...s,
          cost: cost.id,
          reference: cost.reference,
        }))
      : [];
  });
  return { rows, total: rows.reduce((n, r) => n + r.cents, 0) };
}
