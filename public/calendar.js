import { esc } from "./ui.js";

// The month's plan: content with a date, and the publications that carry it.
if (globalThis.document && !document.querySelector('link[href="/insight.css"]'))
  await new Promise((done) => {
    const styles = document.createElement("link");
    styles.rel = "stylesheet";
    styles.href = "/insight.css";
    styles.onload = styles.onerror = done;
    document.head.append(styles);
  });
const names = {
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
  facebook: "Facebook",
  email: "Email",
  other: "Other",
};
const tones = {
  published: "good",
  failed: "bad",
  unknown: "warn",
  approved: "good",
  scheduled: "accent",
  uploading: "accent",
  processing: "accent",
};
export function planned(content, publications, month) {
  const live = publications.filter((p) => p.status !== "cancelled");
  // A publication says more than the plan it came from, in any month. A failed
  // one leaves the plan open. So does a published one when the content was
  // planned again afterwards, for a later day.
  const covered = (c) =>
    live.some(
      (p) =>
        p.content === c.id &&
        p.status !== "failed" &&
        (p.status !== "published" ||
          p.created >= Date.parse(c.updated) ||
          c.scheduled.slice(0, 10) <=
            new Date(p.finished).toISOString().slice(0, 10)),
    );
  const sent = live
    .map((p) => ({
      ...p,
      at: new Date(p.finished ?? p.due).toISOString(),
      sent: true,
    }))
    .filter((p) => p.at.startsWith(month));
  return [
    ...sent,
    ...content
      .filter((c) => c.scheduled?.startsWith(month) && !covered(c))
      .map((c) => ({ ...c, at: c.scheduled })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}
export function plan(entries, period) {
  // Only a real year and month reach the page.
  const [, year, number] = /^(\d{4})-(\d{2})$/.exec(period) ?? [];
  if (!year) return "";
  const month = `${Number(year)}-${String(Number(number)).padStart(2, "0")}`;
  const first = new Date(month + "-01T00:00:00Z"),
    days = new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    ).getUTCDate();
  const cells = Array.from({ length: days }, (_, i) => {
    const date = month + "-" + String(i + 1).padStart(2, "0");
    const own = entries.filter((e) => e.at.startsWith(date));
    const said = new Date(date).toLocaleDateString("en-US", {
      timeZone: "UTC",
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    return `<li${i ? "" : ` class="from-${first.getUTCDay()}"`}${own.length ? "" : " data-empty"}><time datetime="${date}" aria-label="${said}">${i + 1}<span> ${esc(said.split(",")[0])}</span></time>${own
      .map(
        (e) =>
          `<a class="plan-entry is-${tones[e.status] ?? "neutral"}" href="${e.sent ? esc("#" + new URLSearchParams({ page: "Marketing", section: "Social media", product: e.product })) : "#content-" + esc(e.id)}"${e.sent ? "" : ` data-content="${esc(e.id)}"`}><b>${esc(e.title)}</b><small>${esc(e.at.slice(11, 16))} · ${esc(names[e.platform] ?? e.platform)}</small><small>${esc(e.sent ? e.status[0].toUpperCase() + e.status.slice(1) : "Plan · " + e.status)}</small></a>`,
      )
      .join("")}</li>`;
  }).join("");
  return `<div class="plan-days" aria-hidden="true">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => `<span>${d}</span>`).join("")}</div><ol class="plan">${cells}</ol>`;
}
export function mount(host, { state, product, month }) {
  const content = (state.content ?? []).filter(
    (c) => !product || c.product === product,
  );
  const publications = (state.publications ?? []).filter(
    (p) => !product || p.product === product,
  );
  const every = [...content, ...publications];
  const platforms = [...new Set(every.map((e) => e.platform))].sort();
  const products = state.products.filter((p) =>
    every.some((e) => e.product === p.id),
  );
  const pick = (name, label, any, rows) =>
    `<label>${label}<select name="${name}"><option value="">${any}</option>${rows.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join("")}</select></label>`;
  host.innerHTML = `<form class="filters" aria-label="Filter the calendar">${pick(
    "platform",
    "Platform",
    "All platforms",
    platforms.map((p) => [p, names[p] ?? p]),
  )}${
    product
      ? ""
      : pick(
          "product",
          "Product",
          "All products",
          products.map((p) => [p.id, p.name]),
        )
  }</form><p role="status"></p><div class="plan-body"></div>`;
  const form = host.querySelector("form");
  const draw = () => {
    const v = Object.fromEntries(new FormData(form));
    const fits = (e) =>
      (!v.platform || e.platform === v.platform) &&
      (!v.product || e.product === v.product);
    const entries = planned(
      content.filter(fits),
      publications.filter(fits),
      month,
    );
    host.querySelector("[role=status]").textContent = entries.length
      ? `${entries.length} ${entries.length === 1 ? "entry has" : "entries have"} a date this month. Times are UTC.`
      : "Nothing has a date this month. Give approved content a schedule below.";
    host.querySelector(".plan-body").innerHTML = plan(entries, month);
    const shown = new Set(content.filter(fits).map((c) => c.id));
    for (const item of host.parentElement.querySelectorAll(".content-item"))
      item.classList.toggle(
        "is-filtered",
        !shown.has(item.id.replace("content-", "")),
      );
  };
  form.onchange = draw;
  host.reset = () => {
    form.reset();
    draw();
  };
  form.onsubmit = (e) => e.preventDefault();
  // A plan entry opens its content on this page.
  host.onclick = (e) => {
    const link = e.target.closest("[data-content]");
    if (!link) return;
    e.preventDefault();
    const item = document.getElementById("content-" + link.dataset.content);
    if (!item) return;
    item.tabIndex = -1;
    item.focus();
    item.scrollIntoView({ block: "start" });
  };
  draw();
}
