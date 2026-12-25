import { badge, esc, icon } from "./ui.js";
import {
  bars,
  funnel,
  heatmap,
  progress,
  split,
  trend,
  waterfall,
} from "./charts.js";
import { act, ago, cell, load, missing, pager, show } from "./format.js";
import { campaigns, signals, sources, timeline } from "./boards.js";
import { emails, flow, people, proof, queue } from "./outbox.js";
import { simulator } from "./simulator.js";
export { act, load, pager };

// Everything a report can show besides metrics and tables.
export const chip = (text, tone = "neutral") =>
  `<span class="status ${esc(tone)}">${esc(text)}</span>`;
const time = (at) =>
  `<time datetime="${new Date(at).toISOString()}" title="${esc(show(at, "date"))}">${esc(ago(at))}</time>`;
const facts = (rows) =>
  `<dl class="facts">${rows
    .filter(Boolean)
    .map(
      ([name, value, unit]) =>
        `<div><dt>${esc(name)}</dt><dd>${cell(value, unit)}</dd></div>`,
    )
    .join("")}</dl>`;
const days = (n) => (n === 1 ? "1 day left" : n + " days left");

function goalCard(g, compact) {
  const known = !missing(g.value, "typed");
  const limit = g.kind === "limit" || g.kind === "ceiling";
  const lines = [];
  if (known && limit)
    lines.push(
      g.value[1] > g.target[1]
        ? show([g.target[0], g.value[1] - g.target[1]], "typed") + " over"
        : show([g.target[0], g.target[1] - g.value[1]], "typed") +
            " below limit",
    );
  else if (known && g.progress !== null)
    lines.push(
      (g.progress * 100).toFixed(0) + "% of the way",
      g.status !== "achieved" && !missing(g.remaining, "typed")
        ? show(g.remaining, "typed") + " to go"
        : "",
    );
  if (g.status === "upcoming") lines.push("Starts " + show(g.starts, "day"));
  else lines.push(g.daysLeft ? days(g.daysLeft) : "Ended");
  const summary = lines.filter(Boolean).join(" · ");
  const head = `<div class="goal-head">${g.badge ? badge(g.badge) : ""}<div><h4>${esc(g.name)}</h4><p>${esc(g.scope)}${compact ? "" : " · " + esc(g.period)}</p></div>${chip(g.statusName, g.tone)}</div>`;
  const figure = `<p class="goal-value"><strong class="${known ? "" : "na"}">${esc(show(g.value, "typed"))}</strong><span>${limit ? "limit" : "target"} ${esc(show(g.target, "typed"))}</span></p>`;
  const bar = `<div class="goal-bar" role="img" aria-label="${esc(limit ? `${show(g.value, "typed")} against a limit of ${show(g.target, "typed")}` : summary)}">${progress(g)}</div>`;
  if (compact)
    return `<li class="goal">${head}${figure}${bar}<small>${esc(summary)}</small></li>`;
  return `<li class="goal">${head}${figure}${bar}<small>${esc(summary)}</small>${g.reason ? `<p class="goal-reason">${esc(g.reason)}</p>` : ""}<details><summary>Details and forecast</summary>${facts(
    [
      ["Measure", g.measure],
      ["Baseline", g.baseline, "typed"],
      g.expected !== null && ["Expected by now", g.expected, "pct"],
      ["Previous period", g.previous, "typed"],
      !missing(g.projected, "typed") && [
        "Period total at this pace",
        g.projected,
        "typed",
      ],
      !missing(g.pace, "typed") && ["Needed each month", g.pace, "typed"],
      g.growth !== null && ["Needed monthly growth", g.growth, "pct"],
      g.subscribers !== null && [
        "More subscriptions needed",
        g.subscribers,
        "n",
      ],
      ["Reached at current pace", g.estimate, "day"],
      ["Period ends", g.ends, "day"],
    ],
  )}${
    g.history.length
      ? `<h5>Earlier results</h5><ul class="goal-history">${g.history.map((h) => `<li><span>${esc(h.period)}</span>${chip(h.outcome, h.tone)}<b>${esc(show(h.value, "typed"))}</b><small>of ${esc(show(h.target, "typed"))}</small></li>`).join("")}</ul>`
      : ""
  }</details><div class="row-actions">${g.actions.map((a) => act(...a)).join("")}</div></li>`;
}
const goals = (b) =>
  `${b.title ? `<h4>${esc(b.title)}</h4>` : ""}${
    b.items.length
      ? `<ul class="goals${b.compact ? " compact" : ""}">${b.items.map((g) => goalCard(g, b.compact)).join("")}</ul>`
      : ""
  }`;
// The marks mean different things for totals and limits, so they are named.
const goalKey =
  '<ul class="legend goal-key"><li><i class="swatch s0"></i>Current value</li><li><i class="swatch mark"></i>Expected by today</li><li><i class="swatch limit"></i>Highest allowed value</li></ul>';

const list = (b) =>
  `<h4>${esc(b.title)}</h4>${b.note ? `<p>${esc(b.note)}</p>` : ""}${
    b.items.length
      ? `<ul class="rows">${b.items
          .map(
            (i) =>
              `<li${i.unread ? ' class="is-unread"' : ""}><div><strong>${esc(i.name)}</strong>${i.detail ? `<small>${esc(i.detail)}</small>` : ""}${i.text ? `<p>${esc(i.text)}</p>` : ""}${i.error ? `<small class="bad">${esc(i.error)}</small>` : ""}</div>${i.status ? chip(...i.status) : ""}${i.at ? time(i.at) : ""}<span class="row-actions">${(i.actions ?? []).map((a) => (a[0] === "load" ? load(...a.slice(1)) : a[0] === "copy" ? `<button type="button" class="quiet" data-copy="${esc(a[1])}">${esc(a[2])}</button>` : act(...a))).join("")}${i.go ? cell(i.go, "go") : ""}</span></li>`,
          )
          .join("")}</ul>${pager(b.pager, b.title)}`
      : `<p class="viz-empty">${esc(b.empty)}</p>`
  }`;

