import { esc } from "./ui.js";
import { bindCharts } from "./charts.js";
import { act, block, metric, pager } from "./blocks.js";
import { bindSimulator } from "./simulator.js";
import { bindForm, bindImport, drawForm, fields } from "./forms.js";
import { ago, cell, show, toCSV } from "./format.js";
export { toCSV };

// Report styles load with the first report, which keeps the first page small.
if (globalThis.document)
  await new Promise((done) => {
    const styles = document.createElement("link");
    styles.rel = "stylesheet";
    styles.href = "/insight.css";
    styles.onload = styles.onerror = done;
    document.head.append(styles);
  });

function download(name, text) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  link.download = name;
  link.click();
  // Some browsers read the file only after this function returns.
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
// The part of a report someone last opened stays open when it is redrawn.
const places = new Map();
// Saving redraws the page, so focus goes back to the button that was used.
let returning = null;
// Only this step can be measured: the video on its way to this server.
function sendVideo(form, file) {
  const box = document.createElement("div");
  box.className = "upload";
  box.innerHTML =
    '<p role="status">Uploading video to this server</p><progress max="100"></progress><p></p>';
  const [said, bar, figure] = box.children;
  form.querySelector("[role=alert]")?.remove();
  form.querySelector(".dialog-actions").before(box);
  const dialog = form.closest("dialog");
  return new Promise((done, fail) => {
    const request = new XMLHttpRequest();
    const stop = () => request.abort();
    dialog.addEventListener("close", stop);
    const mb = (n) => (n / 1024 ** 2).toFixed(1);
    request.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      bar.value = (e.loaded / e.total) * 100;
      figure.textContent = `${Math.floor(bar.value)}% · ${mb(e.loaded)} of ${mb(e.total)} MB. Close this window to stop.`;
    };
    // Every byte has left, and the server still has to check the file.
    request.upload.onload = () => {
      bar.removeAttribute("value");
      said.textContent = "Checking the video";
      figure.textContent = "";
    };
    const refuse = (text) => fail(Error(text));
    request.onerror = () =>
      refuse("The upload was interrupted. Nothing was published. Try again.");
    request.onabort = () => refuse("Upload stopped. Nothing was published.");
    request.onload = () => {
      let answer = null;
      try {
        answer = JSON.parse(request.responseText);
      } catch {
        // The status decides below.
      }
      if (request.status === 200 && answer?.file) return done(answer);
      refuse(
        answer?.error ??
          (request.status === 429
            ? "Request limit reached. Wait before retrying."
            : request.status === 401
              ? "Session expired. Unlock the workspace again."
              : "The video could not be saved on this server."),
      );
    };
    request.onloadend = () => {
      dialog.removeEventListener("close", stop);
      box.remove();
    };
    request.open("POST", "/api/publish-file");
    request.setRequestHeader("Content-Type", "video/mp4");
    request.send(file);
  });
}
const numeric = new Set(["usd", "n", "pct", "x", "money", "typed"]);

const bodyRows = (t) =>
  t.rows
    .map(
      (r) =>
        `<tr>${r
          .map((v, c) => {
            const unit = t.columns[c][1];
            return c
              ? `<td${numeric.has(unit) ? ' class="num"' : ""}>${cell(v, unit)}</td>`
              : `<th scope="row">${esc(show(v, unit))}</th>`;
          })
          .join("")}</tr>`,
    )
    .join("");
