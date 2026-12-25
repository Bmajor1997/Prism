import { googleDirectory, googleServices } from "./google.js";
import { boundedJSON } from "./provider-response.js";
export { boundedJSON };
import { refreshDirectoryAlerts } from "./notifications.js";
import { randomUUID } from "node:crypto";
import { seal, unseal } from "./security.js";
import { validRepository } from "./github.js";

// Only these fixed, read-only endpoints receive credentials. Pagination never follows a supplied URL.
const posthogAccess =
  "Personal API key with project:read. Detailed reports also need query:read, feature_flag:read, experiment:read and session_recording:read";
const adapters = {
  ...Object.fromEntries(
    Object.entries(googleServices).map(([id, [name, description, scope]]) => [
      id,
      [null, name, description + " · " + scope],
    ]),
  ),
  github: [
    "https://api.github.com/user/repos",
    "GitHub",
    "Fine-grained token with read-only metadata for selected repositories",
  ],
  posthog: [
    "https://us.posthog.com/api/projects/",
    "PostHog US",
    posthogAccess,
  ],
  posthogEU: [
    "https://eu.posthog.com/api/projects/",
    "PostHog EU",
    posthogAccess,
  ],
  revenuecat: [
    "https://api.revenuecat.com/v2/projects",
    "RevenueCat",
    "Secret API v2 key with read access to project configuration (project_configuration:projects:read). Detailed reports also need charts_metrics:overview:read and charts_metrics:charts:read",
  ],
  resend: [
    "https://api.resend.com/domains",
    "Resend",
    "Domain listing requires a full-access API key. Prism only reads domains.",
  ],
};
const minute = 60000;
const activeRuns = new Map();
function finish(db, claim, now, outcome, reason = null, items = null) {
  db.prepare(
    "UPDATE directory_runs SET finished=?, outcome=?, reason=?,items=? WHERE id=? AND finished IS NULL",
  ).run(now, outcome, reason, items, claim);
}
function startRun(db, now, claim) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(
        `UPDATE provider_accounts SET last_attempt=?,lease_until=?,claim=?
 WHERE id=(SELECT id FROM provider_accounts WHERE due<=? AND blocked_until<=? AND (lease_until IS NULL OR lease_until<=?) ORDER BY due,id LIMIT 1) RETURNING *`,
      )
      .get(now, now + minute, claim, now, now, now);
    if (row) {
      db.prepare(
        "UPDATE directory_runs SET finished=?,outcome='Interrupted' WHERE account=? AND finished IS NULL",
      ).run(now, row.id);
      db.prepare(
        "INSERT INTO directory_runs(id,account,revision,started,outcome) VALUES(?,?,?,?,'Running')",
      ).run(claim, row.id, row.revision, now);
      db.prepare(
        "DELETE FROM directory_runs WHERE account=? AND rowid NOT IN (SELECT rowid FROM directory_runs WHERE account=? ORDER BY rowid DESC LIMIT 20)",
      ).run(row.id, row.id);
    }
    db.exec("COMMIT");
    return row;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export const configured = (key) =>
  typeof key === "string" && /^[a-f0-9]{64}$/.test(key);
