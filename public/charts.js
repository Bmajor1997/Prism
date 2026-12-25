import { esc } from "./ui.js";
import { missing, period, short, show } from "./format.js";

// Charts are drawn as text and SVG from the values they are given. A missing
// value leaves a gap, and nothing is estimated here. Positions are SVG
// attributes because the content security policy refuses inline styles.
const at = (n) => Number(n.toFixed(3));
const top = 12,
  height = 188;

export function scale(values) {
  const known = values.filter((v) => v !== null && v !== undefined);
  const low = Math.min(0, ...known),
    high = Math.max(0, ...known);
  const rough = (high - low || 1) / 4;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = size * [1, 2, 2.5, 5, 10].find((n) => n * size >= rough * 0.999);
  const from = Math.floor(low / step) * step,
    to = Math.ceil(high / step) * step || step;
  const ticks = [];
  for (let i = Math.round(from / step); i <= Math.round(to / step); i++)
    ticks.push(at(i * step));
  return { from, to, ticks };
}
const heading = (b) =>
  `<figcaption><h4>${esc(b.title)}</h4>${b.note ? `<p>${esc(b.note)}</p>` : ""}</figcaption>`;
export const empty = (b) =>
  `<p class="viz-empty">${esc(b.empty ?? "No records available for this selection.")}</p>`;
const legend = (series) =>
  series.length > 1
    ? `<ul class="legend">${series.map((s, i) => `<li><i class="swatch s${s.color ?? i}${s.kind === "bar" ? "" : " line"}"></i>${esc(s.name)}</li>`).join("")}</ul>`
    : "";

