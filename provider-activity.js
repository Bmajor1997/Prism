import { googleAccess } from "./google.js";
import { reportRequest, normalizeReport } from "./google-reports.js";
import { randomUUID } from "node:crypto";
import { configured, boundedJSON } from "./directory.js";
import { unseal } from "./security.js";

export function activityReports(db, google = false) {
  return db
    .prepare(
      `SELECT account,scope,resource,month,attempt,synced,provider_activity.error,people,events,views,metrics
FROM provider_activity JOIN provider_accounts ON provider_accounts.id=account WHERE (provider IN ('googleAnalytics','googleSearch'))=?`,
    )
    .all(Number(google))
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
) {
  const { account, scope, resource, month, revision, consent } = input;
  if (
    !configured(key) ||
    consent !== "aggregate" ||
    typeof month !== "string" ||
    !/^20\d\d-(0[1-9]|1[0-2])$/.test(month) ||
    month > new Date(now).toISOString().slice(0, 7) ||
    typeof resource !== "string" ||
    (!google && !/^\d{1,16}$/.test(resource))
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
    const region = row.provider === "posthogEU" ? "eu" : "us";
    let response;
    if (google) {
      const signal = AbortSignal.timeout(25000);
      const [url, payload] = reportRequest(row, month);
      const token = await googleAccess(db, key, row, request, signal);
      if (
        !db.prepare("SELECT 1 FROM provider_activity WHERE claim=?").get(claim)
      )
        return false;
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
          signal: AbortSignal.timeout(20000),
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
