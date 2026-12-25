import { randomUUID } from "node:crypto";
import { validDate } from "./domain.js";
import { campaignResults } from "./attribution.js";
import {
  activeGoals,
  evaluate,
  periodAt,
  resultFor,
  scopeName,
  statuses,
} from "./goals.js";
import { measure, shared } from "./metrics.js";
import { required, ratio, shiftMonth, transaction } from "./money.js";
import { notify } from "./notifications.js";
import { categoryTotals, profitAndLoss } from "./profit.js";
import { healthView } from "./product-views.js";
import {
  latest,
  loadEvents,
  subscriptionRange,
} from "./subscription-metrics.js";
import { products, title } from "./view-kit.js";
const day = 86400000;
export const cadences = ["daily", "weekly", "monthly", "quarterly", "annual"];
export const sections = {
  finance: "Revenue, costs and profit",
  subscriptions: "Subscriptions",
  products: "Product performance",
  goals: "Goals",
  marketing: "Campaigns and acquisition",
  health: "Application health and connections",
  development: "Releases",
  alerts: "Unresolved alerts",
};

// ---- Calendar in the owner's time zone. Dates are plain YYYY-MM-DD text.
export function validZone(zone) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return required(zone, 60);
  } catch {
    return false;
  }
}
const parts = (ms, zone) =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  );
export const localDate = (ms, zone) => {
  const p = parts(ms, zone);
  return `${p.year}-${p.month}-${p.day}`;
};
export function zoned(date, hour, zone) {
  const wall = Date.parse(date + "T00:00:00Z") + hour * 3600000;
  const offset = (ms) => {
    const p = parts(ms, zone);
    return (
      Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms
    );
  };
  // The offsets a day before and after cover a clock change in between. An hour
  // that happens twice means the first. One that is skipped means the moment
  // the clock moved on, which can be midnight itself.
  const [first, second] = [wall - day, wall + day].map((t) => wall - offset(t));
  for (const at of [first, second]) if (at + offset(at) === wall) return at;
  return Math.max(first, second);
}
const shift = (date, days) =>
  new Date(Date.parse(date + "T00:00:00Z") + days * day)
    .toISOString()
    .slice(0, 10);
const due = {
  daily: () => true,
  weekly: (d, weekday) => new Date(d + "T00:00:00Z").getUTCDay() === weekday,
  monthly: (d) => d.endsWith("-01"),
  quarterly: (d) => /-(01|04|07|10)-01$/.test(d),
  annual: (d) => d.endsWith("-01-01"),
};
export function nextRun({ cadence, weekday, hour, zone }, after) {
  for (let d = localDate(after, zone), i = 0; i < 400; d = shift(d, 1), i++) {
    if (!due[cadence](d, weekday)) continue;
    const at = zoned(d, hour, zone);
    if (at > after) return at;
  }
  throw Error("Choose a valid schedule");
}
// The latest moment a schedule should have run, up to now.
function lastRun({ cadence, weekday, hour, zone }, now) {
  for (let d = localDate(now, zone), i = 0; i < 400; d = shift(d, -1), i++)
    if (due[cadence](d, weekday) && zoned(d, hour, zone) <= now) return d;
  throw Error("Choose a valid schedule");
}
const sizes = { monthly: 1, quarterly: 3, annual: 12 };
// The last period that had completely ended on a local date.
export function periodBefore(cadence, date) {
  if (cadence === "daily") return { from: shift(date, -1), to: date };
  if (cadence === "weekly") return { from: shift(date, -7), to: date };
  const size = sizes[cadence],
    month = date.slice(0, 7);
  const end = shiftMonth(month, -((Number(month.slice(5)) - 1) % size));
  return { from: shiftMonth(end, -size) + "-01", to: end + "-01" };
}
const earlier = (cadence, { from }) => periodBefore(cadence, from);

