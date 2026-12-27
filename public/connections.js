import { denied, freshness } from "./freshness.js";
import { esc } from "./ui.js";
import { status } from "./workspace.js";

const field = (name, value) =>
  `<input type="hidden" name="${name}" value="${esc(value)}">`;
const form = (
  action,
  fields,
  label,
  row,
) => `<form data-form="provider-account">
${field("action", action)}${row ? field("id", row.id) + field("revision", row.revision) : ""}
${fields}<button>${esc(label)}</button></form>`;
const secret =
  '<label>API credential<input name="secret" type="password" autocomplete="new-password" required minlength="12" maxlength="512"></label>';
const when = (value) =>
  value ? esc(new Date(value).toLocaleString()) : "Never";
function health(a) {
  if (a.lease_until > Date.now()) return status("Discovering…");
  if (a.error) return status(a.error, "bad");
  if (!a.last_success) return status("Queued");
  if (Date.now() > a.last_success + a.minutes * 60000 + 300000)
    return status("Stale", "warn");
  return status("Directory synced", "good");
}
function jobControls(a) {
  const runs = a.runs || [];
  const running = runs[0]?.outcome === "Running" && a.lease_until > Date.now();
  const history = runs
    .map(
      (r) =>
        `<li><strong>${esc(r.outcome === "Running" && !running ? "Awaiting recovery" : r.outcome)}</strong> · ${when(r.started)}${r.finished == null ? "" : " · " + (Math.max(0, r.finished - r.started) / 1000).toFixed(1) + " s"}${r.items == null ? "" : " · " + r.items + " resources"}${r.reason ? " · " + esc(r.reason) : ""}</li>`,
    )
    .join("");
  return `${running ? form("cancel", field("run", runs[0].id), "Cancel discovery", a) : ""}
 <details><summary>Discovery history · ${runs.length}</summary>
 ${history ? "<ol>" + history + "</ol>" : "<p>No recorded runs yet.</p>"}
 ${a.lease_until ? "" : form("interval", `<label>Discovery interval<select name="minutes">${[60, 360, 1440].map((m) => `<option value="${m}" ${a.minutes === m ? "selected" : ""}>${m / 60} h</option>`).join("")}</select></label>`, "Save interval", a)}
 </details>`;
}
function account(a, providers, products, product, enabled) {
  const available = a.resources.filter((r) => r.available);
  const linked = a.mappings
    .map((m) => {
      const item = a.resources.find((r) => r.resource === m.resource);
      const owner = m.scope
        ? products.find((p) => p.id === m.scope)?.name
        : "Business";
      return `<li>${esc(owner)} · ${esc(item.name)} ${item.available ? "" : status("Unavailable", "warn")}${form("unmap", field("scope", m.scope) + field("resource", m.resource), "Unlink", a)}</li>`;
    })
    .join("");
  const options = available
    .map(
      (r) =>
        `<option value="${esc(r.resource)}">${esc(r.name)} · ${esc(r.detail)}</option>`,
    )
    .join("");
  const scope = products
    .map(
      (p) =>
        `<option value="${esc(p.id)}" ${product === p.id ? "selected" : ""}>${esc(p.name)}</option>`,
    )
    .join("");
  const canSync =
    enabled &&
    !(
      a.blocked_until > Date.now() ||
      a.lease_until > Date.now() ||
      a.last_attempt > Date.now() - 300000 ||
      (a.error === "Rate limited" && a.due > Date.now())
    );
  return `<article><h4>${esc(a.label)} · ${esc(providers.find((p) => p.id === a.provider).name)}</h4>${health(a)}
 <p>Last attempt · ${when(a.last_attempt)}<br>Last success · ${when(a.last_success)}<br>Scheduled · ${when(a.due)} · Every ${a.minutes / 60} h</p>
 ${a.blocked_until > Date.now() ? `<p role="status">GitHub quota exhausted · Discovery and mapped reads paused until ${when(a.blocked_until)}</p>` : ""}
 ${a.remaining === null ? "" : `<p>Last reported quota remaining · ${a.remaining}</p>`}
 ${a.error ? "<p>Check credential permissions, region and provider limits. The previous inventory may be stale.</p>" : ""}
 ${linked ? "<ul>" + linked + "</ul>" : ""}
 ${options && !a.error && enabled ? form("map", `<label>Resource<select name="resource">${options}</select></label><label>Assign to<select name="scope"><option value="">Business</option>${scope}</select></label>`, "Link resource", a) : ""}
 ${a.last_success && !options ? "<p>No currently accessible resources.</p>" : ""}
 ${canSync ? form("sync", "", "Sync now", a) : enabled ? "<p>Manual sync has a five-minute cooldown and respects rate limits.</p>" : ""}
 ${jobControls(a)}
 <details><summary>Manage access</summary><p>Reconnecting clears resource links and deletes the reports saved through them. Disconnecting removes this account, mappings and cached reports from Prism only.</p>
 ${enabled && !a.provider.startsWith("google") ? form("rotate", secret + '<label><input type="checkbox" required> Delete saved reports from this account and reconnect</label>', "Reconnect", a) : ""}${form("disconnect", '<label><input type="checkbox" required> Confirm removal</label>', "Disconnect", a)}
 ${
   enabled && a.provider.startsWith("google")
     ? `<form data-form="google/revoke">
 ${field("id", a.id) + field("revision", a.revision)}
 <label><input type="checkbox" name="confirm" value="revoke-google-grant" required> Revoke at Google and remove ${esc(a.label)} from Prism. This can revoke other grants for the same Google user and developer project.</label>
 <button>Revoke Google access</button></form>`
     : ""
 }</details></article>`;
}