// Lines or bars over time. All series share one unit and one axis.
export function trend(b) {
  const { labels, series, unit } = b;
  if (!series.some((s) => s.values.some((v) => v !== null)))
    return heading(b) + empty(b);
  const { from, to, ticks } = scale(
    series.flatMap((s) => [...s.values, ...(s.low ?? []), ...(s.high ?? [])]),
  );
  const n = labels.length,
    band = 100 / n;
  const x = (i) => at((i + 0.5) * band),
    y = (v) => at(top + ((to - v) / (to - from)) * height);
  const every = Math.ceil(n / 7);
  const bars = series.filter((s) => s.kind === "bar");
  let grid = "",
    axis = "",
    lines = "",
    marks = "",
    dates = "",
    hits = "";
  for (const t of ticks) {
    grid += `<line class="${t === 0 ? "zero" : ""}" x1="0" x2="100%" y1="${y(t)}" y2="${y(t)}"/>`;
    axis += `<text x="100%" y="${y(t)}" dy=".32em" text-anchor="end">${esc(short(t, unit))}</text>`;
  }
  series.forEach((s, index) => {
    const color = "s" + (s.color ?? index);
    if (s.kind === "bar") {
      const wide = (band * 0.62) / bars.length,
        slot = bars.indexOf(s);
      s.values.forEach((v, i) => {
        if (v === null) return;
        const tall = Math.max(1, Math.abs(y(v) - y(0)));
        marks += `<rect class="bar ${color}" x="${at(x(i) - band * 0.31 + slot * wide)}%" width="${at(wide * 0.92)}%" y="${Math.min(y(v), y(0))}" height="${at(tall)}" rx="2"/>`;
      });
      return;
    }
    if (s.low) {
      const known = labels.map((_, i) => i).filter((i) => s.low[i] !== null);
      if (known.length)
        lines += `<path class="range ${color}" d="M${known.map((i) => x(i) + " " + y(s.high[i])).join("L")}L${known
          .reverse()
          .map((i) => x(i) + " " + y(s.low[i]))
          .join("L")}Z"/>`;
    }
    // A projection keeps its colour and is dashed from the last known value.
    const cut = s.projected ?? n;
    for (const [a, z, dash] of [
      [0, cut, ""],
      [Math.max(0, cut - 1), n, " dash"],
    ]) {
      let path = "",
        open = false;
      for (let i = a; i < z; i++) {
        if (s.values[i] === null) {
          open = false;
          continue;
        }
        path += (open ? "L" : "M") + x(i) + " " + y(s.values[i]);
        open = true;
      }
      if (path.includes("L"))
        lines += `<path class="line ${color}${dash}" vector-effect="non-scaling-stroke" d="${path}"/>`;
    }
    s.values.forEach((v, i) => {
      if (v === null) return;
      const alone =
        (s.values[i - 1] ?? null) === null &&
        (s.values[i + 1] ?? null) === null;
      const last = s.values.slice(i + 1).every((later) => later === null);
      if (alone || last || n <= 14)
        marks += `<circle class="dot ${color}" cx="${x(i)}%" cy="${y(v)}" r="${last || alone ? 4 : 3}"/>`;
    });
  });
  labels.forEach((label, i) => {
    if (i % every === 0)
      dates += `<text class="${(i / every) % 2 ? "odd" : ""}" x="${x(i)}%" y="${top + height + 22}" text-anchor="middle">${esc(period(label))}</text>`;
    hits += `<rect class="hit" data-i="${i}" x="${at(i * band)}%" width="${at(band)}%" y="0" height="${top + height}"/>`;
  });
  const cut = series.find((s) => s.projected)?.projected;
  const split = cut
    ? `<line class="split" x1="${at(cut * band)}%" x2="${at(cut * band)}%" y1="${top}" y2="${top + height}"/><text class="split-label" x="${at(cut * band)}%" dx="6" y="${top + 9}">Forecast</text>`
    : "";
  const tips = labels.map((label, i) => [
    period(label, true) + (cut !== undefined && i >= cut ? " · forecast" : ""),
    ...series
      .filter(
        (s) => i < (s.projected ?? 0) || s.values[i] !== null || !s.projected,
      )
      .map((s, k) => [
        s.color ?? k,
        s.name,
        show(s.values[i], unit) +
          (s.low?.[i] != null
            ? ` (${show(s.low[i], unit)} to ${show(s.high[i], unit)})`
            : ""),
      ]),
  ]);
  const summary = series
    .map((s) => {
      const i = s.values.findLastIndex((v) => v !== null);
      return i < 0
        ? s.name + ", no data"
        : `${s.name}, ${show(s.values[i], unit)} in ${period(labels[i], true)}`;
    })
    .join(". ");
  return `${heading(b)}${legend(series)}<div class="plot-box" role="application" tabindex="0" aria-roledescription="chart" aria-label="${esc(b.title)}. ${esc(summary)}. Use the left and right arrow keys to read each point." data-tips="${esc(JSON.stringify(tips))}"><svg class="axis" aria-hidden="true">${axis}</svg><svg class="trend" aria-hidden="true"><g class="grid-lines">${grid}</g><svg class="stretch" width="100%" height="${top + height}" viewBox="0 0 100 ${top + height}" preserveAspectRatio="none">${lines}</svg>${split}${marks}<line class="cursor" y1="${top}" y2="${top + height}" visibility="hidden"/>${dates}${hits}</svg><output class="viz-tip" hidden></output></div>`;
}

const strip = (inner, label = "") =>
  `<svg class="strip" aria-hidden="true"${label}>${inner}</svg>`;
