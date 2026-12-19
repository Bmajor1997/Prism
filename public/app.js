import { monthRange, revenueReport } from "./reporting.js";
let chartGrain = "daily",
  chartRange = "month",
  chartStart = "",
  chartEnd = "";
import { searchRecords, compareProducts } from "./discovery.js";
let hosted = false;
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
      `Local records loaded · ${(state.integrations || []).length} GitHub repositories configured · Subscription coverage: observed webhooks only`;
    render();
    if (!$("ai-panel").hidden) renderAI();
  } catch (e) {
    $("status").textContent = e.message;
  }
}
$("logout").onclick = async () => {
  await api(hosted ? "auth/logout" : "logout", {});
  location.reload();
};
$("login").onclick = async () => {
  if (hosted) {
    $("account").hidden = false;
    return;
  }
  try {
    await api("state");
    await load();
    return;
  } catch {
    /* No valid local session: request the workspace key. */
  }
  token = prompt("Enter your workspace access key") || "";
  try {
    await api("session", {});
    token = "";
    await load();
  } catch (e) {
    $("status").textContent = e.message;
    token = "";
  }
};
$("theme").onclick = () => document.body.classList.toggle("dark");
$("product").onchange = () => {
  render();
  if (!$("ai-panel").hidden) renderAI();
};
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
  const preferences = state.settings || {};
  document.body.classList.toggle("compact", preferences.compact === true);
  if (preferences.theme)
    document.body.classList.toggle(
      "dark",
      preferences.theme === "dark" ||
        (preferences.theme === "system" &&
          matchMedia("(prefers-color-scheme: dark)").matches),
    );
  $("open-notifications").textContent =
    "Notifications" +
    ((state.notifications || []).filter(
      (n) =>
        n.active &&
        !n.read &&
        !n.dismissed &&
        preferences[n.severity] !== false,
    ).length
      ? " · " +
        (state.notifications || []).filter(
          (n) =>
            n.active &&
            !n.read &&
            !n.dismissed &&
            preferences[n.severity] !== false,
        ).length
      : "");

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
  const subscriptionProducts = (state.subscriptions?.products || []).filter(
    (s) => !product || s.product === product,
  );
  const payingObserved = subscriptionProducts.some((s) => s.paying !== null)
    ? subscriptionProducts.reduce((n, s) => n + (s.paying ?? 0), 0)
    : null;
  const revenue = sum(month, "revenue"),
    profit = revenue - sum(month, "expense");
  const products = `<section class="panel"><h3>Applications</h3><div class="products">${state.products.map((p) => `<button data-product="${esc(p.id)}">◈ ${esc(p.name)}<br><small>Open product headquarters →</small></button>`).join("")}</div><form data-form="products"><label>Application name<input name="name" required maxlength="80"></label><button>Add Application</button></form></section>`;
  const entryForm = `<form data-form="entries"><label>Product<select name="product" required>${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>Type<select name="kind"><option>revenue</option><option>expense</option></select></label><label>Amount (USD)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Date<input name="date" type="date" required></label><button>Save record</button></form>`;
  let html = "";
  if (["Home", "Products", "Finance", "Intelligence"].includes(page)) {
    html = `<div class="cards">${[
      [
        "Paying subscriptions",
        payingObserved === null ? "Unavailable" : String(payingObserved),
        "Observed production records only · not unique customers",
      ],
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
      .join("")}</div>${revenueChart(state.entries, product, month)}`;
    if (page !== "Finance") html += products;
    if (page === "Finance")
      html += `<section class="panel"><h3>Record revenue or expense</h3>${entryForm}<table><tr><th>Date</th><th>Type</th><th>Amount</th></tr>${rows.map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(r.kind)}</td><td>${money(r.cents)}</td></tr>`).join("")}</table></section>`;
  }
  if (
    (page === "Home" && state.settings?.marketing !== false) ||
    page === "Marketing"
  )
    html += `<section class="panel"><h3>Marketing workspace</h3><p>Track campaigns from draft through active to completed. Status changes are local; publishing is not connected.</p>${state.campaigns
      .filter((c) => !product || c.product === product)
      .map(
        (c) =>
          `<div><p>${esc(c.name)} · ${esc(c.status)}</p><form data-form="campaign-status"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Campaign status<select name="status">${["draft", "active", "completed"].map((status) => `<option ${status === c.status ? "selected" : ""}>${status}</option>`).join("")}</select></label><button>Update campaign</button></form></div>`,
      )
      .join(
        "",
      )}<form data-form="campaigns"><label>Product<select name="product">${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>Campaign name<input name="name" required maxlength="200"></label><button>Create draft</button></form></section>`;
  if (page === "Studio") {
    const products = state.products.filter((p) => !product || p.id === product);
    const options = products
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html = `<section class="panel studio-intro"><h2>Prism Studio</h2><p>Shape your next story. Build a brief, script and storyboard with your product's brand.</p><p>Local planning and JSON export. Image generation, video rendering and media uploads are not connected.</p><form data-form="studio/create"><label>Project product<select name="product">${options}</select></label><label>Project title<input name="title" required maxlength="200"></label><label>Creative format<select name="format"><option>video</option><option>image</option><option>copy</option></select></label><button>Create creative project</button></form></section>`;
    html += `<section class="panel"><h3>Product brand kits</h3>${
      products
        .map((p) => {
          const kit = (state.brands || []).find((b) => b.product === p.id) || {
            color: "#216857",
            typography: "System sans",
            tone: "",
            description: "",
          };
          return `<details><summary>${esc(p.name)} brand</summary><form data-form="studio/brand"><input type="hidden" name="product" value="${esc(p.id)}"><label>Brand color<input name="color" type="color" value="${esc(kit.color)}"></label><label>Typography<input name="typography" maxlength="100" value="${esc(kit.typography)}"></label><label>Tone of voice<textarea name="tone" maxlength="500">${esc(kit.tone)}</textarea></label><label>Product description<textarea name="description" maxlength="2000">${esc(kit.description)}</textarea></label><button>Save brand kit</button></form></details>`;
        })
        .join("") || "<p>Add an application before creating a brand kit.</p>"
    }</section>`;
    html += (state.creativeProjects || [])
      .filter((p) => !product || p.product === product)
      .map((p) => {
        const scenes = (state.scenes || []).filter((s) => s.project === p.id);
        const brand = (state.brands || []).find((b) => b.product === p.product);
        return `<section class="panel creative-project"><h3>${esc(p.title)}</h3><p>${esc(p.format)} · ${esc(p.status)} · ${scenes.reduce((n, s) => n + s.duration, 0)} seconds planned</p><p>${brand ? "Brand direction: " + esc(brand.tone) : "No brand kit saved yet."}</p><form data-form="studio/project"><input type="hidden" name="id" value="${esc(p.id)}"><input type="hidden" name="product" value="${esc(p.product)}"><label>Script<textarea aria-label="Script" name="script" maxlength="5000">${esc(p.script)}</textarea></label><label>Project status<select name="status">${["draft", "review", "ready"].map((status) => `<option ${status === p.status ? "selected" : ""}>${status}</option>`).join("")}</select></label><button>Save script</button></form><h4>Storyboard</h4><ol>${scenes.map((s, index) => `<li class="story-scene"><strong>${esc(s.title)}</strong> · ${s.duration}s<p class="content-copy">${esc(s.narration)}</p><details><summary>Edit scene</summary><form data-form="studio/edit-scene"><input type="hidden" name="id" value="${esc(s.id)}"><input type="hidden" name="product" value="${esc(p.product)}"><label>Edit scene title<input name="title" aria-label="Edit scene title" value="${esc(s.title)}" maxlength="200" required></label><label>Edit narration<textarea name="narration" aria-label="Edit narration" maxlength="2000">${esc(s.narration)}</textarea></label><label>Edit duration<input name="duration" type="number" min="1" max="600" value="${s.duration}" required></label><button>Save scene edit</button></form></details><button data-move-scene="${esc(s.id)}" data-owner="${esc(p.product)}" data-direction="up" ${index === 0 ? "disabled" : ""}>Move scene up</button><button data-move-scene="${esc(s.id)}" data-owner="${esc(p.product)}" data-direction="down" ${index === scenes.length - 1 ? "disabled" : ""}>Move scene down</button></li>`).join("")}</ol><form data-form="studio/scene"><input type="hidden" name="project" value="${esc(p.id)}"><input type="hidden" name="product" value="${esc(p.product)}"><label>Scene title<input name="title" maxlength="200" required></label><label>Narration<textarea name="narration" maxlength="2000"></textarea></label><label>Duration (seconds)<input name="duration" type="number" min="1" max="600" step="1" required></label><button>Add scene</button></form><button data-export="${esc(p.id)}" data-owner="${esc(p.product)}">Export storyboard JSON</button></section>`;
      })
      .join("");
  }
  if (page === "Home" && state.settings?.activity !== false)
    html += `<section class="panel"><h3>Priority activity</h3>${
      (state.notifications || [])
        .filter(
          (n) =>
            !n.dismissed &&
            n.active &&
            state.settings?.[n.severity] !== false &&
            (!product || n.product === product),
        )
        .map(
          (n) =>
            `<article><h4>${esc(n.title)}</h4><p>${esc(n.severity)} · ${n.read ? "Read" : "Unread"} · ${esc(n.updated)}</p><form data-form="notifications"><input type="hidden" name="key" value="${esc(n.key)}"><input type="hidden" name="product" value="${esc(n.product)}"><label>Notification action<select name="action"><option value="read">Mark read</option><option value="dismiss">Dismiss</option></select></label><button>Update notification</button></form></article>`,
        )
        .join("") || "<p>No active integration alerts.</p>"
    }<h4>RevenueCat delivery health</h4>${
      (state.webhookHealth || [])
        .filter((h) => !product || h.product === product)
        .map(
          (h) =>
            `<p>${esc(state.products.find((p) => p.id === h.product)?.name || h.product)} · Last delivery ${esc(h.last_received)} · ${h.deliveries} authenticated requests (includes retries)</p>`,
        )
        .join("") || "<p>No authenticated RevenueCat deliveries received.</p>"
    }</section>`;
  if (page === "Products" || page === "Intelligence") {
    html += `<section class="panel"><h3>Development visibility</h3><p>Read-only public GitHub releases, pull requests, issues and workflow samples. Manual sync; five-minute cooldown after each attempt.</p><form data-form="integrations/github"><label>Product<select name="product">${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>GitHub repository<input name="repository" placeholder="owner/repository" required></label><button>Save repository</button></form>${(
      state.integrations || []
    )
      .filter((i) => !product || i.product === product)
      .map(
        (i) =>
          `<article><h4>${esc(i.repository)}</h4><p>${esc(i.error || (i.last_sync ? "Last synced: " + i.last_sync : "Not synchronized"))}</p><form data-form="integrations/sync"><input type="hidden" name="product" value="${esc(i.product)}"><button>Sync development activity</button></form></article>`,
      )
      .join("")}${(state.events || [])
      .filter((e) => !product || e.product === product)
      .map(
        (e) =>
          `<p><a href="${esc(e.url)}" target="_blank" rel="noreferrer">${esc(e.title)}</a> · ${esc(e.published || "Date unavailable")}</p>`,
      )
      .join("")}</section>`;
  }
  if (page === "Finance")
    html += `<section class="panel"><h3>RevenueCat financial report</h3><p>Estimated gross USD from authenticated production webhooks. Separate from manual records to prevent accidental double counting. Net receipts and tax reporting unavailable.</p><button id="provider-report">Load provider report</button><pre id="report-output"></pre></section><section class="panel"><h3>Connect RevenueCat webhooks</h3><p>Requires a configured server vault key and RevenueCat webhook access. Saving rotates the verification secret.</p><form id="rc-form"><label>Product<select name="product">${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>RevenueCat app ID<input name="app" required></label><label>Webhook Authorization value<input name="secret" type="password" minlength="32" required autocomplete="off"></label><button>Save RevenueCat connection</button></form><p id="rc-result" role="status"></p></section>`;
  if (["Products", "Finance", "Intelligence"].includes(page)) {
    const options = state.products
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section class="panel"><h3>Firebase integration</h3><p>Read-only project metadata. Cloud costs, Crashlytics and performance data are not connected.</p><form data-form="integrations/firebase"><label>Product<select name="product">${options}</select></label><label>Firebase project ID<input name="project" required></label><label>Short-lived OAuth access token<input name="accessToken" type="password" required autocomplete="off"></label><button>Save Firebase connection</button></form>${(
      state.firebase || []
    )
      .filter((c) => !product || c.product === product)
      .map(
        (c) =>
          `<p>${esc(c.project)} · ${esc(c.status)} · ${esc(c.last_sync || "Never synced")}</p><form data-form="integrations/firebase-sync"><input type="hidden" name="product" value="${esc(c.product)}"><button>Sync Firebase</button></form>`,
      )
      .join("")}</section>`;
    if (page === "Finance")
      html += `<section class="panel"><h3>Historical reconciliation and payouts</h3><p>Import canonical RevenueCat event JSON in batches of 1–50. Store statements remain separate from revenue.</p><form data-form="finance/import"><label>Product<select name="product">${options}</select></label><label>Historical events JSON<textarea name="events" required></textarea></label><button>Import history</button></form><form data-form="finance/reconcile"><label>Product<select name="product">${options}</select></label><label>Month<input name="month" type="month" required></label><label>Expected gross (USD cents)<input name="gross" type="number" min="0" step="1" required></label><label>Expected refunds (USD cents)<input name="refunds" type="number" min="0" step="1" required></label><label>Statement source<input name="source" required></label><button>Compare statement</button></form><form data-form="finance/payout"><label>Product<select name="product">${options}</select></label><label>Statement reference<input name="reference" required></label><label>Payout (USD cents)<input name="cents" type="number" min="0" step="1" required></label><label>Fees (USD cents)<input name="fees" type="number" min="0" step="1" required></label><label>Payout date<input name="date" type="date" required></label><button>Record payout</button></form><button id="profit-report">Show profit and reconciliation</button><pre id="profit-output"></pre></section>`;
  }
  if (page === "Marketing") {
    const options = state.products
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section class="panel"><h3>Campaign briefs</h3>${
      state.campaigns
        .filter((c) => !product || c.product === product)
        .map(
          (c) =>
            `<h4>${esc(c.name)}</h4><form data-form="campaign-brief"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Objective<textarea name="objective" maxlength="1000">${esc(c.objective)}</textarea></label><label>Audience<textarea name="audience" maxlength="1000">${esc(c.audience)}</textarea></label><label>Budget (USD cents)<input name="budget" type="number" min="0" step="1" value="${c.budget ?? ""}"></label><label>Start date<input name="starts" type="date" value="${esc(c.starts || "")}"></label><label>End date<input name="ends" type="date" value="${esc(c.ends || "")}"></label><button>Save brief</button></form>`,
        )
        .join("") || "<p>Create a campaign above to add its brief.</p>"
    }</section>`;
    html += `<section class="panel"><h3>Create content</h3><p>Standalone drafts are supported. Campaign associations must match the product.</p><form data-form="content"><label>Content product<select name="product">${options}</select></label><label>Campaign<select name="campaign"><option value="">Standalone</option>${state.campaigns.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select></label><label>Title<input name="title" required maxlength="200"></label><label>Content body<textarea name="body" maxlength="5000" required></textarea></label><label>Platform<select name="platform">${["email", "instagram", "linkedin", "youtube", "tiktok", "facebook", "other"].map((p) => `<option>${p}</option>`).join("")}</select></label><button>Save content draft</button></form></section>`;
    const items = (state.content || []).filter(
      (c) =>
        (!product || c.product === product) &&
        (!c.scheduled || c.scheduled.startsWith(month)),
    );
    html += `<section class="panel"><h3>Content calendar · ${esc(month)}</h3><p>UTC publishing plan. Approval and scheduling are local; no posts or emails are sent. Unscheduled drafts remain visible.</p>${
      items
        .map(
          (c) =>
            `<article class="content-item"><h4>${esc(c.title)}</h4><p>${esc(c.platform)} · ${esc(c.status)} · ${esc(c.scheduled || "Unscheduled")}</p><p class="content-copy">${esc(c.body)}</p><details><summary>Edit content and revisions</summary><p>Changes return this content to draft and clear its schedule.</p><form data-form="content-edit"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Edit content title<input name="title" aria-label="Edit content title" maxlength="200" required value="${esc(c.title)}"></label><label>Edit content body<textarea name="body" aria-label="Edit content body" maxlength="5000">${esc(c.body)}</textarea></label><button>Save content edit</button></form>${(
              state.contentRevisions || []
            )
              .filter((r) => r.content === c.id)
              .map(
                (r) =>
                  `<button data-revision="${esc(r.id)}" data-owner="${esc(c.product)}">View revision ${esc(r.created)}</button>`,
              )
              .join(
                "",
              )}</details><form data-form="content-status"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Next action<select name="status">${{ draft: ["review"], review: ["draft", "approved"], approved: ["draft", "scheduled"], scheduled: ["draft", "scheduled"] }[c.status].map((status) => `<option>${status}</option>`).join("")}</select></label><label>Schedule (UTC)<input name="scheduled" type="datetime-local" value="${esc(c.scheduled?.slice(0, 16) || "")}"></label><button>Update content</button></form></article>`,
        )
        .join("") || "<p>No content in this product and reporting month.</p>"
    }</section>`;
  }
  if (page === "Products") {
    const options = state.products
      .filter((p) => !product || p.id === product)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section class="panel"><h3>Customer feedback</h3><p>Record feedback manually with source attribution. Avoid customer secrets and unnecessary personal data. No support messages are sent.</p><form data-form="feedback/create"><label>Feedback product<select name="product">${options}</select></label><label>Feedback type<select name="type">${["bug", "feature", "support", "review"].map((t) => `<option>${t}</option>`).join("")}</select></label><label>Feedback title<input name="title" required maxlength="200"></label><label>Feedback details<textarea name="body" required maxlength="5000"></textarea></label><label>Priority<select name="priority" aria-label="Priority">${["low", "normal", "high", "urgent"].map((t) => `<option ${t === "normal" ? "selected" : ""}>${t}</option>`).join("")}</select></label><label>Source reference<input name="source" maxlength="300" placeholder="Review ID, ticket or manual report"></label><button>Record feedback</button></form></section>`;
    const rows = (state.feedback || []).filter(
      (f) => !product || f.product === product,
    );
    html += `<section class="panel"><h3>Feedback inbox</h3><p>${rows.filter((f) => f.status !== "resolved").length} open · ${rows.filter((f) => f.priority === "urgent" && f.status !== "resolved").length} urgent · ${rows.filter((f) => f.status === "resolved").length} resolved</p><label>Show feedback<select id="feedback-filter"><option value="all">All feedback</option><option value="open">Unresolved</option><option value="urgent">Urgent</option><option value="resolved">Resolved</option></select></label>${
      rows
        .map(
          (f) =>
            `<article class="feedback-item" data-feedback-status="${esc(f.status)}" data-feedback-priority="${esc(f.priority)}"><h4>${esc(f.title)}</h4><p>${esc(state.products.find((p) => p.id === f.product)?.name || "Product")} · ${esc(f.type)} · ${esc(f.priority)} · ${esc(f.status)}</p><p class="content-copy">${esc(f.body)}</p><p>Source: ${esc(f.source || "Manual; no reference supplied")}</p><form data-form="feedback/update"><input type="hidden" name="id" value="${esc(f.id)}"><input type="hidden" name="product" value="${esc(f.product)}"><label>Feedback status<select name="status">${["open", "triaged", "planned", "resolved"].map((v) => `<option ${v === f.status ? "selected" : ""}>${v}</option>`).join("")}</select></label><label>Feedback priority<select name="priority">${["low", "normal", "high", "urgent"].map((v) => `<option ${v === f.priority ? "selected" : ""}>${v}</option>`).join("")}</select></label><button>Update feedback</button></form><details><summary>Internal notes</summary>${(
              state.feedbackNotes || []
            )
              .filter((n) => n.feedback === f.id)
              .map(
                (n) =>
                  `<p class="content-copy">${esc(n.body)}</p><small>${esc(n.created)}</small>`,
              )
              .join(
                "",
              )}<form data-form="feedback/note"><input type="hidden" name="id" value="${esc(f.id)}"><input type="hidden" name="product" value="${esc(f.product)}"><label>Internal note<textarea name="body" maxlength="2000" required></textarea></label><button>Add internal note</button></form></details></article>`,
        )
        .join("") || "<p>No customer feedback recorded for this product.</p>"
    }</section>`;
  }
  if (page === "Intelligence") {
    const options = state.products
      .filter((p) => !product || p.id === product)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section class="panel"><h3>Research and competitors</h3><p>Record sources and separate verified observations from estimates and AI interpretations. Verification labels are your own assessment; Prism does not verify claims automatically.</p><form data-form="intelligence/note"><label>Research product<select name="product">${options}</select></label><label>Note kind<select name="kind"><option>research</option><option>competitor</option></select></label><label>Research title<input name="title" required maxlength="200"></label><label>Research findings<textarea name="body" required maxlength="5000"></textarea></label><label>Source URL<input name="source" type="url" maxlength="2000"></label><label>Evidence label<select name="evidence"><option>unverified</option><option>verified</option><option>estimate</option><option>ai</option></select></label><button>Save research note</button></form>${(
      state.research || []
    )
      .filter((r) => !product || r.product === product)
      .map(
        (r) =>
          `<article class="research-note"><h4>${esc(r.title)}</h4><p>${esc(r.kind)} · ${esc(r.evidence)} · ${esc(r.updated)}</p><p class="content-copy">${esc(r.body)}</p>${r.source ? `<a href="${esc(r.source)}" target="_blank" rel="noreferrer">Open source</a>` : "<p>No source supplied.</p>"}</article>`,
      )
      .join("")}</section>`;
    html += `<section class="panel"><h3>Growth experiments</h3><p>Track a hypothesis and success metric. Results are observations; no statistical significance is inferred.</p><form data-form="intelligence/experiment"><label>Experiment product<select name="product">${options}</select></label><label>Experiment title<input name="title" maxlength="200" required></label><label>Hypothesis<textarea name="hypothesis" maxlength="2000" required></textarea></label><label>Success metric<input name="metric" maxlength="200" required></label><button>Create experiment</button></form>${(
      state.experiments || []
    )
      .filter((e) => !product || e.product === product)
      .map(
        (e) =>
          `<article class="growth-experiment"><h4>${esc(e.title)}</h4><p>${esc(e.hypothesis)}</p><p>Success metric: ${esc(e.metric)}</p><p>Current status: ${esc(e.status)}</p><form data-form="intelligence/result"><input type="hidden" name="id" value="${esc(e.id)}"><input type="hidden" name="product" value="${esc(e.product)}"><label>Experiment status<select name="status" aria-label="Experiment status">${["planned", "running", "completed", "stopped"].map((status) => `<option ${status === e.status ? "selected" : ""}>${status}</option>`).join("")}</select></label><label>Results<textarea name="result" aria-label="Results" maxlength="3000">${esc(e.result)}</textarea></label><button>Save experiment results</button></form></article>`,
      )
      .join("")}</section>`;
  }
  if (page === "Intelligence") {
    const comparison = compareProducts(state.products, state.entries, month);
    html += `<section class="panel"><h3>Product comparison</h3><p>Manual USD records for ${esc(month)}. All products are shown for comparison, independently of the global product filter. Missing records are unavailable. These totals exclude the separate RevenueCat ledger and taxes.</p><div class="table-scroll"><table><caption>Monthly manual financial comparison</caption><thead><tr><th scope="col">Product</th><th scope="col">Revenue</th><th scope="col">Expenses</th><th scope="col">Estimated profit</th></tr></thead><tbody>${comparison.map((r) => `<tr><th scope="row">${esc(r.name)}</th><td>${r.revenue === null ? "Unavailable" : money(r.revenue)}</td><td>${r.expenses === null ? "Unavailable" : money(r.expenses)}</td><td>${r.profit === null ? "Unavailable" : money(r.profit)}</td></tr>`).join("")}</tbody></table></div></section>`;
  }
  if (page === "Finance") {
    const options = state.products
      .filter((p) => !product || p.id === product)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    const categories = [
      "hosting",
      "ai",
      "marketing",
      "media",
      "email",
      "software",
      "storage",
      "other",
    ]
      .map((c) => `<option>${c}</option>`)
      .join("");
    html += `<section class="panel"><h3>Recurring expenses</h3><p>Templates do not affect profit until posted. Posting the same template/month again never duplicates its expense.</p><form data-form="costs/recurring"><label>Expense product<select name="product">${options}</select></label><label>Recurring expense name<input name="name" required maxlength="200"></label><label>Monthly amount (USD cents)<input name="cents" type="number" min="0" step="1" required></label><label>Category<select name="category">${categories}</select></label><label>First month<input name="starts" type="month" required></label><label>Last month (optional)<input name="ends" type="month"></label><button>Create recurring expense</button></form>${(
      state.recurring || []
    )
      .filter((r) => !product || r.product === product)
      .map(
        (r) =>
          `<article class="recurring-item"><h4>${esc(r.name)}</h4><p>${money(r.cents)} monthly · ${esc(r.category)}</p><form data-form="costs/post"><input type="hidden" name="id" value="${esc(r.id)}"><input type="hidden" name="product" value="${esc(r.product)}"><label>Posting month<input name="month" type="month" value="${esc(month)}" required></label><button>Post monthly expense</button></form></article>`,
      )
      .join("")}</section>`;
    html += `<section class="panel"><h3>Operating costs and budgets</h3><p>Record actual usage invoices, not estimates. Do not also enter these costs as manual expenses. Prism costs are separate from product costs unless viewing all products.</p><form data-form="costs/usage"><label>Cost owner<select name="product"><option value="">Prism itself</option>${options}</select></label><label>Supplier<input name="supplier" maxlength="200" required></label><label>Cost category<select name="category">${categories}</select></label><label>Recorded cost (USD cents)<input name="cents" type="number" min="0" step="1" required></label><label>Units (optional)<input name="units" type="number" min="0" step="1"></label><label>Invoice reference<input name="reference" maxlength="200" required></label><label>Cost date<input name="date" type="date" required></label><button>Record usage cost</button></form><form data-form="costs/budget"><label>Budget owner<select name="product"><option value="">Prism itself</option>${options}</select></label><label>Budget month<input name="month" type="month" value="${esc(month)}" required></label><label>Warning budget (USD cents)<input name="cents" type="number" min="0" step="1" required></label><button>Save warning budget</button></form><button id="cost-report">Show recorded costs</button><pre id="cost-output"></pre></section>`;
  }
  if (page === "Products" || page === "Intelligence") {
    html += (state.development || [])
      .filter((d) => !product || d.product === product)
      .map((d) => {
        const snapshot = d.snapshot;
        return `<section class="panel"><h3>Product development · ${esc(d.repository)}</h3><p>Workflow health: ${esc(snapshot.health.replaceAll("_", " "))} · Snapshot ${esc(d.synced)}</p><p>${esc(snapshot.coverage)} This is observational data, not a deployment or test-quality guarantee.</p>${[
          ["Open pull requests (sample)", snapshot.pulls],
          ["Open issues (sample)", snapshot.issues],
          ["Recent workflow runs", snapshot.workflows],
        ]
          .map(
            ([title, rows]) =>
              `<h4>${title}</h4><ul>${rows.map((r) => `<li><a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.title)}</a> · ${esc(r.status || r.state)} ${esc(r.conclusion || "")} ${r.draft ? "· draft" : ""}</li>`).join("") || "<li>No records returned in this snapshot.</li>"}</ul>`,
          )
          .join("")}</section>`;
      })
      .join("");
  }
  if (page === "Studio") {
    const options = state.products
      .filter((p) => !product || p.id === product)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section class="panel"><h3>Image asset library</h3><p>Upload static PNG, JPEG or WebP up to 2 MiB and 16 megapixels. Images are re-encoded, metadata removed, and limited to 2048 pixels on either side. Originals are not retained. Up to 100 assets / 50 MiB per business.</p><form id="asset-upload"><label>Asset product<select name="product">${options}</select></label><label>Asset name<input name="name" maxlength="200" required></label><label>Tags<input name="tags" maxlength="300"></label><label>Image file<input name="file" type="file" accept="image/png,image/jpeg,image/webp" required></label><button>Upload image</button></form><p id="asset-status" role="status"></p><label>Search assets<input id="asset-search" type="search" maxlength="200"></label><div class="asset-grid">${
      (state.assets || [])
        .filter((a) => !product || a.product === product)
        .map(
          (a) =>
            `<article class="asset-item" data-asset-text="${esc((a.name + " " + a.tags).toLowerCase())}"><img src="/api/asset?id=${encodeURIComponent(a.id)}" alt="${esc(a.name)}" loading="lazy"><h4>${esc(a.name)}</h4><p>${esc(a.tags)} · ${a.width}×${a.height} · ${a.bytes} bytes</p><a href="/api/asset?id=${encodeURIComponent(a.id)}&download=1">Download sanitized image</a><details><summary>Export crop presets</summary><p>Presets use a center crop; preview before publishing.</p>${["square", "portrait", "landscape"].map((p) => `<a href="/api/asset?id=${encodeURIComponent(a.id)}&preset=${p}&download=1">${p} WebP</a>`).join(" · ")}</details></article>`,
        )
        .join("") || "<p>No image assets saved for this product.</p>"
    }</div></section>`;
  }
  if (page === "Finance") {
    html += `<section class="panel"><h3>Shared expense allocation</h3><p>Allocate a recorded Prism invoice across products. Percentages must total 100%; cent rounding is deterministic. Allocations change product reporting, not combined business costs. All shared invoices are shown regardless of the product filter.</p>${
      (state.sharedCosts || [])
        .map(
          (cost) =>
            `<article class="shared-cost"><h4>${esc(cost.reference)}</h4><p>${esc(cost.supplier)} · ${money(cost.cents)} · ${esc(cost.date)}</p><form data-form="costs/allocate"><input type="hidden" name="id" value="${esc(cost.id)}">${state.products
              .map((p) => {
                const allocation = (state.sharedAllocations || []).find(
                  (a) => a.cost === cost.id && a.product === p.id,
                );
                return `<label>${esc(p.name)} allocation (%)<input name="share_${esc(p.id)}" type="number" min="0" max="100" step="0.01" value="${allocation ? allocation.bps / 100 : 0}"></label>`;
              })
              .join("")}<button>Save allocation</button></form></article>`,
        )
        .join("") ||
      "<p>Record a usage cost owned by Prism itself before allocating it.</p>"
    }</section>`;
  }
  if (page === "Products" || page === "Finance") {
    html += `<section class="panel"><h3>Subscription visibility</h3><p>${esc(state.subscriptions?.coverage || "No lifecycle records available.")}</p><p>Current observed state as of ${esc(state.subscriptions?.asOf || "unavailable")}; independent of historical reporting month.</p><div class="table-scroll"><table><caption>Observed subscription lifecycle by product</caption><thead><tr><th scope="col">Product</th><th scope="col">Paying</th><th scope="col">Trials</th><th scope="col">Cancelling</th><th scope="col">Expired</th><th scope="col">Billing issues</th></tr></thead><tbody>${subscriptionProducts.map((s) => `<tr><th scope="row">${esc(state.products.find((p) => p.id === s.product)?.name || s.product)}</th><td>${s.paying === null ? "Unavailable" : s.paying}</td><td>${s.trials === null ? "Unavailable" : s.trials}</td><td>${s.observed ? s.cancelling : "Unavailable"}</td><td>${s.observed ? s.expired : "Unavailable"}</td><td>${s.observed ? s.billingIssues : "Unavailable"}</td></tr>`).join("")}</tbody></table></div></section>`;
  }
  if (page === "Marketing") {
    const options = state.products
      .filter((p) => !product || p.id === product)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    const contacts = (state.contacts || []).filter(
      (c) => !product || c.product === product,
    );
    html += `<section class="panel"><h3>Email audience</h3><p>Manual contacts and consent records only. No email is sent. Consent labels are your recorded evidence, not verified permission or deliverability.</p><form data-form="audience/contact"><label>Contact product<select name="product">${options}</select></label><label>Contact email<input name="email" type="email" required maxlength="254"></label><label>Contact name<input name="name" maxlength="200"></label><label>Audience tags<input name="tags" maxlength="300" placeholder="launch,beta"></label><label>Initial consent<select name="status" aria-label="Initial consent"><option>pending</option><option>subscribed</option><option>unsubscribed</option></select></label><label>Consent source<input name="source" maxlength="500" placeholder="Form reference or permission record"></label><button>Add audience contact</button></form><p>${contacts.filter((c) => c.status === "subscribed").length} subscribed · ${contacts.filter((c) => c.status === "pending").length} pending · ${contacts.filter((c) => c.status === "unsubscribed").length} unsubscribed</p><label>Segment tag<input id="audience-tag" type="search" placeholder="Exact tag, e.g. beta"></label><label>Consent filter<select id="audience-status" aria-label="Consent filter"><option value="">All consent states</option><option>subscribed</option><option>pending</option><option>unsubscribed</option></select></label><p id="audience-count" role="status"></p>${contacts
      .map(
        (c) =>
          `<article class="audience-contact" data-tags="${esc(c.tags)}" data-consent="${esc(c.status)}"><h4>${esc(c.email)}</h4><p>${esc(c.name)} · ${esc(c.status)} · ${esc(c.tags)}</p><form data-form="audience/consent"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>New consent status<select name="status" aria-label="New consent status">${["pending", "subscribed", "unsubscribed"].map((status) => `<option ${status === c.status ? "selected" : ""}>${status}</option>`).join("")}</select></label><label>New consent source<input name="source" maxlength="500"></label><button>Record consent change</button></form><details><summary>Consent history</summary>${(
            state.consentEvents || []
          )
            .filter((e) => e.contact === c.id)
            .map(
              (e) =>
                `<p>${esc(e.status)} · ${esc(e.source || "No source recorded")} · ${esc(e.created)}</p>`,
            )
            .join("")}</details></article>`,
      )
      .join("")}</section>`;
    html += `<section class="panel"><h3>Email templates</h3><p>Plain-text subject/body templates create local drafts in the content approval workflow. Templates have no recipients and cannot send messages.</p><form data-form="audience/template"><label>Template product<select name="product">${options}</select></label><label>Email template name<input name="name" maxlength="200" required></label><label>Email subject<input name="subject" maxlength="200" required></label><label>Email template body<textarea name="body" maxlength="4000" required></textarea></label><button>Save email template</button></form>${(
      state.emailTemplates || []
    )
      .filter((t) => !product || t.product === product)
      .map(
        (t) =>
          `<article class="email-template"><h4>${esc(t.name)}</h4><p>${esc(t.subject)}</p><p class="content-copy">${esc(t.body)}</p><form data-form="audience/draft"><input type="hidden" name="id" value="${esc(t.id)}"><input type="hidden" name="product" value="${esc(t.product)}"><button>Create email draft</button></form></article>`,
      )
      .join("")}</section>`;
  }
  if (page === "Marketing") {
    html += `<section class="panel"><h3>Campaign assets</h3><p>Attach existing Studio images from the same product. This organizes creative material; it does not publish it.</p>${state.campaigns
      .filter((c) => !product || c.product === product)
      .map(
        (c) =>
          `<article class="campaign-asset"><h4>${esc(c.name)}</h4><form data-form="campaign-asset"><input type="hidden" name="campaign" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Campaign image<select name="asset" aria-label="Campaign image">${(
            state.assets || []
          )
            .filter((a) => a.product === c.product)
            .map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`)
            .join(
              "",
            )}</select></label><button ${(state.assets || []).some((a) => a.product === c.product) ? "" : "disabled"}>Attach image</button></form><ul>${
            (state.campaignAssets || [])
              .filter((link) => link.campaign === c.id)
              .map((link) => {
                const asset = (state.assets || []).find(
                  (a) => a.id === link.asset,
                );
                return `<li>${esc(asset?.name || "Unavailable asset")}</li>`;
              })
              .join("") || "<li>No images attached.</li>"
          }</ul></article>`,
      )
      .join("")}</section>`;
  }
  $("content").innerHTML = html;
  document.querySelectorAll("[data-revision]").forEach(
    (button) =>
      (button.onclick = async () => {
        try {
          const result = await api(
            "content-revision?id=" +
              encodeURIComponent(button.dataset.revision) +
              "&product=" +
              encodeURIComponent(button.dataset.owner),
          );
          $("revision-output").textContent = JSON.stringify(result, null, 2);
          $("revision-dialog").showModal();
        } catch (e) {
          $("status").textContent = e.message;
        }
      }),
  );
  document.querySelectorAll("[data-move-scene]").forEach(
    (button) =>
      (button.onclick = async () => {
        try {
          await api("studio/move-scene", {
            id: button.dataset.moveScene,
            product: button.dataset.owner,
            direction: button.dataset.direction,
          });
          await load();
        } catch (e) {
          $("status").textContent = e.message;
        }
      }),
  );

  if ($("audience-tag")) {
    const filter = () => {
      const tag = $("audience-tag").value.trim().toLowerCase(),
        status = $("audience-status").value;
      let count = 0;
      document.querySelectorAll(".audience-contact").forEach((item) => {
        item.hidden = !!(
          (tag && !item.dataset.tags.split(",").includes(tag)) ||
          (status && item.dataset.consent !== status)
        );
        if (!item.hidden) count++;
      });
      $("audience-count").textContent =
        count + " matching contacts; no delivery is scheduled.";
    };
    $("audience-tag").oninput = filter;
    $("audience-status").onchange = filter;
    filter();
  }

  if ($("chart-form"))
    $("chart-form").onsubmit = (e) => {
      e.preventDefault();
      const values = new FormData(e.target);
      chartGrain = values.get("grain");
      chartRange = values.get("range");
      chartStart = values.get("start");
      chartEnd = values.get("end");
      render();
    };

  if ($("asset-upload"))
    $("asset-upload").onsubmit = async (e) => {
      e.preventDefault();
      const values = new FormData(e.target),
        file = values.get("file");
      if (file.size > 2 * 1024 * 1024) {
        $("asset-status").textContent = "Image exceeds 2 MiB.";
        return;
      }
      try {
        $("asset-status").textContent = "Validating image…";
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        await api("assets/upload", {
          product: values.get("product"),
          name: values.get("name"),
          tags: values.get("tags"),
          base64,
        });
        await load();
      } catch (e) {
        $("asset-status").textContent = e.message;
      }
    };
  if ($("asset-search"))
    $("asset-search").oninput = (e) =>
      document
        .querySelectorAll(".asset-item")
        .forEach(
          (item) =>
            (item.hidden = !item.dataset.assetText.includes(
              e.target.value.toLowerCase(),
            )),
        );

  if ($("cost-report"))
    $("cost-report").onclick = async () => {
      try {
        $("cost-output").textContent = JSON.stringify(
          await api(
            "costs?month=" +
              encodeURIComponent(month) +
              "&product=" +
              encodeURIComponent(product),
          ),
          null,
          2,
        );
      } catch (e) {
        $("cost-output").textContent = e.message;
      }
    };

  if ($("feedback-filter"))
    $("feedback-filter").onchange = (e) =>
      document.querySelectorAll(".feedback-item").forEach((item) => {
        const choice = e.target.value;
        item.hidden = !(
          choice === "all" ||
          (choice === "open" && item.dataset.feedbackStatus !== "resolved") ||
          (choice === "resolved" &&
            item.dataset.feedbackStatus === "resolved") ||
          (choice === "urgent" &&
            item.dataset.feedbackPriority === "urgent" &&
            item.dataset.feedbackStatus !== "resolved")
        );
      });

  document.querySelectorAll("[data-export]").forEach(
    (button) =>
      (button.onclick = async () => {
        try {
          const result = await api("studio/export", {
            id: button.dataset.export,
            product: button.dataset.owner,
          });
          const url = URL.createObjectURL(
            new Blob([JSON.stringify(result, null, 2)], {
              type: "application/json",
            }),
          );
          const link = document.createElement("a");
          link.href = url;
          link.download = "prism-storyboard.json";
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (e) {
          $("status").textContent = e.message;
        }
      }),
  );

  if ($("profit-report"))
    $("profit-report").onclick = async () => {
      try {
        $("profit-output").textContent = JSON.stringify(
          await api(
            "financials?month=" +
              encodeURIComponent(month) +
              "&product=" +
              encodeURIComponent(product),
          ),
          null,
          2,
        );
      } catch (e) {
        $("profit-output").textContent = e.message;
      }
    };

  if ($("provider-report"))
    $("provider-report").onclick = async () => {
      try {
        const r = await api(
          "report?month=" +
            encodeURIComponent(month) +
            "&product=" +
            encodeURIComponent(product),
        );
        $("report-output").textContent = JSON.stringify(r, null, 2);
      } catch (e) {
        $("report-output").textContent = e.message;
      }
    };
  if ($("rc-form"))
    $("rc-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api(
          "integrations/revenuecat",
          Object.fromEntries(new FormData(e.target)),
        );
        $("rc-result").textContent =
          "Webhook path: " +
          r.webhook +
          " — configure this path under your HTTPS origin in RevenueCat.";
        e.target.reset();
      } catch (e) {
        $("rc-result").textContent = e.message;
      }
    };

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
    .querySelectorAll("form[data-form]")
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
            if (f.dataset.form === "campaign-brief")
              data.budget = data.budget === "" ? null : Number(data.budget);
            if (f.dataset.form === "content-status" && data.scheduled)
              data.scheduled += ":00Z";
            if (f.dataset.form === "costs/usage")
              data.units = data.units === "" ? null : Number(data.units);
            if (f.dataset.form === "costs/allocate") {
              data.shares = Object.entries(data)
                .filter(
                  ([key, value]) =>
                    key.startsWith("share_") && Number(value) > 0,
                )
                .map(([key, value]) => ({
                  product: key.slice(6),
                  bps: Math.round(Number(value) * 100),
                }));
              for (const key of Object.keys(data))
                if (key.startsWith("share_")) delete data[key];
            }
            if (data.events) data.events = JSON.parse(data.events);
            for (const key of ["gross", "refunds", "cents", "fees", "duration"])
              if (key in data) data[key] = Number(data[key]);
            await api(f.dataset.form, data);
            await load();
            $("status").textContent =
              "Local records loaded · " +
              (f.dataset.form === "studio/project"
                ? "Script saved"
                : "Changes saved");
          } catch (e) {
            $("status").textContent = e.message;
          }
        }),
    );
}
render();

