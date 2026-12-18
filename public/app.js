let token = "",
  state = { products: [], entries: [], campaigns: [] },
  page = "Home";
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const money = (n) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    n / 100,
  );
$("month").value = new Date().toISOString().slice(0, 7);
async function api(path, body) {
  const r = await fetch("/api/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok)
    throw Error("Unable to save or load. Verify your token and input.");
  return r.json();
}
async function load() {
  try {
    state = await api("state");
    const selected = $("product").value;
    $("product").innerHTML =
      '<option value="">All Products</option>' +
      state.products
        .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
        .join("");
    $("product").value = selected;
    $("status").textContent =
      `Local records loaded · ${(state.integrations || []).length} GitHub repositories configured · Subscribers unavailable`;
    render();
  } catch (e) {
    $("status").textContent = e.message;
  }
}
$("logout").onclick = async () => {
  await api("logout", {});
  location.reload();
};
$("login").onclick = () => {
  token = prompt("Enter your workspace access key") || "";
  api("session", {})
    .then(() => {
      token = "";
      load();
    })
    .catch((e) => {
      $("status").textContent = e.message;
      token = "";
    });
};
$("theme").onclick = () => document.body.classList.toggle("dark");
$("product").onchange = render;
$("month").onchange = render;
const pages = [
  "Home",
  "Marketing",
  "Studio",
  "Products",
  "Intelligence",
  "Finance",
];
$("nav").innerHTML = pages
  .map((n) => `<button data-page="${n}">${n}</button>`)
  .join("");
$("nav").onclick = (e) => {
  if (e.target.dataset.page) {
    page = e.target.dataset.page;
    render();
  }
};
function render() {
  document
    .querySelectorAll("[data-page]")
    .forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  const product = $("product").value,
    month = $("month").value;
  const rows = state.entries.filter((e) => !product || e.product === product);
  const sum = (prefix, kind) =>
    rows
      .filter((e) => e.date.startsWith(prefix) && e.kind === kind)
      .reduce((n, e) => n + e.cents, 0);
  const revenue = sum(month, "revenue"),
    profit = revenue - sum(month, "expense");
  const products = `<section class="panel"><h3>Applications</h3><div class="products">${state.products.map((p) => `<button data-product="${esc(p.id)}">◈ ${esc(p.name)}<br><small>Open product headquarters →</small></button>`).join("")}</div><form data-form="products"><label>Application name<input name="name" required maxlength="80"></label><button>Add Application</button></form></section>`;
  const entryForm = `<form data-form="entries"><label>Product<select name="product" required>${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>Type<select name="kind"><option>revenue</option><option>expense</option></select></label><label>Amount (USD)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Date<input name="date" type="date" required></label><button>Save record</button></form>`;
  let html = "";
  if (["Home", "Products", "Finance", "Intelligence"].includes(page)) {
    html = `<div class="cards">${[
      ["Paying subscribers", "Unavailable", "Connect a subscription provider"],
      ["Monthly revenue", money(revenue), "Recorded revenue · USD"],
      [
        "Actual annual revenue",
        money(sum(month.slice(0, 4), "revenue")),
        "Calendar year · recorded revenue",
      ],
      [
        "Monthly net profit",
        money(profit),
        "Estimate · recorded expenses · excludes tax",
      ],
    ]
      .map(
        (a) =>
          `<article class="card">${a[0]}<strong>${a[1]}</strong><small>${a[2]}</small></article>`,
      )
      .join(
        "",
      )}</div><section class="panel"><h3>Revenue performance</h3><p>Daily recorded revenue · ${esc(month)} · comparisons unavailable</p><svg viewBox="0 0 900 190" role="img" aria-label="Daily revenue bar chart">${Array.from(
      { length: 31 },
      (_, i) => {
        const v = sum(month + "-" + String(i + 1).padStart(2, "0"), "revenue");
        const max = Math.max(
          1,
          ...Array.from({ length: 31 }, (_, j) =>
            sum(month + "-" + String(j + 1).padStart(2, "0"), "revenue"),
          ),
        );
        const h = (v / max) * 150;
        return `<rect x="${i * 29}" y="${170 - h}" width="18" height="${h}" fill="#388776"><title>Day ${i + 1}: ${money(v)}</title></rect>`;
      },
    ).join(
      "",
    )}</svg>${rows.length ? "" : "<p>No financial records yet. Add records in Finance.</p>"}</section>`;
    if (page !== "Finance") html += products;
    if (page === "Finance")
      html += `<section class="panel"><h3>Record revenue or expense</h3>${entryForm}<table><tr><th>Date</th><th>Type</th><th>Amount</th></tr>${rows.map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(r.kind)}</td><td>${money(r.cents)}</td></tr>`).join("")}</table></section>`;
  }
  if (page === "Home" || page === "Marketing")
    html += `<section class="panel"><h3>Marketing workspace</h3><p>Track campaigns from draft through active to completed. Status changes are local; publishing is not connected.</p>${state.campaigns
      .filter((c) => !product || c.product === product)
      .map(
        (c) =>
          `<div><p>${esc(c.name)} · ${esc(c.status)}</p><form data-form="campaign-status"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Campaign status<select name="status">${["draft", "active", "completed"].map((status) => `<option ${status === c.status ? "selected" : ""}>${status}</option>`).join("")}</select></label><button>Update campaign</button></form></div>`,
      )
      .join(
        "",
      )}<form data-form="campaigns"><label>Product<select name="product">${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>Campaign name<input name="name" required maxlength="200"></label><button>Create draft</button></form></section>`;
  if (page === "Studio")
    html =
      '<section class="panel"><h3>Prism Studio</h3><p>Creative production is planned. No media generation providers are connected.</p></section>';
  if (page === "Home")
    html +=
      '<section class="panel"><h3>Priority activity</h3><p>No external activity sources connected.</p></section>';
  if (page === "Products" || page === "Intelligence") {
    html += `<section class="panel"><h3>Development visibility</h3><p>Read-only public GitHub releases. Latest 30 releases per repository; manual sync.</p><form data-form="integrations/github"><label>Product<select name="product">${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>GitHub repository<input name="repository" placeholder="owner/repository" required></label><button>Save repository</button></form>${(
      state.integrations || []
    )
      .filter((i) => !product || i.product === product)
      .map(
        (i) =>
          `<article><h4>${esc(i.repository)}</h4><p>${esc(i.error || (i.last_sync ? "Last synced: " + i.last_sync : "Not synchronized"))}</p><form data-form="integrations/sync"><input type="hidden" name="product" value="${esc(i.product)}"><button>Sync releases</button></form></article>`,
      )
      .join("")}${(state.events || [])
      .filter((e) => !product || e.product === product)
      .map(
        (e) =>
          `<p><a href="${esc(e.url)}" target="_blank" rel="noreferrer">${esc(e.title)}</a> · ${esc(e.published || "Date unavailable")}</p>`,
      )
      .join("")}</section>`;
  }
  $("content").innerHTML = html;
  $("content")
    .querySelectorAll("[data-product]")
    .forEach(
      (b) =>
        (b.onclick = () => {
          $("product").value = b.dataset.product;
          page = "Products";
          render();
        }),
    );
  $("content")
    .querySelectorAll("form")
    .forEach(
      (f) =>
        (f.onsubmit = async (e) => {
          e.preventDefault();
          const data = Object.fromEntries(new FormData(f));
          if (data.amount) {
            data.cents = Math.round(Number(data.amount) * 100);
            delete data.amount;
          }
          try {
            await api(f.dataset.form, data);
            await load();
          } catch (e) {
            $("status").textContent = e.message;
          }
        }),
    );
}
render();