// Ranked bars. The value stands beside each bar, so no axis is needed.
export function bars(b) {
  const known = b.rows.filter((r) => r[1] !== null);
  if (!known.length) return heading(b) + empty(b);
  const low = Math.min(0, ...known.map((r) => r[1])),
    most = Math.max(0, ...known.map((r) => r[1])) - low || 1;
  const zero = (-low / most) * 100;
  return `${heading(b)}<ol class="bar-rows">${b.rows
    .map(([label, value, note, color]) => {
      const wide = value === null ? 0 : (Math.abs(value) / most) * 100;
      return `<li><span>${esc(period(label, true))}${note ? `<small>${esc(note)}</small>` : ""}</span>${strip(value === null ? "" : `<rect class="track" width="100%" height="100%" rx="3"/><rect class="bar s${color ?? 0}${value < 0 ? " below" : ""}" x="${at(value < 0 ? zero - wide : zero)}%" width="${at(Math.max(wide, 0.4))}%" height="100%" rx="3"/>`)}<b class="${value === null ? "na" : ""}">${esc(show(value, b.unit))}</b></li>`;
    })
    .join("")}</ol>`;
}
// From one total to another. Each step starts where the previous one ended.
export function waterfall(b) {
  if (b.rows.some((r) => r[2] && r[1] === null)) return heading(b) + empty(b);
  let sum = 0;
  const steps = b.rows.map(([label, value, total]) => {
    const start = total ? 0 : sum;
    sum = total ? value : sum + value;
    return {
      label,
      value,
      total,
      a: Math.min(start, sum),
      z: Math.max(start, sum),
    };
  });
  const low = Math.min(0, ...steps.map((s) => s.a)),
    wide = Math.max(...steps.map((s) => s.z)) - low || 1;
  const x = (v) => at(((v - low) / wide) * 100);
  return `${heading(b)}<ol class="bar-rows waterfall">${steps
    .map(
      (s) =>
        `<li class="${s.total ? "total" : ""}"><span>${esc(s.label)}</span>${strip(`<line class="base" x1="${x(0)}%" x2="${x(0)}%" y1="0" y2="100%"/><rect class="bar ${s.total ? (s.value < 0 ? "loss-bar" : "s0") : "change"}" x="${x(s.a)}%" width="${at(Math.max(x(s.z) - x(s.a), 0.3))}%" height="100%" rx="2"/>`)}<b class="${s.total && s.value < 0 ? "loss" : ""}">${esc(show(s.value, "usd"))}</b></li>`,
    )
    .join("")}</ol>`;
}
export function funnel(b) {
  if (!b.steps.length || !b.steps[0].people) return heading(b) + empty(b);
  const first = b.steps[0].people;
  return `${heading(b)}<ol class="bar-rows funnel">${b.steps
    .map((s, i) => {
      const before = b.steps[i - 1]?.people;
      return `${i ? `<li class="between"><span></span><small>${before ? show(s.people / before, "pct") + " continued · " + show(before - s.people, "n") + " left" : "Nobody reached this step"}</small></li>` : ""}<li><span>${i + 1}. ${esc(s.name)}</span>${strip(`<rect class="track" width="100%" height="100%" rx="3"/><rect class="bar s0" width="${at(Math.max((s.people / first) * 100, 0.4))}%" height="100%" rx="3"/>`)}<b>${esc(show(s.people, "n"))}<small>${esc(show(s.people / first, "pct"))}</small></b></li>`;
    })
    .join("")}</ol>`;
}
export function heatmap(b) {
  if (!b.rows.length) return heading(b) + empty(b);
  const all = b.rows.flatMap((r) => r.slice(2)).filter((v) => v !== null);
  const most = Math.max(...all, 0.01);
  return `${heading(b)}<div class="table-scroll" tabindex="0" role="region" aria-label="${esc(b.title)}"><table class="heat"><thead><tr>${b.columns.map((c) => `<th scope="col">${esc(c)}</th>`).join("")}</tr></thead><tbody>${b.rows
    .map(
      ([label, size, ...cells]) =>
        `<tr><th scope="row">${esc(period(label))}</th><td>${esc(show(size, "n"))}</td>${cells.map((v) => (v === null ? '<td class="future"><span class="sr">Not reached yet</span></td>' : `<td class="h${Math.min(9, Math.round((v / most) * 9))}">${esc((v * 100).toFixed(0))}%</td>`)).join("")}</tr>`,
    )
    .join("")}</tbody></table></div>`;
}
// One whole and its parts. Every part is also named with its value.
export function split(b) {
  const total = b.parts.reduce((n, p) => n + (p[1] ?? 0), 0);
  if (!total) return heading(b) + empty(b);
  let x = 0;
  const pieces = b.parts
    .map(([, v, , tone], i) => {
      const wide = ((v ?? 0) / total) * 100;
      const piece = wide
        ? `<rect class="bar ${tone ?? "s" + i}" x="${at(x)}%" width="${at(Math.max(wide - 0.4, 0.3))}%" height="100%"/>`
        : "";
      x += wide;
      return piece;
    })
    .join("");
  return `${heading(b)}${strip(pieces, ' data-tall=""')}<ul class="legend parts">${b.parts.map(([name, v, note, tone], i) => `<li><i class="swatch ${tone ?? "s" + i}"></i><span>${esc(name)}${note ? `<small>${esc(note)}</small>` : ""}</span><b>${esc(show(v, b.unit))}</b><small>${v === null ? "" : esc(show(v / total, "pct"))}</small></li>`).join("")}</ul>`;
}

