import { esc } from "./ui.js";
import { trackedLink } from "./links.js";
import { show } from "./format.js";
import { block } from "./blocks.js";

// Draws a report form inside a dialog. Fields can belong to a step, apply only
// to some choices, and explain the selected option.
function control(f) {
  const attributes = ["name", "pattern", "min", "max", "step", "maxlength"]
    .filter((k) => f[k] !== undefined)
    .map((k) => `${k}="${esc(f[k])}"`)
    .concat(f.required ? "required" : [])
    .concat(f.any ? `data-any="${esc(f.any)}"` : [])
    .concat(f.start ? `data-start="${esc(f.start)}"` : [])
    .join(" ");
  if (f.type === "hidden")
    return `<input type="hidden" ${attributes} value="${esc(f.value)}">`;
  const when = f.when ? ` data-when="${esc(JSON.stringify(f.when))}"` : "";
  if (f.type === "checkbox")
    return `<label${when}><input type="checkbox" ${attributes} value="${esc(f.value)}"${f.checked ? " checked" : ""}> ${esc(f.label)}</label>`;
  const hint = f.about
    ? `<small data-about="${esc(JSON.stringify(f.about))}"></small>`
    : f.hint
      ? `<small>${esc(f.hint)}</small>`
      : "";
  const wrap = (inner) =>
    `<label${f.wide ? ' class="wide"' : ""}${f.none ? ` data-none="${esc(f.none)}"` : ""}${when}>${esc(f.label)}${inner}${hint}</label>`;
  if (f.type === "select")
    return wrap(
      `<select ${attributes}>${f.options.map(([v, n]) => `<option value="${esc(v)}"${v === f.value ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>`,
    );
  // Shows what a choice means, without sending anything itself.
  if (f.type === "panel")
    return `<div class="form-panel wide" data-panel="${esc(JSON.stringify(f))}" aria-live="polite"></div>`;
  if (f.type === "summary")
    return `<div class="form-panel wide"><h4>${esc(f.label)}</h4><dl class="facts" data-summary></dl></div>`;
  if (f.type === "steps")
    return `<fieldset class="mapping wide" data-mapping="${esc(JSON.stringify(f))}"><legend>${esc(f.label)}</legend><p>${esc(f.hint)}</p><input type="hidden" name="${esc(f.name)}"><ol></ol><button type="button" class="quiet" data-add>Add ${esc(f.item)}</button></fieldset>`;
  if (f.type === "textarea")
    return wrap(`<textarea ${attributes}>${esc(f.value ?? "")}</textarea>`);
  if (f.type === "video")
    return `<div class="video-field wide">${wrap(`<input type="file" ${attributes} accept="video/mp4">`)}<div class="video-preview" data-video></div></div>`;
  const value =
    f.zone && f.value === "UTC"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : (f.value ?? "");
  return wrap(
    `<input type="${f.type}" ${attributes}${f.type === "file" ? ' accept=".csv,text/csv"' : ` value="${esc(value)}"`}${f.suggest?.length ? ` list="suggest-${esc(f.name)}" autocomplete="off"` : ""}>${f.suggest?.length ? `<datalist id="suggest-${esc(f.name)}">${f.suggest.map((o) => `<option value="${esc(o)}">`).join("")}</datalist>` : ""}`,
  );
}
export const fields = (list) => list.map(control).join("");

export function drawForm(spec) {
  // An import is checked by the server before anything can be saved.
  const steps = spec.import ? ["Choose a file", "Review"] : spec.steps;
  const body = steps
    ? `<ol class="steps">${steps.map((s, i) => `<li${i ? "" : ' aria-current="step"'}>${esc(s)}</li>`).join("")}</ol>${fields(spec.fields.filter((f) => f.type === "hidden"))}${steps.map((s, i) => `<fieldset data-step="${i}"${i ? " hidden" : ""}><legend>${esc(s)}</legend>${fields(spec.fields.filter((f) => f.type !== "hidden" && (f.in ?? 0) === i))}</fieldset>`).join("")}`
    : fields(spec.fields) +
      (spec.identifiers
        ? `<div class="link-preview" data-identifiers="${esc(JSON.stringify(spec.identifiers))}"><strong>Tracked address</strong><output></output></div>`
        : "");
  const columns = spec.import
    ? `<div class="columns"><p>The first row names the columns. <b>Required:</b> ${esc(spec.columns.join(", "))}.${spec.optional ? ` <b>Optional:</b> ${esc(spec.optional.join(", "))}.` : ""}</p><button type="button" class="quiet" data-template>Download an empty template</button></div>`
    : "";
  return `<h3>${esc(spec.title)}</h3>${spec.note ? `<p>${esc(spec.note)}</p>` : ""}<form>${steps && spec.import ? body.replace("</fieldset>", columns + "</fieldset>").replace(/<\/fieldset>$/, "<div data-review></div></fieldset>") : body}<div class="dialog-actions"><button type="button" class="quiet" data-close>Cancel</button>${steps ? `<button type="button" class="quiet" data-back hidden>Back</button><button type="button" class="strong" data-next>${spec.import ? "Check file" : "Next"}</button>` : ""}<button${steps ? " hidden" : ""} data-submit class="${spec.danger ? "danger" : "strong"}">${esc(spec.submit)}</button></div></form>`;
}

// Named events in order. The saved text has one "Name = event" on each line.
function bindMapping(box) {
  const f = JSON.parse(box.dataset.mapping),
    list = box.querySelector("ol"),
    hidden = box.querySelector("[type=hidden]");
  const seen = new Map(f.seen);
  let rows = f.value.length ? f.value : [["", ""]];
  const save = () =>
    (hidden.value = rows
      .filter(([n, e]) => n.trim() || e.trim())
      .map(([n, e]) => (n.trim() || e.trim()) + " = " + e.trim())
      .join("\n"));
  const tell = (event) =>
    !event.trim()
      ? ""
      : !f.checked
        ? "No events are loaded yet, so this name cannot be checked"
        : seen.has(event.trim())
          ? "Observed " +
            show(seen.get(event.trim()), "n") +
            " times this month"
          : "Not observed this month. Check the spelling";
  const draw = (focus) => {
    list.innerHTML = rows
      .map(
        ([name, event], i) =>
          `<li><label>${esc(f.item === "step" ? "Step " + (i + 1) : "Feature " + (i + 1))} name<input data-i="${i}" data-k="0" maxlength="80" pattern="[^=]*" title="Names cannot contain an equals sign" value="${esc(name)}"></label><label>Event<input data-i="${i}" data-k="1" maxlength="200" list="seen-${esc(f.name)}" autocomplete="off" value="${esc(event)}"></label><span class="row-actions">${f.item === "step" ? `<button type="button" class="quiet" data-move="${i},-1" aria-label="Move step ${i + 1} up"${i ? "" : " disabled"}>↑</button><button type="button" class="quiet" data-move="${i},1" aria-label="Move step ${i + 1} down"${i < rows.length - 1 ? "" : " disabled"}>↓</button>` : ""}<button type="button" class="quiet" data-drop="${i}" aria-label="Remove ${esc(f.item)} ${i + 1}">Remove</button></span><small>${esc(tell(event))}</small></li>`,
      )
      .join("");
    save();
    box.querySelector("[data-add]").disabled = rows.length >= f.max;
    if (focus)
      (list.querySelector(focus) ?? box.querySelector("[data-add]")).focus();
  };
  const options = document.createElement("datalist");
  options.id = "seen-" + f.name;
  options.innerHTML = [...seen.keys()]
    .map((e) => `<option value="${esc(e)}">`)
    .join("");
  box.append(options);
  list.oninput = ({ target }) => {
    const { i, k } = target.dataset;
    rows[i][k] = target.value;
    if (k === "1")
      target.closest("li").querySelector("small").textContent = tell(
        target.value,
      );
    save();
  };
  box.onclick = (e) => {
    const { move, drop, add } = e.target.dataset;
    if (move) {
      const [i, by] = move.split(",").map(Number);
      [rows[i], rows[i + by]] = [rows[i + by], rows[i]];
      const at = `[data-move="${i + by},`;
      draw(`${at}${by}"]:not(:disabled),${at}${-by}"]`);
    } else if (drop) {
      rows.splice(Number(drop), 1);
      draw("[data-drop]");
    } else if (add !== undefined) {
      rows.push(["", ""]);
      draw(`[data-i="${rows.length - 1}"]`);
    }
  };
  rows = rows.map((r) => [...r]);
  draw();
}
function bindPreview(form, box) {
  const output = box.querySelector("output"),
    names = JSON.parse(box.dataset.identifiers);
  const run = () => {
    const values = Object.fromEntries(new FormData(form));
    try {
      output.textContent = trackedLink(values, names[values.campaign]).address;
      output.className = "";
    } catch (e) {
      output.textContent = e.message + " to see the address.";
      output.className = "waiting";
    }
  };
  form.addEventListener("input", run);
  run();
}
// The video plays from this device. Nothing is uploaded until the form is sent.
function bindVideo(form, box) {
  const input = box.parentElement.querySelector("input"),
    dialog = form.closest("dialog");
  let address;
  const clear = () => {
    if (address) URL.revokeObjectURL(address);
    address = null;
    box.replaceChildren();
  };
  dialog?.addEventListener("close", () => box.querySelector("video")?.pause());
  input.addEventListener("change", () => {
    clear();
    const file = input.files[0];
    if (!file) return;
    const video = document.createElement("video"),
      said = document.createElement("p");
    const size =
      (file.size / 1024 ** 2).toLocaleString("en-US", {
        maximumFractionDigits: 1,
      }) + " MB";
    const large = file.size > 100 * 1024 ** 2;
    input.setCustomValidity(large ? "Choose an MP4 up to 100 MB" : "");
    said.textContent = `${file.name} · ${size}`;
    video.controls = true;
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("aria-label", "Preview of " + file.name);
    video.onloadedmetadata = () => {
      const s = Math.round(video.duration);
      said.textContent += ` · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} · ${video.videoWidth} × ${video.videoHeight}`;
    };
    video.onerror = () => {
      video.remove();
      said.textContent +=
        " · This browser cannot play the file. Check that it is a finished MP4 before you publish it.";
    };
    // The type is fixed here, so the browser never treats the file as a page.
    address = URL.createObjectURL(new Blob([file], { type: "video/mp4" }));
    video.src = address;
    box.append(video, said);
  });
}
// The choices that will be sent, in the words the form used for them.
function summarize(form, output) {
  output.innerHTML = [...form.querySelectorAll("label")]
    .map((label) => {
      const c = label.querySelector("input,select,textarea");
      if (!c || c.disabled || c.type === "checkbox") return "";
      const value =
        c.type === "file"
          ? c.files[0]?.name
          : c.tagName === "SELECT"
            ? c.selectedOptions[0]?.text
            : c.type === "datetime-local" && c.value
              ? c.value.replace("T", " ") + " UTC"
              : c.value;
      return `<div><dt>${esc(label.firstChild.textContent.trim())}</dt><dd>${esc(value || label.dataset.none || "Not set")}</dd></div>`;
    })
    .join("");
}
export function bindForm(form) {
  for (const box of form.querySelectorAll("[data-video]")) bindVideo(form, box);
  const panels = [...form.querySelectorAll("[data-panel]")].map((box) => ({
    box,
    ...JSON.parse(box.dataset.panel),
  }));
  const summary = form.querySelector("[data-summary]");
  for (const box of form.querySelectorAll("[data-mapping]")) bindMapping(box);
  const preview = form.querySelector("[data-identifiers]");
  if (preview) bindPreview(form, preview);
  const steps = [...form.querySelectorAll("[data-step]")];
  const next = form.querySelector("[data-next]"),
    back = form.querySelector("[data-back]"),
    send = form.querySelector("[data-submit]");
  let step = 0;
  // Fields that do not apply are disabled, so they are never sent.
  const adjust = () => {
    for (const p of panels) {
      const chosen = form.elements[p.by].value.trim().toLowerCase();
      if (p.shown === chosen) continue;
      p.shown = chosen;
      const found = p.panels[form.elements[p.by].value] ?? p.panels[chosen];
      p.box.innerHTML = found
        ? block(found)
        : p.otherwise
          ? block(p.otherwise)
          : "";
    }
    for (const label of form.querySelectorAll("[data-when]")) {
      const fits = Object.entries(JSON.parse(label.dataset.when)).every(
        ([name, values]) => values.includes(form.elements[name]?.value),
      );
      label.hidden = !fits;
      label.querySelector("input,select,textarea").disabled = !fits;
    }
    // A field of its own starts from the shared text, until someone changes it.
    for (const own of form.querySelectorAll("[data-start]"))
      if (own.disabled && !own.dataset.typed)
        own.value = form.elements[own.dataset.start].value;
    // At least one of these has to be used.
    const any = [...form.querySelectorAll("[data-any]")];
    any[0]?.setCustomValidity(
      any.every((c) => ["", "no"].includes(c.value)) ? any[0].dataset.any : "",
    );
    for (const about of form.querySelectorAll("[data-about]"))
      about.textContent =
        JSON.parse(about.dataset.about)[
          about.parentElement.querySelector("select").value
        ] ?? "";
  };
  const show = (to, focus = true) => {
    step = to;
    if (summary?.closest("[data-step]") === steps[to]) summarize(form, summary);
    steps.forEach((s, i) => {
      s.hidden = i !== step;
      const mark = form.querySelectorAll(".steps li")[i];
      mark.toggleAttribute("data-done", i < step);
      if (i === step) mark.setAttribute("aria-current", "step");
      else mark.removeAttribute("aria-current");
    });
    back.hidden = step === 0;
    next.hidden = step === steps.length - 1;
    send.hidden = !next.hidden;
    if (focus)
      steps[step]
        .querySelector(
          "input:not(:disabled),select:not(:disabled),textarea,.proof-page",
        )
        ?.focus();
  };
  if (steps.length) {
    next.onclick = () => {
      const wrong = [
        ...steps[step].querySelectorAll("input,select,textarea"),
      ].find((c) => !c.checkValidity());
      if (wrong) wrong.reportValidity();
      else show(step + 1);
    };
    back.onclick = () => show(step - 1);
    // Enter moves forward instead of saving a form that is not finished.
    form.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || next.hidden) return;
      if (e.target.matches("textarea,button")) return;
      e.preventDefault();
      next.click();
    });
    // The browser cannot point at an invalid field in a hidden step.
    form.addEventListener(
      "invalid",
      (e) => {
        const at = steps.findIndex((s) => s.contains(e.target));
        if (at >= 0 && at !== step) show(at, false);
      },
      true,
    );
  }
  form.addEventListener("input", ({ target }) => {
    if (target.dataset.start) target.dataset.typed = "true";
    adjust();
  });
  adjust();
  return show;
}

