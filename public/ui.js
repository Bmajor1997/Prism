export const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const paths = {
  Home: "M3 10L12 3l9 7v11h-6v-7H9v7H3Z",
  Marketing: "M3 9v6h5l12 5V4L8 9H3M8 9v6l2 6H6l-2-6",
  Studio: "M3 5h18v14H3Z M10 9l5 3-5 3Z",
  Products: "M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z",
  Intelligence: "M3 19V9m6 10V4m6 15v-7m6 7V7",
  Finance: "M21 7H3V5l15-3v5M3 7v13h18V7M21 11h-6v5h6",
  AI: "M10 3Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 3ZM19 2v6m-3-3h6",
  Integrations: "M9 15l6-6M8 10l-4 4a4 4 0 006 6l4-4M10 8l4-4a4 4 0 016 6l-4 4",
  Notifications: "M4 17q2-3 2-8a6 6 0 0112 0q0 5 2 8ZM10 21h4",
  Settings: "M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8ZM13 15h4v4h-4Z",
  Search: "M17 10a7 7 0 11-14 0a7 7 0 0114 0M15 15l6 6",
  Theme: "M21 14A9 9 0 0110 3a9 9 0 1011 11Z",
  Rail: "M3 4h18v16H3ZM9 4v16",
  Lock: "M5 10h14v11H5ZM8 10V7a4 4 0 018 0v3",
  More: "M3 6h18M3 12h18M3 18h18",
  Goals: "M21 12a9 9 0 11-18 0a9 9 0 0118 0M16 12a4 4 0 11-8 0a4 4 0 018 0",
  Subscriptions:
    "M4 9a8 8 0 0114-3l2 2M20 3v5h-5M20 15a8 8 0 01-14 3l-2-2M4 21v-5h5",
  Health: "M3 12h4l3-8 4 16 3-8h4",
};
export const icon = (name) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}" /></svg>`;
// Local, replaceable identity configuration. Only bundled same-origin artwork is accepted.
export const identities = new Map([
  ["relish", { accent: "coral" }],
  ["spectra", { accent: "amber" }],
  ["votic", { accent: "violet" }],
]);
export function badge(p) {
  const identity = identities.get(p.id) || {};
  const accent = ["coral", "amber", "violet"].includes(identity.accent)
    ? identity.accent
    : "violet";
  const logo = /^\/[a-z0-9_-]+\.(svg|png|webp)$/i.test(identity.logo)
    ? `<img src="${identity.logo}" alt="">`
    : "";
  return `<b class="badge ${accent}" aria-hidden="true" data-initial="${esc(p.name.slice(0, 1).toUpperCase())}">${logo}</b>`;
}
export function lineChart(
  { buckets, total },
  money,
  empty = "No recorded revenue in this period",
) {
  const step = Math.max(1, ...buckets.map((b) => b.cents / 4));
  const scale = 10 ** Math.floor(Math.log10(step));
  const max =
    4 *
    scale *
    [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * scale >= step);
  let lines = "",
    points = "",
    dates = "",
    grid = "",
    labels = "";
  const axis = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 2,
  });
  for (let i = 0; i <= 4; i++) {
    const y = 15 + i * 46;
    grid += `<path d="M76 ${y}H712"/>`;
    labels += `<text x="0" y="${(y / 240) * 100}%" dy=".32em">${i === 4 ? "$0" : total === null ? "" : axis.format((max * (4 - i)) / 400)}</text>`;
  }
  // Split at unknown dates and limit the tangents to the adjacent values.
  // This keeps each curve within the amounts actually reported.
  const coords = buckets.map(({ cents }, i) => ({
    x: 76 + 636 * (buckets.length === 1 ? 0.5 : i / (buckets.length - 1)),
    y: cents === null ? null : 199 - (184 * cents) / max,
  }));
  function slope(i) {
    const before = coords[i - 1]?.y,
      after = coords[i + 1]?.y,
      y = coords[i].y;
    if (before == null || after == null) return 0;
    const a = y - before,
      b = after - y;
    return a * b > 0 ? (2 * a * b) / (a + b) : 0;
  }
  let start = 0,
    path = "";
  const ticks = new Set(
    Array.from({ length: 5 }, (_, i) =>
      Math.round((i * (buckets.length - 1)) / 4),
    ),
  );
  buckets.forEach(({ cents, label, records }, i) => {
    const { x, y } = coords[i];
    if (ticks.has(i))
      dates += `<text text-anchor="${x > 650 ? "end" : x < 100 ? "start" : "middle"}" x="${(x / 730) * 100}%" y="96%">${label.length === 10 ? new Date(label).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" }) : label}</text>`;
    if (cents === null) return;
    if (!path) {
      start = x;
      path = `M${x} ${y}`;
    } else {
      const last = coords[i - 1],
        third = (x - last.x) / 3;
      path += `C${last.x + third} ${last.y + slope(i - 1) / 3} ${x - third} ${y - slope(i) / 3} ${x} ${y}`;
    }
    const end = coords[i + 1]?.y == null;
    const tip = `${label} · ${money(cents)} · ${records} records`;
    points += `<circle class="${end && start === x ? "single" : "joined"}" cx="${x}" cy="${y}" r="4" tabindex="0" aria-label="${tip}"><title>${tip}</title></circle>`;
    if (end) {
      lines += `<path fill="url(#wash)" d="${path}V199H${start}Z"/><path fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" d="${path}"/>`;
      path = "";
    }
  });
  return `<svg class="plot" data-figures="plot" role="img" aria-label="Recorded revenue performance chart"><svg viewBox="0 0 730 240" preserveAspectRatio="none"><defs><linearGradient id="wash" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".37"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><g class="grid">${grid}</g>${lines}${points}</svg>${labels}${dates}${total === null ? `<text x="54%" y="48%" text-anchor="middle">${empty}</text>` : ""}</svg>`;
}
export function reportView(value) {
  if (value === null) return "Unavailable";
  if (typeof value !== "object") return esc(value);
  return `<dl>${Object.entries(value)
    .map(
      ([key, item]) =>
        `<div><dt>${esc(key.replace(/([A-Z])/g, " $1"))}</dt><dd>${reportView(item)}</dd></div>`,
    )
    .join("")}</dl>`;
}