$("account-form").onsubmit = async (e) => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(e.target));
  try {
    const r = await api("auth/" + v.action, v);
    if (r.recovery) {
      $("recovery-result").textContent =
        "Save this recovery code in your password manager; it is shown once: " +
        r.recovery;
    } else {
      $("account").hidden = true;
      await load();
    }
    e.target.reset();
  } catch (e) {
    $("recovery-result").textContent = e.message;
  }
};
fetch("/api/config")
  .then((r) => r.json())
  .then((config) => {
    hosted = config.hosted;
    if (hosted) {
      $("account").hidden = false;
      load();
    }
  });

function search() {
  const results = searchRecords(
    state,
    $("search-query").value,
    $("product").value,
  );
  $("search-summary").textContent =
    $("search-query").value.trim().length < 2
      ? "Enter at least two characters."
      : results.length
        ? `${results.length} results (up to 30 shown)`
        : "No matching saved records.";
  $("search-results").replaceChildren();
  for (const result of results) {
    const button = document.createElement("button");
    button.className = "search-result";
    button.textContent =
      result.title +
      " · " +
      result.type +
      " · " +
      (state.products.find((p) => p.id === result.product)?.name || "Product");
    button.onclick = () => {
      $("search-dialog").close();
      $("product").value = result.product;
      page = result.page;
      render();
      const heading = [
        ...document.querySelectorAll("#content h3,#content h4"),
      ].find((h) => h.textContent === result.title);
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
        heading.scrollIntoView({ block: "center", behavior: "instant" });
      } else {
        $("content").tabIndex = -1;
        $("content").focus();
      }
    };
    $("search-results").append(button);
  }
}
$("open-search").onclick = () => {
  $("search-query").value = "";
  search();
  $("search-dialog").showModal();
  $("search-query").focus();
};
$("search-query").oninput = search;
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!$("search-dialog").open) $("open-search").click();
  }
});