// The picture names the area a finding belongs to, as its link does in words.
const areas = [
  [/subscriptions|revenuecat/i, "Subscriptions"],
  [/goal/i, "Goals"],
  [/health|errors|performance/i, "Health"],
  [/feedback/i, "Notifications"],
  [/marketing|audience|social|campaign/i, "Marketing"],
  [/behavior|analytics/i, "Intelligence"],
];
const area = ([, page, section]) =>
  areas.find(([words]) => words.test(section))?.[1] ??
  (["Finance", "Integrations", "Marketing"].includes(page)
    ? page
    : /profit|expense|record|cost/i.test(section)
      ? "Finance"
      : "Products");
const findings = (title, tone, rows) =>
  rows.length
    ? `<section class="findings ${tone && "is-" + tone}"><h5>${esc(title)}</h5><ul>${rows.map(([text, evidence, go]) => `<li>${icon(area(go))}<strong>${esc(text)}</strong><span>${esc(evidence)}</span>${cell([`Open ${go[0]}`, ...go.slice(1)], "go")}</li>`).join("")}</ul></section>`
    : "";
// A saved briefing, laid out to be read from top to bottom.
const article = (b, table) =>
  `<article class="report"><div class="report-head"><div><p class="report-kind">${esc(b.kind)}</p><h4>${esc(b.title)}</h4><p>${esc(b.scope)} · written ${time(b.created)} · ${esc(b.zone)}</p></div>${chip(b.read ? "Read" : "Unread", b.read ? "neutral" : "accent")}</div>${b.summary.length ? `<div class="report-lead">${b.summary.map((s) => `<p>${esc(s)}</p>`).join("")}</div>` : ""}${b.figures.length ? `<div class="cards">${b.figures.map(metric).join("")}</div>` : ""}<div class="report-findings">${findings("Good news", "good", b.good)}${findings("Needs attention", "bad", b.bad)}${findings("Also worth knowing", "", b.other)}${b.good.length + b.bad.length + b.other.length ? "" : "<p>No notable changes were found in the recorded data.</p>"}</div>${b.sections.map((s) => `<section class="report-part${s.wide ? "" : " half"}">${table(s.table, s.title)}</section>`).join("")}</article>`;

export function metric([label, value, unit, note, delta]) {
  const text = note?.unit
    ? note.text + " " + show(note.value, note.unit)
    : (note ?? "");
  const moved = delta && delta.change !== null && Number.isFinite(delta.change);
  return `<article class="card">${esc(label)}<strong class="${missing(value, unit) ? "na" : value < 0 ? "loss" : ""}">${esc(show(value, unit))}</strong><small>${moved ? `<b class="delta ${delta.change === 0 ? "" : delta.change > 0 === !delta.lower ? "good" : "bad"}">${delta.change > 0 ? "▲" : delta.change < 0 ? "▼" : ""} ${esc(show(Math.abs(delta.change), "pct"))}<span class="sr">${delta.change > 0 ? " higher" : delta.change < 0 ? " lower" : ""}</span></b> ${esc(delta.text ?? "than the month before")}${text ? "<br>" : ""}` : ""}${esc(text)}</small></article>`;
}

const side = (s, gap) =>
  s
    ? `<div><strong>${esc(s.name)}</strong><small>${esc(s.detail)}</small><b>${esc(show(s.amount, "money"))}</b></div>`
    : `<div class="gap">${esc(gap)}</div>`;
// Two records of the same money beside each other.
const pairs = (b) =>
  `<h4>${esc(b.title)}</h4><p>${esc(b.note)}</p>${
    b.rows.length
      ? `<div class="pair-heads" aria-hidden="true">${b.heads.map((h) => `<span>${esc(h)}</span>`).join("")}</div><ul class="pairs">${b.rows.map((r) => `<li><span class="sr">${esc(b.heads[0])}</span>${side(r.left, r.gap)}<span class="sr">${esc(b.heads[1])}</span>${side(r.right, r.gap)}<div class="row-actions">${chip(...r.status)}${r.actions.map((a) => act(...a)).join("")}</div></li>`).join("")}</ul>`
      : `<p class="viz-empty">${esc(b.empty)}</p>`
  }`;

const figure = (draw) => (b) => `<figure>${draw(b)}</figure>`;
const types = {
  trend: figure(trend),
  bars: figure(bars),
  waterfall: figure(waterfall),
  funnel: figure(funnel),
  heatmap: figure(heatmap),
  split: figure(split),
  goals: (b) => goals(b) + (b.compact || !b.items.length ? "" : goalKey),
  list,
  article,
  facts: (b) =>
    `<h4>${esc(b.title)}</h4>${b.note ? `<p>${esc(b.note)}</p>` : ""}${facts(b.rows)}`,
  simulator,
  pairs,
  sources,
  signals,
  timeline,
  campaigns,
  emails,
  flow,
  people,
  proof,
  queue,
};
export const block = (b, table) =>
  `<section class="block block-${b.type}${b.half ? " half" : ""}">${types[b.type](b, table)}</section>`;