// Keep each original form under #content so existing submit and validation
// handlers also work when the editor is open in the browser's top layer.
export function editor(form, title) {
  const trigger = document.createElement("button"),
    dialog = document.createElement("dialog"),
    close = document.createElement("button"),
    heading = document.createElement("h3");
  trigger.textContent = title;
  trigger.className = "launch";
  dialog.setAttribute("aria-label", title);
  heading.textContent = title;
  close.textContent = "Cancel";
  trigger.onclick = () => dialog.showModal();
  close.onclick = () => dialog.close();
  form.before(trigger, dialog);
  dialog.append(heading, form, close);
}
export function sortable(table) {
  const body = table.tBodies[0];
  if (!body) return;
  const collator = new Intl.Collator(undefined, { numeric: true });
  function compare(a, b) {
    const [x, y] = [a, b].map((t) => Number(t.replace(/[$,]/g, "")));
    return Number.isFinite(x) && Number.isFinite(y)
      ? x - y
      : collator.compare(a, b);
  }
  for (const cell of table.rows[0]?.cells || []) {
    if (cell.tagName !== "TH") continue;
    const button = document.createElement("button");
    button.textContent = cell.textContent;
    button.onclick = () => {
      const order = cell.getAttribute("aria-sort") === "ascending" ? -1 : 1;
      for (const header of table.rows[0].cells)
        header.removeAttribute("aria-sort");
      cell.setAttribute("aria-sort", order === 1 ? "ascending" : "descending");
      const rows = [...body.rows].filter(
        (row) =>
          row !== table.rows[0] &&
          row.cells.length === table.rows[0].cells.length,
      );
      for (const row of rows.sort(
        (a, b) =>
          order *
          compare(
            a.cells[cell.cellIndex].textContent,
            b.cells[cell.cellIndex].textContent,
          ),
      ))
        body.append(row);
    };
    cell.replaceChildren(button);
  }
}
