import { bindStatement } from "./statements.js";
import { connections, activityPanels, otherServices } from "./connections.js";
document.addEventListener(
  "error",
  (event) => {
    if (event.target.matches?.(".badge img")) event.target.remove();
  },
  true,
);
import {
  route,
  locationBar,
  selectProject,
  bindWorkspace,
  headquarters,
  marketingSummary,
  unavailable,
  connection,
  status as chip,
  filterList,
} from "./workspace.js";
import { monthRange, revenueReport } from "./reporting.js";
let chartGrain = "daily",
  chartRange = "month",
  chartStart = "",
  chartEnd = "";
import { searchRecords, compareProducts } from "./discovery.js";
let hosted = false;
let token = "",
  state = { products: [], entries: [], campaigns: [] },
  // Revenue, costs and profit for one month, from the profit statement.
  summary = null,
  page = "Home";
const $ = (id) => document.getElementById(id);
import {
  editor,
  sortable,
  esc,
  icon,
  badge,
  lineChart,
  reportView,
} from "./ui.js";
const metricMoney = (cents) => money(cents).replace(/\.00$/, "");
const money = (n) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    n / 100,
  );
$("month").value = new Date().toISOString().slice(0, 7);
// Match pending values first, even after another save failed in this form.
const pending_records = new Map();
const record_prefix = "prism:record:";
const in_storage = (use) => {
  try {
    return use(sessionStorage);
  } catch {
    // Browser storage may be blocked. The page itself still remembers.
    return null;
  }
};
// The server reads 300, $300.00 and " 300 " as one amount, and an empty field as
// one that was not sent, so they match here too.
function same_value([name, value]) {
  const text = String(value).trim();
  const plain = text.replace(/[$€£\s,]/g, "").replace(/^\+/, "");
  return name === "amount" && /^\d+(\.\d{1,2})?$/.test(plain)
    ? [name, Math.round(Number(plain) * 100)]
    : [name, text];
}
async function record_reference(path, body, form) {
  const fields = Object.entries(body)
    .map(same_value)
    .filter(([, value]) => value !== "")
    .sort(([a], [b]) => a.localeCompare(b));
  const data = new TextEncoder().encode(
    JSON.stringify([state.recordWorkspace, path, fields]),
  );
  const digest = await crypto.subtle.digest("SHA-256", data);
  const key =
    record_prefix +
    [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  const id =
    pending_records.get(key) ??
    in_storage((storage) => storage.getItem(key)) ??
    form.tries?.at(-1) ??
    crypto.randomUUID();
  // The server checks every try, as one with other values may be stored.
  (form.tries ??= []).push(id);
  pending_records.set(key, id);
  in_storage((storage) => storage.setItem(key, id));
  return { key, id };
}
function forget_record(key) {
  pending_records.delete(key);
  in_storage((storage) => storage.removeItem(key));
}
// Values changed between tries share one reference, so all of them are settled.
function record_confirmed(id) {
  const stored = in_storage((storage) =>
    Object.entries(storage).filter(([key]) => key.startsWith(record_prefix)),
  );
  for (const [key, pending] of [...pending_records, ...(stored ?? [])])
    if (pending === id) forget_record(key);
}

async function api(path, body, form) {
  const reference =
    form && (path === "entries" || path === "action/record-add")
      ? await record_reference(path, body, form)
      : null;
  if (reference) body = { ...body, form: reference.id, earlier: form.tries };
  const r = await fetch("/api/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": body instanceof File ? body.type : "application/json",
    },
    body: body instanceof File ? body : body && JSON.stringify(body),
  });
  // Drop all cached records, open dialogs and pending UI work on expiry.
  // Only reset an unlocked page. Hosted mode probes state before sign-in.
  // Supplementary reports leave this decision to the workspace state request.
  if (r.status === 401 && $("login").hidden && !path.startsWith("view?")) {
    document.body.hidden = true;
    location.reload();
    throw Error("Session expired. Unlock the workspace again.");
  }
  if (r.status === 403)
    throw Error(
      "This action requires permission. Check your account or provider access.",
    );
  if (r.status === 429)
    throw Error("Request limit reached. Wait before retrying.");
  if (!r.ok) {
    const detail = /^(view|action|publish-file|entries)\b/.test(path)
      ? await r.json().catch(() => null)
      : null;
    // The reference belongs to a record with other values, so these need a new one.
    if (reference && /^This form was already/.test(detail?.error))
      forget_record(reference.key);
    throw Error(
      detail?.error || "Unable to save or load. Verify your token and input.",
    );
  }
  const result = await r.json();
  if (reference) record_confirmed(reference.id);
  return result;
}
async function load(initial) {
  try {
    const opening = !$("login").hidden;
    document.body.classList.add("loading");
    $("content").setAttribute("aria-busy", "true");
    // Everything here is drawn again, so nothing may be typed or chosen now.
    // It would be lost, and a record could be filed under another product.
    $("content").inert = true;
    $("status").textContent = "Loading workspace…";
    const month = $("month").value;
    [state, summary] = await Promise.all([
      initial ?? api("state"),
      // Shown as unavailable when it fails, so the records still open.
      api("performance?month=" + encodeURIComponent(month)).catch(() => null),
    ]);
    // A month requested before this load could hold figures from before a save.
    fetching = null;
    $("status").classList.remove("message");
    $("account").hidden = true;
    $("login").hidden = true;
    const selected = $("product").value;
    $("product").innerHTML =
      '<option value="">All Products</option>' +
      state.products
        .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
        .join("");
    $("product").value = selected;
    $("status").textContent =
      `Local records loaded · ${(state.integrations || []).length} GitHub repositories configured · Subscription coverage: observed webhooks only`;
    if (opening) restore();
    else render();
    return true;
  } catch (e) {
    $("status").classList.add("message");
    $("status").textContent = e.message;
  } finally {
    document.body.classList.remove("loading");
    $("content").removeAttribute("aria-busy");
    $("content").inert = false;
  }
}
// The summary figures belong to one month, so another month is fetched when it is
// first shown. A failure leaves them unavailable and says why. Only the figures
// are redrawn, so a form being filled in or an open dialog stays as it is.
let fetching;
async function show_month(month) {
  if (fetching?.month === month) return;
  const request = { month };
  fetching = request;
  let next, failure;
  try {
    next = await api("performance?month=" + encodeURIComponent(month));
  } catch (e) {
    // Sales cover every month, so those already loaded still hold.
    next = { month, rows: [], sales: summary?.sales ?? null, failed: true };
    failure = e.message;
  }
  // Another month was chosen or the records were reloaded, so this is out of date.
  if (fetching !== request) return;
  fetching = null;
  summary = next;
  if (failure) {
    $("status").classList.add("message");
    $("status").textContent = failure;
  }
  render({ figures_only: true });
}
function swap_figures(html) {
  const fresh = document.createElement("template");
  fresh.innerHTML = html;
  for (const old of document.querySelectorAll("#content [data-figures]")) {
    const next = fresh.content.querySelector(
      `[data-figures="${CSS.escape(old.dataset.figures)}"]`,
    );
    if (next) old.innerHTML = next.innerHTML;
  }
}
$("logout").onclick = async () => {
  try {
    await api(hosted ? "auth/logout" : "logout", {});
    location.replace(location.pathname);
  } catch (error) {
    $("status").classList.add("message");
    $("status").textContent = error.message;
  }
};
$("login").onclick = async () => {
  if (hosted) {
    $("account").hidden = false;
    return;
  }
  try {
    document.body.classList.add("loading");
    const initial = await api("state");
    await load(initial);
    return;
  } catch {
    document.body.classList.remove("loading");
    /* No valid local session: request the workspace key. */
  }
  token = prompt("Enter your workspace access key") || "";
  try {
    await api("session", {});
    token = "";
    await load();
  } catch (e) {
    $("status").classList.add("message");
    $("status").textContent = e.message;
    token = "";
  }
};
let temporaryTheme;
$("theme").onclick = () =>
  (temporaryTheme = document.body.classList.toggle("dark"));
$("product").onchange = () => {
  render();
};
$("month").onchange = () => {
  if (!$("month").value)
    $("month").value = new Date().toISOString().slice(0, 7);
  render();
};
const pages = ["Home", "Marketing", "Products", "Intelligence", "Finance"];
let view = "",
  restoring = false;
const lastView = new Map();
function restore() {
  const target = route(state, pages, sections);
  restoring = true;
  try {
    for (const dialog of document.querySelectorAll("dialog[open]"))
      dialog.close();
    $("product").value = target.product;
    if (target.month) $("month").value = target.month;
    go(target.page, target.view);
    if (target.missing) {
      $("status").classList.add("message");
      $("status").textContent = "Product unavailable. Showing all products.";
    }
  } finally {
    restoring = false;
  }
}
window.addEventListener("popstate", () => {
  if ($("login").hidden) restore();
});

const sections = {
  Products: [
    "Overview",
    "Analytics",
    "Subscriptions",
    "Marketing",
    "Development",
    "Product health",
    "Feedback",
    "Infrastructure",
    "Profitability",
  ],
  Finance: [
    "Overview",
    "Subscriptions",
    "Revenue",
    "Expenses",
    "Recurring expenses",
    "Operating costs",
    "Budgets",
    "Shared allocation",
    "Financial reports",
    "Profitability",
    "Planning",
    "Records & imports",
    "Reconciliation",
  ],
  Marketing: [
    "Overview",
    "Marketing Studio",
    "Campaigns",
    "Content calendar",
    "Social media",
    "Email marketing",
    "Audience",
    "Marketing Analytics",
  ],
  Intelligence: [
    "Business analytics",
    "Goals",
    "Briefings",
    "Application health",
    "Errors & crashes",
    "Performance",
    "AI debugging",
    "Development",
    "Research & competitors",
    "Growth experiments",
    "User behavior",
    "Product comparison",
    "Customer feedback",
  ],
  Studio: [
    "Creative projects",
    "Video production",
    "Image generation",
    "Brand kits",
    "Asset library",
    "Scripts & storyboards",
  ],
  Integrations: ["Directory", "Accounts", "RevenueCat", "GitHub", "Firebase"],
};
// Server-calculated reports by workspace tab.
const reports = {
  Products: {
    Analytics: "behavior",
    Subscriptions: "subscriptions",
    Development: "releases",
    "Product health": "health",
    Feedback: "feedback",
    Marketing: "marketing",
    Profitability: "finance-profit",
  },
  Marketing: {
    "Marketing Analytics": "marketing",
    "Email marketing": "email",
    Audience: "contacts",
    "Social media": "publishing",
  },
  Intelligence: {
    Goals: "goals",
    Briefings: "briefings",
    "User behavior": "behavior",
    "Product comparison": "comparison",
    "Application health": "health",
    Development: "releases",
    "Customer feedback": "feedback",
  },
  Finance: {
    Subscriptions: "subscriptions",
    Profitability: "finance-profit",
    Planning: "finance-planning",
    "Records & imports": "finance-records",
    Reconciliation: "finance-bank",
  },
};
const reportNames = {
  "finance-profit": "Profitability",
  "finance-planning": "Forecasts and scenarios",
  "finance-records": "Records, budgets and imports",
  "finance-bank": "Bank and payout reconciliation",
  subscriptions: "Subscription intelligence",
  email: "Email",
  contacts: "Contacts",
  goals: "Business goals",
  briefings: "Executive briefings",
  publishing: "Publishing",
  marketing: "Campaign performance and attribution",
  behavior: "User behavior and acquisition",
  releases: "Releases and blockers",
  health: "Observed health signals",
  feedback: "Feedback trends",
  comparison: "Product comparison",
};
// On these tabs the report leads and the tools to manage records follow.
const leading = new Set([
  "Feedback",
  "Customer feedback",
  "Development",
  "Application health",
  "Marketing Analytics",
  "Email marketing",
  "Social media",
]);
// Every record shows its text, and the first ones their forms as well. The
// browser needs many seconds for thousands of forms, so others open on demand.
const held = new Map();
function tools(i, text, draw) {
  if (i < 40) return draw();
  const key = String(held.size);
  held.set(key, draw);
  return `<button type="button" class="quiet" data-tools="${key}">${text}</button>`;
}
function reportPanels(product, lead) {
  if (page === "Products" && !product)
    return lead
      ? ""
      : `<section class="panel" data-view="Profitability"><h3>${reportNames["finance-profit"]}</h3><p>Choose a product to open this report.</p></section>`;
  return Object.entries(reports[page] || {})
    .filter(([tab]) => leading.has(tab) === lead)
    .map(
      ([tab, name]) =>
        `<section class="panel insight" data-view="${esc(tab)}" data-insight="${name}"><h3>${reportNames[name]}</h3><div class="insight-output">Loading report…</div></section>`,
    )
    .join("");
}
function go(next, tab = lastView.get(next) || "") {
  if (next === "Marketing" && tab === "Marketing Studio") return go("Studio");
  page = next;
  view = tab;
  document.body.classList.remove("more");

  render();
  window.scrollTo(0, 0);
}
const navButton = (n, id = "", label = n) =>
  `<button ${id ? 'id="' + id + '"' : 'data-page="' + n + '"'} title="${label}" aria-label="${label}">${icon(n)}<span>${label === "Overview" ? label : n}</span></button>`;
