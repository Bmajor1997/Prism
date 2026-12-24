import { googleAccess } from "./google.js";
import { reportRequest, normalizeReport } from "./google-reports.js";
import { randomUUID } from "node:crypto";
import { configured, boundedJSON } from "./directory.js";
import { unseal } from "./security.js";

const projectId = /^\d{1,16}$/;
// Requests stop within 25 seconds. A claim that outlives this was cut off by a
// restart, and its outcome (including any provider charge) is unknown.
const abandoned = 60000;
export function activityReports(db, google = false, now = Date.now()) {
  return db
    .prepare(
      `SELECT account,scope,resource,month,attempt,synced,
CASE WHEN provider_activity.claim IS NOT NULL AND attempt<=? THEN 'Refresh interrupted. Its outcome is unknown. Previous counts retained if available.' ELSE provider_activity.error END error,people,events,views,metrics
FROM provider_activity JOIN provider_accounts ON provider_accounts.id=account WHERE (provider IN ('googleAnalytics','googleSearch'))=?`,
    )
    .all(now - abandoned, Number(google))
    .map(({ metrics, ...row }) =>
      metrics ? { ...row, metrics: JSON.parse(metrics) } : row,
    );
}

export async function refreshActivity(
  db,
  key,
  input,
  request = fetch,
  now = Date.now(),
  google = false,
  job = null,
) {
  const { account, scope, resource, month, revision, consent } = input;
  if (
    !configured(key) ||
    consent !== "aggregate" ||
    typeof month !== "string" ||
    !/^20\d\d-(0[1-9]|1[0-2])$/.test(month) ||
    month > new Date(now).toISOString().slice(0, 7) ||
    typeof resource !== "string" ||
    (!google && !projectId.test(resource))
  )
    throw Error("Check project, reporting month and consent");
  const start = Date.parse(month + "-01T00:00:00Z");
  const next = new Date(start);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const end = Math.min(next.getTime(), now);
  const claim = randomUUID();
  let row;
  db.exec("BEGIN IMMEDIATE");
  try {
    row = db
      .prepare(
        `SELECT a.id,a.provider,a.credential,a.claim,a.revision,r.resource,r.name FROM provider_accounts a
JOIN provider_mappings m ON m.account=a.id JOIN provider_resources r USING(account,resource)
WHERE a.id=? AND a.revision=? AND m.scope=? AND m.resource=? AND ((?=0 AND a.provider IN ('posthog','posthogEU')) OR (?=1 AND a.provider IN ('googleAnalytics','googleSearch') AND a.claim IS NULL))
AND r.available=1 AND a.error IS NULL AND a.blocked_until<=?
AND a.query_after<=?`,
      )
      .get(
        account,
        Number(revision),
        scope,
        resource,
        Number(google),
        Number(google),
        now,
        now,
      );
    if (job) {
      // Reserve the next interval before I/O. A restart must not repeat a potentially billable request.
      if (
        !row ||
        job.signal.aborted ||
        !db
          .prepare(
            `UPDATE report_schedules SET due=?+days*86400000 WHERE id=? AND account=? AND scope=? AND resource=? AND due<=? AND expires>?`,
          )
          .run(now, job.id, account, scope, resource, now, now).changes
      ) {
        db.exec("ROLLBACK");
        return false;
      }
    }
    if (!row) throw Error("Check project mapping or wait five minutes");
    db.prepare("UPDATE provider_accounts SET query_after=? WHERE id=?").run(
      now + 300000,
      account,
    );
    db.prepare(
      `INSERT INTO provider_activity(account,scope,resource,month,attempt,claim) VALUES(?,?,?,?,?,?)
ON CONFLICT(account,scope,resource,month) DO UPDATE SET attempt=excluded.attempt,claim=excluded.claim,error=NULL`,
    ).run(account, scope, resource, month, now, claim);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  let reason = google
    ? "No reliable Google results returned. Check access, reporting dates and data availability."
    : "Report unavailable. Check PostHog connectivity and query access.";
  try {
    const timeout = AbortSignal.timeout(google ? 25000 : 20000);
    const signal = job ? AbortSignal.any([timeout, job.signal]) : timeout;
    const region = row.provider === "posthogEU" ? "eu" : "us";
    let response;
    if (google) {
      const [url, payload] = reportRequest(row, month);
      const token = await googleAccess(db, key, row, request, signal);
      if (
        !db.prepare("SELECT 1 FROM provider_activity WHERE claim=?").get(claim)
      )
        return false;
      if (
        job &&
        !db.prepare("SELECT 1 FROM report_schedules WHERE id=?").get(job.id)
      ) {
        reason = "Automatic report stopped before the query was sent.";
        throw Error();
      }
      signal.throwIfAborted();
      response = await request(url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    } else
      response = await request(
        "https://" +
          region +
          ".posthog.com/api/projects/" +
          resource +
          "/query/",
        {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            "Content-Type": "application/json",
            Authorization:
              "Bearer " +
              unseal(row.credential, key, account + ":" + row.provider),
          },
          body: JSON.stringify({
            query: {
              kind: "HogQLQuery",
              query: `SELECT uniqExact(person_id), count(), countIf(event = '$pageview') FROM events WHERE timestamp >= toDateTime(${Math.floor(start / 1000)}) AND timestamp < toDateTime(${Math.floor(end / 1000)})`,
            },
          }),
        },
      );
    if (!response.ok) {
      if ([401, 403].includes(response.status))
        reason = google
          ? "Permission denied. Check API enablement, property access and Google authorization."
          : "Permission denied. Check project access and query:read.";
      if (response.status === 429) {
        reason = "Provider rate limit reached. Retry later.";
        const retry = response.headers.get("retry-after") || "";
        const until = /^\d+$/.test(retry)
          ? now + Number(retry) * 1000
          : Date.parse(retry);
        db.prepare(
          "UPDATE provider_accounts SET query_after=MAX(query_after,?) WHERE id=? AND revision=? AND EXISTS(SELECT 1 FROM provider_activity WHERE claim=?)",
        ).run(
          Math.min(now + 86400000, until || now + 900000),
          account,
          Number(revision),
          claim,
        );
      }
      await response.body?.cancel();
      throw Error();
    }
    const body = await boundedJSON(response);
    signal.throwIfAborted();
    if (google) {
      const metrics = normalizeReport(row.provider, body);
      return (
        db
          .prepare(
            `UPDATE provider_activity SET metrics=?,synced=?,claim=NULL,error=NULL
     WHERE claim=? AND EXISTS(SELECT 1 FROM provider_resources r WHERE r.account=provider_activity.account AND r.resource=provider_activity.resource AND r.available=1)`,
          )
          .run(JSON.stringify(metrics), now, claim).changes === 1
      );
    }
    const rows = body.results;
    if (
      body.error ||
      body.hasMore ||
      !Array.isArray(rows) ||
      rows.length !== 1 ||
      !Array.isArray(rows[0]) ||
      rows[0].length !== 3 ||
      !rows[0].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      throw Error();
    const [people, events, views] = rows[0];
    if (people > events || views > events) throw Error();
    if (!events) {
      reason =
        "No events returned for this period. Previous counts retained if available.";
      throw Error();
    }
    return (
      db
        .prepare(
          `UPDATE provider_activity SET people=?,events=?,views=?,synced=?,claim=NULL,error=NULL
WHERE claim=? AND EXISTS(SELECT 1 FROM provider_resources r WHERE r.account=provider_activity.account AND r.resource=provider_activity.resource AND r.available=1)`,
        )
        .run(people, events, views, now, claim).changes === 1
    );
  } catch {
    db.prepare(
      "UPDATE provider_activity SET claim=NULL,error=? WHERE claim=?",
    ).run(reason, claim);
    return false;
  }
}

const day = 86400000;
export function scheduleActivity(db, input, now = Date.now()) {
  const { account, scope, resource, revision, confirm, stop, interval } = input;
  if (stop) {
    if (
      !db
        .prepare(
          "DELETE FROM report_schedules WHERE id=? AND account=? AND scope=? AND resource=?",
        )
        .run(stop, account, scope, resource).changes
    )
      throw Error("Schedule changed");
    return;
  }
  if (confirm !== "authorize-30-days" || !["1", "7"].includes(interval))
    throw Error("Explicit approval required");
  const provider = db
    .prepare("SELECT provider FROM provider_accounts WHERE id=?")
    .get(account)?.provider;
  if (provider?.startsWith("posthog") && !projectId.test(resource))
    throw Error("Unsupported project");
  const result = db
    .prepare(
      `INSERT INTO report_schedules(id,account,scope,resource,days,due,expires)
 SELECT ?,a.id,m.scope,m.resource,?,?,? FROM provider_accounts a JOIN provider_mappings m ON m.account=a.id JOIN provider_resources r USING(account,resource)
 WHERE a.id=? AND a.revision=? AND m.scope=? AND m.resource=? AND r.available=1 AND a.error IS NULL AND a.provider IN ('googleSearch','googleAnalytics','posthog','posthogEU')
 ON CONFLICT(account,scope,resource) DO UPDATE SET id=excluded.id,days=excluded.days,due=excluded.due,expires=excluded.expires WHERE report_schedules.expires<=?`,
    )
    .run(
      randomUUID(),
      Number(interval),
      now,
      now + 30 * day,
      account,
      Number(revision),
      scope,
      resource,
      now,
    );
  if (!result.changes) throw Error("Check resource or existing schedule");
}

// Providers can revise a month for a few days after it ends. Search Console
// publishes no final rows at all during the first days of a month.
const settling = 3 * day;
function reportMonth(db, due, now) {
  const current = new Date(now).toISOString().slice(0, 7);
  const start = Date.parse(current + "-01T00:00:00Z");
  const previous = new Date(start - day).toISOString().slice(0, 7);
  if (now < start + settling)
    return due.provider === "googleSearch" ? previous : current;
  // Spend one run closing a month last read before it settled. The attempt is
  // recorded first, so a failure cannot hold back the current month.
  const open = db
    .prepare(
      "SELECT 1 FROM provider_activity WHERE account=? AND scope=? AND resource=? AND month=? AND attempt<?",
    )
    .get(due.account, due.scope, due.resource, previous, start + settling);
  return open ? previous : current;
}

export async function syncDueActivity(
  db,
  key,
  signal,
  request = fetch,
  now = Date.now(),
) {
  if (signal.aborted || !configured(key)) return false;
  const due = db
    .prepare(
      `SELECT s.id,s.account,s.scope,s.resource,a.revision,a.provider
 FROM report_schedules s JOIN provider_accounts a ON a.id=s.account JOIN provider_resources r USING(account,resource)
 WHERE s.due<=? AND s.expires>? AND a.query_after<=? AND a.blocked_until<=? AND a.claim IS NULL AND a.error IS NULL AND r.available=1
 ORDER BY s.due,s.id LIMIT 1`,
    )
    .get(now, now, now, now);
  if (!due) return false;
  const month = reportMonth(db, due, now);
  await refreshActivity(
    db,
    key,
    { ...due, month, consent: "aggregate" },
    request,
    now,
    due.provider.startsWith("google"),
    { id: due.id, signal },
  );
  return true;
}
