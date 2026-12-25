import { randomUUID } from "node:crypto";
import { googleAccess } from "./google.js";
import { boundedJSON } from "./provider-response.js";
import { unseal } from "./security.js";
import { configured } from "./directory.js";
import { endpoint, hostOf, range, sections } from "./detail-sections.js";
import {
  monthStart,
  required,
  shiftMonth,
  transaction,
  validMonth,
} from "./money.js";
const day = 86400000,
  cooldown = 5 * 60000,
  pause = 15 * 60000;

export function eventMap(db, product) {
  const rows = db
    .prepare(
      "SELECT * FROM event_mappings WHERE product=? ORDER BY role,position",
    )
    .all(product);
  const pick = (role) => rows.filter((r) => r.role === role);
  return {
    funnel: pick("funnel").map((r) => r.event),
    features: pick("feature").map((r) => r.event),
    // One event can be a funnel step and a feature under different names.
    labels: Object.fromEntries(pick("funnel").map((r) => [r.event, r.label])),
    featureLabels: Object.fromEntries(
      pick("feature").map((r) => [r.event, r.label]),
    ),
  };
}
// One mapping per line: "Label = event_name". A bare name is its own label.
export function saveEventMap(db, v) {
  const parse = (text, max) => {
    const rows = String(text ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf("=");
        const event = line.slice(at + 1).trim();
        const label = at < 0 ? event : line.slice(0, at).trim();
        if (!required(event, 200) || !required(label, 80))
          throw Error("Check the line: " + line.slice(0, 80));
        return { event, label };
      });
    if (rows.length > max) throw Error("Use up to " + max + " events");
    if (new Set(rows.map((r) => r.event)).size !== rows.length)
      throw Error("List each event once");
    return rows;
  };
  const funnel = parse(v.funnel, 8),
    features = parse(v.features, 40);
  if (funnel.length === 1) throw Error("A funnel needs at least two steps");
  transaction(db, () => {
    db.prepare("DELETE FROM event_mappings WHERE product=?").run(v.product);
    const add = db.prepare("INSERT INTO event_mappings VALUES (?,?,?,?,?)");
    funnel.forEach((r, i) => add.run(v.product, "funnel", i, r.event, r.label));
    features.forEach((r, i) =>
      add.run(v.product, "feature", i, r.event, r.label),
    );
  });
  return { message: "Event names saved. They apply to the next refresh" };
}

const order = [
  "posthog",
  "posthogEU",
  "googleAnalytics",
  "googleSearch",
  "revenuecat",
];
export function sources(db, scope) {
  return db
    .prepare(
      `SELECT a.id account,a.provider,a.label,a.error account_error,m.scope,m.resource,r.name,r.available
 FROM provider_accounts a JOIN provider_mappings m ON m.account=a.id JOIN provider_resources r USING(account,resource) WHERE m.scope=? ORDER BY a.provider,r.name`,
    )
    .all(scope)
    .filter((r) => Object.hasOwn(sections, r.provider))
    .sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider));
}
const keyOf = (value) => {
  const parts = JSON.parse(value);
  if (!Array.isArray(parts) || parts.length !== 3)
    throw Error("Choose a source");
  return parts.map(String);
};
export const sourceKey = (r) =>
  JSON.stringify([r.account, r.scope, r.resource]);