$("nav").innerHTML = pages
  .map((n) =>
    n === "Products"
      ? `<div class="product-nav">${navButton(n)}<button id="apps-toggle" aria-expanded="true" aria-controls="apps" aria-label="Show or hide application shortcuts">⌄</button></div><div id="apps"></div>`
      : navButton(n, "", n === "Home" ? "Overview" : n),
  )
  .join("");
$("apps-toggle").onclick = () => {
  $("apps").hidden = !$("apps").hidden;
  $("apps-toggle").setAttribute("aria-expanded", String(!$("apps").hidden));
};
$("utilities").innerHTML =
  navButton("Integrations") +
  navButton("Notifications", "open-notifications") +
  navButton("Settings", "open-settings");
$("bottom").innerHTML = [
  "Home",
  "Marketing",
  "Products",
  "Intelligence",
  "More",
]
  .map((n) => navButton(n))
  .join("");
for (const id of ["nav", "utilities", "bottom"])
  $(id).onclick = (e) => {
    const n = e.target.closest("button")?.dataset.page;
    if (n === "More") toggleNavigation();
    else if (n) go(n);
  };
for (const [id, name] of Object.entries({
  rail: "Rail",
  theme: "Theme",
  logout: "Lock",
  bell: "Notifications",
  "open-search": "Search",
}))
  $(id).innerHTML = icon(name);

$("open-search").innerHTML +=
  '<span>Search</span><kbd aria-hidden="true"></kbd>';
