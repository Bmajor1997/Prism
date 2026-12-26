import { esc, icon } from "./ui.js";

const $ = (id) => document.getElementById(id);
export function route(state, pages, sections) {
  const q = new URLSearchParams(location.hash.slice(1));
  let page = [...pages, "Integrations", "Studio"].includes(q.get("page"))
    ? q.get("page")
    : "Home";
  let section = q.get("section");
  if (page === "Marketing") {
    if (section === "Marketing Studio") {
      page = "Studio";
      section = q.get("tool");
    }
    if (section === "Creative assets") section = "Campaigns";
    if (section === "Growth analytics") section = "Marketing Analytics";
  }
  const view = sections[page]?.includes(section) ? section : "";
  const id = q.get("product");
  const product = state.products.some((p) => p.id === id) ? id : "";
  const date = q.get("month");
  return {
    page,
    view,
    product,
    month:
      /^[0-9]{4}-(0[1-9]|1[012])$/.test(date) && !date.startsWith("0000")
        ? date
        : "",
    missing: !!id && !product,
  };
}
export function locationBar(page, view, replace) {
  const studio = page === "Studio";
  if (studio) page = "Marketing";
  const product = $("product").value;
  const path = [page === "Home" ? "Overview" : page];
  if (product) path.push($("product").selectedOptions[0].textContent);
  if (studio) path.push("Marketing Studio");
  if (view) path.push(view);
  $("crumb").textContent = "Workspace / " + path.join(" / ");
  $("crumb").title = $("crumb").textContent;
  document.title = path.join(" · ") + " — Prism";
  if (!$("login").hidden) return;
  const params = new URLSearchParams({ page });
  if (studio) params.set("section", "Marketing Studio");
  if (view) params.set(studio ? "tool" : "section", view);
  if (product) params.set("product", product);
  params.set("month", $("month").value);
  const hash = "#" + params;
  if (hash !== location.hash)
    history[replace ? "replaceState" : "pushState"](null, "", hash);
}

export function status(text, tone = "neutral") {
  return `<span class="status ${tone}">${esc(text)}</span>`;
}
export function connection(record) {
  const message = record.error || record.status || "";
  if (/expired|unauthorized|401/i.test(message))
    return status("Refresh credentials", "bad");
  if (record.error || /fail/i.test(message))
    return status("Sync failed", "bad");
  if (record.last_received) return status("Delivery observed", "good");
  if (record.last_sync) return status("Synced", "good");
  return status("Awaiting sync", "warn");
}
export function unavailable(names, reason) {
  return `<div class="signals">${names.map((name) => `<div><strong>${esc(name)}</strong>${status("Unavailable")}</div>`).join("")}</div><p>${esc(reason)}</p>`;
}
function shortcut(tab, symbol, title, value, caption) {
  return `<button class="summary-link" data-section="${tab}">${icon(symbol)}<span>${title}</span><strong data-figures="shortcut:${esc(title)}">${esc(value)}</strong><small>${esc(caption)} →</small></button>`;
}
export function headquarters(state, product, expenses, scope) {
  const app = state.products.find((p) => p.id === product);
  const kit = scope(state.brands)[0];
  const description = app.description || kit?.description;
  const dev = scope(state.development)[0];
  const issues = scope(state.feedback).filter((f) => f.status !== "resolved");
  const campaigns = scope(state.campaigns);
  const alerts = scope(state.notifications).filter(
    (n) => n.active && !n.dismissed && n.severity !== "info",
  );
  const connected = [
    state.integrations,
    state.firebase,
    state.webhookHealth,
  ].filter((list) => scope(list).length);
  const intro = `<section class="product-meta" data-view="Overview"><span>${esc(app.type || "Product")} · ${connected.length ? connected.length + " services configured or observed" : "No integration activity recorded"}</span>${description ? `<p>${esc(description)}</p>` : ""}<button data-section="Infrastructure">Product settings</button></section>`;
  const summaries = [
    shortcut(
      "Subscriptions",
      "Finance",
      "Expenses",
      expenses,
      "Recorded this month",
    ),
    shortcut(
      "Product health",
      "Intelligence",
      "Active alerts",
      alerts.length,
      "Monitoring coverage",
    ),
    shortcut(
      "Development",
      "Studio",
      "Development",
      dev?.snapshot.health.replaceAll("_", " ") || "No snapshot",
      dev?.repository || "GitHub activity",
    ),
    shortcut(
      "Feedback",
      "Notifications",
      "Open feedback",
      issues.length,
      issues.filter((f) => f.priority === "urgent").length + " urgent",
    ),
    shortcut(
      "Marketing",
      "Marketing",
      "Campaigns",
      campaigns.length,
      scope(state.content).length + " content items",
    ),
    shortcut(
      "Infrastructure",
      "Integrations",
      "Services",
      connected.length,
      "Check connections",
    ),
  ].join("");
  const overview = `<div class="summary-grid" data-view="Overview">${summaries}</div>`;
  const health = `<section data-view="Product health" class="panel"><h3>Monitoring coverage</h3>${unavailable(["Crashes", "Errors", "Performance", "Affected users", "Stack traces", "AI debugging"], "No runtime telemetry is connected. Alerts below reflect saved feedback and integration events.")}<h3>Incident details</h3>${alerts.map((n) => `<details><summary>${status(n.severity, n.severity === "critical" ? "bad" : "warn")} ${esc(n.title)}</summary><p>${esc(n.updated)} · ${n.read ? "Read" : "Unread"}</p></details>`).join("") || "<p>No active alerts recorded.</p>"}</section>`;
  // With a source connected, its own report on this tab says what is known.
  const measured = state.directory?.accounts.some(
    (a) =>
      /^(posthog|google)/.test(a.provider) &&
      a.mappings.some((m) => m.scope === product),
  );
  const analytics = measured
    ? ""
    : `<section class="panel" data-view="Analytics"><h3>Usage and growth</h3>${unavailable(["User activity", "Acquisition", "Engagement", "Retention", "Conversion", "Performance"], "No analytics provider is connected. Financial metrics use recorded ledger entries.")}</section>`;
  return { intro, body: overview + health + analytics };
}