let aiConversation = "";
$("open-ai").onclick = () => {
  $("ai-panel").hidden = !$("ai-panel").hidden;
  if (!$("ai-panel").hidden) {
    renderAI();
    $("ai-panel").scrollIntoView({ block: "start" });
  }
};
function renderAI() {
  const data = state.ai || {
    enabled: false,
    conversations: [],
    messages: [],
    usage: [],
  };
  const product = $("product").value;
  const conversations = data.conversations.filter(
    (c) => !product || c.product === product,
  );
  const current = conversations.find((c) => c.id === aiConversation);
  $("ai-panel").innerHTML =
    `<h2 id="ai-heading">Prism AI</h2><p>${data.enabled ? "Configured model: " + esc(data.model) + ". Sending may incur API charges." : "AI provider not configured. Conversations and notes are saved locally; no AI response will be generated."}</p><p>Only conversation text and its product name are sent. No financial records, credentials or external tools are available to the assistant. Replies are AI-generated and may be inaccurate.</p><form id="ai-create"><label>Conversation product<select name="product"><option value="">All Products</option>${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>Conversation title<input name="title" maxlength="200" required></label><button>Create conversation</button></form><label>Open conversation<select id="ai-conversation" aria-label="Open conversation"><option value="">Choose a conversation</option>${conversations.map((c) => `<option value="${esc(c.id)}" ${c.id === aiConversation ? "selected" : ""}>${esc(c.title)}</option>`).join("")}</select></label>${
      current
        ? `<h3>${esc(current.title)}</h3>${data.messages
            .filter((m) => m.conversation === current.id)
            .map(
              (m) =>
                `<article><h4>${m.role === "assistant" ? "Prism AI · generated reply" : "You · saved note/message"}</h4><p class="content-copy">${esc(m.body)}</p></article>`,
            )
            .join(
              "",
            )}<form id="ai-message"><label>Message<textarea name="body" maxlength="3000" required></textarea></label><label><input name="authorize" type="checkbox">Authorize sending conversation text to the configured provider; API charges may apply</label><button name="action" value="note">Save local note</button><button name="action" value="ask" ${!data.enabled ? "disabled" : ""}>Ask Prism AI</button></form>`
        : ""
    }<h3>Recent usage</h3>${
      data.usage
        .slice(0, 10)
        .map(
          (u) =>
            `<p>${esc(u.model)} · ${esc(u.status)} · ${u.input_tokens ?? "unknown"} input / ${u.output_tokens ?? "unknown"} output tokens · $${(u.cost_micro_usd / 1000000).toFixed(6)} ${u.status !== "completed" ? "reserved estimate" : ""}</p>`,
        )
        .join("") || "<p>No provider requests recorded.</p>"
    }<p id="ai-status" role="status"></p>`;
  $("ai-create").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const result = await api(
        "ai/conversation",
        Object.fromEntries(new FormData(e.target)),
      );
      aiConversation = result.id;
      await load();
    } catch (e) {
      $("ai-status").textContent = e.message;
    }
  };
  $("ai-conversation").onchange = (e) => {
    aiConversation = e.target.value;
    renderAI();
  };
  if ($("ai-message"))
    $("ai-message").onsubmit = async (e) => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(e.target));
      try {
        $("ai-status").textContent = "Saving/requesting…";
        const action = e.submitter.value;
        await api("ai/" + action, {
          id: current.id,
          product: current.product || "",
          body: values.body,
          authorize: values.authorize === "on",
        });
        await load();
      } catch (e) {
        $("ai-status").textContent =
          e.message + " Provider calls are never retried automatically.";
      }
    };
}