function toggleNavigation() {
  const small = matchMedia("(max-width:950px)").matches;
  const expanded = document.body.classList.toggle(small ? "more" : "rail");
  $("rail").setAttribute("aria-expanded", String(small ? expanded : !expanded));
  if (small && expanded) $("nav").querySelector("button").focus();
  if (!small)
    try {
      localStorage.setItem("prism-rail", String(expanded));
    } catch {
      /* Optional preference. */
    }
}
$("rail").onclick = toggleNavigation;
$("bell").onclick = () => $("open-notifications").click();
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
    if (document.body.classList.contains("more")) {
      document.body.classList.remove("more");
      $("rail").focus();
    }
  }
});
function shell() {
  const selected = $("product").value,
    app = state.products.find((p) => p.id === selected);
  const h = new Date().getHours(),
    raw = state.profile?.split(/[._+-]/)[0] || "",
    name = raw.charAt(0).toUpperCase() + raw.slice(1);
  document.body.classList.toggle("hq", page === "Products" && !!app);
  document.body.dataset.workspace = page;
  $("avatar").textContent = name[0] || "P";
  $("profile").innerHTML =
    esc(name || "Prism") +
    "<small>" +
    (hosted ? "Business" : "Local") +
    " workspace</small>";
  document.body.classList.toggle("overview", page === "Home");
  $("crumb").textContent =
    "Workspace / " + (page === "Home" ? "Overview" : page);
  const month = $("month").value;
  $("period-label").textContent =
    month === new Date().toISOString().slice(0, 7)
      ? "This month"
      : new Date(month + "-01T00:00:00Z").toLocaleDateString("en-US", {
          month: "short",
          year: "numeric",
          timeZone: "UTC",
        });
  const title = $("title");
  title.textContent =
    page === "Home"
      ? "Good " +
        (h < 12 ? "morning" : h < 18 ? "afternoon" : "evening") +
        (name ? ", " + name : "") +
        "."
      : page === "Studio"
        ? "Marketing Studio"
        : page;
  if (page === "Products" && app) {
    title.textContent = app.name;
    title.insertAdjacentHTML("afterbegin", badge(app));
  }
  $("subtitle").textContent =
    page === "Home"
      ? "Here's what's happening across your business."
      : page === "Products" && app
        ? "Product headquarters"
        : "";
  const news =
    page === "Home" &&
    (state.notifications || [])
      .filter(
        (n) =>
          n.key.startsWith("briefing:") &&
          n.active &&
          !n.read &&
          !n.dismissed &&
          (!$("product").value || n.product === $("product").value),
      )
      .sort((a, b) => b.updated.localeCompare(a.updated))[0];
  $("briefing").hidden = !news;
  if (news) {
    $("briefing").innerHTML =
      `<span class="status accent">Unread</span><span>${esc(news.title)}</span><b>Read it →</b>`;
    $("briefing").onclick = () => {
      opening = { briefings: { id: news.key.slice(9) } };
      go("Intelligence", "Briefings");
    };
  }
  $("apps").innerHTML = state.products
    .map(
      (p) =>
        `<button title="Headquarters for ${esc(p.name)}" class="${page === "Products" && selected === p.id ? "active" : ""}" data-app="${esc(p.id)}">${badge(p)}${esc(p.name)}</button>`,
    )
    .join("");
  $("apps").onclick = (e) => {
    const b = e.target.closest("button");
    if (b) {
      $("product").value = b.dataset.app;
      go("Products", "Overview");
    }
  };
  const unread = (state.notifications || []).filter(
    (n) =>
      n.active &&
      !n.dismissed &&
      !n.read &&
      state.settings?.[n.severity] !== false &&
      (!selected || selected === n.product),
  ).length;
  $("bell").classList.toggle("unread", !!unread);
  $("open-notifications").setAttribute(
    "aria-label",
    "Notifications" + (unread ? " · " + unread : ""),
  );
  document.querySelectorAll("[data-page]").forEach((b) => {
    b.classList.toggle(
      "active",
      (page === "Studio" ? "Marketing" : page) === b.dataset.page,
    );
    if ((page === "Studio" ? "Marketing" : page) === b.dataset.page)
      b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
}
function reveal(node) {
  const project = node.closest(".creative-project");
  if (project) {
    const picker = document.querySelector(".project-toolbar select");
    picker.selectedIndex = [
      ...document.querySelectorAll(".creative-project"),
    ].indexOf(project);
    picker.onchange();
  }
  const panel = node.closest("#content > section");
  if (panel?.dataset.view) {
    view = panel.dataset.view.split("|")[0];
    showView();
  }
  for (let el = node; el; el = el.parentElement)
    if (el.tagName === "DETAILS") el.open = true;
}
let unmountVideo;
function showView() {
  unmountVideo?.();
  unmountVideo = null;
  const names = sections[page] || [];
  if (!names.includes(view)) view = names[0] || "";
  lastView.set(page, view);
  locationBar(page, view, restoring);
  const studio = page === "Studio";
  if (studio) lastView.set("Marketing", "Marketing Studio");
  const draw = (id, options, selected) => {
    const bar = $(id);
    bar.innerHTML = options
      .map((n) => `<button aria-pressed="${selected === n}">${esc(n)}</button>`)
      .join("");
    bar.onclick = (event) => {
      const target = event.target;
      if (target.tagName !== "BUTTON") return;
      const name = target.textContent;
      if (id === "tabs" && studio && name !== "Marketing Studio")
        go("Marketing", name);
      else if (id === "tabs" && name === "Marketing Studio") {
        if (!studio) go("Studio");
      } else {
        view = name;
        showView();
      }
      bar.querySelector("[aria-pressed=true]")?.focus({ preventScroll: true });
    };
    bar
      .querySelector("[aria-pressed=true]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  draw(
    "tabs",
    studio ? sections.Marketing : names,
    studio ? "Marketing Studio" : view,
  );
  draw("tools", studio ? names : [], view);
  for (const item of document.querySelectorAll(".content-item"))
    item.hidden = view === "Social media" && item.dataset.platform === "email";
  // Its filters belong to the calendar, so they end where it is not shown.
  if ($("plan")) {
    $("plan").hidden = view === "Social media";
    if ($("plan").hidden) $("plan").reset?.();
  }
  if ($("ledger")) {
    const kind = view === "Expenses" ? "expense" : "revenue";
    const select = document.querySelector(
      'form[data-form="entries"] select[name=kind]',
    );
    select.value = kind;
    select.onchange = () => {
      view = select.value === "expense" ? "Expenses" : "Revenue";
      showView();
    };
    const filter = () => {
      for (const row of $("ledger").querySelectorAll("tr[data-kind]"))
        row.hidden =
          row.dataset.kind !== kind ||
          ($("ledger-scope").selectedIndex === 1 &&
            !row.dataset.date.startsWith($("month").value));
    };
    $("ledger-scope").onchange = filter;
    filter();
  }
  const platform = document.querySelector(
    'form[data-form="content"] [name=platform]',
  );
  if (platform) {
    platform.options[0].disabled = view === "Social media";
    if (platform.selectedOptions[0]?.disabled) platform.selectedIndex = 1;
  }
  if (page === "Studio" && view === "Video production") {
    const host = $("cut");
    const product = $("product").value;
    const projects = (state.creativeProjects || []).filter(
      (p) => p.format === "video" && (!product || p.product === product),
    );
    let cancelled = false;
    unmountVideo = () => {
      cancelled = true;
    };
    import("./editor.js")
      .then(({ mountEditor }) => {
        if (!cancelled) unmountVideo = mountEditor(host, projects, api);
      })
      .catch(() => {
        if (!cancelled)
          host.textContent = "Editor unavailable. Reload to retry.";
      });
  }
  const activity = document.querySelector(".performance .activity");
  if (activity) activity.hidden = view === "Analytics";
  for (const panel of $("content").children)
    panel.hidden =
      !!view && !(panel.dataset.view || names[0]).split("|").includes(view);
  if (
    $("content").querySelector("[data-insight]:not([hidden], [data-loaded])")
  ) {
    const chosen = opening;
    opening = null;
    import("./insight.js")
      .then(({ mount }) =>
        mount($("content"), {
          api,
          product: $("product").value,
          month: $("month").value,
          reload: load,
          status: (text) => ($("status").textContent = text),
          chosen,
        }),
      )
      .catch(() => {
        for (const output of $("content").querySelectorAll(
          "[data-insight]:not([hidden], [data-loaded]) .insight-output",
        ))
          output.innerHTML =
            '<p role="alert">This report could not be loaded. Reload the page to try again.</p>';
      });
  }
}
// A record that a link asked for, used by the next report that opens.
let opening = null;
let renderGeneration = 0;
function bindReport(buttonId, outputId, path) {
  const button = $(buttonId),
    output = $(outputId),
    generation = renderGeneration;
  if (!button) return;
  let latest = 0;
  button.onclick = async () => {
    const request = ++latest;
    const current = () =>
      generation === renderGeneration &&
      request === latest &&
      output.isConnected;
    output.textContent = "Loading report…";
    try {
      const result = await api(path);
      if (current())
        output.innerHTML =
          reportView(result) +
          "<details><summary>Technical details</summary>" +
          esc(JSON.stringify(result, null, 2)) +
          "</details>";
    } catch (error) {
      if (current()) output.textContent = error.message;
    }
  };
}
// The forms and buttons of records, wherever they are drawn.
function bindRecords(root) {
  for (const button of root.querySelectorAll("[data-package]")) {
    const record = state.content.find((c) => c.id === button.dataset.package);
    button.onclick = async () => {
      button.disabled = true;
      const status = button.nextElementSibling;
      status.textContent = "Preparing package…";
      try {
        const { download } = await import("./handoff.js");
        await download(button, record, api);
        status.textContent =
          "Download requested. Publish manually after review.";
      } catch (error) {
        status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    };
  }
  root.querySelectorAll("[data-revision]").forEach(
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
          $("status").classList.add("message");
          $("status").textContent = e.message;
        }
      }),
  );
  root.querySelectorAll("form[data-form]").forEach(
    (f) =>
      (f.onsubmit = async (e) => {
        e.preventDefault();
        if (f.getAttribute("aria-busy") === "true") return;
        const data = Object.fromEntries(new FormData(f));
        if (data.amount) {
          data.cents = Math.round(Number(data.amount) * 100);
          delete data.amount;
        }
        try {
          if (f.dataset.form === "integrations/github") {
            if (data.access) {
              const choice = f.elements.namedItem("access").selectedOptions[0];
              data.account = choice.dataset.account;
              data.resource = choice.dataset.resource;
            }
            delete data.access;
          }
          if (f.dataset.form === "campaign-brief")
            data.budget = data.budget === "" ? null : Number(data.budget);
          if (f.dataset.form === "content-status" && data.scheduled)
            data.scheduled += ":00Z";
          if (f.dataset.form === "costs/usage")
            data.units = data.units === "" ? null : Number(data.units);
          if (f.dataset.form === "costs/allocate") {
            data.shares = Object.entries(data)
              .filter(
                ([key, value]) => key.startsWith("share_") && Number(value) > 0,
              )
              .map(([key, value]) => ({
                product: key.slice(6),
                bps: Math.round(Number(value) * 100),
              }));
            for (const key of Object.keys(data))
              if (key.startsWith("share_")) delete data[key];
          }
          if (f.dataset.form === "feedback/import")
            data.records = JSON.parse(data.records);
          if (data.events) data.events = JSON.parse(data.events);
          for (const key of ["gross", "refunds", "cents", "fees", "duration"])
            if (key in data) data[key] = Number(data[key]);
          f.setAttribute("aria-busy", "true");
          f.inert = true;
          if (
            f.dataset.form === "provider-account" &&
            f.elements.namedItem("secret")
          )
            f.elements.namedItem("secret").value = "";
          if (f.dataset.form === "integrations/firebase")
            f.elements.accessToken.value = "";
          if (f.dataset.form === "google/start") {
            f.elements.clientSecret.value = "";
            const { url } = await api(f.dataset.form, data);
            if (new URL(url).origin !== "https://accounts.google.com")
              throw Error("Unexpected authorization address");
            location.assign(url);
            return;
          }
          // Every form is drawn again after a save, so a choice made in another one now would be lost.
          $("content").inert = true;
          const saved = await api(f.dataset.form, data, f);
          if (f.dataset.form === "studio/create") selectProject(saved.id);
          if (!(await load()))
            throw Error(
              "Changes saved. Reload the workspace to see the latest records.",
            );
          $("status").textContent =
            "Local records loaded · " +
            (f.dataset.form === "studio/project"
              ? "Script saved"
              : f.dataset.form === "feedback/import"
                ? saved.inserted + " imported · " + saved.skipped + " skipped"
                : "Changes saved");
        } catch (error) {
          f.removeAttribute("aria-busy");
          f.inert = false;
          $("content").inert = false;
          e.submitter?.focus({ preventScroll: true });
          if (f.dataset.form === "google/revoke") {
            const alert =
              f.querySelector("[role=alert]") || document.createElement("p");
            alert.setAttribute("role", "alert");
            alert.textContent =
              "Revocation status uncertain. Refresh Accounts and check third-party access at Google before trying again.";
            f.append(alert);
            return;
          }
          const dialog = f.closest("dialog");
          if (dialog) {
            const notice =
              dialog.querySelector("[role=alert]") ||
              document.createElement("p");
            notice.setAttribute("role", "alert");
            notice.textContent = error.message;
            dialog.append(notice);
          } else {
            $("status").classList.add("message");
            $("status").textContent = error.message;
            $("status").scrollIntoView({ block: "center" });
          }
        }
      }),
  );
}
function render({ figures_only = false } = {}) {
  if (!figures_only) {
    renderGeneration++;
    held.clear();
  }
  const preferences = state.settings || {};
  document.body.classList.toggle("compact", preferences.compact === true);
  if (preferences.theme)
    document.body.classList.toggle(
      "dark",
      temporaryTheme ??
        (preferences.theme === "dark" ||
          (preferences.theme === "system" &&
            matchMedia("(prefers-color-scheme: dark)").matches)),
    );
  if (preferences.theme)
    try {
      localStorage.setItem("prism-theme", preferences.theme);
    } catch {
      /* Storage may be disabled. */
    }
  if (!figures_only) shell();
  const product = $("product").value,
    month = $("month").value;
  const rows = state.entries.filter((e) => !product || e.product === product);
  const subscriptionProducts = (state.subscriptions?.products || []).filter(
    (s) => !product || s.product === product,
  );
  const payingObserved = subscriptionProducts.some((s) => s.paying !== null)
    ? subscriptionProducts.reduce((n, s) => n + (s.paying ?? 0), 0)
    : null;
  const measured = summary?.month === month;
  const loading = !measured && $("login").hidden;
  if (loading) void show_month(month);
  const figures = (id) =>
    (measured && summary.rows.find((r) => r.product === id)) || {
      revenue: null,
      previousRevenue: null,
      annualRevenue: null,
      costs: null,
      profit: null,
      margin: null,
    };
  const now = figures(product);
  const amount = (cents) =>
    loading ? "Loading…" : cents === null ? "Unavailable" : metricMoney(cents);
  const known = (text) => !["Unavailable", "Loading…"].includes(text);
  const origin =
    { manual: "Manual records", provider: "RevenueCat" }[now.basis] ??
    "Each product's selected source";
  const change =
    now.previousRevenue > 0 && now.revenue !== null
      ? ((now.revenue - now.previousRevenue) * 100) / now.previousRevenue
      : null;
  const products = `<section class="applications"><details><summary>＋ Add Product</summary><form data-form="products"><label>Application name<input name="name" required maxlength="80"></label><button>Add Application</button></form></details><h3>Your applications</h3><div class="products">${
    state.products
      .filter((p) => !product || product === p.id)
      .map((p) => {
        const count = subscriptionProducts.find(
          (s) => s.product === p.id,
        )?.paying;
        const sold = amount(figures(p.id).revenue);
        return `<button data-product="${esc(p.id)}"><strong>${badge(p)}${esc(p.name)}</strong><span title="Observed paying subscriptions">Subscriptions<b class="${count == null ? "na" : ""}">${count?.toLocaleString("en-US") ?? "Unavailable"}</b></span><span title="Monthly recorded revenue" data-figures="sold:${esc(p.id)}">Revenue<b class="${known(sold) ? "" : "na"}">${sold}</b></span><small>View headquarters</small></button>`;
      })
      .join("") || "<p>No applications loaded.</p>"
  }</div></section>`;
  const entryForm = `<form data-form="entries"><label>Product<select name="product" required>${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>Type<select name="kind"><option>revenue</option><option>expense</option></select></label><label>Amount (USD)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Date<input name="date" type="date" required></label><button>Save record</button></form>`;
  let html = "";
  if (["Home", "Products", "Finance", "Intelligence"].includes(page)) {
    html = `<div class="cards" data-figures="cards" data-view="Business analytics|Overview|Analytics|Subscriptions">${[
      [
        "Paying subscriptions",
        payingObserved === null
          ? "Unavailable"
          : payingObserved.toLocaleString("en-US"),
        "Observed · not unique users",
      ],
      [
        "Monthly revenue",
        amount(now.revenue),
        change === null
          ? origin + " · USD"
          : `<span class="${change < 0 ? "loss" : "gain"}">${change > 0 ? "+" : ""}${change.toFixed(1)}%</span> vs prior month · gross`,
      ],
      ["Annual revenue", amount(now.annualRevenue), "Calendar year · gross"],
      [
        "Net profit",
        amount(now.profit),
        now.unresolved
          ? "Choose a revenue source in Profitability"
          : now.margin !== null
            ? `<span class="${now.profit < 0 ? "loss" : "gain"}">${(now.margin * 100).toFixed(1)}% margin</span> · pre-tax`
            : measured && !summary.failed
              ? "Needs recorded revenue · pre-tax"
              : "Pre-tax",
      ],
    ]
      .map(
        (a) =>
          `<article class="card">${a[0]}<strong class="${!known(a[1]) ? "na" : a[1].startsWith("-") ? "loss" : ""}">${a[1]}</strong><small>${a[2]}</small></article>`,
      )
      .join(
        "",
      )}</div>${revenueChart(summary?.sales ?? null, product, month, amount(null))}`;
    if (page === "Intelligence" || page === "Products")
      html += activityPanels(state, product, month, page);
    if (page === "Home" || (page === "Products" && !product)) html += products;
    if (page === "Finance")
      html += `<section data-view="Revenue|Expenses" class="panel"><h3>Record revenue or expense</h3>${entryForm}<div class="ledger-tools"><label>Ledger dates<select id="ledger-scope"><option>All dates</option><option>Reporting month</option></select></label></div><table id="ledger"><tr><th>Date</th><th>Type</th><th>Amount</th></tr>${rows.map((r) => `<tr data-kind="${esc(r.kind)}" data-date="${esc(r.date)}"><td>${esc(r.date)}</td><td>${esc(r.kind)}</td><td>${money(r.cents)}</td></tr>`).join("")}</table></section>`;
  }
  if (page === "Marketing")
    html += `<section data-view="Campaigns" class="panel"><h3>Marketing workspace</h3><p>Track campaigns from draft through active to completed. Status changes are local. Publishing is confirmed separately under Social media.</p><div class="campaign-grid">${state.campaigns
      .filter((c) => !product || c.product === product)
      .map(
        (c) =>
          `<article data-stage="${esc(c.status)}"><p>${esc(c.name)} · ${chip(c.status, c.status === "active" ? "good" : "neutral")}</p><form data-form="campaign-status"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Campaign status<select name="status">${["draft", "active", "completed"].map((status) => `<option ${status === c.status ? "selected" : ""}>${status}</option>`).join("")}</select></label><button>Update campaign</button></form></article>`,
      )
      .join(
        "",
      )}</div><form data-form="campaigns"><label>Product<select name="product">${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>Campaign name<input name="name" required maxlength="200"></label><button>Create draft</button></form></section>`;
  if (page === "Studio") {
    const products = state.products.filter((p) => !product || p.id === product);
    const options = products
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html = `<section class="panel studio-intro"><h3>Creative projects</h3><p>Plan scripts and storyboards. Export JSON or use the asset library for images.</p><form data-form="studio/create"><label>Project product<select name="product">${options}</select></label><label>Project title<input name="title" required maxlength="200"></label><label>Creative format<select name="format"><option>video</option><option>image</option><option>copy</option></select></label><button>Create creative project</button></form></section>`;
    html += `<section data-view="Brand kits" class="panel"><h3>Product brand kits</h3>${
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
        return `<section data-view="Creative projects|Scripts & storyboards" class="panel creative-project"><div class="canvas"><small>Script preview</small><p>${esc(p.script || "No script yet")}</p></div><h3>${esc(p.title)}</h3><p>${esc(p.format)} · ${esc(p.status)} · ${scenes.reduce((n, s) => n + s.duration, 0)} seconds planned</p><p>${brand ? "Brand direction: " + esc(brand.tone) : "No brand kit saved yet."}</p><form data-form="studio/project"><input type="hidden" name="id" value="${esc(p.id)}"><input type="hidden" name="product" value="${esc(p.product)}"><label>Script<textarea aria-label="Script" name="script" maxlength="5000">${esc(p.script)}</textarea></label><label>Project status<select name="status">${["draft", "review", "ready"].map((status) => `<option ${status === p.status ? "selected" : ""}>${status}</option>`).join("")}</select></label><button>Save script</button></form><h4>Storyboard</h4><ol>${scenes.map((s, index) => `<li class="story-scene"><strong>${esc(s.title)}</strong> · ${s.duration}s<p class="content-copy">${esc(s.narration)}</p><details><summary>Edit scene</summary><form data-form="studio/edit-scene"><input type="hidden" name="id" value="${esc(s.id)}"><input type="hidden" name="product" value="${esc(p.product)}"><label>Edit scene title<input name="title" aria-label="Edit scene title" value="${esc(s.title)}" maxlength="200" required></label><label>Edit narration<textarea name="narration" aria-label="Edit narration" maxlength="2000">${esc(s.narration)}</textarea></label><label>Edit duration<input name="duration" type="number" min="1" max="600" value="${s.duration}" required></label><button>Save scene edit</button></form></details><button data-move-scene="${esc(s.id)}" data-owner="${esc(p.product)}" data-direction="up" ${index === 0 ? "disabled" : ""}>Move scene up</button><button data-move-scene="${esc(s.id)}" data-owner="${esc(p.product)}" data-direction="down" ${index === scenes.length - 1 ? "disabled" : ""}>Move scene down</button></li>`).join("")}</ol><form data-form="studio/scene"><input type="hidden" name="project" value="${esc(p.id)}"><input type="hidden" name="product" value="${esc(p.product)}"><label>Scene title<input name="title" maxlength="200" required></label><label>Narration<textarea name="narration" maxlength="2000"></textarea></label><label>Duration (seconds)<input name="duration" type="number" min="1" max="600" step="1" required></label><button>Add scene</button></form><button data-export="${esc(p.id)}" data-owner="${esc(p.product)}">Export storyboard JSON</button></section>`;
      })
      .join("");
  }
  if (
    (page === "Home" && state.settings?.activity !== false) ||
    (page === "Products" && product)
  )
    html += `<section class="panel activity"><button id="all-alerts">View all →</button><h3>Priority activity</h3>${
      (state.notifications || [])
        .filter(
          (n) =>
            !n.dismissed &&
            n.active &&
            (n.severity !== "info" || !n.read) &&
            state.settings?.[n.severity] !== false &&
            (!product || n.product === product),
        )
        .sort(
          (a, b) =>
            ["critical", "warning", "info"].indexOf(a.severity) -
            ["critical", "warning", "info"].indexOf(b.severity),
        )
        .slice(0, 4)
        .map(
          (n) =>
            `<article class="${esc(n.severity)} ${n.read ? "read" : ""}"><button data-target="${n.key.startsWith("feedback") ? "Feedback" : n.key.startsWith("goal:") ? "Goals" : n.key.startsWith("briefing:") ? "Briefings" : n.key.startsWith("github") ? "Development" : "Infrastructure"}" data-product="${esc(n.product ?? "")}">${esc(state.products.find((p) => p.id === n.product)?.name || (n.product ? "Product" : "Business"))}</button><time datetime="${esc(n.updated)}" title="${esc(n.updated)}">${esc(new Date(n.updated).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))}</time><h4>${esc(n.title)}</h4><span class="sr">${esc(n.severity)} · ${n.read ? "Read" : "Unread"}</span></article>`,
        )
        .join("") || "<p>No active integration alerts.</p>"
    }</section>`;
  if (
    page === "Home" &&
    (state.goals || []).some((g) => !product || g.product === product)
  )
    html += `<section class="panel insight" data-insight="goal-summary"><h3>Goals</h3><div class="insight-output">Loading report…</div></section>`;
  if (["Products", "Intelligence", "Integrations"].includes(page)) {
    const options = state.products
      .map(
        (p) =>
          `<option value="${esc(p.id)}" ${p.id === product ? "selected" : ""}>${esc(p.name)}</option>`,
      )
      .join("");
    html += `<section data-view="Development|GitHub" class="panel"><h3>Development visibility</h3><p>Read-only GitHub samples. Map a repository to a product in Accounts for authenticated access. Manual sync has a five-minute cooldown.</p><form data-form="integrations/github"><label>Product<select name="product">${options}</select></label><label>Repository access<select name="access"><option value="">Public · no token</option></select></label><label>GitHub repository<input name="repository" placeholder="owner/repository" required></label><p>Saving replaces this product’s development cache. For mapped repositories grant read access to Contents, Issues, Pull requests and Actions. Unlinking the mapping clears its cached activity.</p><button>Save repository</button></form>${(
      state.integrations || []
    )
      .filter((i) => !product || i.product === product)
      .map(
        (i) =>
          `<article><h4>${esc(i.repository)}</h4><p>${esc(state.products.find((p) => p.id === i.product)?.name)} · ${i.account ? "Mapped account" : "Public"}</p><p>${esc(i.error || (i.last_sync ? "Last synced: " + i.last_sync : "Not synchronized"))}</p><form data-form="integrations/sync"><input type="hidden" name="product" value="${esc(i.product)}"><button>Sync development activity</button></form>${
            i.account
              ? `<form data-form="integrations/schedule">
${["product", "account", "resource", "repository"].map((k) => `<input type="hidden" name="${k}" value="${esc(i[k])}">`).join("")}
<label>Automatic GitHub refresh<select name="minutes">${[0, 60, 360, 1440].map((m) => `<option value="${m}" ${m === (i.refresh_minutes || 0) ? "selected" : ""}>${m ? "Every " + m / 60 + " h" : "Off"}</option>`).join("")}</select></label>
<p>Uses the mapped token to read recent activity. Turning off stops future runs. A current run may finish.</p><button>Save refresh schedule</button></form>`
              : ""
          }</article>`,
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
    html +=
      '<section class="panel" data-view="Financial reports"><h3>Monthly comparisons and exports</h3><p>12 months ending in ' +
      esc(month) +
      ' · Manual and provider totals shown separately. Estimates require three closed months.</p><button id="statement">Prepare report</button><div id="statement-result" aria-live="polite"></div></section>';
  if (["Finance", "Integrations"].includes(page))
    html += `<section data-view="Financial reports|RevenueCat" class="panel"><h3>RevenueCat financial report</h3><p>Estimated gross USD from authenticated production webhooks. Separate from manual records to prevent accidental double counting. Net receipts and tax reporting unavailable.</p><button id="provider-report">Load provider report</button><pre id="report-output"></pre></section><section data-view="Financial reports|RevenueCat" class="panel"><h3>Connect RevenueCat webhooks</h3><p>Requires a configured server vault key and RevenueCat webhook access. Saving rotates the verification secret.</p><form id="rc-form"><label>Product<select name="product">${state.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label><label>RevenueCat app ID<input name="app" required></label><label>Webhook Authorization value<input name="secret" type="password" minlength="32" required autocomplete="off"></label><button>Save RevenueCat connection</button></form><p id="rc-result" role="status"></p></section>`;
  if (["Products", "Finance", "Intelligence", "Integrations"].includes(page)) {
    const options = state.products
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section data-view="Infrastructure|Application health|Firebase|Financial reports" class="panel"><h3>Firebase integration</h3><p>Read-only project metadata. Cloud costs, Crashlytics and performance data are not connected.</p><form data-form="integrations/firebase"><label>Product<select name="product">${options}</select></label><label>Short-lived OAuth access token<input name="accessToken" type="password" required autocomplete="off"></label><button type="button" data-discover>Find Firebase projects</button><span role="status"></span><label>Firebase project ID<input name="project" list="firebase-projects" required></label><datalist id="firebase-projects"></datalist><p>Select an authorized project or enter its ID. Saving replaces this product’s token and clears its previous snapshot.</p><button>Save Firebase connection</button></form>${(
      state.firebase || []
    )
      .filter((c) => !product || c.product === product)
      .map(
        (c) =>
          `<p>${esc(c.project)} · ${esc(c.status)} · ${esc(c.last_sync || "Never synced")}</p><form data-form="integrations/firebase-sync"><input type="hidden" name="product" value="${esc(c.product)}"><button>Sync Firebase</button></form><details><summary>Disconnect Firebase</summary><form data-form="integrations/firebase-disconnect"><input type="hidden" name="product" value="${esc(c.product)}"><input type="hidden" name="project" value="${esc(c.project)}"><input type="hidden" name="revision" value="${esc(c.revision)}"><label><input type="checkbox" required name="confirm" value="disconnect"> Remove this saved token and metadata for ${esc(c.project)}. Revoke access separately in Google.</label><button>Remove Firebase connection</button></form></details>`,
      )
      .join("")}</section>`;
    if (page === "Finance")
      html += `<section data-view="Financial reports" class="panel"><h3>Historical reconciliation and payouts</h3><p>Import canonical RevenueCat event JSON in batches of 1–50. Store statements remain separate from revenue. To correct a payout, remove it under Records &amp; imports and record it again.</p><form data-form="finance/import"><label>Product<select name="product">${options}</select></label><label>Historical events JSON<textarea name="events" required></textarea></label><button>Import history</button></form><form data-form="finance/reconcile"><label>Product<select name="product">${options}</select></label><label>Month<input name="month" type="month" required></label><label>Expected gross (USD cents)<input name="gross" type="number" min="0" step="1" required></label><label>Expected refunds (USD cents)<input name="refunds" type="number" min="0" step="1" required></label><label>Statement source<input name="source" required></label><button>Compare statement</button></form><form data-form="finance/payout"><label>Product<select name="product">${options}</select></label><label>Statement reference<input name="reference" required></label><label>Payout (USD cents)<input name="cents" type="number" min="0" step="1" required></label><label>Fees (USD cents)<input name="fees" type="number" min="0" step="1" required></label><label>Payout date<input name="date" type="date" required></label><button>Record payout</button></form><button id="profit-report">Show profit and reconciliation</button><pre id="profit-output"></pre></section>`;
  }
  if (page === "Marketing") {
    const options = state.products
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section data-view="Campaigns" class="panel"><h3>Campaign briefs</h3>${
      state.campaigns
        .filter((c) => !product || c.product === product)
        .map(
          (c) =>
            `<h4>${esc(c.name)}</h4><form data-form="campaign-brief"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Objective<textarea name="objective" maxlength="1000">${esc(c.objective)}</textarea></label><label>Audience<textarea name="audience" maxlength="1000">${esc(c.audience)}</textarea></label><label>Budget (USD cents)<input name="budget" type="number" min="0" step="1" value="${c.budget ?? ""}"></label><label>Start date<input name="starts" type="date" value="${esc(c.starts || "")}"></label><label>End date<input name="ends" type="date" value="${esc(c.ends || "")}"></label><button>Save brief</button></form>`,
        )
        .join("") || "<p>Create a campaign above to add its brief.</p>"
    }</section>`;
    const items = (state.content || []).filter(
      (c) =>
        (!product || c.product === product) &&
        (!c.scheduled || c.scheduled.startsWith(month)),
    );
    html += `<section data-view="Content calendar|Social media" class="panel calendar"><h3>Content calendar · ${esc(month)}</h3><p>UTC publishing plan. Approving or scheduling content here sends nothing. Only videos confirmed under Social media are posted. Unscheduled drafts remain visible.</p><div id="plan"></div>${
      items
        .map(
          (c, i) =>
            `<article class="content-item" id="content-${esc(c.id)}" data-platform="${esc(c.platform)}" data-status="${esc(c.status)}" data-day="${esc(c.scheduled?.slice(0, 10) || "Unscheduled")}"><h4>${esc(c.title)}</h4><p>${esc(c.platform)} · ${esc(c.status)} · ${esc(c.scheduled ? c.scheduled.slice(0, 16).replace("T", " ") + " UTC" : "Unscheduled")}</p><p class="content-copy">${esc(c.body)}</p>${tools(
              i,
              "Edit or schedule",
              () =>
                `<details><summary>Edit content and revisions</summary><p>Changes return this content to draft and clear its schedule.</p><form data-form="content-edit"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Edit content title<input name="title" aria-label="Edit content title" maxlength="200" required value="${esc(c.title)}"></label><label>Edit content body<textarea name="body" aria-label="Edit content body" maxlength="5000">${esc(c.body)}</textarea></label><button>Save content edit</button></form>${(
                  state.contentRevisions || []
                )
                  .filter((r) => r.content === c.id)
                  .map(
                    (r) =>
                      `<button data-revision="${esc(r.id)}" data-owner="${esc(c.product)}">View revision ${esc(r.created)}</button>`,
                  )
                  .join(
                    "",
                  )}</details><form data-form="content-status"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="product" value="${esc(c.product)}"><label>Next action<select name="status">${{ draft: ["review"], review: ["draft", "approved"], approved: ["draft", "scheduled"], scheduled: ["draft", "scheduled"] }[c.status].map((status) => `<option>${status}</option>`).join("")}</select></label><label>Schedule (UTC)<input name="scheduled" type="datetime-local" value="${esc(c.scheduled?.slice(0, 16) || "")}"></label><button>Update content</button></form>${["approved", "scheduled"].includes(c.status) && ["instagram", "youtube", "tiktok"].includes(c.platform) ? `<details><summary>Manual publishing package</summary><p>Approved copy only. Review the video separately before posting. Nothing is uploaded or published.</p><label>Optional vertical MP4 · up to 100 MiB<input type="file" accept="video/mp4" /></label><button type="button" data-package="${esc(c.id)}">Download ZIP</button><p role="status"></p></details>` : ""}`,
            )}</article>`,
        )
        .join("") || "<p>No content in this product and reporting month.</p>"
    }</section>`;
    html += `<section data-view="Content calendar|Social media" class="panel"><h3>Create content</h3><p>Standalone drafts are supported. Campaign associations must match the product.</p><form data-form="content"><label>Content product<select name="product">${options}</select></label><label>Campaign<select name="campaign"><option value="">Standalone</option>${state.campaigns
      .filter((c) => !product || product === c.product)
      .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)
      .join(
        "",
      )}</select></label><label>Title<input name="title" required maxlength="200"></label><label>Content body<textarea name="body" maxlength="5000" required></textarea></label><label>Platform<select name="platform">${["email", "instagram", "linkedin", "youtube", "tiktok", "facebook", "other"].map((p) => `<option>${p}</option>`).join("")}</select></label><button>Save content draft</button></form></section>`;
  }
  if (page === "Products") {
    const options = state.products
      .filter((p) => !product || p.id === product)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section data-view="Feedback" class="panel"><h3>Customer feedback</h3><p>Record feedback manually with source attribution. Avoid customer secrets and unnecessary personal data. No support messages are sent.</p><form data-form="feedback/create"><label>Feedback product<select name="product">${options}</select></label><label>Feedback type<select name="type">${["bug", "feature", "support", "review"].map((t) => `<option>${t}</option>`).join("")}</select></label><label>Feedback title<input name="title" required maxlength="200"></label><label>Feedback details<textarea name="body" required maxlength="5000"></textarea></label><label>Priority<select name="priority" aria-label="Priority">${["low", "normal", "high", "urgent"].map((t) => `<option ${t === "normal" ? "selected" : ""}>${t}</option>`).join("")}</select></label><label>Source reference<input name="source" maxlength="300" placeholder="Review ID, ticket or manual report"></label><button>Record feedback</button></form><form data-form="feedback/import"><label>Destination product<select name="product">${options}</select></label><label>Source account or queue<input required name="source" maxlength="64"></label><p>Paste up to 50 records without personal details. Repeated IDs from the same product and source are skipped.</p><label>Feedback JSON<textarea required name="records" maxlength="60000" placeholder='[{"id":"42","type":"bug","priority":"normal","title":"Title","body":"Details"}]'></textarea></label><button>Import records</button></form></section>`;
    const rows = (state.feedback || []).filter(
      (f) => !product || f.product === product,
    );
    html += `<section data-view="Feedback" class="panel"><h3>Feedback inbox</h3><p>${rows.filter((f) => f.status !== "resolved").length} open · ${rows.filter((f) => f.priority === "urgent" && f.status !== "resolved").length} urgent · ${rows.filter((f) => f.status === "resolved").length} resolved</p><label>Show feedback<select id="feedback-filter"><option value="all">All feedback</option><option value="open">Unresolved</option><option value="urgent">Urgent</option><option value="resolved">Resolved</option></select></label>${
      rows
        .map(
          (f, i) =>
            `<article class="feedback-item" data-type="${esc(f.type)}" data-feedback-status="${esc(f.status)}" data-feedback-priority="${esc(f.priority)}"><h4>${esc(f.title)}</h4><p>${esc(state.products.find((p) => p.id === f.product)?.name || "Product")} · ${esc(f.type)} · ${esc(f.priority)} · ${esc(f.status)}</p><p class="content-copy">${esc(f.body)}</p><p>Source: ${esc(f.source || "Manual; no reference supplied")}</p>${tools(i, "Update feedback", () => `<form data-form="feedback/update"><input type="hidden" name="id" value="${esc(f.id)}"><input type="hidden" name="product" value="${esc(f.product)}"><label>Feedback status<select name="status">${["open", "triaged", "planned", "resolved"].map((v) => `<option ${v === f.status ? "selected" : ""}>${v}</option>`).join("")}</select></label><label>Feedback priority<select name="priority">${["low", "normal", "high", "urgent"].map((v) => `<option ${v === f.priority ? "selected" : ""}>${v}</option>`).join("")}</select></label><button>Update feedback</button></form>`)}<details><summary>Internal notes</summary>${(
              state.feedbackNotes || []
            )
              .filter((n) => n.feedback === f.id)
              .map(
                (n) =>
                  `<p class="content-copy">${esc(n.body)}</p><small>${esc(n.created)}</small>`,
              )
              .join(
                "",
              )}${tools(i, "Add internal note", () => `<form data-form="feedback/note"><input type="hidden" name="id" value="${esc(f.id)}"><input type="hidden" name="product" value="${esc(f.product)}"><label>Internal note<textarea name="body" maxlength="2000" required></textarea></label><button>Add internal note</button></form>`)}</details></article>`,
        )
        .join("") || "<p>No customer feedback recorded for this product.</p>"
    }</section>`;
  }
  if (page === "Intelligence") {
    const options = state.products
      .filter((p) => !product || p.id === product)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section data-view="Research & competitors" class="panel"><h3>Research and competitors</h3><p>Record sources and separate verified observations from estimates and AI interpretations. Verification labels are your own assessment; Prism does not verify claims automatically.</p><form data-form="intelligence/note"><label>Research product<select name="product">${options}</select></label><label>Note kind<select name="kind"><option>research</option><option>competitor</option></select></label><label>Research title<input name="title" required maxlength="200"></label><label>Research findings<textarea name="body" required maxlength="5000"></textarea></label><label>Source URL<input name="source" type="url" maxlength="2000"></label><label>Evidence label<select name="evidence"><option>unverified</option><option>verified</option><option>estimate</option><option>ai</option></select></label><button>Save research note</button></form>${(
      state.research || []
    )
      .filter((r) => !product || r.product === product)
      .map(
        (r) =>
          `<article class="research-note" data-kind="${esc(r.kind)}"><h4>${esc(r.title)}</h4><p>${esc(r.kind)} · ${esc(r.evidence)} · ${esc(r.updated)}</p><p class="content-copy">${esc(r.body)}</p>${r.source ? `<a href="${esc(r.source)}" target="_blank" rel="noreferrer">Open source</a>` : "<p>No source supplied.</p>"}</article>`,
      )
      .join("")}</section>`;
    html += `<section data-view="Growth experiments" class="panel"><h3>Growth experiments</h3><p>Track a hypothesis and success metric. Results are observations; no statistical significance is inferred.</p><form data-form="intelligence/experiment"><label>Experiment product<select name="product">${options}</select></label><label>Experiment title<input name="title" maxlength="200" required></label><label>Hypothesis<textarea name="hypothesis" maxlength="2000" required></textarea></label><label>Success metric<input name="metric" maxlength="200" required></label><button>Create experiment</button></form>${(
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
    const comparison = compareProducts(
      state.products,
      measured ? summary.rows : [],
    );
    html += `<section class="panel"><h3>Product comparison</h3><p>USD for ${esc(month)}, with the same figures as Profitability. All products are shown for comparison, independently of the global product filter. Profit needs recorded revenue and is before income tax.</p><div class="table-scroll"><table><caption>Monthly financial comparison</caption><thead><tr><th scope="col">Product</th><th scope="col">Gross revenue</th><th scope="col">Costs and fees</th><th scope="col">Operating profit</th></tr></thead><tbody data-figures="comparison">${comparison.map((r) => `<tr><th scope="row">${esc(r.name)}</th><td>${r.revenue === null ? "Unavailable" : money(r.revenue)}</td><td>${r.expenses === null ? "Unavailable" : money(r.expenses)}</td><td>${r.profit === null ? "Unavailable" : money(r.profit)}</td></tr>`).join("")}</tbody></table></div></section>`;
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
    html += `<section data-view="Recurring expenses" class="panel"><h3>Recurring expenses</h3><p>Templates do not affect profit until posted. Posting the same template/month again never duplicates its expense.</p><form data-form="costs/recurring"><label>Expense product<select name="product">${options}</select></label><label>Recurring expense name<input name="name" required maxlength="200"></label><label>Monthly amount (USD cents)<input name="cents" type="number" min="0" step="1" required></label><label>Category<select name="category">${categories}</select></label><label>First month<input name="starts" type="month" required></label><label>Last month (optional)<input name="ends" type="month"></label><button>Create recurring expense</button></form>${(
      state.recurring || []
    )
      .filter((r) => !product || r.product === product)
      .map(
        (r) =>
          `<article class="recurring-item"><h4>${esc(r.name)}</h4><p>${money(r.cents)} monthly · ${esc(r.category)}</p><form data-form="costs/post"><input type="hidden" name="id" value="${esc(r.id)}"><input type="hidden" name="product" value="${esc(r.product)}"><label>Posting month<input name="month" type="month" value="${esc(month)}" required></label><button>Post monthly expense</button></form><form data-form="costs/schedule"><input type="hidden" name="id" value="${esc(r.id)}"><input type="hidden" name="product" value="${esc(r.product)}">${r.next_month ? `<p>Automatic · next due ${esc(r.next_month)} UTC</p><input type="hidden" name="authorization" value="${esc(r.authorization)}"><input type="hidden" name="action" value="disable"><button>Stop automatic posting</button>` : `<details><summary>Automatic posting</summary><p>Starts next UTC month or the first active month, whichever is later. Missed months post on restart. No payment is sent.</p><input type="hidden" name="action" value="enable"><label><input type="checkbox" name="confirm" value="yes" required> Record ${money(r.cents)} monthly for ${esc(state.products.find((p) => p.id === r.product)?.name)} through ${esc(r.ends || "cancellation")}</label><button>Enable automatic posting</button></details>`}</form><details><summary>Remove recurring expense</summary><form data-form="costs/recurring-remove"><input type="hidden" name="id" value="${esc(r.id)}"><input type="hidden" name="product" value="${esc(r.product)}"><p>Stops automatic posting. Months already posted stay in Records &amp; imports, where each can be removed.</p><label><input type="checkbox" name="confirm" value="remove" required> Permanently remove ${esc(r.name)}</label><button>Remove recurring expense</button></form></details></article>`,
      )
      .join("")}</section>`;
    html += `<section data-view="Operating costs" class="panel"><h3>Operating costs</h3><p>Record actual usage invoices, not estimates. To correct one, remove it under Records &amp; imports and record it again. Do not also enter these costs as manual expenses. Prism costs are separate from product costs unless viewing all products.</p><form data-form="costs/usage"><label>Cost owner<select name="product"><option value="">Prism itself</option>${options}</select></label><label>Supplier<input name="supplier" maxlength="200" required></label><label>Cost category<select name="category">${categories}</select></label><label>Recorded cost (USD cents)<input name="cents" type="number" min="0" step="1" required></label><label>Units (optional)<input name="units" type="number" min="0" step="1"></label><label>Invoice reference<input name="reference" maxlength="200" required></label><label>Cost date<input name="date" type="date" required></label><button>Record usage cost</button></form></section><section class="panel" data-view="Budgets"><h3>Warning budgets</h3><form data-form="costs/budget"><label>Budget owner<select name="product"><option value="">Prism itself</option>${options}</select></label><label>Budget month<input name="month" type="month" value="${esc(month)}" required></label><label>Warning budget (USD cents)<input name="cents" type="number" min="0" step="1" required></label><button>Save warning budget</button></form></section><section data-view="Operating costs|Budgets|Financial reports" class="panel"><h3>Cost report</h3><button id="cost-report">Show recorded costs</button><pre id="cost-output"></pre></section>`;
  }
  if (["Products", "Intelligence", "Integrations"].includes(page)) {
    html += (state.development || [])
      .filter((d) => !product || d.product === product)
      .map((d) => {
        const snapshot = d.snapshot;
        return `<section data-view="Development|GitHub" class="panel"><h3>Product development · ${esc(d.repository)}</h3><p>Workflow health: ${esc(snapshot.health.replaceAll("_", " "))} · Snapshot ${esc(d.synced)}</p><p>${esc(snapshot.coverage)} This is observational data, not a deployment or test-quality guarantee.</p>${[
          ["Open pull requests (sample)", snapshot.pulls],
          ["Open issues (sample)", snapshot.issues],
          ["Recent workflow runs", snapshot.workflows],
        ]
          .map(
            ([title, rows]) =>
              `<section class="dev-list"><h4>${title} · ${rows.length}</h4>${rows.map((r) => `<div class="row" data-state="${esc(r.conclusion || r.state || r.status)}"><a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.title)}</a>${chip([r.status || r.state, r.conclusion, r.draft ? "draft" : ""].filter(Boolean).join(" · "), r.conclusion === "failure" ? "bad" : r.conclusion === "success" ? "good" : "neutral")}</div>`).join("") || "<p>No records returned in this snapshot.</p>"}</section>`,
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
    html += `<section data-view="Asset library" class="panel"><h3>Image asset library</h3><p>Upload static PNG, JPEG or WebP up to 2 MiB and 16 megapixels. Images are re-encoded, metadata removed, and limited to 2048 pixels on either side. Originals are not retained. Up to 100 assets / 50 MiB per business.</p><form id="asset-upload"><label>Asset product<select name="product">${options}</select></label><label>Asset name<input name="name" maxlength="200" required></label><label>Tags<input name="tags" maxlength="300"></label><label>Image file<input name="file" type="file" accept="image/png,image/jpeg,image/webp" required></label><button>Upload image</button></form><p id="asset-status" role="status"></p><label>Search assets<input id="asset-search" type="search" maxlength="200"></label><div class="asset-grid">${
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
    html += `<section data-view="Shared allocation" class="panel"><h3>Shared expense allocation</h3><p>Allocate a recorded Prism invoice across products. Percentages must total 100%; cent rounding is deterministic. Allocations change product reporting, not combined business costs. All shared invoices are shown regardless of the product filter.</p>${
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
    html += `<section data-view="Subscriptions" class="panel"><h3>Subscription visibility</h3><p>${esc(state.subscriptions?.coverage || "No lifecycle records available.")}</p><p>Current observed state as of ${esc(state.subscriptions?.asOf || "unavailable")}; independent of historical reporting month.</p><div class="table-scroll"><table><caption>Observed subscription lifecycle by product</caption><thead><tr><th scope="col">Product</th><th scope="col">Paying</th><th scope="col">Trials</th><th scope="col">Cancelling</th><th scope="col">Expired</th><th scope="col">Billing issues</th></tr></thead><tbody>${subscriptionProducts.map((s) => `<tr><th scope="row">${esc(state.products.find((p) => p.id === s.product)?.name || s.product)}</th><td>${s.paying === null ? "Unavailable" : s.paying}</td><td>${s.trials === null ? "Unavailable" : s.trials}</td><td>${s.observed ? s.cancelling : "Unavailable"}</td><td>${s.observed ? s.expired : "Unavailable"}</td><td>${s.observed ? s.billingIssues : "Unavailable"}</td></tr>`).join("")}</tbody></table></div></section>`;
  }
  if (page === "Marketing") {
    const options = state.products
      .filter((p) => !product || p.id === product)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
      .join("");
    html += `<section data-view="Email marketing" class="panel"><h3>Email templates</h3><p>Plain-text subject/body templates create local drafts in the content approval workflow. Templates have no recipients and cannot send messages.</p><form data-form="audience/template"><label>Template product<select name="product">${options}</select></label>${templateFields()}<button>Save email template</button></form>${(
      state.emailTemplates || []
    )
      .filter((t) => !product || t.product === product)
      .map(
        (t) =>
          `<article class="email-template"><h4>${esc(t.name)}</h4><p>${esc(t.subject)}</p><p class="content-copy">${esc(t.body)}</p><form data-form="audience/edit"><input type="hidden" name="id" value="${esc(t.id)}"><input type="hidden" name="product" value="${esc(t.product)}"><input type="hidden" name="revision" value="${esc(t.revision)}">${templateFields(t)}<button>Update template</button></form><form data-form="audience/draft"><input type="hidden" name="revision" value="${esc(t.revision)}"><input type="hidden" name="id" value="${esc(t.id)}"><input type="hidden" name="product" value="${esc(t.product)}"><button>Create email draft</button></form></article>`,
      )
      .join("")}</section>`;
  }
  if (page === "Marketing") {
    html += `<section data-view="Campaigns" class="panel"><h3>Campaign assets</h3><p>Attach existing Studio images from the same product. This organizes creative material; it does not publish it.</p>${state.campaigns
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
  const scoped = (list) =>
    (list || []).filter((r) => !product || r.product === product);
  const panel = (tab, title, body) =>
    `<section class="panel" data-view="${tab}"><h3>${title}</h3>${body}</section>`;
  const campaigns = scoped(state.campaigns);
  if (page === "Home" && preferences.marketing !== false) {
    html += panel(
      "Overview",
      "Marketing workspace",
      `<p>${campaigns.length} campaigns · ${scoped(state.content).length} content items · Local planning only</p><button id="campaign-link">Open campaigns →</button>`,
    );
  }
  if (page === "Marketing" || page === "Products") {
    html += panel(
      page === "Products" ? "Marketing" : "Overview",
      "Campaign overview",
      marketingSummary(campaigns, scoped(state.content)),
    );
  }
  if (page === "Marketing") {
    html += activityPanels(state, product, month, page);
    html += panel(
      "Marketing Analytics",
      "Campaign progress",
      ["draft", "active", "completed"]
        .map(
          (status) =>
            `<p>${status} · ${campaigns.filter((c) => c.status === status).length}</p>`,
        )
        .join("") +
        "<p>Campaign status alone does not establish conversion attribution.</p>",
    );
  }
  if (page === "Products" && product) {
    const expenses = amount(now.costs);
    const hq = headquarters(state, product, expenses, scoped);
    html =
      hq.intro +
      html +
      hq.body +
      panel(
        "Subscriptions",
        "Monthly expenses",
        `<strong data-figures="expenses">${expenses}</strong><p>Costs and fees in USD, without refunds and tax.</p><button data-finance>Open financial reports →</button>`,
      );
  }
  if (["Products", "Intelligence", "Integrations"].includes(page)) {
    const services = [
      ["RevenueCat", state.webhookHealth, "Authenticated deliveries"],
      ["GitHub", state.integrations, "Repository snapshots"],
      ["Firebase", state.firebase, "Project metadata"],
    ];
    const directory = services
      .map(
        ([name, list, cap]) =>
          `<article><h4>${name}</h4>${cap}${
            scoped(list)
              .map(
                (i) =>
                  `<p>${esc(state.products.find((p) => p.id === i.product)?.name)} · ${connection(i)} ${esc(i.error || i.status || "")} · ${esc(i.last_sync || i.last_received || "Never synced")}${i.deliveries == null ? "" : " · " + esc(i.deliveries) + " requests including retries"}</p>`,
              )
              .join("") ||
            `<p>${chip("Disconnected")} No observed connection</p>`
          }<button data-service="${name}">Manage ${name}</button></article>`,
      )
      .join("");
    html += panel(
      page === "Products"
        ? "Infrastructure"
        : page === "Intelligence"
          ? "Application health"
          : "Directory",
      "Integration health",
      '<div class="services">' +
        directory +
        (page === "Integrations" ? otherServices(state, product) : "") +
        "</div>",
    );
  }
  if (page === "Intelligence")
    for (const key of ["Errors & crashes", "Performance", "AI debugging"])
      html += panel(
        key,
        key,
        unavailable(
          {
            "Errors & crashes": ["Incidents", "Affected users", "Stack traces"],
            Performance: ["Latency", "Throughput", "Availability"],
            "AI debugging": ["Diagnostic context", "Suggested fixes"],
          }[key],
          "No diagnostic source is connected. Review development activity for recorded workflow results.",
        ),
      );
  if (page === "Studio") {
    html += panel(
      "Image generation",
      "Image generation",
      "Generation unavailable. Upload existing files in Asset library.",
    );
    html += panel(
      "Video production",
      "Video production",
      '<div id="cut">Loading editor…</div>',
    );
    html += panel(
      "Scripts & storyboards",
      "Projects",
      scoped(state.creativeProjects).length + " saved",
    );
  }
  html =
    reportPanels(product, true) +
    html +
    reportPanels(product, false) +
    connections(state, page, product);
  if (figures_only) return swap_figures(html);
  $("content").innerHTML = html;
  bindStatement(api, month, product, money);
  if ($("refresh-directory")) $("refresh-directory").onclick = () => load();
  for (const table of $("content").querySelectorAll("table")) {
    if (!table.parentElement.classList.contains("table-scroll")) {
      const region = document.createElement("div");
      region.className = "table-scroll";
      table.before(region);
      region.append(table);
    }
    const region = table.parentElement;
    region.tabIndex = 0;
    region.setAttribute("role", "region");
    region.setAttribute(
      "aria-label",
      table.caption?.textContent || "Recorded transactions",
    );
    if (table.rows.length === 1)
      region.insertAdjacentHTML(
        "afterend",
        "<p>No records available for this selection.</p>",
      );
  }
  const plot = $("content").querySelector(".plot");
  if (plot) {
    const tip = document.createElement("output");
    tip.className = "chart-tip";
    tip.hidden = true;
    plot.after(tip);
    function inspect(e) {
      const point = e.target.closest("circle");
      tip.hidden = !point;
      if (point) tip.textContent = point.getAttribute("aria-label");
    }
    for (const event of ["pointerover", "focusin", "pointerdown"])
      plot.addEventListener(event, inspect);
    for (const event of ["pointerleave", "focusout"])
      plot.addEventListener(event, () => (tip.hidden = true));
  }
  bindWorkspace(
    $("content"),
    (next, tab) =>
      go(
        page === "Products" && ["Campaigns", "Content calendar"].includes(tab)
          ? "Marketing"
          : next,
        tab,
      ),
    page,
  );
  for (const list of document.querySelectorAll(".dev-list"))
    filterList(list, [...list.querySelectorAll(".row")], "development", [
      ["state", "states"],
    ]);
  const financial = document.querySelector("[data-finance]");
  if (financial) financial.onclick = () => go("Finance", "Financial reports");
  const editors = {
    campaigns: "New campaign",
    content: "New content",
    "campaign-brief": "Edit brief",
    "integrations/github": "Configure repository",
    "studio/create": "New project",
    "audience/template": "New template",
    "audience/edit": "Edit template",
    "feedback/create": "New feedback",
    "feedback/import": "Import feedback",
    "intelligence/note": "New research note",
    "intelligence/experiment": "New experiment",
    "finance/import": "Import events",
    "finance/payout": "New payout",
    "finance/reconcile": "Reconcile month",
  };
  for (const form of $("content").querySelectorAll("form[data-form]")) {
    if (
      form.dataset.form === "studio/create" &&
      !document.querySelector(".creative-project")
    )
      continue;
    if (["audience/template", "audience/edit"].includes(form.dataset.form))
      bindEmailPreview(form);
    if (form.dataset.form === "integrations/github") bindRepository(form);
    if (form.dataset.form === "integrations/firebase") bindFirebase(form);
    const title = editors[form.dataset.form];
    if (title) editor(form, title);
  }
  for (const table of $("content").querySelectorAll(".panel:not(.chart) table"))
    sortable(table);
  for (const project of $("content").querySelectorAll(".creative-project")) {
    const script = project.querySelector("textarea[name=script]");
    script.oninput = () =>
      (project.querySelector(".canvas p").textContent = script.value);
    const strip = document.createElement("div");
    strip.className = "media";
    const owner = project.querySelector("input[name=product]").value;
    for (const asset of (state.assets || []).filter(
      (a) => a.product === owner,
    )) {
      const image = document.createElement("img");
      image.src =
        "/api/asset?id=" +
        encodeURIComponent(asset.id) +
        "&product=" +
        encodeURIComponent(owner);
      image.alt = asset.name;
      image.loading = "lazy";
      strip.append(image);
    }
    if (!strip.children.length)
      strip.textContent = "No saved media for this product.";
    const media = document.createElement("details");
    media.className = "project-media";
    media.open = matchMedia("(min-width:951px)").matches;
    media.innerHTML = "<summary>Project media</summary>";
    media.append(strip);
    project.querySelector("h3").after(media);
    project.prepend(project.querySelector("[data-export]"));
  }
  if ($("campaign-link"))
    $("campaign-link").onclick = () => go("Marketing", "Campaigns");
  if ($("all-alerts"))
    $("all-alerts").onclick = () => $("open-notifications").click();
  for (const b of document.querySelectorAll("[data-service]"))
    b.onclick = () => go("Integrations", b.dataset.service);
  for (const b of document.querySelectorAll("[data-publishing]"))
    b.onclick = () => go("Marketing", "Social media");
  if (product)
    for (const select of document.querySelectorAll(
      '#content select[name="product"]',
    )) {
      if ([...select.options].some((o) => o.value === product)) {
        select.value = product;
        if (["Products", "Integrations", "Marketing"].includes(page))
          for (const o of [...select.options])
            if (o.value !== product) o.remove();
      }
    }
  if (page === "Home" || (page === "Products" && product)) {
    const chart = document.querySelector(".chart"),
      activity = document.querySelector(".activity");
    if (chart && activity) {
      const group = document.createElement("div");
      group.className = "performance";
      if (page === "Products") {
        group.dataset.view = "Overview|Analytics";
        activity.dataset.view = "Overview";
      }
      chart.before(group);
      group.append(chart, activity);
    }
  }
  if (page === "Marketing") {
    const calendar = document.querySelector(".calendar");
    import("./calendar.js").then(({ mount }) => {
      if ($("plan")) mount($("plan"), { state, product, month });
    });
    $("plan").insertAdjacentHTML(
      "afterend",
      '<select id="mode" aria-label="Content layout"><option>List</option><option>Board</option><option>Calendar</option></select>',
    );
    $("mode").onchange = () => {
      calendar
        .querySelectorAll(".lane")
        .forEach((l) => l.replaceWith(...l.children));
      const articles = [...calendar.querySelectorAll(".content-item")];
      if ($("mode").value === "Calendar")
        articles.sort((a, b) => a.dataset.day.localeCompare(b.dataset.day));
      for (const item of articles) {
        const lane =
          $("mode").value === "Board"
            ? item.dataset.status
            : $("mode").value === "Calendar"
              ? item.dataset.day
              : "";
        if (!lane) continue;
        let group = [...calendar.querySelectorAll(".lane")].find(
          (l) => l.dataset.key === lane,
        );
        if (!group) {
          group = document.createElement("div");
          group.className = "lane";
          group.dataset.key = lane;
          group.textContent = lane;
          calendar.append(group);
        }
        group.append(item);
      }
    };
  }
  showView();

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
          $("status").classList.add("message");
          $("status").textContent = e.message;
        }
      }),
  );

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

  bindReport(
    "cost-report",
    "cost-output",
    "costs?month=" +
      encodeURIComponent(month) +
      "&product=" +
      encodeURIComponent(product),
  );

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
          $("status").classList.add("message");
          $("status").textContent = e.message;
        }
      }),
  );

  bindReport(
    "profit-report",
    "profit-output",
    "financials?month=" +
      encodeURIComponent(month) +
      "&product=" +
      encodeURIComponent(product),
  );
  bindReport(
    "provider-report",
    "report-output",
    "report?month=" +
      encodeURIComponent(month) +
      "&product=" +
      encodeURIComponent(product),
  );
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
          go(
            ["Goals", "Briefings"].includes(b.dataset.target)
              ? "Intelligence"
              : "Products",
            b.dataset.target || "Overview",
          );
        }),
    );
  bindRecords($("content"));
  $("content").onclick = ({ target }) => {
    const { tools } = target.dataset;
    if (!tools) return;
    const box = document.createElement("div");
    box.innerHTML = held.get(tools)();
    bindRecords(box);
    target.replaceWith(box);
    box.querySelector("summary,select,textarea")?.focus();
  };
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
  $("search-results").innerHTML = "<h3>Workspaces</h3>";
  for (const workspace of [...pages, "Integrations"]) {
    if (
      !workspace
        .toLowerCase()
        .includes($("search-query").value.trim().toLowerCase())
    )
      continue;
    const command = document.createElement("button");
    command.textContent = "Go to " + workspace;
    command.onclick = () => {
      $("search-dialog").close();
      go(workspace);
    };
    $("search-results").append(command);
  }
  if (results.length)
    $("search-results").insertAdjacentHTML("beforeend", "<h3>Records</h3>");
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
      go(
        result.page,
        {
          Campaign: "Campaigns",
          Content: "Content calendar",
          Feedback: "Feedback",
          Research: "Research & competitors",
          Experiment: "Growth experiments",
        }[result.type],
      );
      const heading = [
        ...document.querySelectorAll("#content h3,#content h4"),
      ].find((h) => h.textContent === result.title);
      if (heading) {
        reveal(heading);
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
  if (
    $("login").hidden &&
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "k"
  ) {
    event.preventDefault();
    if (!document.querySelector("dialog[open]")) $("open-search").click();
  }
});

$("open-settings").onclick = () => {
  $("account-summary").textContent = $("profile").innerText.replaceAll(
    "\n",
    " · ",
  );
  const form = $("settings-form"),
    preferences = state.settings || {
      theme: "dark",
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
  document.body.classList.remove("more");
  $("settings-dialog").showModal();
};
$("other-sessions").onclick = async () => {
  const button = $("other-sessions");
  button.disabled = true;
  try {
    const { revoked } = await api("sessions/revoke-others", {});
    $("settings-status").textContent = revoked
      ? "Other sessions signed out: " + revoked
      : "No other active sessions.";
  } catch (e) {
    $("settings-status").textContent = e.message;
  } finally {
    button.disabled = false;
  }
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
    temporaryTheme = undefined;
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
          `<article class="notification-item" data-category="${esc(n.key.split(":")[0])}" data-level="${esc(n.severity)}" data-read="${n.dismissed ? "Dismissed" : n.read ? "Read" : "Unread"}">${chip(n.severity, n.severity === "critical" ? "bad" : n.severity === "warning" ? "warn" : "neutral")}<h3>${esc(n.title)}</h3><p>${esc(state.products.find((p) => p.id === n.product)?.name || (n.product ? "Product" : "Business"))} · ${esc(n.severity)} · ${n.active ? "Active" : "Resolved"} · ${n.dismissed ? "Dismissed" : n.read ? "Read" : "Unread"}</p><p>${esc(new Date(n.updated).toLocaleString())}</p><button data-link="${esc(n.product ?? "")}">${n.key.startsWith("directory:") ? "Manage accounts" : n.key.startsWith("goal:") ? "Open goals" : n.key.startsWith("briefing:") ? "Open briefings" : "Open product"}</button><button data-notification="${esc(n.key)}" data-product="${esc(n.product ?? "")}" data-action="${n.read ? "unread" : "read"}">${n.read ? "Mark unread" : "Mark read"}</button>${!n.dismissed ? `<button data-notification="${esc(n.key)}" data-product="${esc(n.product ?? "")}" data-action="dismiss">Dismiss alert</button>` : ""}</article>`,
      )
      .join("") || "<p>No notification history for this product.</p>";
  filterList(
    $("notification-history"),
    [...document.querySelectorAll(".notification-item")],
    "notifications",
    [
      ["category", "categories"],
      ["level", "severities"],
      ["read", "states"],
    ],
  );
  for (const b of document.querySelectorAll("[data-link]"))
    b.onclick = () => {
      $("notification-dialog").close();
      $("product").value = b.dataset.link;
      const category = b.parentElement.dataset.category;
      if (category === "directory") return go("Integrations", "Accounts");
      if (category === "goal") return go("Intelligence", "Goals");
      if (category === "briefing") {
        const { notification } = b.nextElementSibling.dataset;
        opening = { briefings: { id: notification.slice(9) } };
        return go("Intelligence", "Briefings");
      }
      go(
        "Products",
        category === "github"
          ? "Development"
          : category === "feedback"
            ? "Feedback"
            : "Product health",
      );
    };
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
  document.body.classList.remove("more");
  notificationHistory();
  $("notification-dialog").showModal();
};

// Without entries the chart says what is missing instead of that nothing was sold.
function revenueChart(entries, product, month, missing) {
  let report, error;
  try {
    let range = monthRange(month);
    if (chartRange === "year")
      range = {
        start: month.slice(0, 4) + "-01-01",
        end: month.slice(0, 4) + "-12-31",
      };
    if (chartRange === "custom") range = { start: chartStart, end: chartEnd };
    report = revenueReport(entries ?? [], {
      product,
      ...range,
      grain: chartGrain,
    });
  } catch (e) {
    error = e.message;
  }
  const period =
    chartRange === "month"
      ? "Monthly"
      : chartRange === "year"
        ? "Yearly"
        : "Custom";
  const controls = `<details class="chart-options" ${error ? "open" : ""}><summary>${chartGrain} · ${period} ⌄</summary><form id="chart-form"><label>Chart granularity<select name="grain" aria-label="Chart granularity">${["daily", "weekly", "monthly", "annual"].map((value) => `<option ${value === chartGrain ? "selected" : ""}>${value}</option>`).join("")}</select></label><label>Chart date range<select name="range" aria-label="Chart date range">${[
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
    )}</select></label><label class="custom">Chart start<input name="start" type="date" value="${esc(chartStart)}"></label><label class="custom">Chart end<input name="end" type="date" value="${esc(chartEnd)}"></label><button aria-label="Apply chart range">Apply</button></form></details>`;
  if (error)
    return `<section class="panel chart" data-view="Analytics|Business analytics|Overview"><h3>Revenue performance</h3>${controls}<p role="alert">${esc(error)}</p></section>`;
  return `<section data-view="${page === "Products" ? "Analytics" : page === "Intelligence" ? "Business analytics" : "Overview"}" class="panel chart"><div class="chart-head"><h3>Revenue performance</h3>${controls}</div>${lineChart(report, money, entries ? undefined : missing)}<details class="chart-data"><summary>Chart data &amp; comparison</summary><div id="revenue-range-total" data-figures="range">${report.total === null ? (entries ? "No revenue recorded" : missing) : money(report.total) + " recorded"} · Previous ${esc(report.previousStart)} – ${esc(report.previousEnd)}: ${report.previousTotal === null ? "Unavailable" : money(report.previousTotal)} ${report.change === null ? "" : '<span class="' + (report.change < 0 ? "loss" : "gain") + '">' + money(report.change) + (report.percent === null ? "" : " (" + report.percent.toFixed(1) + "%)") + "</span>"}</div><p>${esc(report.coverage)} Chart filters only affect this chart.</p><div class="table-scroll"><table><caption>Revenue buckets for selected chart period</caption><thead><tr><th scope="col">Period (UTC)</th><th scope="col">Recorded revenue</th></tr></thead><tbody data-figures="buckets">${report.buckets.map((b) => `<tr><th scope="row">${esc(b.label)}</th><td>${b.cents === null ? "Unavailable" : money(b.cents)}</td></tr>`).join("")}</tbody></table></div></details></section>`;
}

function templateFields(t = {}) {
  return `<label>Email template name<input name="name" maxlength="200" value="${esc(t.name || "")}" required></label><label>Email subject<input name="subject" maxlength="200" value="${esc(t.subject || "")}" required></label><label>Email template body<textarea name="body" maxlength="4000" required>${esc(t.body || "")}</textarea></label>
<details><summary>Preview email</summary><p>Use {{name}} for a sample substitution. Preview values stay on this device. Drafts keep the original placeholder.</p>
<label>Sample name<input class="sample" maxlength="200" autocomplete="off"></label>
<label>Preview format<select class="format"><option>Formatted</option><option>Plain text</option><option>HTML source</option></select></label>
<article class="email-proof content-copy"></article></details>`;
}
function bindEmailPreview(form) {
  const proof = form.querySelector(".email-proof");
  function render() {
    const sample = form.querySelector(".sample").value;
    const fill = (field) =>
      form.elements
        .namedItem(field)
        .value.replaceAll("{{name}}", () => sample || "{{name}}");
    const subject = fill("subject"),
      body = fill("body");
    const heading = document.createElement("strong"),
      copy = document.createElement("p");
    heading.textContent = subject;
    body.split("\n").forEach((line, index) => {
      if (index) copy.append(document.createElement("br"));
      copy.append(line);
    });
    switch (form.querySelector(".format").value) {
      case "Formatted":
        proof.replaceChildren(heading, copy);
        break;
      case "HTML source":
        proof.textContent = copy.outerHTML;
        break;
      default:
        proof.textContent = subject + "\n\n" + body;
    }
  }
  form.addEventListener("input", render);
  render();
}

function bindFirebase(form) {
  const button = form.querySelector("[data-discover]"),
    info = form.querySelector("[role=status]"),
    list = form.querySelector("datalist");
  const { accessToken, project, product } = form.elements;
  let revision = 0;
  function reset() {
    revision++;
    list.replaceChildren();
    project.value = "";
    info.textContent = "";
  }
  accessToken.oninput = reset;
  product.onchange = reset;
  button.onclick = async () => {
    if (!accessToken.reportValidity()) return;
    reset();
    const id = revision;
    button.disabled = true;
    info.textContent = "Looking up authorized Firebase projects…";
    try {
      const rows = await api("integrations/firebase-list", {
        accessToken: accessToken.value,
      });
      if (id !== revision || !form.isConnected) return;
      list.replaceChildren(...rows.map((r) => new Option(r.label, r.id)));
      info.textContent = rows.length
        ? rows.length + " active projects available. Choose a project ID below."
        : "No active projects found. Check access or enter an ID.";
    } catch {
      if (id === revision)
        info.textContent =
          "Discovery failed. Check token expiry and project permissions or enter an ID.";
    } finally {
      button.disabled = false;
    }
  };
}

function bindRepository(form) {
  const product = form.elements.namedItem("product"),
    access = form.elements.namedItem("access"),
    repo = form.elements.namedItem("repository");
  const refresh = () => {
    access.replaceChildren(new Option("Public · no token", ""));
    repo.readOnly = false;
    repo.value = "";
    if (!state.directory?.enabled) return;
    for (const a of state.directory.accounts) {
      if (a.provider !== "github") continue;
      for (const m of a.mappings) {
        if (!m.scope || m.scope !== product.value) continue;
        const resource = a.resources.find(
          (r) => r.resource === m.resource && r.available,
        );
        if (!resource) continue;
        const choice = new Option(
          a.label + " · " + resource.name,
          resource.name,
        );
        choice.dataset.account = a.id;
        choice.dataset.resource = m.resource;
        access.add(choice);
      }
    }
  };
  product.onchange = refresh;
  access.onchange = () => {
    repo.readOnly = !!access.value;
    repo.value = access.value;
  };
  refresh();
}