function mapped(db, v) {
  const [account, scope, resource] = keyOf(v.source);
  const row = sources(db, scope).find(
    (r) => r.account === account && r.resource === resource,
  );
  if (!row?.available || row.account_error)
    throw Error("Check this connection under Integrations");
  return row;
}
function enqueue(db, row, month, now) {
  const open = db
    .prepare(
      "SELECT 1 FROM detail_jobs WHERE account=? AND scope=? AND resource=? AND finished IS NULL",
    )
    .get(row.account, row.scope, row.resource);
  if (open) return false;
  const map = eventMap(db, row.scope);
  const pending = Object.entries(sections[row.provider])
    .filter(
      ([, s]) =>
        (!s.needs || s.needs({ map })) &&
        // These lists have no history. An earlier month would get today's.
        (!s.current || month === new Date(now).toISOString().slice(0, 7)),
    )
    .map(([kind]) => kind);
  db.prepare(
    "INSERT INTO detail_jobs(id,account,scope,resource,month,pending,created) VALUES(?,?,?,?,?,?,?)",
  ).run(
    randomUUID(),
    row.account,
    row.scope,
    row.resource,
    month,
    JSON.stringify(pending),
    now,
  );
  return true;
}
export function requestDetails(db, v, { vault } = {}, now = Date.now()) {
  if (!configured(vault)) throw Error("Provider storage is not configured");
  if (v.confirm !== "aggregate") throw Error("Confirm the request");
  if (!validMonth(v.month) || monthStart(v.month) > now)
    throw Error("Choose a past or current month");
  return transaction(db, () => {
    const row = mapped(db, v);
    const recent = db
      .prepare(
        "SELECT 1 FROM detail_jobs WHERE account=? AND scope=? AND resource=? AND month=? AND saved>0 AND finished>?",
      )
      .get(row.account, row.scope, row.resource, v.month, now - cooldown);
    if (recent)
      throw Error("This month was just refreshed. Try again in five minutes");
    if (!enqueue(db, row, v.month, now))
      throw Error("A refresh is already in progress");
    return {
      message: "Refresh queued. Results appear here as each section finishes",
    };
  });
}
export function scheduleDetails(db, v, _context, now = Date.now()) {
  return transaction(db, () => {
    if (v.interval === "stop") {
      // Stopping must also work while the connection has an error.
      const [account, scope, resource] = keyOf(v.source);
      const key = [account, scope, resource];
      db.prepare(
        "DELETE FROM detail_schedules WHERE account=? AND scope=? AND resource=?",
      ).run(...key);
      const open = db
        .prepare(
          "UPDATE detail_jobs SET finished=?,note='Stopped by you' WHERE account=? AND scope=? AND resource=? AND finished IS NULL",
        )
        .run(now, ...key).changes;
      return {
        message:
          "Automatic refresh stopped" +
          (open ? ". The waiting refresh was cancelled" : ""),
      };
    }
    const row = mapped(db, v);
    if (!["1", "7"].includes(v.interval) || v.confirm !== "authorize-30-days")
      throw Error("Confirm automatic refresh for 30 days");
    db.prepare(
      `INSERT INTO detail_schedules VALUES(?,?,?,?,?,?) ON CONFLICT(account,scope,resource) DO UPDATE SET days=excluded.days,due=MIN(due,excluded.due+excluded.days*${day}),expires=excluded.expires`,
    ).run(
      row.account,
      row.scope,
      row.resource,
      Number(v.interval),
      now,
      now + 30 * day,
    );
    return { message: "Automatic refresh authorized for 30 days" };
  });
}

const limited = Symbol("limited");
const retry = Symbol("retry");
const later = (message) =>
  Object.assign(Error(message), { [retry]: true, shown: true });
