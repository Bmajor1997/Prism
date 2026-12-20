import { esc } from "./ui.js";

function download(name, type, data) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(new Blob([data], { type }));
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export function bindStatement(api, month, product, money) {
  const button = document.getElementById("statement"),
    output = document.getElementById("statement-result");
  if (!button) return;
  button.onclick = async () => {
    button.disabled = true;
    output.textContent = "Preparing financial report…";
    try {
      const result = await api(
        "statement?" + new URLSearchParams({ month, product }),
      );
      if (
        !output.isConnected ||
        result.month !== month ||
        (result.product || "") !== product
      )
        return;
      const amount = (n) => (n === null ? "Unavailable" : money(n));
      const { forecast, months } = result;
      output.innerHTML = `<h4>${esc(result.scope)} · USD</h4>
 <p>Manual change vs previous month · ${amount(result.manualChangeCents)}${result.currentMonthIncomplete ? " · Current month is incomplete" : ""}</p>
 <p>Manual forecast · ${esc(forecast.period)} · ${amount(forecast.manualRevenueEstimate)}</p>
 <div class="table-scroll" tabindex="0" role="region" aria-label="Monthly comparisons"><table>
 <caption>Separate reporting sources · Do not add revenue columns</caption>
 <thead><tr>${["Month", "Manual revenue", "Ledger expenses", "Manual balance", "Provider gross", "Refunds", "Net before fees", "Fees", "Paid out", "Usage", "Allocated", "Provider profit estimate", "Matched", "Mismatched"].map((n) => "<th scope=col>" + n + "</th>").join("")}</tr></thead>
 <tbody>${months
   .slice()
   .reverse()
   .map(
     ({ period, matched, mismatched, ...values }) =>
       `<tr><th scope="row">${esc(period)}</th>${Object.values(values)
         .map((n) => "<td>" + amount(n) + "</td>")
         .join("")}<td>${matched}</td><td>${mismatched}</td></tr>`,
   )
   .join("")}</tbody>
 </table></div>
 <details><summary>Sources and coverage</summary>${result.notes.map((n) => "<p>" + esc(n) + "</p>").join("")}</details>
 <button class="json">Export JSON</button><button class="csv">Export CSV · cents</button>`;
      const filename = "prism-" + (product || "business") + "-" + month;
      output.querySelector(".json").onclick = () =>
        download(
          filename + ".json",
          "application/json",
          JSON.stringify(result, null, 2),
        );
      // Only fixed column names, normalized periods, integers and empty cells.
      output.querySelector(".csv").onclick = () =>
        download(
          filename + ".csv",
          "text/csv",
          [Object.keys(months[0]), ...months.map((row) => Object.values(row))]
            .map((r) => r.join(","))
            .join("\r\n"),
        );
    } catch {
      if (output.isConnected)
        output.textContent =
          "Report unavailable. Select a current or earlier reporting month and try again.";
    } finally {
      button.disabled = false;
    }
  };
}