// The services without a panel of their own, each with what Prism last saw.
export function otherServices(state, product) {
  const accounts = state.directory?.accounts ?? [];
  const discovered = [
    ["PostHog analytics", "posthog", "posthogEU"],
    ["Google Analytics", "googleAnalytics"],
    ["Google Search Console", "googleSearch"],
    ["Google Cloud", "googleCloud"],
    ["Resend delivery", "resend"],
  ].map(([name, ...providers]) => [
    name,
    "Accounts",
    accounts
      .filter((a) => providers.includes(a.provider))
      .map(
        (a) =>
          `${esc(a.label)} · ${health(a)} · ${a.last_success ? when(a.last_success) : "Never synced"}`,
      ),
  ]);
  const publishing = [
    ["YouTube", "youtube"],
    ["Instagram", "instagram"],
    ["TikTok", "tiktok"],
  ].map(([name, platform]) => [
    name,
    "",
    (state.social ?? [])
      .filter(
        (a) => a.platform === platform && (!product || a.product === product),
      )
      .map(
        (a) =>
          `${esc(state.products.find((p) => p.id === a.product)?.name)} · ${esc(a.name)} · ${a.error ? status(a.error, "bad") : status("Connected", "good")}`,
      ),
  ]);
  return [...discovered, ...publishing]
    .map(
      ([name, section, rows]) =>
        `<article><h4>${name}</h4>${rows.map((r) => `<p>${r}</p>`).join("") || `<p>${status("Disconnected")} No connected account</p>`}${section ? `<button data-service="${section}">Manage ${name}</button>` : `<button data-publishing>Manage ${name}</button>`}</article>`,
    )
    .join("");
}
export function connections(state, page, product) {
  if (!state.directory) return "";
  const { enabled, accounts, providers } = state.directory;
  if (page === "Integrations") {
    const cards = providers
      .map((p) =>
        p.id.startsWith("google")
          ? `<article><h4>${esc(p.name)}</h4><p>${esc(p.permission)} · Renewable read-only directory access.</p>
${
  enabled
    ? `<details><summary>Authorize ${esc(p.name)}</summary><p>Register this exact redirect for a Google web client you control. Use your own client only.</p><code>${esc(location.origin)}/google/return</code>
<form data-form="google/start">${field("provider", p.id)}<label>Account label<input name="label" required maxlength="64"></label><label>Google client ID<input name="client" required></label><label>Google client secret<input type="password" name="clientSecret" required autocomplete="new-password"></label><button>Continue to Google</button></form></details>`
    : ""
}</article>`
          : `<article><h4>${esc(p.name)}</h4><p>${esc(p.permission)}</p>${enabled ? `<details><summary>Connect account</summary>${form("connect", field("provider", p.id) + '<label>Account label<input name="label" maxlength="64" required></label>' + secret + '<label>Discovery interval<select name="minutes"><option value="1440">Daily</option><option value="360">6 hours</option><option value="60">Hourly</option></select></label>', "Save and discover")}</details>` : ""}</article>`,
      )
      .join("");
    return `<section class="panel registry" data-view="Accounts"><h3>Connected accounts</h3>
 <p>Read-only discovery. Linking records ownership only. Reporting, sending and publishing require separate capabilities.</p>
 ${enabled ? "" : status("Set up the deployment credential vault before connecting accounts.", "warn")}
 <button id="refresh-directory">Refresh status</button>
 <div class="services">${accounts.map((a) => account(a, providers, state.products, product, enabled)).join("") || "<p>No saved accounts.</p>"}</div>
 <h3>Available directories</h3><div class="services">${cards}</div></section>`;
  }
  const target = {
    Marketing: "Social media|Email marketing|Marketing Analytics",
    Products: "Infrastructure",
    Intelligence: "Application health",
    Finance: "Financial reports",
  }[page];
  if (!target) return "";
  const rows = accounts.flatMap((a) =>
    a.mappings
      .filter(
        (m) =>
          (!product || m.scope === product) &&
          (page !== "Marketing" ||
            [
              "resend",
              "posthog",
              "posthogEU",
              "googleAnalytics",
              "googleSearch",
            ].includes(a.provider)) &&
          (page !== "Finance" || a.provider === "revenuecat"),
      )
      .map((m) => {
        const r = a.resources.find((i) => i.resource === m.resource);
        return `<p>${esc(m.scope ? state.products.find((p) => p.id === m.scope)?.name : "Business")} · ${esc(a.label)} · ${esc(r.name)} · ${r.available ? health(a) : status("Unavailable", "warn")}</p>`;
      }),
  );
  return `<section class="panel" data-view="${target}"><h3>Linked resources</h3>${rows.join("") || "<p>No resources linked here.</p>"}<button data-service="Accounts">Manage accounts</button></section>`;
}