function drawTable(t, i, heading) {
  const export_ = `<button type="button" class="quiet" data-csv="${i}">Export ${esc(t.title.toLowerCase())} CSV</button>`;
  const said = t.note ? `<p class="table-note">${esc(t.note)}</p>` : "";
  const body = t.rows.length
    ? `${said}<div class="table-scroll" tabindex="0" role="region" aria-label="${esc(t.title)}"><table data-table="${i}"><thead><tr>${t.columns.map(([n, unit], c) => `<th scope="col"${numeric.has(unit) ? ' class="num"' : ""}>${t.rows.length > 1 && !t.pager && unit !== "act" ? `<button type="button" data-sort="${c}">${esc(n)}</button>` : esc(n)}</th>`).join("")}</tr></thead><tbody>${bodyRows(t)}</tbody></table></div><div class="table-tools">${export_}${pager(t.pager, t.title)}</div>`
    : `<p class="viz-empty">${esc(t.empty ?? "No records available for this selection.")}</p>`;
  return heading ? `<h5>${esc(heading)}</h5>${body}` : body;
}
function draw(view, place) {
  const visuals = view.visuals ?? [];
  const placed = new Set();
  const inline = (i, heading) => {
    placed.add(i);
    return drawTable(view.tables[i], i, heading);
  };
  const named = view.groups ?? [];
  const part = (group) => {
    const own = (item) => !named.length || (item.group ?? named[0]) === group;
    const cards = view.cards.filter((c) => own(c[5] ?? {}));
    const blocks = visuals
      .filter(own)
      .map((b) => block(b, inline))
      .join("");
    let opened = 0;
    const tables = view.tables
      .map((t, i) => {
        if (placed.has(i) || !own(t)) return "";
        // Charts lead. Their records stay one click away.
        const open = t.open || (!visuals.length && opened++ < 2);
        return `<details class="insight-table"${open ? " open" : ""}><summary><h4>${esc(t.title)}</h4></summary>${drawTable(t, i)}</details>`;
      })
      .join("");
    const actions = view.forms
      .map((f, i) =>
        f.row || !own(f)
          ? ""
          : act(String(i), {}, f.title, f.primary ? "strong" : "quiet"),
      )
      .join("");
    const filters =
      view.filters && own(view.filters)
        ? `<form class="filters" data-filters aria-label="Filter">${fields(view.filters.fields)}</form>`
        : "";
    return `${cards.length ? `<div class="cards">${cards.map(metric).join("")}</div>` : ""}${actions ? `<div class="insight-actions">${actions}</div>` : ""}${filters}${blocks ? `<div class="blocks">${blocks}</div>` : ""}${tables}`;
  };
  // Anything that changes how the figures read stays in view.
  const empty = !view.cards.length && !view.tables.length && !visuals.length;
  const said = [...(view.alerts ?? []), ...(empty ? view.notes : [])]
    .map((n) => `<p class="insight-alert">${esc(n)}</p>`)
    .join("");
  const body = named.length
    ? `<div class="segments" role="group" aria-label="Parts of this report">${named.map((g) => `<button type="button" data-part="${esc(g)}" aria-pressed="${g === place}">${esc(g)}</button>`).join("")}</div>${named.map((g) => `<div class="insight-part" data-in="${esc(g)}"${g === place ? "" : " hidden"}>${part(g)}</div>`).join("")}`
    : part();
  return `${said}${view.fresh ? `<p class="fresh">Latest source record <time datetime="${new Date(view.fresh).toISOString()}">${esc(ago(view.fresh))}</time> · ${esc(show(view.fresh, "date"))}</p>` : ""}${body}${view.more ? `<p class="more">${cell([...view.more, view.product], "go")}</p>` : ""}${view.notes.length && !empty ? `<details class="insight-notes"><summary>How this is calculated</summary>${view.notes.map((n) => `<p>${esc(n)}</p>`).join("")}</details>` : ""}${view.tables.length ? '<button type="button" class="quiet" data-print>Print or save as PDF</button>' : ""}`;
}
const raw = (v, unit) =>
  v === null || v === undefined
    ? null
    : ["typed", "money"].includes(unit)
      ? v[1]
      : unit === "go"
        ? v[0]
        : v;
function bindTable(table, spec) {
  for (const button of table.querySelectorAll("[data-sort]"))
    button.onclick = () => {
      const c = Number(button.dataset.sort),
        unit = spec.columns[c][1],
        header = button.parentElement;
      const order = header.getAttribute("aria-sort") === "ascending" ? -1 : 1;
      for (const th of table.tHead.rows[0].cells)
        th.removeAttribute("aria-sort");
      header.setAttribute(
        "aria-sort",
        order === 1 ? "ascending" : "descending",
      );
      const rows = [...spec.rows].sort((x, y) => {
        const a = raw(x[c], unit),
          b = raw(y[c], unit);
        // Missing values stay last in both directions.
        if (a === null || b === null) return (a === null) - (b === null);
        return (
          order *
          (typeof a === "number" && typeof b === "number"
            ? a - b
            : String(a).localeCompare(String(b), undefined, { numeric: true }))
        );
      });
      table.tBodies[0].innerHTML = bodyRows({ ...spec, rows });
    };
}

