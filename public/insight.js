import { esc } from "./ui.js";

const usd = (cents, currency = "USD") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
    cents / 100,
  );
const formats = {
  usd,
  n: (v) => v.toLocaleString("en-US", { maximumFractionDigits: 2 }),
  pct: (v) => (v * 100).toFixed(1) + "%",
  money: ([currency, cents]) => usd(cents, currency),
  date: (v) => new Date(v).toLocaleString(),
  typed: ([unit, v]) => formats[unit](v),
};
const cell = (value, unit) =>
  unit === "go"
    ? `<a href="#${esc(new URLSearchParams({ page: value[1], section: value[2], ...(value[3] && { product: value[3] }), ...(value[4] && { month: value[4] }) }))}">${esc(value[0])}</a>`
    : unit === "link" && /^https:\/\//.test(value)
      ? `<a href="${esc(value)}" target="_blank" rel="noreferrer">Open source</a>`
      : esc(show(value, unit));
const show = (value, unit) =>
  value === null || value === undefined
    ? "Unavailable"
    : (formats[unit]?.(value) ?? String(value));
function exportCell(value, unit) {
  if (value === null || value === undefined) return "";
  if (unit === "usd") return (value / 100).toFixed(2);
  if (unit === "typed") return exportCell(value[1], value[0]);
  if (unit === "go") return exportCell(value[0]);
  if (unit === "money") return value[0] + " " + (value[1] / 100).toFixed(2);
  if (unit === "date") return new Date(value).toISOString();
  if (typeof value === "number") return String(value);
  // Spreadsheet programs run cells that begin with these characters.
  const text = /^[=+\-@\t\r]/.test(value) ? "'" + value : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
export const toCSV = (table) =>
  [
    table.columns.map(([name]) => exportCell(name)),
    ...table.rows.map((r) =>
      r.map((v, i) => exportCell(v, table.columns[i][1])),
    ),
  ]
    .map((r) => r.join(","))
    .join("\r\n");
function download(name, text) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function control(f) {
  const attributes = ["name", "pattern", "min", "max", "step", "maxlength"]
    .filter((k) => f[k] !== undefined)
    .map((k) => `${k}="${esc(f[k])}"`)
    .concat(f.required ? "required" : [])
    .join(" ");
  if (f.type === "hidden")
    return `<input type="hidden" ${attributes} value="${esc(f.value)}">`;
  if (f.type === "checkbox")
    return `<label><input type="checkbox" ${attributes} value="${esc(f.value)}"${f.checked ? " checked" : ""}> ${esc(f.label)}</label>`;
  const hint = f.hint ? `<small>${esc(f.hint)}</small>` : "";
  if (f.type === "select")
    return `<label>${esc(f.label)}<select ${attributes}>${f.options.map(([v, n]) => `<option value="${esc(v)}"${v === f.value ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>${hint}</label>`;
  if (f.type === "textarea")
    return `<label>${esc(f.label)}<textarea ${attributes}>${esc(f.value ?? "")}</textarea>${hint}</label>`;
  return `<label>${esc(f.label)}<input type="${f.type === "video" ? "file" : f.type}" ${attributes}${f.type === "video" ? ' accept="video/mp4"' : f.type === "file" ? ' accept=".csv,text/csv"' : ` value="${esc(f.zone && f.value === "UTC" ? Intl.DateTimeFormat().resolvedOptions().timeZone : (f.value ?? ""))}"`}>${hint}</label>`;
}
function draw(view) {
  const cards = view.cards
    .map(
      ([label, value, unit, note]) =>
        `<article class="card">${esc(label)}<strong class="${value === null || value === undefined ? "na" : value < 0 ? "loss" : ""}">${esc(show(value, unit))}</strong><small>${esc(note?.unit ? note.text + " " + show(note.value, note.unit) : (note ?? ""))}</small></article>`,
    )
    .join("");
  const tables = view.tables
    .map(
      (t, i) =>
        `<details class="insight-table"${i < 2 || t.open ? " open" : ""}><summary><h4>${esc(t.title)}</h4></summary>${
          t.rows.length
            ? `<div class="table-scroll" tabindex="0" role="region" aria-label="${esc(t.title)}"><table><thead><tr>${t.columns.map(([n]) => `<th scope="col">${esc(n)}</th>`).join("")}</tr></thead><tbody>${t.rows
                .map(
                  (r) =>
                    `<tr>${r.map((v, c) => (c ? `<td>${cell(v, t.columns[c][1])}</td>` : `<th scope="row">${esc(show(v, t.columns[0][1]))}</th>`)).join("")}</tr>`,
                )
                .join(
                  "",
                )}</tbody></table></div><button data-csv="${i}">Export ${esc(t.title.toLowerCase())} CSV</button>`
            : `<p>${esc(t.empty ?? "No records available for this selection.")}</p>`
        }</details>`,
    )
    .join("");
  const forms = view.forms
    .map(
      (f, i) =>
        `<details class="insight-form"><summary>${esc(f.title)}</summary>${f.note ? `<p>${esc(f.note)}</p>` : ""}<form data-insight-form="${i}">${f.fields.map(control).join("")}<button>${esc(f.submit)}</button></form></details>`,
    )
    .join("");
  // Anything that changes how the figures read stays in view.
  const empty = !view.cards.length && !view.tables.length;
  const said = [...(view.alerts ?? []), ...(empty ? view.notes : [])]
    .map((n) => `<p class="insight-alert">${esc(n)}</p>`)
    .join("");
  return `${said}${view.fresh ? `<p>Latest source record · ${esc(formats.date(view.fresh))}</p>` : ""}${cards ? `<div class="cards">${cards}</div>` : ""}${tables}${forms}${view.more ? `<p>${cell([...view.more, view.product], "go")}</p>` : ""}${view.notes.length && !empty ? `<details><summary>How this is calculated</summary>${view.notes.map((n) => `<p>${esc(n)}</p>`).join("")}</details>` : ""}${view.tables.length ? "<button data-print>Print or save as PDF</button>" : ""}`;
}

// Loads each visible report once per workspace render. A changed selection
// replaces the panel, so late responses never reach another context.
export function mount(root, { api, product, month, reload, status, chosen }) {
  for (const panel of root.querySelectorAll("[data-insight]")) {
    if (panel.hidden || panel.dataset.loaded) continue;
    panel.dataset.loaded = "true";
    const output = panel.querySelector(".insight-output");
    const open = async (extra = {}) => {
      output.setAttribute("aria-busy", "true");
      try {
        const view = await api(
          "view?" +
            new URLSearchParams({
              name: panel.dataset.insight,
              month,
              product,
              ...extra,
            }),
        );
        if (output.isConnected) bind(view);
      } catch (e) {
        if (!output.isConnected) return;
        const alert = document.createElement("p");
        alert.setAttribute("role", "alert");
        alert.textContent = e.message;
        output.querySelector(":scope > [role=alert]")?.remove();
        if (!output.querySelector("form")) output.replaceChildren();
        output.prepend(alert);
      } finally {
        output.removeAttribute("aria-busy");
      }
    };
    output.refresh = open;
    const bind = (view) => {
      output.innerHTML = draw(view);
      for (const b of output.querySelectorAll("[data-csv]"))
        b.onclick = () => {
          const table = view.tables[b.dataset.csv];
          download(
            `prism-${product || "business"}-${month}-${table.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`,
            toCSV(table),
          );
        };
      const print = output.querySelector("[data-print]");
      if (print)
        print.onclick = () => {
          // Closed sections would be missing from the printed report.
          for (const d of output.querySelectorAll(".insight-table"))
            d.open = true;
          window.print();
        };
      for (const form of output.querySelectorAll("[data-insight-form]")) {
        const spec = view.forms[form.dataset.insightForm];
        form.onsubmit = async (event) => {
          event.preventDefault();
          if (form.getAttribute("aria-busy") === "true") return;
          form.setAttribute("aria-busy", "true");
          form.querySelector("[role=alert]")?.remove();
          try {
            const data = Object.fromEntries(new FormData(form));
            for (const [key, value] of Object.entries(data))
              if (
                value instanceof File &&
                spec.fields.some((f) => f.name === key && f.type === "video")
              ) {
                if (!value.size || value.size > 100 * 1024 ** 2)
                  throw Error("Choose an MP4 up to 100 MB");
                if (spec.check)
                  await api("action/" + spec.check, { ...data, [key]: "" });
                status("Uploading video to this server…");
                data[key] = (await api("publish-file", value)).file;
              } else if (value instanceof File) {
                if (value.size > 250000)
                  throw Error("Choose a file up to 250 KB");
                data[key] = await value.text();
              }
            if (spec.view) await open(data);
            else {
              const saved = await api("action/" + spec.action, data);
              if (saved.location) {
                if (!/^https:\/\//.test(saved.location))
                  throw Error("Unexpected address");
                location.assign(saved.location);
                return;
              }
              await reload();
              // Queued work finishes in the background, so check back for it.
              if (saved.message?.startsWith("Refresh queued"))
                setTimeout(() => {
                  // Saving redrew the page, so find the panel that is there now
                  // and leave it alone while someone is filling in a form.
                  const now = document.querySelector(
                    `[data-insight="${panel.dataset.insight}"]:not([hidden]) .insight-output`,
                  );
                  if (!now?.querySelector("form :focus")) now?.refresh?.();
                }, 45000);
              status(saved.message || "Changes saved");
            }
          } catch (e) {
            const alert = document.createElement("p");
            alert.setAttribute("role", "alert");
            alert.textContent = e.message;
            form.append(alert);
          } finally {
            form.removeAttribute("aria-busy");
          }
        };
      }
    };
    open(chosen?.[panel.dataset.insight]);
  }
}