// Progress for one goal. What the bar means depends on the kind of goal.
export function progress(g) {
  if (missing(g.value, "typed") || g.kind === "none")
    return strip('<rect class="track" width="100%" height="100%" rx="4"/>');
  const value = g.value[1],
    target = g.target[1];
  const mark = (n, name) =>
    `<line class="${name}" x1="${at(n)}%" x2="${at(n)}%" y1="0" y2="100%"/>`;
  const track = '<rect class="track" y="4" width="100%" height="8" rx="4"/>';
  const fill = (n, tone) =>
    n > 0
      ? `<rect class="bar ${tone}" y="4" width="${at(Math.min(100, Math.max(n, 1)))}%" height="8" rx="4"/>`
      : "";
  if (g.kind === "ceiling" || g.kind === "limit") {
    // The bar is the measured value and the mark is the highest allowed one.
    const most = Math.max(value, target) * 1.15 || 1;
    return strip(
      track +
        fill((value / most) * 100, value > target ? "over" : "s0") +
        mark((target / most) * 100, "target"),
    );
  }
  return strip(
    track +
      fill((g.progress ?? 0) * 100, g.status === "achieved" ? "done" : "s0") +
      (g.elapsed > 0 && g.elapsed < 1 && g.status !== "achieved"
        ? mark(g.elapsed * 100, "expected")
        : ""),
  );
}

// Pointer and arrow keys read the same points.
export function bindCharts(root) {
  for (const box of root.querySelectorAll(".plot-box")) {
    const tips = JSON.parse(box.dataset.tips),
      tip = box.querySelector(".viz-tip"),
      cursor = box.querySelector(".cursor"),
      plot = box.querySelector(".trend");
    let current = -1;
    const hide = () => {
      tip.hidden = true;
      cursor.setAttribute("visibility", "hidden");
    };
    const read = (i) => {
      current = i;
      const [label, ...lines] = tips[i];
      tip.innerHTML = `<strong>${esc(label)}</strong>${lines.map(([color, name, value]) => `<span><i class="swatch s${color}"></i>${esc(name)} <b>${esc(value)}</b></span>`).join("")}`;
      tip.hidden = false;
      const x = ((i + 0.5) / tips.length) * 100;
      cursor.setAttribute("x1", x + "%");
      cursor.setAttribute("x2", x + "%");
      cursor.setAttribute("visibility", "visible");
      const start =
        plot.getBoundingClientRect().left - box.getBoundingClientRect().left;
      const middle = start + (plot.clientWidth * x) / 100 - tip.offsetWidth / 2;
      tip.style.left =
        Math.max(0, Math.min(middle, box.clientWidth - tip.offsetWidth)) + "px";
    };
    for (const event of ["pointermove", "pointerdown"])
      box.addEventListener(event, (e) => {
        const hit = e.target.closest(".hit");
        if (hit) read(Number(hit.dataset.i));
      });
    box.addEventListener("pointerleave", hide);
    box.addEventListener("blur", hide);
    box.addEventListener("keydown", (e) => {
      const to = {
        ArrowLeft: Math.max(0, current - 1),
        ArrowRight: Math.min(tips.length - 1, current + 1),
        Home: 0,
        End: tips.length - 1,
      }[e.key];
      if (e.key === "Escape") hide();
      if (to === undefined) return;
      e.preventDefault();
      read(to);
    });
  }
}
