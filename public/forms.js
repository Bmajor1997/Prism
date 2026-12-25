import { esc } from "./ui.js";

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
  const steps = spec.steps;
  const body = steps
    ? `<ol class="steps">${steps.map((s, i) => `<li${i ? "" : ' aria-current="step"'}>${esc(s)}</li>`).join("")}</ol>${fields(spec.fields.filter((f) => f.type === "hidden"))}${steps.map((s, i) => `<fieldset data-step="${i}"${i ? " hidden" : ""}><legend>${esc(s)}</legend>${fields(spec.fields.filter((f) => f.type !== "hidden" && (f.in ?? 0) === i))}</fieldset>`).join("")}`
    : fields(spec.fields);
  return `<h3>${esc(spec.title)}</h3>${spec.note ? `<p>${esc(spec.note)}</p>` : ""}<form>${body}<div class="dialog-actions"><button type="button" class="quiet" data-close>Cancel</button>${steps ? '<button type="button" class="quiet" data-back hidden>Back</button><button type="button" data-next>Next</button>' : ""}<button${steps ? " hidden" : ""} data-submit class="${spec.danger ? "danger" : "strong"}">${esc(spec.submit)}</button></div></form>`;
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
}