// ---- Facts for one period
// Each day picks its own source for fees. A period must use one per product,
// or a statement and an estimate would both be charged for the same sales.
function feesOf(rows) {
  const products = new Map();
  for (const r of rows.flatMap((r) => r.rows ?? [r])) {
    const list = products.get(r.product) ?? {};
    list[r.feeSource] = (list[r.feeSource] ?? 0) + r.fees;
    products.set(r.product, list);
  }
  return [...products.values()].reduce(
    (n, by) =>
      n +
      (by.Recorded || by["Payout statements"] || by["Provider estimate"] || 0),
    0,
  );
}
function finance(db, { from, to }, product) {
  const whole = from.endsWith("-01") && to.endsWith("-01") && from !== to;
  const keys = [];
  if (whole)
    for (let m = from.slice(0, 7); m < to.slice(0, 7); m = shiftMonth(m, 1))
      keys.push(m);
  else for (let d = from; d < to; d = shift(d, 1)) keys.push(d);
  const rows = keys.map((k) => profitAndLoss(db, k, product));
  const known = rows.filter((r) => r.revenue !== null);
  const sum = (list, key) => list.reduce((n, r) => n + r[key], 0);
  const costs = sum(rows, "costs"),
    fees = whole ? sum(rows, "fees") : feesOf(rows);
  const revenue = known.length ? sum(known, "revenue") : null,
    net = known.length ? sum(known, "net") : null;
  const profit = net === null ? null : net - fees - costs;
  return {
    revenue,
    net,
    costs: costs + fees || null,
    profit,
    margin: ratio(profit, net),
    categories: categoryTotals(rows.flatMap((r) => r.categories)),
    unresolved: rows.some((r) => r.unresolved),
  };
}
const subscriptions = (events, { from, to }, zone, now) =>
  subscriptionRange(events, zoned(from, 0, zone), zoned(to, 0, zone), now);
const change = (a, b) =>
  a === null || a === undefined || !(b > 0) ? null : (a - b) / b;
const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
const versus = (change) =>
  change === null
    ? ""
    : Math.abs(change) < 0.0005
      ? ", the same as the period before"
      : `, ${change > 0 ? "up" : "down"} ${percent(change)} from the period before`;