async function fetchSection(
  db,
  key,
  job,
  row,
  kind,
  request,
  now,
  signal,
  current,
) {
  const def = sections[row.provider][kind];
  const c = {
    ...range(job.month, now),
    map: eventMap(db, job.scope),
    resource: row.resource,
    host: hostOf(row.provider),
  };
  if (def.needs && !def.needs(c)) return;
  const credential = row.provider.startsWith("google")
    ? await googleAccess(db, key, row, request, signal).catch(() => {
        throw later("Google did not renew access. Check this connection.");
      })
    : unseal(row.credential, key, row.id + ":" + row.provider);
  const send = async (spec) => {
    // The owner may have disconnected or unassigned it while access renewed.
    if (!current()) throw Error("Connection changed");
    const response = await request(endpoint(row, spec), {
      method: spec.body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: {
        Authorization: "Bearer " + credential,
        ...(spec.body && { "Content-Type": "application/json" }),
      },
      ...(spec.body && { body: JSON.stringify(spec.body) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 500) throw later("Provider unavailable");
      const error = Error(
        [401, 403].includes(response.status)
          ? "Permission denied. Check this key's read permissions."
          : "The provider refused this report",
      );
      if (response.status === 429) {
        const header = response.headers.get("retry-after") || "";
        error[limited] = Math.min(
          now + day,
          /^\d+$/.test(header)
            ? now + Number(header) * 1000
            : Date.parse(header) || now + pause,
        );
      }
      error.shown = true;
      throw error;
    }
    return boundedJSON(response);
  };
  if (def.chart) {
    // Resolution identifiers are defined by the provider for each chart.
    const options = await send({ path: `/charts/${def.chart}/options` });
    c.resolution = options.resolutions?.find((r) =>
      /^month/i.test(r.display_name),
    )?.id;
    if (typeof c.resolution !== "string") throw Error("No monthly data");
  }
  const spec = def.request(c);
  const result = def.parse(await send(spec), c);
  if (def.required && !def.required(result.rows)) {
    const error = Error("No activity returned for this period.");
    error.shown = true;
    throw error;
  }
  return {
    ...result,
    ...(def.steps && { steps: c.map.funnel }),
    ...(def.goal && { goal: c.map.funnel.at(-1) ?? null }),
  };
}

// Late data arrives for about three days after a month ends. A month last read
// before then gets one more run, and the current month follows an hour later.
function reportMonth(db, due, now) {
  const current = new Date(now).toISOString().slice(0, 7);
  const settled = monthStart(current) + 3 * day;
  const previous = shiftMonth(current, -1);
  if (now < settled) return { month: previous };
  const key = [due.account, due.scope, due.resource, previous];
  const open =
    db
      .prepare(
        "SELECT 1 FROM provider_details WHERE account=? AND scope=? AND resource=? AND month=?",
      )
      .get(...key) &&
    !db
      .prepare(
        "SELECT 1 FROM detail_jobs WHERE account=? AND scope=? AND resource=? AND month=? AND created>=?",
      )
      .get(...key, settled);
  return open
    ? { month: previous, next: now + 60 * 60000 }
    : { month: current };
}

// Runs one job until the signal's budget is close. Each section leaves the
// queue before its request, so a restart never repeats a billable query.
export async function syncDueDetails(
  db,
  key,
  signal,
  request = fetch,
  now = Date.now(),
  budget = 20000,
) {
  if (signal.aborted || !configured(key)) return false;
  const ready = `JOIN provider_accounts a ON a.id=j.account JOIN provider_resources r ON r.account=j.account AND r.resource=j.resource
 WHERE a.query_after<=? AND a.blocked_until<=? AND a.claim IS NULL AND a.error IS NULL AND r.available=1`;
  transaction(db, () => {
    db.prepare(
      "UPDATE detail_jobs SET finished=?,note='Stopped after 24 hours without access' WHERE finished IS NULL AND created<?",
    ).run(now, now - day);
    const due = db
      .prepare(
        `SELECT j.*,a.provider FROM detail_schedules j ${ready} AND j.due<=? AND j.expires>? ORDER BY j.due LIMIT 1`,
      )
      .get(now, now, now, now);
    if (!due) return;
    const { month, next = now + due.days * day } = reportMonth(db, due, now);
    // A refresh the owner started is still running, so this one waits for it.
    const added = enqueue(db, due, month, now);
    db.prepare(
      "UPDATE detail_schedules SET due=? WHERE account=? AND scope=? AND resource=?",
    ).run(added ? next : now + pause, due.account, due.scope, due.resource);
  });
  const job = db
    .prepare(
      `SELECT j.*,a.revision FROM detail_jobs j ${ready} AND j.finished IS NULL ORDER BY j.created,j.id LIMIT 1`,
    )
    .get(now, now);
  if (!job) return false;
  const began = Date.now();
  const open = () =>
    db
      .prepare(
        `SELECT a.*,r.resource,r.name,j.pending FROM detail_jobs j JOIN provider_accounts a ON a.id=j.account
 JOIN provider_resources r ON r.account=j.account AND r.resource=j.resource WHERE j.id=? AND j.finished IS NULL AND a.revision=? AND r.available=1`,
      )
      .get(job.id, job.revision);
  for (;;) {
    const row = open();
    if (!row || signal.aborted || Date.now() - began > budget) return true;
    // A section that is tried again carries its count, such as "usage:2".
    const [entry, ...rest] = JSON.parse(row.pending);
    const [kind, tries = 1] = entry?.split(":") ?? [];
    if (!kind) {
      db.prepare("UPDATE detail_jobs SET finished=? WHERE id=?").run(
        now,
        job.id,
      );
      return true;
    }
    db.prepare("UPDATE detail_jobs SET pending=? WHERE id=?").run(
      JSON.stringify(rest),
      job.id,
    );
    let result,
      failure = null;
    try {
      result = await fetchSection(
        db,
        key,
        job,
        row,
        kind,
        request,
        now,
        signal,
        open,
      );
      if (!result) continue;
    } catch (e) {
      if (e[limited] || (e[retry] && tries < 3)) {
        // A refused request was not run, so this section can wait its turn.
        db.prepare("UPDATE detail_jobs SET pending=? WHERE id=?").run(
          JSON.stringify(
            e[limited]
              ? [entry, ...rest]
              : [...rest, kind + ":" + (Number(tries) + 1)],
          ),
          job.id,
        );
        db.prepare(
          "UPDATE provider_accounts SET query_after=MAX(query_after,?) WHERE id=? AND revision=?",
        ).run(e[limited] ?? now + pause, job.account, job.revision);
        return true;
      }
      failure = e.shown ? e.message : "The provider returned no usable report.";
    }
    if (!open()) return true;
    saveSection(db, job, kind, result, failure, now);
  }
}
function saveSection(db, job, kind, result, failure, now) {
  const def =
    sections[
      db
        .prepare("SELECT provider FROM provider_accounts WHERE id=?")
        .get(job.account).provider
    ][kind];
  const key = [job.account, job.scope, job.resource, kind, job.month];
  transaction(db, () => {
    const before = db
      .prepare(
        "SELECT data FROM provider_details WHERE account=? AND scope=? AND resource=? AND kind=? AND month=?",
      )
      .get(...key);
    if (
      result &&
      !result.rows.length &&
      !def.mayEmpty &&
      before?.data &&
      JSON.parse(before.data).rows.length
    ) {
      failure = "The provider returned nothing. The previous report is kept.";
      result = undefined;
    }
    db.prepare(
      `INSERT INTO provider_details VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account,scope,resource,kind,month) DO UPDATE SET
 attempt=excluded.attempt,error=excluded.error,synced=COALESCE(excluded.synced,synced),data=COALESCE(excluded.data,data)`,
    ).run(
      ...key,
      now,
      result ? now : null,
      failure,
      result ? JSON.stringify(result) : null,
    );
    db.prepare(
      `UPDATE detail_jobs SET ${result ? "saved=saved+1" : "failed=failed+1"} WHERE id=?`,
    ).run(job.id);
  });
}
export function details(db, source, month) {
  const rows = db
    .prepare(
      "SELECT * FROM provider_details WHERE account=? AND scope=? AND resource=? AND month=?",
    )
    .all(source.account, source.scope, source.resource, month);
  return Object.fromEntries(
    rows.map((r) => [r.kind, { ...r, data: r.data && JSON.parse(r.data) }]),
  );
}
export const detailHistory = (db, scope) =>
  db
    .prepare(
      `SELECT j.*,a.provider,r.name FROM detail_jobs j JOIN provider_accounts a ON a.id=j.account JOIN provider_resources r ON r.account=j.account AND r.resource=j.resource WHERE j.scope=? ORDER BY j.created DESC LIMIT 20`,
    )
    .all(scope);
export const detailSchedules = (db, scope) =>
  db.prepare("SELECT * FROM detail_schedules WHERE scope=?").all(scope);
