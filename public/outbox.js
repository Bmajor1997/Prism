import { esc } from "./ui.js";
import { act, cell } from "./format.js";

// Everything that waits, is sent or is published: messages, sequences, videos.
const chip = (text, tone) =>
  `<span class="status ${esc(tone)}">${esc(text)}</span>`;
const heading = (b) =>
  `<h4>${esc(b.title)}</h4>${b.note ? `<p>${esc(b.note)}</p>` : ""}`;
const facts = (rows) =>
  rows.length
    ? `<dl class="facts">${rows.map(([name, v, unit]) => `<div><dt>${esc(name)}</dt><dd>${cell(v, unit)}</dd></div>`).join("")}</dl>`
    : "";
const buttons = (list) =>
  list.length
    ? `<div class="row-actions">${list.map((a) => act(...a)).join("")}</div>`
    : "";
// Every part is escaped text. A message can never run or load anything here.
export const message = (m) =>
  `<div class="proof">${m.problem ? `<p class="insight-alert">${esc(m.problem)}</p>` : ""}${
    m.social
      ? ""
      : `<div class="segments" role="group" aria-label="Preview width"><button type="button" data-size="wide" aria-pressed="true">Desktop</button><button type="button" data-size="narrow" aria-pressed="false">Phone</button></div>`
  }<div class="proof-page" tabindex="0" role="region" aria-label="Preview"><p class="proof-from">${esc(m.from ?? "No sender is saved yet")}</p>${m.subject === null ? "" : `<p class="proof-subject">${esc(m.subject)}</p>`}<div class="proof-body">${esc(m.body)}</div>${m.footer.map((f) => `<p class="proof-foot">${esc(f)}</p>`).join("")}</div>${m.named ? "<small>Shown for someone without a saved name. {{name}} becomes each person's own name.</small>" : ""}${m.note ? `<small>${esc(m.note)}</small>` : ""}</div>`;
export const proof = (b) => message(b);

const email = (e) =>
  `<div class="board-head"><div><h5>${esc(e.name)}</h5><p>${esc(e.detail)}</p></div>${chip(...e.status)}</div><p class="proof-line">“${esc(e.message.subject)}”</p>${facts(e.facts)}<details><summary>Preview message</summary>${message(e.message)}</details>${buttons(e.actions)}`;
export const emails = (b) =>
  `${heading(b)}${
    b.items.length
      ? `<ul class="boards">${b.items.map((e) => `<li>${email(e)}</li>`).join("")}</ul>`
      : `<p class="viz-empty">${esc(b.empty)}</p>`
  }`;
// One line from the first event to the last message.
export const flow = (b) =>
  `${heading(b)}<ol class="flow"><li class="flow-start"><strong>${esc(b.trigger)}</strong></li>${b.steps.map((s) => `<li><p class="flow-wait">${esc(s.wait)}</p><div class="flow-step">${email(s)}</div></li>`).join("")}</ol>`;

const job = (i) =>
  `<li><div class="board-head"><div><h5>${esc(i.name)}</h5><p>${esc(i.detail)}</p></div>${chip(...i.status)}</div>${i.busy ? '<div class="working" aria-hidden="true"><i></i></div>' : ""}${i.problem ? `<p class="queue-problem">${esc(i.problem)}</p>` : ""}${i.advice ? `<p>${esc(i.advice)}</p>` : ""}${i.go ? `<p>${esc(i.go)}</p>` : ""}${facts(i.facts)}${buttons(i.actions)}</li>`;
export function queue(b) {
  const filled = b.stages.filter((s) => s.items.length);
  return `${heading(b)}<ul class="stages">${b.stages.map((s) => `<li><span>${esc(s.name)}</span><strong>${s.items.length}</strong></li>`).join("")}</ul>${
    filled.length
      ? filled
          .map(
            (s) =>
              `<section class="stage is-${esc(s.tone)}"><h5>${esc(s.name)}</h5><ul class="boards">${s.items.map(job).join("")}</ul></section>`,
          )
          .join("") + (b.more ? `<p>${esc(b.more)}</p>` : "")
      : `<p class="viz-empty">${esc(b.empty)}</p>`
  }`;
}