export function directory(db, key) {
  const accounts = db
    .prepare(
      "SELECT id,provider,label,revision,minutes,last_attempt,last_success,error,lease_until,due,remaining,blocked_until FROM provider_accounts ORDER BY label",
    )
    .all();
  const mappings = db
    .prepare("SELECT account,scope,resource FROM provider_mappings")
    .all();
  return {
    enabled: configured(key),
    providers: Object.entries(adapters).map(([id, [, name, permission]]) => ({
      id,
      name,
      permission,
    })),
    accounts: accounts.map((row) => ({
      ...row,
      runs: db
        .prepare(
          "SELECT id,started,finished,outcome,reason,items FROM directory_runs WHERE account=? AND revision=? ORDER BY rowid DESC LIMIT 20",
        )
        .all(row.id, row.revision),
      resources: db
        .prepare(
          "SELECT resource,name,detail,available FROM provider_resources WHERE account=? ORDER BY name",
        )
        .all(row.id),
      mappings: mappings.filter((m) => m.account === row.id),
    })),
  };
}
function credential(value, key, id, provider) {
  if (
    !configured(key) ||
    typeof value !== "string" ||
    !/^[-a-zA-Z0-9_.~+/=]{12,512}$/.test(value)
  )
    throw Error("Invalid credential");
  return seal(value, key, id + ":" + provider);
}
export function changeAccount(db, key, input, now = Date.now()) {
  const { action, provider, label, secret, id, revision, resource, scope } =
    input;
  let cancel;
  const minutes = Number(input.minutes);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (action === "connect") {
      if (
        typeof provider !== "string" ||
        Object.hasOwn(googleServices, provider) ||
        !Object.hasOwn(adapters, provider) ||
        typeof label !== "string" ||
        !label.trim() ||
        label.length > 64 ||
        label.includes(secret) ||
        ![60, 360, 1440].includes(minutes) ||
        db.prepare("SELECT count(*) n FROM provider_accounts").get().n >= 20
      )
        throw Error("Invalid account");
      const account = randomUUID();
      db.prepare(
        "INSERT INTO provider_accounts(id,provider,label,credential,minutes,due) VALUES(?,?,?,?,?,?)",
      ).run(
        account,
        provider,
        label.trim(),
        credential(secret, key, account, provider),
        minutes,
        now,
      );
    } else {
      const row = db
        .prepare("SELECT * FROM provider_accounts WHERE id=? AND revision=?")
        .get(id, Number(revision));
      if (!row) throw Error("Account changed");
      if (["disconnect", "rotate", "cancel"].includes(action))
        cancel = row.claim;
      if (action === "cancel") {
        if (!row.claim || input.run !== row.claim || row.lease_until <= now)
          throw Error("Job has changed");
        db.prepare(
          "UPDATE provider_accounts SET claim=NULL,lease_until=NULL,due=? WHERE id=?",
        ).run(now + row.minutes * minute, id);
        finish(db, row.claim, now, "Cancelled");
      } else if (action === "interval") {
        if (![60, 360, 1440].includes(minutes) || row.claim)
          throw Error("Interval unavailable");
        const due =
          row.last_success && !row.error
            ? Math.max(now, row.last_success + minutes * minute)
            : row.due;
        db.prepare(
          "UPDATE provider_accounts SET minutes=?,due=? WHERE id=?",
        ).run(minutes, due, id);
      } else if (action === "disconnect") {
        db.prepare("DELETE FROM provider_accounts WHERE id=?").run(id);
      } else if (action === "rotate") {
        if (Object.hasOwn(googleServices, row.provider))
          throw Error("Use Google authorization");
        db.prepare("DELETE FROM directory_runs WHERE account=?").run(id);
        // A replacement token may belong to another organization. Require explicit remapping.
        db.prepare("DELETE FROM provider_mappings WHERE account=?").run(id);
        db.prepare("DELETE FROM provider_resources WHERE account=?").run(id);
        db.prepare(
          "UPDATE provider_accounts SET credential=?,revision=revision+1,due=?,lease_until=NULL,claim=NULL,failures=0,error=NULL,last_success=NULL,last_attempt=NULL,remaining=NULL,blocked_until=0 WHERE id=?",
        ).run(credential(secret, key, id, row.provider), now, id);
      } else if (action === "sync") {
        if (
          !configured(key) ||
          row.blocked_until > now ||
          row.lease_until > now ||
          row.last_attempt > now - 5 * minute ||
          (row.error === "Rate limited" && row.due > now)
        )
          throw Error("Sync unavailable");
        db.prepare(
          "UPDATE provider_accounts SET due=?,failures=0 WHERE id=?",
        ).run(now, id);
      } else if (action === "map" || action === "unmap") {
        if (
          typeof scope !== "string" ||
          (scope !== "" &&
            !db.prepare("SELECT 1 FROM products WHERE id=?").get(scope))
        )
          throw Error("Unknown scope");
        if (action === "map") {
          if (
            !db
              .prepare(
                "SELECT 1 FROM provider_resources WHERE account=? AND resource=? AND available=1",
              )
              .get(id, resource)
          )
            throw Error("Unavailable resource");
          db.prepare(
            "INSERT OR IGNORE INTO provider_mappings VALUES(?,?,?)",
          ).run(id, scope, resource);
        } else
          db.prepare(
            "DELETE FROM provider_mappings WHERE account=? AND scope=? AND resource=?",
          ).run(id, scope, resource);
      } else throw Error("Invalid action");
    }
    refreshDirectoryAlerts(db, now);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  if (cancel) activeRuns.get(cancel)?.abort();
}
class ProviderFailure extends Error {}
function retryTime(response, gh, clock) {
  const retry = response.headers.get("retry-after") || "";
  const at = /^\d{1,8}$/.test(retry)
    ? clock() + Number(retry) * 1000
    : Date.parse(retry);
  const reset = gh
    ? Number(response.headers.get("x-ratelimit-reset")) * 1000
    : 0;
  return Math.min(clock() + 86400000, Math.max(at || 0, reset || 0));
}
export function githubCooldown(response, clock = Date.now) {
  if (
    response.status !== 429 &&
    response.headers.get("x-ratelimit-remaining") !== "0" &&
    !(response.status === 403 && response.headers.has("retry-after"))
  )
    return 0;
  const retry = retryTime(response, true, clock);
  return retry > clock() ? retry : clock() + 15 * minute;
}
function rateLimit(response, gh, clock) {
  const err = new ProviderFailure("Rate limited");
  err.retryAt = retryTime(response, gh, clock);
  throw err;
}
async function discover(db, row, token, request, signal, clock) {
  const resources = new Map();
  let cursor = "",
    remaining = null;
  for (let page = 1; page <= 10; page++) {
    const url = new URL(adapters[row.provider][0]);
    const gh = row.provider === "github",
      post = row.provider.startsWith("posthog"),
      rc = row.provider === "revenuecat";
    url.searchParams.set(gh ? "per_page" : "limit", "50");
    if (gh) url.searchParams.set("page", page);
    else if (post) url.searchParams.set("offset", cursor || "0");
    else if (cursor)
      url.searchParams.set(rc ? "starting_after" : "after", cursor);
    signal.throwIfAborted();
    if (
      gh &&
      !db
        .prepare(
          "SELECT 1 FROM provider_accounts WHERE id=? AND claim=? AND blocked_until<=?",
        )
        .get(row.id, row.claim, clock())
    )
      throw new ProviderFailure("Rate limited");
    const response = await request(url.href, {
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      redirect: "error",
      signal,
    });
    const until = gh && githubCooldown(response, clock);
    if (until)
      db.prepare(
        "UPDATE provider_accounts SET blocked_until=MAX(blocked_until,?) WHERE id=? AND claim=? AND revision=?",
      ).run(until, row.id, row.claim, row.revision);
    const quota =
      response.headers.get("x-ratelimit-remaining") ??
      response.headers.get("ratelimit-remaining");
    if (quota !== null && /^\d{1,10}$/.test(quota)) remaining = Number(quota);
    if (!response.ok) {
      await response.body?.cancel();
      if (until || response.status === 429 || remaining === 0) {
        rateLimit(response, gh, clock);
      }
      if ([401, 403].includes(response.status))
        throw new ProviderFailure("Check key and permissions");
      throw Error("Unavailable");
    }
    const body = await boundedJSON(response);
    const rows = gh ? body : post ? body.results : rc ? body.items : body.data;
    if (!Array.isArray(rows) || rows.length > 50) throw Error("Invalid page");
    for (const item of rows) {
      const name = gh ? item.full_name : item.name;
      const id = String(item.id ?? "");
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
        typeof name !== "string" ||
        !name.trim() ||
        name.length > 256 ||
        name.includes(token) ||
        id.includes(token) ||
        (gh && !validRepository(name))
      )
        throw Error("Invalid resource");
      const detail = gh
        ? item.private
          ? "Private repository"
          : "Repository"
        : row.provider === "resend"
          ? item.status === "verified"
            ? "Verified domain"
            : "Verification pending"
          : "Project";
      resources.set(id, { id, name, detail });
    }
    if (gh) {
      if (!response.headers.get("link")?.includes('rel="next"'))
        return { resources, remaining };
    } else if (post || rc) {
      const next = post ? body.next : body.next_page;
      if (!next) return { resources, remaining };
      const nextCursor = new URL(next, url).searchParams.get(
        post ? "offset" : "starting_after",
      );
      if (
        !nextCursor ||
        nextCursor === cursor ||
        !/^[\w-]{1,128}$/.test(nextCursor)
      )
        throw Error("Bad cursor");
      cursor = nextCursor;
    } else {
      if (!body.has_more) return { resources, remaining };
      cursor = String(rows.at(-1).id);
    }
    if (remaining === 0) rateLimit(response, gh, clock);
  }
  throw new ProviderFailure("Discovery page limit reached");
}