const outcome = {
  new: ["New", "good"],
  changed: ["Updates", "accent"],
  saved: ["Already saved", "neutral"],
  error: ["Problem", "bad"],
};
const plural = (n, one, many = one + "s") =>
  n.toLocaleString("en-US") + " " + (n === 1 ? one : many);
export function review(p) {
  const change = p.ready + p.changed;
  const rest = p.rows - p.items.length;
  return `<div class="cards">${[
    ["New", p.ready],
    p.changed ? ["Updates", p.changed] : null,
    ["Already saved", p.saved],
    ["Problems", p.errors],
  ]
    .filter(Boolean)
    .map(
      ([n, v]) =>
        `<article class="card">${n}<strong>${v.toLocaleString("en-US")}</strong></article>`,
    )
    .join("")}</div><p class="${p.errors ? "insight-alert" : ""}">${
    p.errors
      ? `Nothing can be imported until ${plural(p.errors, "row")} ${p.errors === 1 ? "is" : "are"} corrected in the file.`
      : change
        ? "Nothing is saved yet. Rows that are already saved are skipped."
        : "Every row is already saved, so there is nothing to import."
  }</p>${
    p.totals.length
      ? `<table class="totals"><caption>In the rows that can be saved</caption><thead><tr><th scope="col">Group</th><th scope="col">Rows</th>${p.totals.some((t) => t.currency) ? '<th scope="col">Currency</th><th scope="col" class="num">Total</th>' : ""}</tr></thead><tbody>${p.totals.map((t) => `<tr><th scope="row">${esc(t.name)}</th><td>${t.count.toLocaleString("en-US")}</td>${t.currency ? `<td>${esc(t.currency)}</td><td class="num">${esc(show([t.currency, t.cents], "money"))}</td>` : ""}</tr>`).join("")}</tbody></table>`
      : ""
  }<div class="table-scroll" tabindex="0" role="region" aria-label="Rows in this file"><table><thead><tr><th scope="col">Row</th><th scope="col">Result</th><th scope="col">Content</th><th scope="col">Detail</th><th scope="col" class="num">Amount</th></tr></thead><tbody>${p.items.map((r) => `<tr><th scope="row">${r.row}</th><td><span class="status ${outcome[r.status][1]}">${outcome[r.status][0]}</span></td><td>${esc(r.name ?? "")}</td><td>${esc(r.detail ?? "")}</td><td class="num">${r.amount ? esc(show(r.amount, "money")) : ""}</td></tr>`).join("")}</tbody></table></div>${rest > 0 ? `<p>${plural(rest, "more row")} not listed. All rows are counted above.</p>` : ""}`;
}
// The file goes to the server for a check, and the review shows what it found.
export function bindImport(form, spec, { api, show: step, data, download }) {
  const next = form.querySelector("[data-next]"),
    send = form.querySelector("[data-submit]"),
    output = form.querySelector("[data-review]");
  form.querySelector("[data-template]").onclick = () =>
    download(
      spec.import + "-template.csv",
      [...spec.columns, ...(spec.optional ?? [])].join(",") + "\r\n",
    );
  const inputs = form.querySelector("fieldset");
  let checked;
  next.onclick = async () => {
    if (next.disabled) return;
    const wrong = [...form.elements].find((c) => !c.checkValidity());
    if (wrong) return wrong.reportValidity();
    form.querySelector("[role=alert]")?.remove();
    next.disabled = true;
    next.textContent = "Checking…";
    try {
      const reading = data();
      inputs.disabled = true;
      const values = await reading;
      const { preview } = await api("action/import-preview", {
        ...values,
        import: spec.import,
      });
      checked = values;
      output.innerHTML = review(preview);
      const change = preview.ready + preview.changed;
      send.disabled = !!preview.errors || !change;
      send.textContent = change
        ? `Import ${plural(change, "row")}`
        : spec.submit;
      step(1, false);
      output.tabIndex = -1;
      output.focus();
    } catch (e) {
      const alert = document.createElement("p");
      alert.setAttribute("role", "alert");
      alert.textContent = e.message;
      form.querySelector(".dialog-actions").before(alert);
    } finally {
      inputs.disabled = false;
      next.disabled = false;
      next.textContent = "Check file";
    }
  };
  return () => checked;
}
