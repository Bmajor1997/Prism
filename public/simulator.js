import { esc } from "./ui.js";
import { bars, bindCharts, trend } from "./charts.js";
import { period, show } from "./format.js";
import { simulate } from "./simulate.js";

// What-if planning. Results follow every change, nothing is saved, and every
// figure is labeled as hypothetical.
const inputs = [
  ["Pricing", "monthly", "Monthly price (USD)", 9.99, 0.01, 60, "usd"],
  ["Pricing", "annual", "Annual price (USD)", 79.99, 0.01, 600, "usd"],
  ["Pricing", "annualShare", "Subscribers on annual (%)", 20, 1, 100],
  ["Pricing", "fee", "Store and payment fees (%)", 15, 0.1, 50],
  ["Growth", "subscribers", "Current subscribers", 100, 1, 5000],
  ["Growth", "added", "New subscribers per month", 10, 1, 1000],
  ["Growth", "churn", "Monthly churn (%)", 5, 0.1, 30],
  ["Growth", "months", "Months to simulate", 12, 1, 36],
  [
    "Costs",
    "variable",
    "Variable cost per subscriber (USD)",
    0,
    0.01,
    20,
    "usd",
  ],
  ["Costs", "fixed", "Fixed monthly costs (USD)", 500, 1, 20000, "usd"],
  ["Costs", "tax", "Tax reserve (% of profit)", 0, 1, 90],
];
export const simulator = (b) => {
  const known = Object.entries(b.recorded).filter(
    ([k, v]) => k !== "month" && v !== null,
  );
  return `<div class="simulator" data-simulator><form aria-label="Simulation inputs">${[
    "Pricing",
    "Growth",
    "Costs",
  ]
    .map(
      (g) =>
        `<fieldset><legend>${g}</legend>${inputs
          .filter((i) => i[0] === g)
          .map(
            ([, name, label, value, step, max]) =>
              `<label>${esc(label)}<input name="${name}" type="number" min="${name === "months" ? 1 : 0}" step="${step}" value="${name === "tax" ? esc(b.tax) : value}" inputmode="decimal"></label><input type="range" data-for="${name}" min="${name === "months" ? 1 : 0}" max="${max}" step="${step}" aria-label="${esc(label)} slider">`,
          )
          .join("")}</fieldset>`,
    )
    .join(
      "",
    )}<div class="row-actions">${known.length ? `<button type="button" class="strong" data-recorded="${esc(JSON.stringify(Object.fromEntries(known)))}">Start from ${esc(period(b.recorded.month, true))} records</button>` : ""}<button type="reset" class="quiet">Reset</button></div></form><div class="simulated"><p class="hypothetical"><span class="status warn">Hypothetical</span> Based only on the values entered here. Not a recorded result or a promise.</p><p role="alert" class="insight-alert" hidden></p><div data-results></div><p class="sr" role="status"></p></div></div>`;
};
const cents = new Set(["monthly", "annual", "variable", "fixed"]);
const metric = (label, value, unit, note) =>
  `<article class="card">${esc(label)}<strong class="${value === null ? "na" : value < 0 ? "loss" : ""}">${esc(show(value, unit))}</strong><small>${esc(note)}</small></article>`;