$("open-settings").onclick = () => {
  const form = $("settings-form"),
    preferences = state.settings || {
      theme: "system",
      marketing: true,
      activity: true,
      compact: false,
      warning: true,
      critical: true,
      info: true,
    };
  for (const [key, value] of Object.entries(preferences)) {
    const input = form.elements.namedItem(key);
    if (!input) continue;
    if (input.type === "checkbox") input.checked = value;
    else input.value = value;
  }
  $("settings-status").textContent = "";
  $("settings-dialog").showModal();
};
$("settings-form").onsubmit = async (e) => {
  e.preventDefault();
  const values = new FormData(e.target),
    preferences = { theme: values.get("theme") };
  for (const key of [
    "marketing",
    "activity",
    "compact",
    "warning",
    "critical",
    "info",
  ])
    preferences[key] = values.has(key);
  try {
    await api("settings", preferences);
    await load();
    $("settings-status").textContent = "Workspace settings saved.";
  } catch (e) {
    $("settings-status").textContent = e.message;
  }
};
function notificationHistory() {
  const product = $("product").value;
  const rows = (state.notifications || []).filter(
    (n) => !product || n.product === product,
  );
  $("notification-history").innerHTML =
    rows
      .map(
        (n) =>
          `<article class="notification-item"><h3>${esc(n.title)}</h3><p>${esc(state.products.find((p) => p.id === n.product)?.name || "Product")} · ${esc(n.severity)} · ${n.active ? "Active" : "Resolved"} · ${n.dismissed ? "Dismissed" : n.read ? "Read" : "Unread"}</p><p>${esc(n.updated)}</p><button data-notification="${esc(n.key)}" data-product="${esc(n.product)}" data-action="${n.read ? "unread" : "read"}">${n.read ? "Mark unread" : "Mark read"}</button>${!n.dismissed ? `<button data-notification="${esc(n.key)}" data-product="${esc(n.product)}" data-action="dismiss">Dismiss alert</button>` : ""}</article>`,
      )
      .join("") || "<p>No notification history for this product.</p>";
  $("notification-history")
    .querySelectorAll("[data-notification]")
    .forEach(
      (button) =>
        (button.onclick = async () => {
          try {
            await api("notifications", {
              key: button.dataset.notification,
              product: button.dataset.product,
              action: button.dataset.action,
            });
            await load();
            notificationHistory();
            $("notification-status").textContent = "Notification updated.";
          } catch (e) {
            $("notification-status").textContent = e.message;
          }
        }),
    );
}
$("open-notifications").onclick = () => {
  notificationHistory();
  $("notification-dialog").showModal();
};

