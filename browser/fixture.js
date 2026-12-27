import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { performance } from "../profit.js";
// Test-only snapshots. No provider imports, database writes or production fixture switch.
export function demo() {
  const products = ["Relish", "Votic", "Spectra"].map((name) => ({
    name,
    id: name.toLowerCase(),
  }));
  const entries = [];
  const weights = [
    10, 12, 17, 21, 21, 23, 27, 30, 29, 29, 34, 40, 42, 43, 49, 54, 53, 48, 49,
    57, 64, 64, 63, 67, 71, 72, 70, 72, 80, 81,
  ];
  const sum = weights.reduce((a, b) => a + b, 0);
  products.forEach(({ id: product }, i) => {
    const total = [412000, 286000, 144000][i];
    let remaining = total;
    weights.forEach((w, j) => {
      const cents =
        j === weights.length - 1 ? remaining : Math.round((w * total) / sum);
      remaining -= cents;
      entries.push({
        kind: "revenue",
        date: "2026-06-" + String(j + 1).padStart(2, "0"),
        product,
        cents,
      });
    });
  });
  entries.push(
    { kind: "expense", date: "2026-06-01", product: "relish", cents: 159000 },
    { kind: "revenue", date: "2026-03-01", product: "votic", cents: 5913650 },
    { kind: "revenue", date: "2026-05-01", product: "votic", cents: 712350 },
  );
  return {
    profile: "ben",
    products,
    entries,
    settings: { theme: "dark", marketing: false },
    campaigns: [],
    subscriptions: {
      products: products.map(({ id: product }, i) => ({
        product,
        paying: [684, 412, 152][i],
      })),
    },
    notifications: [
      "Subscription milestone",
      "Build completed",
      "Crash rate increased",
    ].map((title, i) => ({
      active: true,
      key: "demo" + i,
      product: products[[1, 2, 0][i]].id,
      title,
      severity: i === 2 ? "critical" : "info",
      updated: "2026-06-30T16:00:00Z",
    })),
  };
}
export function workspace(theme = "dark") {
  const state = demo();
  state.settings.theme = theme;
  const product = "relish";
  Object.assign(state, {
    campaigns: [
      {
        id: "a",
        name: "Summer release",
        product,
        status: "active",
        objective: "Tell the release story",
        audience: "Existing customers",
        budget: null,
      },
      {
        id: "b",
        product: "votic",
        name: "Customer onboarding",
        status: "draft",
        objective: "",
        audience: "",
        budget: null,
      },
    ],
    creativeProjects: [
      {
        id: "p",
        title: "Summer release",
        product,
        format: "video",
        script: "A first look at the new workspace.",
        status: "draft",
      },
    ],
    scenes: [
      {
        id: "s",
        project: "p",
        title: "Opening",
        duration: 12,
        narration: "Welcome to the new workspace.",
      },
    ],
    feedback: [
      {
        id: "f",
        product,
        title: "Keyboard shortcuts",
        body: "Add a shortcut for switching products.",
        priority: "normal",
        status: "open",
        type: "feature",
        source: "Community",
      },
    ],
    ai: {
      enabled: false,
      conversations: [{ id: "c", title: "Launch checklist", product }],
      messages: [],
      usage: [],
    },
  });
  return state;
}

// Serves a snapshot as the workspace. Its monthly figures come from the same
// calculation the server uses, on the snapshot's own entries.
export async function serve(page, current) {
  await page.route("**/api/state", (r) => {
    const state = current();
    return r.fulfill(state ? { json: state } : { status: 401 });
  });
  await page.route("**/api/performance?*", (r) => {
    const state = current();
    if (!state) return r.fulfill({ status: 401 });
    const db = new DatabaseSync(":memory:");
    migrate(db);
    for (const p of state.products)
      db.prepare("INSERT INTO products VALUES(?,?)").run(p.id, p.name);
    state.entries.forEach((e, i) =>
      db
        .prepare("INSERT INTO entries VALUES(?,?,?,?,?)")
        .run("e" + i, e.product, e.kind, e.cents, e.date),
    );
    const month = new URL(r.request().url()).searchParams.get("month");
    return r.fulfill({ json: performance(db, month) });
  });
}