export function activityPanels(state, product, month, page) {
  const panels = [];
  for (const a of state.directory?.accounts || []) {
    const analytics = a.provider === "googleAnalytics",
      search = a.provider === "googleSearch";
    const google = analytics || search;
    if (!google && !["posthog", "posthogEU"].includes(a.provider)) continue;
    const service = analytics ? "GA4" : search ? "Search Console" : "PostHog";
    const zone = analytics
      ? "property time"
      : search
        ? "Pacific time · final data"
        : "UTC";
    for (const m of a.mappings) {
      if ((product && m.scope !== product) || (page === "Products" && !product))
        continue;
      const r = a.resources.find((r) => r.resource === m.resource);
      if (!r) continue;
      const p = (google ? state.googleActivity : state.posthog)?.find(
        (p) =>
          p.account === a.id &&
          p.resource === m.resource &&
          p.scope === m.scope &&
          p.month === month,
      );
      const owner = m.scope
        ? state.products.find((x) => x.id === m.scope)?.name
        : "Business-wide";
      const blocked = !state.directory.enabled || !r.available || a.error;
      const stale =
        p?.synced && (p.error || blocked || Date.now() - p.synced > 86400000);
      const metrics = p?.metrics;
      // Match the server: a month is final three days after it ends.
      const [year, number] = month.split("-").map(Number);
      const partial =
        p?.synced && p.synced < Date.UTC(year, number, 1) + 3 * 86400000;
      const counts = !p?.synced
        ? []
        : analytics
          ? [
              ["Active users", metrics.activeUsers],
              ["Sessions", metrics.sessions],
              ["Engaged sessions", metrics.engagedSessions],
              ["Views", metrics.screenPageViews],
              ["Events", metrics.eventCount],
              ["Key events", metrics.keyEvents],
            ]
          : search
            ? [
                ["Clicks", metrics.clicks],
                ["Impressions", metrics.impressions],
                [
                  "CTR",
                  metrics.ctr.toLocaleString(undefined, {
                    style: "percent",
                    maximumFractionDigits: 2,
                  }),
                ],
                ["Average position", metrics.position],
              ]
            : [
                ["Active people", p.people],
                ["Events", p.events],
                ["Page views", p.views],
              ];
      const schedule = state.reportSchedules?.find(
        (s) =>
          s.account === a.id &&
          s.scope === m.scope &&
          s.resource === m.resource,
      );
      const active = schedule?.expires > Date.now();
      // The same words as the detailed reports use.
      const [condition, tone] = !r.available
        ? ["Unavailable", "bad"]
        : a.error
          ? [denied(a.error) ? "Missing permission" : "Failed", "bad"]
          : p?.error
            ? p.synced
              ? ["Partial", "warn"]
              : [denied(p.error) ? "Missing permission" : "Failed", "bad"]
            : !p?.synced
              ? ["Not loaded", "neutral"]
              : freshness({
                  synced: p.synced,
                  end: Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 1),
                  schedule,
                  now: Date.now(),
                });
      const identity =
        field("account", a.id) +
        field("scope", m.scope) +
        field("resource", m.resource) +
        field("revision", a.revision);
      panels.push(`<section class="panel" data-view="Analytics|Business analytics|Marketing Analytics">
 <h3>${service}${google ? "" : a.provider === "posthogEU" ? " EU" : " US"} · ${esc(r.name)}</h3>
 <p>${esc(owner)} · ${esc(a.label)} · ${esc(month)} ${zone} · ${stale ? "Last known counts" : "Last retrieved"} · ${when(p?.synced)} <span class="status ${tone}">${condition}</span></p>
 ${
   p?.synced
     ? `<dl class="activity-counts">${counts
         .map(
           ([label, n]) =>
             `<div><dt>${label}</dt><dd>${esc(n.toLocaleString())}</dd></div>`,
         )
         .join("")}</dl>`
     : "<p>Activity unavailable for this month.</p>"
 }
 ${partial ? "<p>Partial month. Counts stop at the last retrieval and may still be revised.</p>" : ""}
 <p>${analytics ? "GA4 reports active users and engaged sessions using the property’s definitions. Key events depend on property configuration." : search ? "Web search only. Click-through rate and average position come from Google. Recent days may be missing." : "Active people counts distinct PostHog person IDs with any event. Page views count $pageview events."} Reports stay separate across projects and providers.</p>
 ${p?.error ? `<p role="alert">${esc(p.error)}</p>` : ""}
 ${
   blocked
     ? "<p>Check project access and refresh discovery in Integrations.</p>"
     : `<form data-form="${google ? "google" : "posthog"}-activity">
 ${identity + field("month", month)}
 <label><input type="checkbox" name="consent" value="aggregate" required> Authorize one aggregate query using ${service} quota. Provider charges may apply.</label>
 <button>Refresh ${service} activity</button><small>${google ? "Read-only" : "Requires query:read"} · One request per account every five minutes</small></form>`
 }
 <details><summary>Automatic reports · ${active ? (schedule.days === 1 ? "Daily" : "Weekly") : schedule ? "Expired" : "Off"}</summary>
 <p>Refreshes the current month selected by the UTC calendar, regardless of the month being viewed. After a month ends, one run updates its final counts instead. Stopping prevents future reads. A request already sent may finish.</p>
 <form data-form="activity-schedule">${identity}
 ${
   active
     ? `${field("stop", schedule.id)}<p>${blocked ? "Paused until access is restored" : "Next eligible · " + (schedule.due < schedule.expires ? when(schedule.due) : "No more runs")} · Expires ${when(schedule.expires)}</p><button>Stop automatic reports</button>`
     : blocked
       ? "<p>Restore access before scheduling.</p>"
       : `<label>Report interval<select name="interval"><option value="7">Weekly</option><option value="1">Daily</option></select></label>
 <label><input type="checkbox" name="confirm" value="authorize-30-days" required> Authorize recurring queries for 30 days, beginning now. Provider charges may apply to each query.</label><button>Schedule reports</button>`
 }
 </form></details>
 </section>`);
    }
  }
  return panels.join("");
}