export function marketingSummary(campaigns, items) {
  const counts = ["draft", "active", "completed"].map(
    (k) => campaigns.filter((c) => c.status === k).length,
  );
  return `<div class="summary-grid">${["Draft campaigns", "Active campaigns", "Completed campaigns"].map((name, i) => shortcut("Campaigns", "Marketing", name, counts[i], "Campaigns")).join("")}</div>
 <div class="split"><section><h4>Latest campaigns</h4>${
   campaigns
     .slice(-5)
     .reverse()
     .map(
       (c) =>
         `<p class="row">${esc(c.name)}${status(c.status, c.status === "active" ? "good" : "neutral")}</p>`,
     )
     .join("") || "<p>Create a draft in Campaigns to get started.</p>"
 }<button data-section="Campaigns">Campaigns →</button></section>
 <section><h4>Publishing plan</h4>${
   items
     .slice(0, 5)
     .map((c) => `<p class="row">${esc(c.title)}${status(c.status)}</p>`)
     .join("") || "<p>Plan posts and review content in the calendar.</p>"
 }<button data-section="Content calendar">Content calendar →</button></section></div><small>Planning only · Videos and emails go out only after separate approval.</small>`;
}

export function filterList(
  container,
  items,
  label,
  keys,
  matches = () => true,
  pageSize = Infinity,
) {
  if (!container || !items.length) return;
  const controls = document.createElement("div");
  controls.className = "filters";
  const query = document.createElement("input");
  query.type = "search";
  query.placeholder = "Search " + label;
  query.setAttribute("aria-label", query.placeholder);
  controls.append(query);
  const selectors = keys.map(([key, name]) => {
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Filter " + label + " by " + name);
    select.add(new Option("All " + name, ""));
    for (const value of new Set(
      items.map((item) => item.dataset[key]).filter(Boolean),
    ))
      select.add(new Option(value, value));
    controls.append(select);
    return { key, select };
  });
  const empty = document.createElement("p");
  empty.textContent = "No matching " + label + ".";
  empty.role = "status";
  empty.hidden = true;
  const strings = items.map((item) => item.textContent.toLowerCase());
  let offset = 0;
  const previous = document.createElement("button"),
    next = document.createElement("button"),
    count = document.createElement("span");
  previous.textContent = "Previous";
  next.textContent = "Next";
  count.role = "status";
  function display() {
    const term = query.value.trim().toLowerCase();
    let total = 0;
    items.forEach((item, i) => {
      const hit =
        matches(item) &&
        strings[i].includes(term) &&
        selectors.every(
          ({ key, select }) =>
            !select.value || select.value === item.dataset[key],
        );
      item.hidden = !hit || total < offset || total >= offset + pageSize;
      if (hit) total++;
    });
    empty.hidden = total > 0;
    previous.hidden = count.hidden = next.hidden = total <= pageSize;
    previous.disabled = !offset;
    next.disabled = offset + pageSize >= total;
    count.textContent =
      offset + 1 + "–" + Math.min(offset + pageSize, total) + " of " + total;
  }
  if (items.length > pageSize) {
    previous.onclick = () => {
      offset -= pageSize;
      display();
    };
    next.onclick = () => {
      offset += pageSize;
      display();
    };
    controls.append(previous, count, next);
  }
  controls.oninput = () => {
    offset = 0;
    display();
  };
  if (Number.isFinite(pageSize)) display();
  container.prepend(controls, empty);
  return controls;
}