const usd = (cents) =>
  (cents < 0 ? "-" : "") +
  "$" +
  (Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const percent = (n) => (Math.abs(n) * 100).toFixed(1) + "%";

// Every finding states its figures and where to check them. Rules only
// compare recorded values. They never explain why something changed.
export const compose = (db, plan, now) => shared(() => write(db, plan, now));
function write(db, { product = "", cadence, from, to, zone, include }, now) {
  const on = (key) => include.includes(key);
  const period = { from, to },
    past = earlier(cadence, period);
  const scope = product || "";
  const month = shift(to, -1).slice(0, 7);
  const tables = [],
    findings = [],
    missing = [];
  // Each finding says whether it is good news, a concern or neither.
  const add = (text, evidence, go, tone) =>
    findings.push([text, evidence, go, tone]);
  const summary = [];
  const go = (page, section) => [section, page, section, scope, month];
  const place = (inProduct, business) =>
    scope ? go("Products", inProduct) : go(...business);
  const compare = (name, unit, a, b) => [
    name,
    a === null || a === undefined ? null : [unit, a],
    b === null || b === undefined ? null : [unit, b],
    unit === "pct" ? null : change(a, b),
  ];
  const columns = [
    ["Measure"],
    ["This period", "typed"],
    ["Previous period", "typed"],
    ["Change", "pct"],
  ];
  const money = finance(db, period, scope),
    moneyBefore = finance(db, past, scope);
  if (on("finance")) {
    tables.push({
      title: sections.finance,
      columns,
      rows: [
        ["Gross revenue", "revenue"],
        ["Net revenue", "net"],
        ["Costs and fees", "costs"],
        ["Estimated operating profit", "profit"],
        ["Profit margin", "margin"],
      ].map(([name, key]) =>
        compare(
          name,
          key === "margin" ? "pct" : "usd",
          money[key],
          moneyBefore[key],
        ),
      ),
      open: true,
    });
    const link = place("Profitability", ["Finance", "Profitability"]);
    const moved = change(money.net, moneyBefore.net);
    if (moved !== null && Math.abs(moved) >= 0.05)
      add(
        `Net revenue ${moved > 0 ? "rose" : "fell"} ${percent(moved)}`,
        `${usd(moneyBefore.net)} to ${usd(money.net)}`,
        link,
        moved > 0 ? "good" : "bad",
      );
    if (money.profit !== null && money.profit < 0)
      add(
        "Costs were higher than revenue",
        `Estimated operating result ${usd(money.profit)}`,
        link,
        "bad",
      );
    const costs = change(money.costs, moneyBefore.costs);
    if (costs !== null && costs >= 0.1)
      add(
        `Costs rose ${percent(costs)}`,
        `${usd(moneyBefore.costs)} to ${usd(money.costs)}` +
          (money.categories[0]
            ? `. Largest category ${title(money.categories[0][0]).toLowerCase()}, ${usd(money.categories[0][1])}`
            : ""),
        link,
        "bad",
      );
    if (money.net !== null)
      summary.push(
        `Net revenue was ${usd(money.net)}${versus(moved)}.` +
          (money.profit === null
            ? ""
            : ` After costs and fees of ${usd(money.costs ?? 0)}, the estimated operating ${money.profit < 0 ? "loss" : "profit"} was ${usd(Math.abs(money.profit))}.`),
      );
    if (money.revenue === null)
      missing.push([
        "Revenue",
        "No sales recorded or received for this period",
        link,
      ]);
    if (money.costs === null)
      missing.push([
        "Costs",
        "No costs recorded for this period, so profit may be overstated",
        go("Finance", "Expenses"),
      ]);
    if (money.unresolved)
      missing.push([
        "Revenue source",
        "Manual and provider sales both exist. Choose which one counts",
        go("Finance", "Records & imports"),
      ]);
  }
  const events = loadEvents(db, scope);
  const subs = subscriptions(events, period, zone, now),
    observed = subscriptions(events, past, zone, now);
  // While earlier subscribers are still appearing, growth is not real.
  const subsBefore = observed?.covered ? observed : null;
  if (on("subscriptions")) {
    const link = place("Subscriptions", ["Finance", "Subscriptions"]);
    if (subs) {
      tables.push({
        title: sections.subscriptions,
        columns,
        rows: [
          ["Monthly recurring revenue", "mrr", "usd"],
          ["Annual recurring revenue", "arr", "usd"],
          ["Active paid subscriptions", "active", "n"],
          ["New subscriptions", "new", "n"],
          ["Cancellations", "cancellations", "n"],
          ["Subscriber churn", "churn", "pct"],
        ].map(([name, key, unit]) =>
          compare(name, unit, subs[key], subsBefore?.[key]),
        ),
        open: true,
      });
      if (subsBefore && subs.active !== subsBefore.active)
        add(
          `Active paid subscriptions ${subs.active > subsBefore.active ? "rose" : "fell"} by ${Math.abs(subs.active - subsBefore.active)}`,
          `${subsBefore.active} to ${subs.active}`,
          link,
          subs.active > subsBefore.active ? "good" : "bad",
        );
      if (subsBefore && subs.cancellations > subsBefore.cancellations)
        add(
          "More subscriptions were cancelled than before",
          `${subsBefore.cancellations} to ${subs.cancellations}`,
          link,
          "bad",
        );
      if (subs.billingIssues)
        add(
          `${subs.billingIssues} billing issue${subs.billingIssues === 1 ? "" : "s"} reported`,
          "RevenueCat events in this period",
          link,
          "bad",
        );
      summary.push(
        `${count(subs.active, "paid subscription")} ${subs.active === 1 ? "was" : "were"} active when the period ended, worth ${usd(subs.mrr)} of monthly recurring revenue${versus(change(subs.mrr, subsBefore?.mrr ?? null))}. ${count(subs.new, "subscription")} started and ${subs.cancellations} ${subs.cancellations === 1 ? "was" : "were"} cancelled.`,
      );
    } else
      missing.push([
        "Subscriptions",
        events.length
          ? "No events cover this period"
          : "No RevenueCat events received",
        go("Integrations", "RevenueCat"),
      ]);
  }
  if (on("products") && !scope) {
    const rows = products(db).map((p) => {
      const now_ = finance(db, period, p.id),
        then = finance(db, past, p.id),
        own = subscriptions(
          events.filter((e) => e.product === p.id),
          period,
          zone,
          now,
        );
      return [
        p.name,
        now_.net,
        change(now_.net, then.net),
        now_.profit,
        own?.active ?? null,
        own?.new ?? null,
      ];
    });
    tables.push({
      title: sections.products,
      columns: [
        ["Product"],
        ["Net revenue", "usd"],
        ["Change", "pct"],
        ["Estimated profit", "usd"],
        ["Active subscriptions", "n"],
        ["New subscriptions", "n"],
      ],
      rows,
      empty: "No products.",
    });
  }
  if (on("goals")) {
    const start = Date.parse(from),
      stop = Date.parse(to);
    // Each goal is read for the period this briefing covers. One that ended
    // earlier was reported then, and one that starts later comes later.
    const rows = activeGoals(db, scope).flatMap((g) => {
      const span = periodAt(g, stop - 1);
      if (span.end <= start || Date.parse(g.starts) >= stop) return [];
      const saved = resultFor(db, g, span);
      const e = evaluate(db, g, now, span, { saved });
      const closed = span.end <= now;
      return [
        [
          g,
          {
            ...e,
            target: saved?.target ?? g.target,
            status: closed && saved ? saved.outcome : e.status,
            value: closed && saved ? saved.value : e.value,
            // Reached before this period means an earlier briefing said so.
            news:
              (!closed || span.end <= stop) &&
              !(saved?.reached && saved.reached < start),
          },
        ],
      ];
    });
    const link = go("Intelligence", "Goals");
    tables.push({
      title: "Goals · for this period",
      columns: [
        ["Goal"],
        ["Scope"],
        ["Status"],
        ["Actual", "typed"],
        ["Target", "typed"],
        ["Progress", "pct"],
      ],
      rows: rows.map(([g, e]) => [
        g.name,
        scopeName(db, g.product),
        statuses[e.status],
        e.value === null ? null : [g.unit, e.value],
        [g.unit, e.target],
        e.progress,
      ]),
      empty: "No goals cover this period.",
    });
    const judged = rows.filter(([, e]) =>
      ["achieved", "on_track", "behind", "missed"].includes(e.status),
    );
    const well = judged.filter(([, e]) =>
      ["achieved", "on_track"].includes(e.status),
    ).length;
    if (judged.length)
      summary.push(
        `${well} of ${count(judged.length, "measured goal")} ${well === 1 ? "is" : "are"} on track or achieved.`,
      );
    for (const [g, e] of rows)
      if (e.news && ["behind", "achieved", "missed"].includes(e.status))
        add(
          `Goal ${{ behind: "behind", achieved: "achieved", missed: "not reached" }[e.status]} · ${g.name}`,
          {
            behind:
              e.reason ??
              `${percent(e.progress ?? 0)} complete with ${percent(e.elapsed)} of the time used`,
            achieved: "Target reached in this goal's period",
            missed: "The goal's period ended below its target",
          }[e.status],
          link,
          e.status === "achieved" ? "good" : "bad",
        );
  }
  if (on("marketing")) {
    const link = place("Marketing", ["Marketing", "Marketing Analytics"]);
    const chosen = products(db).filter((p) => !scope || p.id === scope);
    const rows = chosen.flatMap((p) =>
      campaignResults(db, p.id, month)
        .rows.filter((c) => c.spend || c.conversions || c.revenue)
        .map((c) => [
          c.name,
          p.name,
          c.spend,
          c.conversions,
          c.revenue,
          c.basis,
          c.roas,
        ]),
    );
    tables.push({
      title: "Campaigns · " + month,
      columns: [
        ["Campaign"],
        ["Product"],
        ["Cost", "usd"],
        ["Conversions", "n"],
        ["Revenue", "usd"],
        ["Basis"],
        ["Return on spend", "n"],
      ],
      rows,
      empty: "No campaign costs or results for this month.",
    });
    tables.push({
      title: "Acquisition and use · " + month,
      columns: [
        ["Product"],
        ["Active people", "n"],
        ["New people", "n"],
        ["Conversions", "n"],
        ["Acquisition cost", "usd"],
        ["Source"],
      ],
      rows: chosen.map((p) => {
        const read = (id) => measure(db, id, p.id, month, now);
        const people = read("active_people");
        if (people.value === null)
          missing.push([
            "Use of " + p.name,
            "No saved analytics report for " + month,
            go("Integrations", "Accounts"),
          ]);
        return [
          p.name,
          people.value,
          read("new_people").value,
          read("marketing_conversions").value,
          read("acquisition_cost").value,
          people.source,
        ];
      }),
    });
    for (const r of rows)
      if (r[6] !== null && r[6] < 1)
        add(
          `Campaign returned less than it cost · ${r[0]}`,
          `${usd(r[4])} ${r[5].toLowerCase()} revenue on ${usd(r[2])}`,
          link,
          "bad",
        );
  }
  if (on("health")) {
    const [table] = healthView(db, { month, product: scope, now }).tables;
    tables.push({ ...table, title: sections.health, open: false });
    for (const r of table.rows)
      if (r[2] === "Needs attention")
        add(
          `Needs attention · ${r[1]} · ${r[0]}`,
          r[3],
          place("Product health", ["Intelligence", "Application health"]),
          "bad",
        );
  }
  if (on("development")) {
    const since = zoned(from, 0, zone),
      until = zoned(to, 0, zone);
    const rows = db
      .prepare(
        "SELECT e.title,e.published,p.name FROM development_events e JOIN products p ON p.id=e.product WHERE (?='' OR e.product=?) ORDER BY e.published DESC",
      )
      .all(scope, scope)
      .map((r) => [r.title, r.name, Date.parse(r.published)])
      .filter((r) => r[2] >= since && r[2] < until);
    tables.push({
      title: sections.development,
      columns: [["Release"], ["Product"], ["Published", "date"]],
      rows,
      empty: "No releases were recorded in this period.",
    });
  }
  if (on("alerts")) {
    const rows = db
      .prepare(
        "SELECT title,severity,product,updated FROM notifications WHERE active=1 AND dismissed=0 AND severity<>'info' AND (?='' OR product=?) ORDER BY severity='critical' DESC,updated DESC LIMIT 50",
      )
      .all(scope, scope);
    tables.push({
      title: sections.alerts,
      columns: [["Alert"], ["Product"], ["Severity"], ["Updated", "date"]],
      rows: rows.map((r) => [
        r.title,
        scopeName(db, r.product),
        title(r.severity),
        Date.parse(r.updated),
      ]),
      empty: "No unresolved alerts.",
    });
    const critical = rows.filter((r) => r.severity === "critical").length;
    if (critical)
      add(
        `${critical} critical alert${critical === 1 ? "" : "s"} unresolved`,
        rows[0].title,
        go("Intelligence", "Application health"),
        "bad",
      );
  }
  const fresh = [
    ["RevenueCat events", events.length ? latest(events) : null],
    [
      "Analytics reports",
      db
        .prepare(
          "SELECT max(synced) n FROM provider_details WHERE (?='' OR scope=?)",
        )
        .get(scope, scope).n,
    ],
    [
      "GitHub",
      Date.parse(
        db
          .prepare(
            "SELECT max(synced) n FROM development_snapshots WHERE (?='' OR product=?)",
          )
          .get(scope, scope).n,
      ) || null,
    ],
  ];
  return {
    summary,
    findings,
    tables: [
      ...tables,
      {
        title: "Missing information",
        open: true,
        columns: [["Area"], ["Reason"], ["Where", "go"]],
        rows: missing,
        empty: "Nothing is known to be missing.",
      },
      {
        title: "Data freshness",
        columns: [["Source"], ["Latest record", "date"]],
        rows: fresh,
      },
    ],
  };
}

// ---- Saved briefings and schedules
function store(
  db,
  { schedule, product, cadence, from, to, zone, include, key },
  now,
) {
  const body = compose(
    db,
    { product: product ?? "", cadence, from, to, zone, include },
    now,
  );
  const id = randomUUID();
  const saved = db
    .prepare(
      "INSERT OR IGNORE INTO briefings(id,key,schedule,product,cadence,starts,ends,zone,body,created) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      id,
      key,
      schedule ?? null,
      product,
      cadence,
      from,
      shift(to, -1),
      zone,
      JSON.stringify(body),
      now,
    ).changes;
  if (!saved) return null;
  notify(
    db,
    "briefing:" + id,
    product,
    `${title(cadence)} briefing ready · ${scopeName(db, product)}`,
    "info",
  );
  return id;
}
const included = (v) => {
  const list = Object.keys(sections).filter((k) => v["include_" + k] === "yes");
  if (!list.length) throw Error("Choose at least one section");
  return list;
};
export function generateBriefing(db, v, _context, now = Date.now()) {
  if (!cadences.includes(v.cadence)) throw Error("Choose a period");
  if (!validZone(v.zone))
    throw Error("Choose a time zone such as Europe/London");
  const today = localDate(now, v.zone);
  const before = v.before || today;
  if (!validDate(before) || before > today || before < "2000-01-01")
    throw Error("Choose a date after 1999 that is not in the future");
  const { from, to } = periodBefore(v.cadence, before);
  const product = v.product || null;
  const id = transaction(db, () =>
    store(
      db,
      {
        product,
        cadence: v.cadence,
        from,
        to,
        zone: v.zone,
        include: included(v),
        key: [
          "manual",
          product,
          v.cadence,
          from,
          Math.floor(now / 300000),
        ].join("|"),
      },
      now,
    ),
  );
  if (!id)
    throw Error(
      "This briefing was just generated. Wait five minutes to generate it again",
    );
  return { message: "Briefing generated", show: { id, archive: "" } };
}
export function saveSchedule(db, v, _context, now = Date.now()) {
  const hour = Number(v.hour),
    // Only weekly briefings ask for a weekday.
    weekday = Number(v.weekday ?? 1);
  if (!cadences.includes(v.cadence)) throw Error("Choose how often");
  if (!validZone(v.zone))
    throw Error("Choose a time zone such as Europe/London");
  if (
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23 ||
    !Number.isInteger(weekday) ||
    weekday < 0 ||
    weekday > 6
  )
    throw Error("Choose a delivery time");
  const plan = { cadence: v.cadence, weekday, hour, zone: v.zone };
  // One schedule for each scope and frequency, so saving again updates it.
  db.prepare(
    `INSERT INTO briefing_schedules(id,product,cadence,weekday,hour,zone,include,next,created) VALUES(?,?,?,?,?,?,?,?,?)
 ON CONFLICT(COALESCE(product,''),cadence) DO UPDATE SET weekday=excluded.weekday,hour=excluded.hour,zone=excluded.zone,include=excluded.include,next=CASE WHEN next<=excluded.created THEN next ELSE excluded.next END,retry=0,error=NULL`,
  ).run(
    randomUUID(),
    v.product || null,
    v.cadence,
    weekday,
    hour,
    v.zone,
    JSON.stringify(included(v)),
    nextRun(plan, now),
    now,
  );
  return { message: "Schedule saved" };
}
export function removeSchedule(db, v) {
  if (
    !db.prepare("DELETE FROM briefing_schedules WHERE id=?").run(v.schedule)
      .changes
  )
    throw Error("Choose a schedule");
  return { message: "Schedule removed. Saved briefings are kept" };
}
export function markBriefing(db, v) {
  const row = db.prepare("SELECT read FROM briefings WHERE id=?").get(v.id);
  if (!row) throw Error("Choose a briefing");
  const read = v.read === undefined ? !row.read : v.read === "yes";
  transaction(db, () => {
    db.prepare("UPDATE briefings SET read=? WHERE id=?").run(
      Number(read),
      v.id,
    );
    db.prepare("UPDATE notifications SET read=? WHERE key=?").run(
      Number(read),
      "briefing:" + v.id,
    );
  });
  return { message: read ? "Marked read" : "Marked unread" };
}
export function deleteBriefing(db, v) {
  if (v.confirm !== "delete") throw Error("Confirm deletion");
  transaction(db, () => {
    if (!db.prepare("DELETE FROM briefings WHERE id=?").run(v.id).changes)
      throw Error("Choose a briefing");
    db.prepare("DELETE FROM notifications WHERE key=?").run("briefing:" + v.id);
  });
  return { message: "Briefing deleted" };
}
// Saving the briefing and moving the schedule on share one transaction, so a
// stop at any moment neither loses nor repeats a briefing.
export function runBriefings(db, now = Date.now()) {
  let made = 0;
  for (const s of db
    .prepare("SELECT * FROM briefing_schedules WHERE next<=? AND retry<=?")
    .all(now, now)) {
    try {
      const next = nextRun(s, now);
      // The period belongs to the day the briefing was due, however late it is
      // written. After downtime only the latest one is.
      const period = periodBefore(s.cadence, lastRun(s, now));
      transaction(db, () => {
        const id = store(
          db,
          {
            ...s,
            schedule: s.id,
            include: JSON.parse(s.include),
            ...period,
            key: ["scheduled", s.product, s.cadence, period.from].join("|"),
          },
          now,
        );
        if (id) made++;
        db.prepare(
          "UPDATE briefing_schedules SET next=?,last=?,error=NULL,retry=0 WHERE id=?",
        ).run(next, now, s.id);
      });
    } catch {
      db.prepare(
        "UPDATE briefing_schedules SET retry=?,error='Could not be generated. Prism tries again every 15 minutes' WHERE id=?",
      ).run(now + 900000, s.id);
    }
  }
  return made;
}
