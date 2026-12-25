import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { seed } from "../browser/seed.js";
import {
  bars,
  funnel,
  heatmap,
  progress,
  scale,
  split,
  trend,
  waterfall,
} from "../public/charts.js";
import { toCSV } from "../public/format.js";
import { readView } from "../views.js";

const count = (text, part) => text.split(part).length - 1;

test("charts leave gaps for missing values and never draw them as zero", () => {
  const chart = trend({
    title: "Revenue",
    labels: ["2026-01", "2026-02", "2026-03", "2026-04"],
    series: [{ name: "Revenue", values: [100, null, 300, 400] }],
    unit: "usd",
  });
  assert.equal(count(chart, "<circle"), 3);
  // The value before the gap stands alone, so only the later pair is joined.
  assert.match(chart, /class="line s0"[^>]*d="M12.5 [\d.]+M62.5 [\d.]+L87.5 /);
  assert.match(
    chart,
    /February 2026[^\]]*\[0,&quot;Revenue&quot;,&quot;Unavailable/,
  );
  for (const [draw, b] of [
    [trend, { labels: ["2026-01"], series: [{ name: "a", values: [null] }] }],
    [bars, { rows: [["a", null]] }],
    [split, { parts: [["a", 0]] }],
    [funnel, { steps: [] }],
    [heatmap, { rows: [], columns: [] }],
    [waterfall, { rows: [["Revenue", null, true]] }],
  ]) {
    const text = draw({ title: "Empty", empty: "Nothing recorded", ...b });
    assert.match(text, /Nothing recorded/);
    assert.doesNotMatch(text, /<rect|<circle/);
  }
  // An unknown bar says so and draws nothing.
  const ranked = bars({
    title: "x",
    rows: [
      ["a", 5],
      ["b", null],
    ],
    unit: "n",
  });
  assert.equal(count(ranked, '<rect class="bar'), 1);
  assert.match(ranked, /Unavailable/);
});

test("a projection is marked apart from recorded history", () => {
  const chart = trend({
    title: "Forecast",
    labels: ["2026-01", "2026-02", "2026-03"],
    series: [
      {
        name: "Revenue",
        values: [100, 200, 300],
        low: [null, null, 250],
        high: [null, null, 350],
        projected: 2,
      },
    ],
    unit: "usd",
  });
  assert.match(chart, /class="line s0 dash"/);
  assert.match(chart, /March 2026 · forecast/);
  assert.match(chart, /class="range/);
  assert.match(chart, /\$3\.00 \(\$2\.50 to \$3\.50\)/);
});

test("scales include zero, losses and even steps", () => {
  assert.deepEqual(scale([0, 97]).ticks, [0, 25, 50, 75, 100]);
  const { from, to } = scale([-30, 70]);
  assert.ok(from <= -30 && to >= 70);
  assert.ok(scale([null, 0]).ticks.length > 1);
});

test("a waterfall carries each step from the one before it", () => {
  const text = waterfall({
    title: "Profit",
    rows: [
      ["Revenue", 1000, true],
      ["Fees", -250],
      ["Profit", 750, true],
    ],
  });
  const bar = [
    ...text.matchAll(/class="bar[^>]*x="([\d.]+)%" width="([\d.]+)%/g),
  ];
  assert.deepEqual(
    bar.map((m) => m.slice(1).map(Number)),
    [
      [0, 100],
      [75, 25],
      [0, 75],
    ],
  );
});

test("progress bars follow the kind of goal", () => {
  const base = { value: ["usd", 60], target: ["usd", 50], progress: 1.2 };
  const limit = progress({ ...base, kind: "limit", elapsed: 0.5 });
  assert.match(limit, /class="bar over"/);
  assert.match(limit, /class="target"/);
  assert.doesNotMatch(limit, /expected/);
  const total = progress({
    ...base,
    value: ["usd", 20],
    progress: 0.4,
    kind: "total",
    elapsed: 0.5,
    status: "behind",
  });
  assert.match(total, /class="expected" x1="50%"/);
  assert.doesNotMatch(progress({ ...base, value: null, kind: "none" }), /bar/);
});

test("report text is escaped in every chart", () => {
  const bad = "<img src=x>";
  for (const text of [
    trend({
      title: bad,
      labels: [bad],
      series: [{ name: bad, values: [1] }],
    }),
    bars({ title: bad, rows: [[bad, 1, bad]] }),
    split({ title: bad, parts: [[bad, 1, bad]] }),
    funnel({ title: bad, steps: [{ name: bad, people: 1 }] }),
    heatmap({ title: bad, columns: [bad], rows: [[bad, 1, 1]] }),
    waterfall({ title: bad, rows: [[bad, 1, true]] }),
  ])
    assert.doesNotMatch(text, /<img/);
});

const folder = mkdtempSync(join(tmpdir(), "prism-visuals-"));
const now = Date.parse("2026-11-20T10:00:00Z");
seed(folder, now);
const db = new DatabaseSync(join(folder, "prism.sqlite"));
const month = "2026-11";
const read = (name, extra = {}) =>
  readView(db, new URLSearchParams({ name, month, ...extra }), now);

test("goals can be filtered and show what each measure means", () => {
  const { visuals, cards } = read("goals");
  const [{ items }] = visuals;
  const by = (name) => items.find((g) => g.name === name);
  assert.equal(by("Keep monthly costs down").kind, "limit");
  assert.equal(by("Hold churn under 6%").kind, "ceiling");
  assert.equal(by("Revenue this half").kind, "total");
  assert.equal(by("Grow recurring revenue").kind, "level");
  assert.equal(by("Hold churn under 6%").expected, null);
  assert.equal(by("Spectra launch revenue").value, null);
  const archived = read("goals", { show: "archived" });
  assert.deepEqual(archived.cards, cards);
  assert.equal(archived.visuals[0].items.length, 1);
  assert.ok(
    archived.visuals[0].items.every((g) => g.actions[0][2] === "Restore"),
  );
  const late = read("goals", { show: "attention" }).visuals[0].items;
  assert.ok(late.length && late.every((g) => /Behind|Not/.test(g.statusName)));
  assert.ok(read("goal-summary").visuals[0].items.length <= 4);
});

test("the briefing archive filters by period, product and state", () => {
  const list = (extra) => read("briefings", extra).visuals[1].items;
  const all = list({});
  assert.ok(all.length > 2);
  assert.ok(
    list({ cadence: "monthly" }).every((b) => b.name.startsWith("Monthly")),
  );
  assert.ok(
    list({ scope: "business" }).every((b) =>
      b.detail.startsWith("Whole business"),
    ),
  );
  assert.ok(
    list({ scope: "votic" }).every((b) => b.detail.startsWith("Votic")),
  );
  assert.equal(list({ since: "2090-01-01" }).length, 0);
  assert.equal(list({ until: "2001-01-01" }).length, 0);
  // Unknown filter values are ignored rather than trusted.
  assert.equal(list({ since: "x", cadence: "hourly" }).length, all.length);
  // Opening one from the archive goes to the report.
  const view = read("briefings", {
    id: all.at(-1).actions[0][1].id,
    archive: "",
  });
  assert.equal(view.group, "Briefing");
  assert.equal(read("briefings", { id: "x", archive: "1" }).group, undefined);
});

test("a briefing saved before summaries existed still opens", () => {
  const row = db.prepare("SELECT id,body FROM briefings LIMIT 1").get();
  const old = JSON.parse(row.body);
  delete old.summary;
  old.findings = old.findings.map((f) => f.slice(0, 3));
  db.exec("SAVEPOINT old");
  db.prepare("UPDATE briefings SET body=? WHERE id=?").run(
    JSON.stringify(old),
    row.id,
  );
  const { visuals, tables } = read("briefings", { id: row.id });
  db.exec("ROLLBACK TO old; RELEASE old");
  assert.deepEqual(visuals[0].summary, []);
  assert.equal(visuals[0].other.length, old.findings.length);
  assert.equal(tables[0].rows.length, old.findings.length);
});

test("exports keep amounts exact and disarm formulas", () => {
  assert.equal(
    toCSV({
      columns: [["Name"], ["Amount", "usd"], ["Share", "pct"]],
      rows: [["=1+1", 123456, null]],
    }),
    "Name,Amount,Share\r\n'=1+1,1234.56,",
  );
});