// A durable due time and expiring lease per account coalesce duplicate sync requests.
export async function syncNext(
  db,
  key,
  {
    request = fetch,
    clock = Date.now,
    signal = AbortSignal.timeout(45000),
  } = {},
) {
  if (!configured(key)) return false;
  const now = clock(),
    claim = randomUUID();
  const row = startRun(db, now, claim);
  if (!row) return false;
  const controller = new AbortController();
  activeRuns.set(claim, controller);
  signal = AbortSignal.any([signal, controller.signal]);
  try {
    const { resources, remaining } = Object.hasOwn(googleServices, row.provider)
      ? await googleDirectory(db, key, row, request, signal)
      : await discover(
          db,
          row,
          unseal(row.credential, key, row.id + ":" + row.provider),
          request,
          signal,
          clock,
        );
    signal.throwIfAborted();
    db.exec("BEGIN IMMEDIATE");
    try {
      const finished = clock();
      const result = db
        .prepare(
          "UPDATE provider_accounts SET last_success=?,due=?,claim=NULL,lease_until=NULL,error=NULL,failures=0,remaining=? WHERE id=? AND claim=? AND revision=?",
        )
        .run(
          finished,
          finished + row.minutes * minute,
          remaining,
          row.id,
          claim,
          row.revision,
        );
      if (result.changes) {
        finish(db, claim, finished, "Completed", null, resources.size);
        db.prepare(
          "UPDATE provider_resources SET available=0 WHERE account=?",
        ).run(row.id);
        const insert = db.prepare(
          "INSERT INTO provider_resources VALUES(?,?,?,?,1) ON CONFLICT(account,resource) DO UPDATE SET name=excluded.name,detail=excluded.detail,available=1",
        );
        for (const item of resources.values())
          insert.run(row.id, item.id, item.name, item.detail);
      }
      refreshDirectoryAlerts(db, finished);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  } catch (e) {
    const message =
      e instanceof ProviderFailure ? e.message : "Discovery failed";
    const fail = row.failures + 1;
    const delay =
      message === "Check key and permissions" || fail >= 4
        ? row.minutes
        : Math.max(message === "Rate limited" ? 15 : 5, 5 * 2 ** (fail - 1));
    db.exec("BEGIN IMMEDIATE");
    try {
      const updated = db
        .prepare(
          "UPDATE provider_accounts SET error=?,due=?,remaining=COALESCE(?,remaining),claim=NULL,lease_until=NULL,failures=? WHERE id=? AND claim=? AND revision=?",
        )
        .run(
          message,
          Math.max(
            clock() + delay * minute,
            e instanceof ProviderFailure ? e.retryAt || 0 : 0,
          ),
          message === "Rate limited" ? 0 : null,
          Math.min(fail, 4),
          row.id,
          claim,
          row.revision,
        );
      if (updated.changes) {
        finish(db, claim, clock(), "Failed", message);
        refreshDirectoryAlerts(db, clock());
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    activeRuns.delete(claim);
  }
  return true;
}

// One network job at a time per process. Each tenant owns a separate queue.
export function startDirectoryWorker(key, open, tenants, report) {
  let running = false,
    stopped = false,
    cursor = 0;
  const shutdown = new AbortController();
  async function tick() {
    if (stopped || running || !configured(key)) return;
    running = true;
    try {
      const ids = tenants();
      for (let i = 0; i < Math.min(ids.length, 10); i++) {
        const tenant = ids[cursor++ % ids.length];
        const { db, close } = open(tenant);
        try {
          const signal = AbortSignal.any([
            shutdown.signal,
            AbortSignal.timeout(45000),
          ]);
          if (
            (await syncNext(db, key, { signal })) ||
            (!signal.aborted && (await report?.(db, key, signal, tenant)))
          )
            break;
        } finally {
          close();
        }
      }
    } catch {
      console.warn(
        "Provider queue unavailable. Check database and vault configuration.",
      );
    } finally {
      running = false;
    }
  }
  const timer = setInterval(tick, 30000);
  timer.unref();
  return {
    tick,
    stop() {
      stopped = true;
      clearInterval(timer);
      shutdown.abort();
    },
  };
}
