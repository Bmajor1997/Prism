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
 <details><summary>Manage access</summary><p>Reconnecting clears resource links. Disconnecting removes this account and its cached directory. Revoke the key separately at the provider.</p>
 ${enabled ? form("rotate", secret, "Reconnect", a) : ""}${form("disconnect", '<label><input type="checkbox" required> Confirm removal</label>', "Disconnect", a)}</details></article>`;
}

export function connections(state, page, product) {
  if (!state.directory) return "";
  const { enabled, accounts, providers } = state.directory;
  if (page === "Integrations") {
    const cards = providers
      .map(
        (p) =>
          `<article><h4>${esc(p.name)}</h4><p>${esc(p.permission)}</p>${enabled ? `<details><summary>Connect account</summary>${form("connect", field("provider", p.id) + '<label>Account label<input name="label" maxlength="64" required></label>' + secret + '<label>Discovery interval<select name="minutes"><option value="1440">Daily</option><option value="360">6 hours</option><option value="60">Hourly</option></select></label>', "Save and discover")}</details>` : ""}</article>`,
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
            ["resend", "posthog", "posthogEU"].includes(a.provider)) &&
          (page !== "Finance" || a.provider === "revenuecat"),
      )
      .map((m) => {
        const r = a.resources.find((i) => i.resource === m.resource);
        return `<p>${esc(m.scope ? state.products.find((p) => p.id === m.scope)?.name : "Business")} · ${esc(a.label)} · ${esc(r.name)} · ${r.available ? health(a) : status("Unavailable", "warn")}</p>`;
      }),
  );
  return `<section class="panel" data-view="${target}"><h3>Linked resources</h3>${rows.join("") || "<p>No resources linked here.</p>"}<button data-service="Accounts">Manage accounts</button></section>`;
}