export function results(values) {
  const sim = simulate(
    Object.fromEntries(
      Object.entries(values).map(([k, v]) => [
        k,
        cents.has(k) && v !== "" ? Math.round(Number(v) * 100) : v,
      ]),
    ),
  );
  const [worst, expected, best] = sim.rows;
  const months = expected.path.length;
  const labels = expected.path.map((_, i) => "Month " + (i + 1));
  return {
    sim,
    html: `<div class="cards">${[
      metric(
        "Monthly operating profit",
        expected.profit,
        "usd",
        "Expected, in month " + months,
      ),
      metric(
        "Total operating profit",
        expected.total,
        "usd",
        `Expected, over ${months} months`,
      ),
      metric(
        "After tax reserve",
        expected.total - expected.reserve,
        "usd",
        show(expected.reserve, "usd") + " set aside",
      ),
      metric(
        "Monthly recurring revenue",
        expected.mrr,
        "usd",
        show(expected.subscribers, "n") + " subscribers at the end",
      ),
      metric(
        "Break-even subscribers",
        sim.breakEven,
        "n",
        sim.breakEven === null
          ? "Each subscriber costs more than they bring in"
          : "At these prices and costs",
      ),
      metric(
        "Contribution per subscriber",
        sim.contribution,
        "usd",
        sim.margin === null
          ? "Each month"
          : show(sim.margin, "pct") + " contribution margin",
      ),
    ].join("")}</div><figure>${trend({
      title: "Monthly operating profit",
      note: "The line is the expected case. The shaded area runs from the worst case to the best case.",
      labels,
      unit: "usd",
      series: [
        {
          name: "Operating profit",
          values: expected.path,
          low: worst.path,
          high: best.path,
        },
      ],
    })}</figure><figure>${bars({
      title: "What one subscriber pays in a year",
      note:
        sim.discount === null
          ? ""
          : `The annual plan costs ${show(Math.abs(sim.discount), "pct")} ${sim.discount < 0 ? "more" : "less"} than twelve monthly payments.`,
      unit: "usd",
      rows: [
        ["Monthly plan", sim.monthlyYear, "After expected churn"],
        ["Annual plan", sim.annualYear, "Paid once"],
      ],
    })}</figure><div class="table-scroll" tabindex="0" role="region" aria-label="Scenarios"><table><thead><tr>${["Scenario", "Ending subscribers", "Ending MRR", "Ending monthly profit", "Total profit", "First profitable month"].map((n, i) => `<th scope="col"${i ? ' class="num"' : ""}>${n}</th>`).join("")}</tr></thead><tbody>${sim.rows
      .map(
        (r) =>
          `<tr><th scope="row">${esc(r.name)}</th>${[
            [r.subscribers, "n"],
            [r.mrr, "usd"],
            [r.profit, "usd"],
            [r.total, "usd"],
          ]
            .map(([v, unit]) => `<td class="num">${esc(show(v, unit))}</td>`)
            .join(
              "",
            )}<td class="num">${r.profitable ?? "Not within this period"}</td></tr>`,
      )
      .join("")}</tbody></table></div>`,
  };
}
// Values stay while the page is open, so changing tabs does not lose them.
let kept = null;
export function bindSimulator(root) {
  for (const box of root.querySelectorAll("[data-simulator]")) {
    const form = box.querySelector("form"),
      output = box.querySelector("[data-results]"),
      alert = box.querySelector("[role=alert]"),
      said = box.querySelector("[role=status]");
    const slider = (name) => box.querySelector(`[data-for="${name}"]`);
    let waiting;
    const run = () => {
      const values = Object.fromEntries(new FormData(form));
      for (const [name, value] of Object.entries(values))
        slider(name).value = value;
      try {
        const { sim, html } = results(values);
        kept = { values, tax: form.elements.tax.defaultValue };
        output.innerHTML = html;
        bindCharts(output);
        alert.hidden = true;
        clearTimeout(waiting);
        waiting = setTimeout(() => {
          said.textContent = `Expected total profit ${show(sim.rows[1].total, "usd")}. Break-even at ${show(sim.breakEven, "n")} subscribers.`;
        }, 700);
      } catch (e) {
        // Results for other values would mislead.
        output.replaceChildren();
        alert.textContent = e.message + ".";
        alert.hidden = false;
      }
    };
    const fill = (values) => {
      for (const [name, value] of Object.entries(values))
        if (form.elements[name]) form.elements[name].value = value;
    };
    if (kept) {
      const { tax, ...rest } = kept.values;
      // A reserve saved since then replaces the one typed here.
      fill(
        kept.tax === form.elements.tax.defaultValue ? { ...rest, tax } : rest,
      );
    }
    form.oninput = (e) => {
      if (e.target.dataset.for)
        form.elements[e.target.dataset.for].value = e.target.value;
      run();
    };
    form.onsubmit = (e) => e.preventDefault();
    form.onreset = () => setTimeout(run);
    const recorded = box.querySelector("[data-recorded]");
    if (recorded)
      recorded.onclick = () => {
        fill(JSON.parse(recorded.dataset.recorded));
        run();
      };
    run();
  }
}