function revenueChart(entries, product, month) {
  let report, error;
  try {
    let range = monthRange(month);
    if (chartRange === "year")
      range = {
        start: month.slice(0, 4) + "-01-01",
        end: month.slice(0, 4) + "-12-31",
      };
    if (chartRange === "custom") range = { start: chartStart, end: chartEnd };
    report = revenueReport(entries, { product, ...range, grain: chartGrain });
  } catch (e) {
    error = e.message;
  }
  const controls = `<form id="chart-form"><label>Chart granularity<select name="grain" aria-label="Chart granularity">${["daily", "weekly", "monthly", "annual"].map((value) => `<option ${value === chartGrain ? "selected" : ""}>${value}</option>`).join("")}</select></label><label>Chart date range<select name="range" aria-label="Chart date range">${[
    ["month", "Reporting month"],
    ["year", "Reporting year"],
    ["custom", "Custom range"],
  ]
    .map(
      ([value, label]) =>
        `<option value="${value}" ${value === chartRange ? "selected" : ""}>${label}</option>`,
    )
    .join(
      "",
    )}</select></label><label>Chart start<input name="start" type="date" value="${esc(chartStart)}"></label><label>Chart end<input name="end" type="date" value="${esc(chartEnd)}"></label><button>Apply chart range</button></form>`;
  if (error)
    return `<section class="panel"><h3>Revenue performance</h3>${controls}<p role="alert">${esc(error)}</p></section>`;
  const max = Math.max(1, ...report.buckets.map((b) => b.cents ?? 0)),
    width = 900 / report.buckets.length;
  return `<section class="panel"><h3>Revenue performance</h3>${controls}<p>${esc(report.start)} to ${esc(report.end)} · ${esc(chartGrain)} · ${esc(report.coverage)}</p><p id="revenue-range-total">Selected recorded revenue: ${report.total === null ? "Unavailable" : money(report.total)}</p><p>Previous ${esc(report.previousStart)} to ${esc(report.previousEnd)}: ${report.previousTotal === null ? "Unavailable" : money(report.previousTotal)} · Change: ${report.change === null ? "Unavailable" : money(report.change)}${report.percent === null ? "" : " (" + report.percent.toFixed(1) + "%)"}</p><p>Chart controls affect this chart only; metric cards and finance forms still use the reporting month.</p><svg viewBox="0 0 900 190" role="img" aria-label="Recorded revenue performance chart">${report.buckets
    .map((b, i) => {
      const height = ((b.cents ?? 0) / max) * 150;
      return b.cents === null
        ? ""
        : `<rect x="${i * width + width * 0.1}" y="${170 - height}" width="${width * 0.8}" height="${Math.max(height, 2)}" fill="#388776" tabindex="0" aria-label="${esc(b.label)}: ${money(b.cents)}"><title>${esc(b.label)}: ${money(b.cents)} · ${b.records} records</title></rect>`;
    })
    .join(
      "",
    )}</svg><details><summary>Accessible chart data</summary><div class="table-scroll"><table><caption>Revenue buckets for selected chart period</caption><thead><tr><th scope="col">Period (UTC)</th><th scope="col">Recorded revenue</th></tr></thead><tbody>${report.buckets.map((b) => `<tr><th scope="row">${esc(b.label)}</th><td>${b.cents === null ? "Unavailable" : money(b.cents)}</td></tr>`).join("")}</tbody></table></div></details></section>`;
}
