import { esc } from "./ui.js";
import { act, ago, cell, show } from "./format.js";
import { progress } from "./charts.js";

// Boards for product, marketing and data source reports.
const chip = (text, tone) =>
  `<span class="status ${esc(tone)}">${esc(text)}</span>`;
const heading = (b) =>
  `<h4>${esc(b.title)}</h4>${b.note ? `<p>${esc(b.note)}</p>` : ""}`;
const none = (b) => `<p class="viz-empty">${esc(b.empty)}</p>`;
const buttons = (list) =>
  `<div class="row-actions">${list.map((a) => act(...a)).join("")}</div>`;
const facts = (rows) =>
  `<dl class="facts">${rows.map(([name, v, unit]) => `<div><dt>${esc(name)}</dt><dd>${cell(v, unit)}</dd></div>`).join("")}</dl>`;

// Is each connected source current, and what can be done about it.
export const sources = (b) =>
  `${heading(b)}<ul class="boards">${b.items
    .map(
      (s) =>
        `<li><div class="board-head"><div><h5>${esc(s.name)}</h5><p>${esc(s.provider)}</p></div>${chip(...s.status)}</div>${s.reason ? `<p>${esc(s.reason)}</p>` : ""}${facts(s.facts)}<div class="row-actions">${s.actions.map((a) => act(...a)).join("")}${s.go ? cell(s.go, "go") : ""}</div></li>`,
    )
    .join("")}</ul>`;

export const signals = (b) =>
  `<div class="signals">${b.areas
    .map(
      (a) =>
        `<section><h4>${esc(a.name)}</h4><ul>${a.items.map((i) => `<li><div><strong>${esc(i.product)}</strong><small>${esc(i.detail)}</small>${i.at ? `<small><time datetime="${new Date(i.at).toISOString()}" title="${esc(show(i.at, "date"))}">Checked ${esc(ago(i.at))}</time></small>` : ""}</div>${chip(i.status, i.tone)}${cell(i.go, "go")}</li>`).join("")}</ul></section>`,
    )
    .join("")}</div>`;

const change = ([name, before, after, unit]) =>
  `<div><dt>${esc(name)}</dt><dd><span><small>Before</small>${esc(show(before, unit))}</span><i aria-hidden="true">→</i><span><small>After</small>${esc(after === "later" ? "Not yet" : show(after, unit))}</span></dd></div>`;
export const timeline = (b) =>
  `${heading(b)}${
    b.items.length
      ? `<ol class="timeline">${b.items.map((i) => `<li><time datetime="${esc(i.date)}">${esc(show(i.date, "day"))}</time><div><h5>${i.url ? `<a href="${esc(i.url)}" target="_blank" rel="noreferrer">${esc(i.title)}</a>` : esc(i.title)}</h5>${i.note ? `<p>${esc(i.note)}</p>` : ""}${i.compare ? `<dl class="changes">${i.compare.map(change).join("")}</dl>` : ""}</div></li>`).join("")}</ol>`
      : none(b)
  }`;

export const campaigns = (b) =>
  `${heading(b)}${
    b.items.length
      ? `<ul class="boards">${b.items
          .map(
            (c) =>
              `<li><div class="board-head"><div><h5>${esc(c.name)}</h5><p>${esc(c.detail)}</p></div>${chip(...c.status)}</div><div class="board-money"><div><small>Cost</small><strong>${esc(show(c.cost, "usd"))}</strong></div><div><small>Revenue</small><strong class="${c.revenue === null ? "na" : ""}">${esc(show(c.revenue, "usd"))}</strong></div>${chip(...c.basis)}</div>${c.budget ? `<div class="goal-bar" role="img" aria-label="${esc(c.budgetText)}">${progress({ kind: "limit", value: ["usd", c.spent], target: ["usd", c.budget] })}</div><small>${esc(c.budgetText)}</small>` : ""}${facts(c.facts)}${buttons(c.actions)}</li>`,
          )
          .join("")}</ul>`
      : none(b)
  }`;