let activeProject;
export function selectProject(id) {
  activeProject = id;
}
export function bindWorkspace(root, go, page) {
  root
    .querySelectorAll("[data-section]")
    .forEach((b) => (b.onclick = () => go(page, b.dataset.section)));
  const feedback = [...root.querySelectorAll(".feedback-item")];
  const inbox = $("feedback-filter");
  const feedbackControls = filterList(
    feedback[0]?.parentElement,
    feedback,
    "feedback",
    [
      ["feedbackStatus", "statuses"],
      ["feedbackPriority", "priorities"],
      ["type", "types"],
    ],
    ({ dataset }) => {
      const resolved = dataset.feedbackStatus === "resolved";
      switch (inbox.value) {
        case "open":
          return !resolved;
        case "urgent":
          return !resolved && dataset.feedbackPriority === "urgent";
        case "resolved":
          return resolved;
        default:
          return true;
      }
    },
    25,
  );
  if (feedbackControls) inbox.onchange = feedbackControls.oninput;
  const research = [...root.querySelectorAll(".research-note")];
  filterList(research[0]?.parentElement, research, "research", [
    ["kind", "categories"],
  ]);
  const grid = root.querySelector(".campaign-grid");
  if (grid) {
    const cards = [...grid.children];
    const controls = filterList(grid.parentElement, cards, "campaigns", [
      ["stage", "stages"],
    ]);
    if (controls) {
      const toggle = document.createElement("button");
      toggle.textContent = "Board view";
      toggle.setAttribute("aria-pressed", "false");
      toggle.onclick = () => {
        const board = toggle.getAttribute("aria-pressed") === "false";
        toggle.setAttribute("aria-pressed", String(board));
        toggle.textContent = board ? "Card view" : "Board view";
        if (!board) {
          grid.replaceChildren(...cards);
          return;
        }
        grid.replaceChildren();
        for (const stage of ["draft", "active", "completed"]) {
          const lane = document.createElement("div");
          lane.innerHTML = "<h4>" + stage + "</h4>";
          lane.append(...cards.filter((card) => card.dataset.stage === stage));
          grid.append(lane);
        }
      };
      controls.append(toggle);
    }
  }
  const projects = [...root.querySelectorAll(".creative-project")];
  if (projects.length) {
    const picker = document.createElement("select");
    picker.setAttribute("aria-label", "Active creative project");
    projects.forEach((project, i) => {
      picker.add(
        new Option(project.querySelector("h3").textContent, String(i)),
      );
      const scenes = project.querySelector("ol");
      if (!scenes.children.length)
        scenes.insertAdjacentHTML(
          "afterend",
          "<p>No scenes yet. Add a scene to start the storyboard.</p>",
        );
    });
    const selected = projects.findIndex(
      (item) => item.querySelector("input[name=id]").value === activeProject,
    );
    if (selected !== -1) picker.selectedIndex = selected;
    picker.onchange = () => {
      selectProject(
        projects[picker.selectedIndex].querySelector("input[name=id]").value,
      );
      projects.forEach((project, i) =>
        project.classList.toggle(
          "inactive-project",
          picker.selectedIndex !== i,
        ),
      );
    };
    const toolbar = document.createElement("div");
    toolbar.className = "project-toolbar";
    toolbar.dataset.view = projects[0].dataset.view;
    toolbar.append("Editing ", picker);
    projects[0].before(toolbar);
    picker.onchange();
  }
}
