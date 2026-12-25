import { esc } from "./ui.js";
import { show } from "./format.js";

// Draws a report form inside a dialog. Fields can belong to a step, apply only
// to some choices, and explain the selected option.
function control(f) {
  const attributes = ["name", "pattern", "min", "max", "step", "maxlength"]
    .filter((k) => f[k] !== undefined)
    .map((k) => `${k}="${esc(f[k])}"`)
    .concat(f.required ? "required" : [])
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
    `<label${f.wide ? ' class="wide"' : ""}${when}>${esc(f.label)}${inner}${hint}</label>`;
  if (f.type === "select")
    return wrap(
      `<select ${attributes}>${f.options.map(([v, n]) => `<option value="${esc(v)}"${v === f.value ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>`,
    );
  if (f.type === "textarea")
    return wrap(`<textarea ${attributes}>${esc(f.value ?? "")}</textarea>`);
  const value =
    f.zone && f.value === "UTC"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : (f.value ?? "");
  return wrap(
    `<input type="${f.type === "video" ? "file" : f.type}" ${attributes}${f.type === "video" ? ' accept="video/mp4"' : f.type === "file" ? ' accept=".csv,text/csv"' : ` value="${esc(value)}"`}>`,
  );
}
export const fields = (list) => list.map(control).join("");

export function drawForm(spec) {
  // An import is checked by the server before anything can be saved.
  const steps = spec.import ? ["Choose a file", "Review"] : spec.steps;
  const body = steps
    ? `<ol class="steps">${steps.map((s, i) => `<li${i ? "" : ' aria-current="step"'}>${esc(s)}</li>`).join("")}</ol>${fields(spec.fields.filter((f) => f.type === "hidden"))}${steps.map((s, i) => `<fieldset data-step="${i}"${i ? " hidden" : ""}><legend>${esc(s)}</legend>${fields(spec.fields.filter((f) => f.type !== "hidden" && (f.in ?? 0) === i))}</fieldset>`).join("")}`
    : fields(spec.fields);
  const columns = spec.import
    ? `<div class="columns"><p>The first row names the columns. <b>Required:</b> ${esc(spec.columns.join(", "))}.${spec.optional ? ` <b>Optional:</b> ${esc(spec.optional.join(", "))}.` : ""}</p><button type="button" class="quiet" data-template>Download an empty template</button></div>`
    : "";
  return `<h3>${esc(spec.title)}</h3>${spec.note ? `<p>${esc(spec.note)}</p>` : ""}<form>${steps && spec.import ? body.replace("</fieldset>", columns + "</fieldset>").replace(/<\/fieldset>$/, "<div data-review></div></fieldset>") : body}<div class="dialog-actions"><button type="button" class="quiet" data-close>Cancel</button>${steps ? `<button type="button" class="quiet" data-back hidden>Back</button><button type="button" class="strong" data-next>${spec.import ? "Check file" : "Next"}</button>` : ""}<button${steps ? " hidden" : ""} data-submit class="${spec.danger ? "danger" : "strong"}">${esc(spec.submit)}</button></div></form>`;
}

export function bindForm(form) {
  const steps = [...form.querySelectorAll("[data-step]")];
  const next = form.querySelector("[data-next]"),
    back = form.querySelector("[data-back]"),
    send = form.querySelector("[data-submit]");
  let step = 0;
  // Fields that do not apply are disabled, so they are never sent.
  const adjust = () => {
    for (const label of form.querySelectorAll("[data-when]")) {
      const fits = Object.entries(JSON.parse(label.dataset.when)).every(
        ([name, values]) => values.includes(form.elements[name]?.value),
      );
      label.hidden = !fits;
      label.querySelector("input,select,textarea").disabled = !fits;
    }
    for (const about of form.querySelectorAll("[data-about]"))
      about.textContent =
        JSON.parse(about.dataset.about)[
          about.parentElement.querySelector("select").value
        ] ?? "";
  };
  const show = (to, focus = true) => {
    step = to;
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
        .querySelector("input:not(:disabled),select:not(:disabled),textarea")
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
  form.addEventListener("input", adjust);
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