// A touch ends before focus moves and a mouse press after it, so this is known
// for certain instead of guessed.
let pressed = false;
if (globalThis.document) {
  for (const [name, down] of [
    ["pointerdown", true],
    ["pointerup", false],
    ["pointercancel", false],
  ])
    addEventListener(name, () => (pressed = down), true);
  // Nobody types or tabs in the middle of a press, so an earlier one is over.
  addEventListener("input", () => (pressed = false), true);
  addEventListener(
    "keydown",
    (e) => e.key === "Tab" && (pressed = false),
    true,
  );
}
// Runs once when the current press ends. A release outside the page is never
// reported, so movement with no button held counts too.
function released(run) {
  const wait = new AbortController();
  for (const name of ["pointerup", "pointercancel", "pointermove"])
    addEventListener(
      name,
      (e) => {
        if (name === "pointermove" && e.buttons) return;
        wait.abort();
        pressed = false;
        setTimeout(run);
      },
      { signal: wait.signal },
    );
}
// Names a form, so that a draft finds it again in a newer report.
const mark = (f) => JSON.stringify([f.key, f.action, f.title]);
// Loads each visible report once per workspace render. A changed selection
// replaces the panel, so late responses never reach another context.
export function mount(root, { api, product, month, reload, status, chosen }) {
  for (const panel of root.querySelectorAll("[data-insight]")) {
    if (panel.hidden || panel.dataset.loaded) continue;
    panel.dataset.loaded = "true";
    const output = panel.querySelector(".insight-output");
    let params = {},
      latest = 0,
      shown = {},
      wanted = false,
      outdated = false,
      requested = null,
      applied = 0,
      drawn = false,
      redrawing = false,
      jump = false;
    // A refused request keeps the report and its earlier selection. A form
    // that asked for it shows the reason itself.
    const load = async (extra, strict, gentle) => {
      if (gentle) {
        // A refresh nobody asked for waits for a report that somebody did. A
        // still newer request brings the latest by itself.
        if (wanted) await requested;
        if (wanted || !output.isConnected) return;
      } else wanted = true;
      params = { ...params, ...extra };
      jump = "id" in extra;
      const turn = ++latest;
      output.setAttribute("aria-busy", "true");
      try {
        const view = await api(
          "view?" +
            new URLSearchParams({
              name: panel.dataset.insight,
              month,
              product,
              ...params,
            }),
        );
        // Someone who is filling in a form keeps it. The new figures follow.
        const busy = !strict && output.querySelector("dialog[open]");
        if (busy) output.removeAttribute("aria-busy");
        if (busy)
          await new Promise((done) =>
            busy.addEventListener("close", done, { once: true }),
          );
        // It also leaves a draft alone, unless the text on screen is outdated.
        if (!wanted && !outdated && output.querySelector("dialog[data-plain]"))
          return;
        if (!output.isConnected || turn !== latest) return;
        if (gentle) returning = gentle;
        bind(view);
      } catch (e) {
        if (!output.isConnected || turn !== latest) return;
        // The selection goes back to the report that is on screen.
        params = shown;
        wanted = false;
        if (strict) throw e;
        const alert = document.createElement("p");
        alert.setAttribute("role", "alert");
        alert.textContent = e.message;
        output.querySelector(":scope > [role=alert]")?.remove();
        if (!drawn) output.replaceChildren();
        output.prepend(alert);
      } finally {
        if (turn === latest) output.removeAttribute("aria-busy");
      }
    };
    const open = (extra = {}, strict = false, gentle = null) => {
      const turn = load(extra, strict, gentle);
      if (!gentle) requested = turn.catch(() => {});
      return turn;
    };
    output.refresh = open;
    // Whether a field holds something that the report was not asked for.
    const unsent = (field) =>
      field.value !== (params[field.name] ?? field.defaultValue);
    // A report can have several pagers. Focus stays with the one in use.
    const pagers = (used) => {
      const names = (b) => Object.keys(JSON.parse(b.dataset.load)).join();
      return [...output.querySelectorAll(".pager button:not(:disabled)")]
        .filter((b) => !used.dataset.load || names(b) === names(used))
        .sort(
          (a, b) =>
            (b.textContent === used.textContent) -
            (a.textContent === used.textContent),
        );
    };
    const bind = (view) => {
      const active = output.querySelector(
        "[data-filters]:focus-within, [data-load]:focus",
      )
        ? document.activeElement
        : null;
      const key = panel.dataset.insight;
      if (!view.groups?.includes(places.get(key))) places.delete(key);
      if (jump && view.group) places.set(key, view.group);
      const place = places.get(key) ?? view.groups?.[0];
      drawn = true;
      // Text that is still being typed moves to the new field with its cursor.
      const typing = active?.matches("[type=date],[type=search]") && {
        text: !active.validity.badInput && unsent(active) ? active.value : null,
        from: active.selectionStart,
        to: active.selectionEnd,
      };
      // Then the drafts move to the same forms of the new report.
      const drafts = outdated
        ? [...output.querySelectorAll("dialog[data-plain]")]
        : [];
      redrawing = true;
      output.innerHTML = draw(view, place);
      redrawing = false;
      for (const draft of drafts) {
        const i = view.forms.findIndex((f) => mark(f) === draft.dataset.mark);
        if (i < 0) continue;
        draft.dataset.formIndex = i;
        output.append(draft);
      }
      // The server may tidy a value, so what it drew is what was asked for.
      for (const field of output.querySelectorAll("[data-filters] [name]"))
        if (Object.hasOwn(params, field.name)) params[field.name] = field.value;
      shown = params;
      wanted = false;
      outdated = false;
      if (active)
        (
          (active.name &&
            output.querySelector(`[data-filters] [name="${active.name}"]`)) ||
          pagers(active)[0] ||
          output.querySelector("article.report h4")
        )?.focus();
      if (typing) {
        const field = document.activeElement;
        if (field.name === active.name) {
          if (typing.text !== null) field.value = typing.text;
          if (field.type === "search")
            field.setSelectionRange(typing.from, typing.to);
        }
      }
      if (returning?.key === key) {
        const { act, preset } = returning;
        returning = null;
        // Someone who already went on to a filter or page stays there.
        if (!active) {
          const again = [...output.querySelectorAll("[data-act]")].find(
            (b) => b.dataset.act === act && b.dataset.preset === preset,
          );
          const heading = panel.querySelector("h3");
          heading.tabIndex = -1;
          (again?.checkVisibility() ? again : heading).focus({
            preventScroll: true,
          });
        }
      }
      bindCharts(output);
      bindSimulator(output);
      for (const table of output.querySelectorAll("[data-table]"))
        bindTable(table, view.tables[table.dataset.table]);
      for (const b of output.querySelectorAll("[data-part]"))
        b.onclick = () => {
          places.set(key, b.dataset.part);
          for (const other of output.querySelectorAll("[data-part]"))
            other.setAttribute("aria-pressed", String(other === b));
          for (const part of output.querySelectorAll(".insight-part"))
            part.hidden = part.dataset.in !== b.dataset.part;
        };
      for (const b of output.querySelectorAll("[data-load]"))
        b.onclick = () => {
          const { part, ...query } = JSON.parse(b.dataset.load);
          if (part) places.set(key, part);
          return open(query);
        };
      const filters = output.querySelector("[data-filters]");
      if (filters) {
        // A new filter starts again at the first page.
        const apply = () => {
          applied++;
          return open({
            ...view.filters.reset,
            ...Object.fromEntries(new FormData(filters)),
          });
        };
        // Leaving a field comes late, so another filter may have sent its text.
        const leave = (field) => unsent(field) && apply();
        filters.onsubmit = (e) => {
          e.preventDefault();
          apply();
        };
        // A date is complete when its field is left, not at each digit.
        const typed = (e) => e.target.matches("[type=date],[type=search]");
        filters.onchange = (e) => typed(e) || apply();
        filters.onkeydown = (e) => {
          if (e.key !== "Enter" || !typed(e)) return;
          e.preventDefault();
          apply();
        };
        filters.addEventListener("focusout", (e) => {
          if (redrawing || !typed(e) || !unsent(e.target)) return;
          // A press that ends the search must still reach its button.
          const turn = applied;
          // Filters applied since then win over a search that waited.
          const run = () => turn === applied && leave(e.target);
          if (pressed) released(run);
          else setTimeout(run);
        });
      }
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
          for (const d of output.querySelectorAll("details")) d.open = true;
          window.print();
        };
      // One click is enough where nothing has to be entered or confirmed.
      let sending = false;
      const send = async (spec) => {
        if (sending) return;
        sending = true;
        try {
          const saved = await api(
            "action/" + spec.action,
            Object.fromEntries(spec.fields.map((f) => [f.name, f.value])),
          );
          returning = { key, ...used, params };
          await reload();
          status(saved.message || "Changes saved");
        } catch (e) {
          status(e.message);
        } finally {
          sending = false;
        }
      };
      // Files are read here, and a video is stored on this server first.
      const entered = async (form, spec, stopped = () => false) => {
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
            // Closing the dialog during that check stops before the upload.
            if (stopped())
              throw Error("Upload stopped. Nothing was published.");
            data[key] = (await sendVideo(form, value)).file;
          } else if (value instanceof File) {
            if (value.size > 250000) throw Error("Choose a file up to 250 KB");
            data[key] = await value.text();
          }
        return data;
      };
      let used = {};
      const launch = (name, preset) => {
        used = { act: name, preset: JSON.stringify(preset) };
        const i = view.forms.findIndex(
          (f, k) => f.key === name || String(k) === name,
        );
        if (view.forms[i].direct) return send(view.forms[i]);
        const given = Object.keys(preset).length;
        let dialog = output.querySelector(
          `dialog[data-form-index="${i}"]${given ? ":not([data-plain])" : "[data-plain]"}`,
        );
        // What someone typed is still there when they open the same form again.
        if (dialog && !given) return dialog.showModal();
        dialog?.remove();
        const spec = {
          ...view.forms[i],
          title: preset.title ?? view.forms[i].title,
          submit: preset.submit ?? view.forms[i].submit,
          fields: view.forms[i].fields.map((f) =>
            Object.hasOwn(preset, f.name)
              ? {
                  ...f,
                  value: preset[f.name],
                  ...(preset.lock?.includes(f.name) && { type: "hidden" }),
                }
              : f,
          ),
        };
        dialog = document.createElement("dialog");
        dialog.className =
          "insight-dialog" + (spec.import || spec.wide ? " wide-dialog" : "");
        dialog.dataset.formIndex = i;
        if (!given) {
          dialog.dataset.plain = "true";
          dialog.dataset.mark = mark(view.forms[i]);
        }
        dialog.setAttribute("aria-label", spec.title);
        dialog.innerHTML = drawForm(spec);
        output.append(dialog);
        dialog.querySelector("[data-close]").onclick = () => dialog.close();
        const form = dialog.querySelector("form");
        // Once a save was sent it cannot be taken back, so the dialog stays.
        dialog.oncancel = (e) => {
          if (form.dataset.sent) e.preventDefault();
        };
        const step = bindForm(form);
        const checked =
          spec.import &&
          bindImport(form, spec, {
            api,
            show: step,
            data: () => entered(form, spec),
            download,
          });
        submit(form, spec, checked);
        dialog.showModal();
      };
      // Sorting replaces rows, so one listener serves every row button.
      output.onclick = (e) => {
        const copied = e.target.closest("[data-copy]");
        if (copied)
          navigator.clipboard
            .writeText(copied.dataset.copy)
            .then(() => status("Link copied"))
            .catch(() => status("Copying is blocked here. Select the address"));
        const size = e.target.closest("[data-size]");
        if (size) {
          const box = size.closest(".proof");
          box.classList.toggle("is-narrow", size.dataset.size === "narrow");
          for (const other of box.querySelectorAll("[data-size]"))
            other.setAttribute("aria-pressed", String(other === size));
        }
        const b = e.target.closest("[data-act]");
        if (b) launch(b.dataset.act, JSON.parse(b.dataset.preset));
      };
      const submit = (form, spec, checked) => {
        form.onsubmit = async (event) => {
          event.preventDefault();
          if (form.getAttribute("aria-busy") === "true") return;
          form.setAttribute("aria-busy", "true");
          form.querySelector("[role=alert]")?.remove();
          // Closing ends this attempt, even if the form is opened again.
          const dialog = form.closest("dialog"),
            attempt = new AbortController();
          dialog.addEventListener(
            "close",
            () => {
              // What was already sent cannot be taken back.
              if (form.dataset.sent) return;
              attempt.abort();
              form.removeAttribute("aria-busy");
            },
            { signal: attempt.signal },
          );
          const stopped = () => attempt.signal.aborted || !dialog.open;
          try {
            // An import saves exactly what was checked.
            const data =
              (checked ? checked() : null) ??
              (await entered(form, spec, stopped));
            // Closing the dialog during an upload stops before anything happens.
            if (stopped()) return;
            form.dataset.sent = "true";
            form.querySelector("[data-close]").disabled = true;
            if (spec.view) await open(data, true);
            else {
              // Sent again after a lost answer, the same form is stored once.
              if (spec.action === "record-add")
                data.form = form.dataset.identity ??= crypto.randomUUID();
              const saved = await api("action/" + spec.action, data);
              if (saved.location) {
                if (!/^https:\/\//.test(saved.location))
                  throw Error("Unexpected address");
                location.assign(saved.location);
                return;
              }
              returning = {
                key: panel.dataset.insight,
                ...used,
                params: { ...params, ...saved.show },
                jump: !!saved.show,
              };
              await reload();
              // Queued work finishes in the background, so check back for it.
              if (saved.message?.startsWith("Refresh queued"))
                setTimeout(() => {
                  // Saving redrew the page, so find the panel that is there now
                  // and leave it alone while someone is filling in a form.
                  const now = document.querySelector(
                    `[data-insight="${panel.dataset.insight}"]:not([hidden]) .insight-output`,
                  );
                  if (!now?.querySelector("dialog[open], form :focus"))
                    now?.refresh?.();
                }, 45000);
              status(saved.message || "Changes saved");
            }
          } catch (e) {
            if (attempt.signal.aborted) return;
            const alert = document.createElement("p");
            alert.setAttribute("role", "alert");
            alert.textContent = e.message;
            form.querySelector(".dialog-actions").before(alert);
            alert.scrollIntoView({ block: "nearest" });
            // A refused row may be out of date, so closing brings the latest,
            // unless that would erase what is written in another form.
            const again = {
              key: panel.dataset.insight,
              ...used,
              params,
            };
            const changed = /has changed/.test(e.message);
            if (!dialog.dataset.plain || changed)
              dialog.onclose = () => {
                if (!output.isConnected) return;
                // This form shows the old text, so it is not kept as a draft.
                if (changed) {
                  delete dialog.dataset.plain;
                  outdated = true;
                }
                returning = again;
                open({}, false, again).finally(() => {
                  if (returning === again) returning = null;
                });
              };
          } finally {
            // A newer attempt may already be using the form.
            if (!attempt.signal.aborted) {
              attempt.abort();
              delete form.dataset.sent;
              form.querySelector("[data-close]").disabled = false;
              form.removeAttribute("aria-busy");
            }
          }
        };
      };
    };
    const asked = chosen?.[panel.dataset.insight];
    if (asked || returning?.key !== panel.dataset.insight) open(asked);
    else {
      const { params: kept, jump: shown } = returning;
      open(kept);
      jump = shown;
    }
  }
}
