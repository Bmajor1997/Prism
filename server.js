import { startGoogle, finishGoogle, revokeGoogle } from "./google.js";
import { workspaceLimiter } from "./auth-limits.js";
import { history as timelineHistory, saveTimeline } from "./timeline.js";
import {
  activityReports,
  refreshActivity,
  syncDueActivity,
  scheduleActivity,
} from "./provider-activity.js";
import { syncDueDetails } from "./provider-details.js";
import {
  delivery,
  page,
  receiveEvent,
  resolveReference,
  sendDueEmail,
  unsubscribe,
} from "./email.js";
import { recordGoals } from "./goals.js";
import { runBriefings } from "./briefings.js";
import { publishDue, receiveVideo, videoFolder } from "./publishing.js";
import { directory, changeAccount, startDirectoryWorker } from "./directory.js";
import {
  issueSession,
  sessionHandle,
  clearSession,
  digest,
} from "./security.js";
import {
  editContent,
  contentRevision,
  attachAsset,
  editScene,
  moveScene,
} from "./creative-workflow.js";
import {
  saveEmailTemplate,
  updateTemplate,
  templateRevision,
  draftFromTemplate,
} from "./audience.js";
import { subscriptionSummary } from "./subscriptions.js";
import { saveAllocation } from "./allocations.js";
import { readSettings, saveSettings } from "./settings.js";
import { uploadAsset, assetBytes } from "./assets.js";

import {
  createRecurring,
  remove_recurring,
  scheduleRecurring,
  postDue,
  postRecurring,
  addUsage,
  setBudget,
  costSummary,
  validMonth,
} from "./costs.js";
import { performance } from "./profit.js";
import {
  createNote,
  createExperiment,
  updateExperiment,
} from "./intelligence.js";
import {
  importFeedback,
  createFeedback,
  updateFeedback,
  addFeedbackNote,
} from "./feedback.js";
import {
  saveBrand,
  createProject,
  saveProject,
  addScene,
  exportProject,
} from "./studio.js";
import {
  campaignBrief,
  createContent,
  transitionContent,
  handoff,
} from "./marketing.js";
import { assignIdentifiers } from "./attribution.js";
import {
  recentNotifications,
  refreshHealth,
  updateNotification,
} from "./notifications.js";
import {
  syncFirebase,
  validGoogleToken,
  firebaseProjects,
  firebaseConnections,
  disconnectFirebase,
} from "./firebase.js";
import { exportReport, importHistory, payout, financials } from "./finance.js";
import { identity } from "./identity.js";
import { seal, unseal, equal } from "./security.js";
import { ingest, report } from "./revenuecat.js";
import { migrate } from "./database.js";
import {
  configureRepository,
  syncRepository,
  scheduleRepository,
  syncDueRepository,
} from "./repository.js";
import { actions, readView } from "./views.js";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { validDate } from "./domain.js";
import { savedBefore } from "./money.js";
const mode = process.env.PRISM_MODE ?? "local";
if (
  !["hosted", "local"].includes(mode) ||
  (process.env.NODE_ENV === "production" && mode !== "hosted")
)
  throw Error("Invalid Prism mode. Production requires hosted mode.");
const port = Number(process.env.PORT || 4310);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("Invalid port");
function validOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value;
  } catch {
    return false;
  }
}
const hosted = process.env.PRISM_MODE === "hosted";
const origin = process.env.PRISM_ORIGIN;
const vault = process.env.PRISM_VAULT_KEY;
if (hosted && (!validOrigin(origin) || !/^[a-f0-9]{64}$/.test(vault || "")))
  throw Error(
    "Hosted mode requires HTTPS PRISM_ORIGIN and 32-byte hex PRISM_VAULT_KEY",
  );
const mail = delivery(process.env);
const publishing = process.env.PRISM_SOCIAL_PUBLISHING === "enabled";
const token = process.env.PRISM_TOKEN;
if (!hosted && (!token || token.length < 24))
  throw Error("Set PRISM_TOKEN to at least 24 characters");
const dataDir = process.env.PRISM_DATA_DIR || "data";
mkdirSync(dataDir, { recursive: true });
const legacy = new DatabaseSync(dataDir + "/prism.sqlite");
migrate(legacy);
assignIdentifiers(legacy);
for (const name of ["Relish", "Votic", "Spectra"])
  legacy
    .prepare("INSERT OR IGNORE INTO products VALUES (?,?)")
    .run(name.toLowerCase(), name);
const accounts = identity(dataDir, hosted);
function tenantDatabase(tenant) {
  if (!tenant) return legacy;
  const dir = dataDir + "/tenants";
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dir + "/" + tenant + ".sqlite");
  migrate(db);
  assignIdentifiers(db);
  return db;
}
const turns = new Map();
const worker = startDirectoryWorker(
  vault,
  (tenant) => {
    const db = tenantDatabase(tenant);
    return {
      db,
      close() {
        if (db !== legacy) db.close();
      },
    };
  },
  () =>
    hosted
      ? accounts.db
          .prepare("SELECT id FROM users ORDER BY id")
          .all()
          .map((u) => u.id)
      : [null],
  async (db, key, signal, tenant) => {
    const jobs = [
      () =>
        publishDue(db, tenant, { vault, publishing, root: dataDir }, signal),
      () => sendDueEmail(db, tenant, mail, signal),
      () => syncDueRepository(db, key, signal),
      () => syncDueActivity(db, key, signal),
      () => syncDueDetails(db, key, signal),
    ];
    // The next turn starts after the job that worked, so a long queue of one
    // kind cannot hold up the others.
    const first = turns.get(tenant) ?? 0;
    for (let i = 0; i < jobs.length && !signal.aborted; i++) {
      const n = (first + i) % jobs.length;
      if (await jobs[n]()) {
        turns.set(tenant, (n + 1) % jobs.length);
        return true;
      }
    }
    return false;
  },
);
// Rotate through existing tenant databases without creating empty workspaces.
let cursor = "";
function monthlyTick() {
  try {
    const tenants = hosted
      ? accounts.db
          .prepare("SELECT id FROM users WHERE id>? ORDER BY id LIMIT 5")
          .all(cursor)
      : [{ id: null }];
    for (const { id } of tenants) {
      cursor = id || "";
      if (id && !existsSync(dataDir + "/tenants/" + id + ".sqlite")) continue;
      try {
        const db = tenantDatabase(id);
        try {
          // One failing step must not stop the others.
          for (const [name, step] of [
            ["Recurring posting", postDue],
            ["Goal history", recordGoals],
            ["Briefings", runBriefings],
          ])
            try {
              step(db);
            } catch {
              console.error(
                name +
                  " unavailable. Check workspace database integrity and free space.",
              );
            }
        } finally {
          if (db !== legacy) db.close();
        }
      } catch {
        console.error("A workspace database could not be opened.");
      }
    }
    if (tenants.length < 5) cursor = "";
  } catch {
    console.error("Recurring posting queue unavailable.");
  }
}
const recurringTimer = setInterval(monthlyTick, 60000);
recurringTimer.unref();
const attempts = new Map();
const limitWorkspace = workspaceLimiter();

// Decoded once, so a character split between two chunks stays intact.
async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  const timer = setTimeout(() => req.destroy(Error("Too slow")), 300000);
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw Error("Request too large");
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const server = http.createServer(async (req, res) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; media-src 'self' blob:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  let tenantDB;
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && ["/livez", "/readyz"].includes(url.pathname)) {
      if (url.pathname === "/readyz") {
        try {
          for (const db of [legacy, accounts.db])
            db.prepare("SELECT count(*) FROM sqlite_schema").get();
        } catch {
          res.writeHead(503);
          return res.end();
        }
      }
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === "/api/config") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ hosted }));
    }
    if (
      url.pathname.startsWith("/webhooks/revenuecat/") &&
      req.method === "POST"
    ) {
      const id = url.pathname.split("/").pop();
      const connector = accounts.db
        .prepare("SELECT * FROM connectors WHERE id=?")
        .get(id);
      if (
        !connector ||
        !vault ||
        !equal(req.headers.authorization, unseal(connector.secret, vault, id))
      ) {
        res.writeHead(401);
        return res.end("{}");
      }
      const raw = await readBody(req, 65536);
      const event = JSON.parse(raw).event;
      if (event?.app_id !== connector.app) throw Error("Wrong app");
      tenantDB = tenantDatabase(
        connector.tenant === "legacy" ? null : connector.tenant,
      );
      ingest(tenantDB, connector.product, event);
      tenantDB
        .prepare(
          "INSERT INTO webhook_health VALUES (?,?,1) ON CONFLICT(product) DO UPDATE SET last_received=excluded.last_received,deliveries=webhook_health.deliveries+1",
        )
        .run(connector.product, new Date().toISOString());
      return res.end("{}");
    }
    // Public links carry a signature, so only addresses Prism issued are opened.
    if (url.pathname.startsWith("/email/unsubscribe/")) {
      const found = resolveReference(
        vault,
        "unsubscribe",
        url.pathname.slice(19),
      );
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (!found || !["GET", "POST"].includes(req.method)) {
        res.writeHead(404);
        return res.end(
          page(
            "Link not recognized",
            "<p>This unsubscribe link is not valid. Reply to the email to ask for removal.</p>",
          ),
        );
      }
      // Mail scanners open links, so only a submitted request unsubscribes.
      if (req.method === "GET")
        return res.end(
          page(
            "Unsubscribe",
            `<p>Stop receiving these emails?</p><form method="post"><button>Unsubscribe</button></form>`,
          ),
        );
      tenantDB = tenantDatabase(found.tenant);
      unsubscribe(tenantDB, found.id);
      return res.end(
        page(
          "You are unsubscribed",
          "<p>You will not receive further emails from this sender.</p>",
        ),
      );
    }
    if (url.pathname.startsWith("/webhooks/resend/") && req.method === "POST") {
      const found = resolveReference(vault, "webhook", url.pathname.slice(17));
      if (!found) {
        res.writeHead(401);
        return res.end("{}");
      }
      const raw = await readBody(req, 65536);
      tenantDB = tenantDatabase(found.tenant);
      const accepted = receiveEvent(
        tenantDB,
        found.id,
        req.headers,
        raw,
        vault,
      );
      res.writeHead(accepted === "later" ? 503 : accepted ? 200 : 401);
      return res.end("{}");
    }
    if (url.pathname.startsWith("/api/")) {
      if (
        req.method === "POST" &&
        req.headers.origin &&
        req.headers.origin !== (hosted ? origin : `http://${req.headers.host}`)
      ) {
        res.writeHead(403);
        return res.end("{}");
      }
      if (
        hosted &&
        req.method === "POST" &&
        !req.headers.origin &&
        !url.pathname.startsWith("/api/auth/")
      ) {
        res.writeHead(403);
        return res.end("{}");
      }
      if (!hosted && url.pathname.startsWith("/api/auth/")) {
        res.writeHead(404);
        return res.end("{}");
      }
      if (url.pathname.startsWith("/api/auth/") && req.method === "POST") {
        if (hosted && req.headers.origin !== origin) {
          res.writeHead(403);
          return res.end("{}");
        }
        const raw = await readBody(req, 8192);
        res.setHeader("Content-Type", "application/json");
        if (await accounts.handle(req, res, url.pathname, JSON.parse(raw)))
          return;
      }
      const tenant = hosted ? accounts.tenant(req) : null;

      const bearer = (req.headers.authorization || "").replace(/^Bearer /, "");
      const supplied = Buffer.from(bearer);
      const expected = Buffer.from(token || randomUUID());
      const authorized =
        !hosted &&
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected);
      if (!hosted && url.pathname === "/api/session" && req.method === "POST") {
        const key = req.socket.remoteAddress;
        const bucket = attempts.get(key) || {
          count: 0,
          until: Date.now() + 60000,
        };
        if (bucket.until < Date.now()) {
          bucket.count = 0;
          bucket.until = Date.now() + 60000;
        }
        bucket.count++;
        attempts.set(key, bucket);
        if (bucket.count > 10) {
          res.writeHead(429);
          return res.end("{}");
        }
        if (!authorized) {
          res.writeHead(401);
          return res.end("{}");
        }
        const db = legacy;
        db.prepare("DELETE FROM sessions WHERE expires<?").run(Date.now());
        issueSession(res, false, (hash, expires) =>
          db.prepare("INSERT INTO sessions VALUES (?,?)").run(hash, expires),
        );
        res.setHeader("Content-Type", "application/json");
        return res.end("{}");
      }
      const cookie = sessionHandle(req);
      const session =
        !hosted &&
        cookie &&
        legacy
          .prepare("SELECT 1 FROM sessions WHERE hash=? AND expires>?")
          .get(digest(cookie), Date.now());
      if (!authorized && !(!hosted && session) && !tenant) {
        res.writeHead(401);
        return res.end("Unauthorized");
      }
      if (url.pathname === "/api/logout" && req.method === "POST") {
        if (cookie) {
          if (hosted)
            accounts.db
              .prepare("DELETE FROM login_sessions WHERE hash=? AND user=?")
              .run(digest(cookie), tenant);
          else
            legacy
              .prepare("DELETE FROM sessions WHERE hash=?")
              .run(digest(cookie));
        }
        clearSession(res, hosted);
        return res.end("{}");
      }
      res.setHeader("Content-Type", "application/json");
      const retry = limitWorkspace(tenant || "local", req.method);
      if (retry) {
        res.writeHead(429, { "Retry-After": String(retry) });
        return res.end("{}");
      }
      const db = (tenantDB = tenantDatabase(tenant));
      const reports = () => ({
        vault,
        tenant,
        options: mail,
        publishing,
        folder: videoFolder(dataDir, tenant),
        session: cookie ? digest(cookie) : null,
        // Sign-in redirects return only to this server's own address.
        base: hosted
          ? origin
          : [`localhost:${port}`, `127.0.0.1:${port}`].includes(
                req.headers.host,
              )
            ? "http://" + req.headers.host
            : null,
        signedIn: () =>
          hosted
            ? accounts.tenant(req) === tenant
            : !!db
                .prepare("SELECT 1 FROM sessions WHERE hash=? AND expires>?")
                .get(cookie ? digest(cookie) : "", Date.now()),
      });
      if (req.method === "POST" && url.pathname === "/api/publish-file") {
        if (!publishing || req.headers["content-type"] !== "video/mp4") {
          res.writeHead(400);
          return res.end(
            JSON.stringify({
              error: "Publishing is switched off or this is not an MP4",
            }),
          );
        }
        try {
          return res.end(
            JSON.stringify(await receiveVideo(db, reports().folder, req)),
          );
        } catch (e) {
          if (e.constructor !== Error || e.code) throw e;
          res.writeHead(400);
          return res.end(JSON.stringify({ error: e.message }));
        }
      }
      if (
        req.method === "POST" &&
        url.pathname === "/api/sessions/revoke-others"
      ) {
        if (!cookie || (!hosted && !session) || !req.headers.origin) {
          res.writeHead(403);
          return res.end("{}");
        }
        const hash = digest(cookie);
        const store = hosted ? accounts.db : db;
        const now = Date.now();
        const removed = hosted
          ? store
              .prepare(
                "DELETE FROM login_sessions WHERE user=? AND hash<>? AND expires>? AND EXISTS(SELECT 1 FROM login_sessions WHERE user=? AND hash=? AND expires>?)",
              )
              .run(tenant, hash, now, tenant, hash, now)
          : store
              .prepare(
                "DELETE FROM sessions WHERE hash<>? AND expires>? AND EXISTS(SELECT 1 FROM sessions WHERE hash=? AND expires>?)",
              )
              .run(hash, now, hash, now);
        db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
          url.pathname,
          new Date().toISOString(),
        );
        return res.end(JSON.stringify({ revoked: removed.changes }));
      }
      if (req.method === "GET" && url.pathname === "/api/asset") {
        const data = await assetBytes(
          db,
          url.searchParams.get("id"),
          url.searchParams.get("preset"),
        );
        res.setHeader("Content-Type", "image/webp");
        res.setHeader(
          "Content-Disposition",
          url.searchParams.has("download")
            ? 'attachment; filename="prism-asset.webp"'
            : "inline",
        );
        return res.end(data);
      }
      if (req.method === "GET" && url.pathname === "/api/content-revision") {
        return res.end(
          JSON.stringify(
            contentRevision(
              db,
              url.searchParams.get("id"),
              url.searchParams.get("product"),
            ),
          ),
        );
      }
      if (req.method === "GET" && url.pathname === "/api/report") {
        return res.end(
          JSON.stringify(
            report(
              db,
              url.searchParams.get("month") ||
                new Date().toISOString().slice(0, 7),
              url.searchParams.get("product") || "",
            ),
          ),
        );
      }
      if (req.method === "GET" && url.pathname === "/api/statement") {
        return res.end(
          JSON.stringify(
            exportReport(
              db,
              url.searchParams.get("month"),
              url.searchParams.get("product") || "",
            ),
          ),
        );
      }
      if (req.method === "GET" && url.pathname === "/api/financials") {
        const month =
          url.searchParams.get("month") || new Date().toISOString().slice(0, 7);
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
          throw Error("Invalid month");
        return res.end(
          JSON.stringify(
            financials(db, month, url.searchParams.get("product") || ""),
          ),
        );
      }
      if (req.method === "GET" && url.pathname === "/api/performance") {
        const month = url.searchParams.get("month");
        if (!validMonth(month)) throw Error("Invalid month");
        return res.end(JSON.stringify(performance(db, month)));
      }
      if (req.method === "GET" && url.pathname === "/api/costs") {
        return res.end(
          JSON.stringify(
            costSummary(
              db,
              url.searchParams.get("month") ||
                new Date().toISOString().slice(0, 7),
              url.searchParams.get("product") || "",
            ),
          ),
        );
      }
      if (req.method === "GET" && url.pathname === "/api/studio/timeline")
        return res.end(
          JSON.stringify(
            timelineHistory(
              db,
              url.searchParams.get("id"),
              url.searchParams.get("product"),
            ),
          ),
        );
      if (req.method === "GET" && url.pathname === "/api/view")
        try {
          return res.end(
            JSON.stringify(
              readView(db, url.searchParams, Date.now(), reports()),
            ),
          );
        } catch (e) {
          if (e.constructor !== Error || e.code) throw e;
          res.writeHead(400);
          return res.end(JSON.stringify({ error: e.message }));
        }
      if (req.method === "GET" && url.pathname === "/api/state") {
        refreshHealth(db);
        const products = db.prepare("SELECT * FROM products").all();
        const entries = db.prepare("SELECT * FROM entries").all();
        const campaigns = db.prepare("SELECT * FROM campaigns").all();
        return res.end(
          JSON.stringify({
            recordWorkspace: digest("record-workspace:" + (tenant ?? "local")),
            profile: tenant
              ? accounts.db
                  .prepare("SELECT email FROM users WHERE id=?")
                  .get(tenant)
                  ?.email.split("@")[0]
              : null,
            products,
            directory: directory(db, vault),
            reportSchedules: db
              .prepare(
                "SELECT id,account,scope,resource,days,due,expires FROM report_schedules",
              )
              .all(),
            posthog: activityReports(db),
            googleActivity: activityReports(db, true),
            notifications: recentNotifications(db),
            goals: db
              .prepare("SELECT id,product FROM goals WHERE archived IS NULL")
              .all(),
            webhookHealth: db.prepare("SELECT * FROM webhook_health").all(),
            entries,
            campaigns,
            campaignAssets: db.prepare("SELECT * FROM campaign_assets").all(),
            contentRevisions: db
              .prepare(
                "SELECT id,content,created FROM content_revisions ORDER BY rowid DESC LIMIT 100",
              )
              .all(),
            emailTemplates: db
              .prepare("SELECT * FROM email_templates ORDER BY created DESC")
              .all()
              .map((t) => ({ ...t, revision: templateRevision(t) })),
            subscriptions: subscriptionSummary(db),
            sharedCosts: db
              .prepare(
                "SELECT id,category,supplier,cents,reference,date FROM cost_usage WHERE product IS NULL ORDER BY date DESC",
              )
              .all(),
            sharedAllocations: db
              .prepare("SELECT * FROM shared_allocations")
              .all(),
            settings: readSettings(db),
            assets: db
              .prepare(
                "SELECT id,product,name,tags,width,height,bytes,created FROM media_assets ORDER BY created DESC",
              )
              .all(),
            development: db
              .prepare(
                "SELECT product,repository,synced,payload FROM development_snapshots",
              )
              .all()
              .map((row) => ({
                ...row,
                snapshot: JSON.parse(row.payload),
                payload: undefined,
              })),
            recurring: db
              .prepare(
                "SELECT e.*,s.next_month,s.authorization FROM recurring_expenses e LEFT JOIN recurring_schedules s ON s.template=e.id ORDER BY name",
              )
              .all(),
            research: db
              .prepare("SELECT * FROM intelligence_notes ORDER BY updated DESC")
              .all(),
            experiments: db
              .prepare("SELECT * FROM growth_experiments ORDER BY updated DESC")
              .all(),
            feedback: db
              .prepare("SELECT * FROM feedback ORDER BY updated DESC")
              .all(),
            feedbackNotes: db
              .prepare("SELECT * FROM feedback_notes ORDER BY created")
              .all(),
            brands: db.prepare("SELECT * FROM brand_kits").all(),
            creativeProjects: db
              .prepare("SELECT * FROM creative_projects ORDER BY updated DESC")
              .all(),
            scenes: db
              .prepare("SELECT * FROM creative_scenes ORDER BY position")
              .all(),
            content: db
              .prepare(
                "SELECT * FROM marketing_content ORDER BY scheduled IS NULL,scheduled,updated DESC",
              )
              .all(),
            social: db
              .prepare(
                "SELECT product,platform,name,error FROM social_accounts WHERE credential<>'' ORDER BY platform,name",
              )
              .all(),
            publications: db
              .prepare(
                "SELECT p.id,p.product,p.content,p.title,p.status,p.due,p.created,p.finished,a.platform FROM publications p JOIN social_accounts a ON a.id=p.account ORDER BY p.due",
              )
              .all(),
            integrations: db
              .prepare(
                "SELECT i.product,i.repository,i.refresh_minutes,i.last_attempt,i.last_sync,i.error,b.account,b.resource FROM integrations i LEFT JOIN repository_bindings b USING(product)",
              )
              .all(),
            firebase: firebaseConnections(db),
            events: db
              .prepare(
                "SELECT * FROM development_events ORDER BY published DESC",
              )
              .all(),
          }),
        );
      }
      if (req.method === "POST") {
        if (
          req.headers.origin &&
          req.headers.origin !==
            (hosted ? origin : `http://${req.headers.host}`)
        ) {
          res.writeHead(403);
          return res.end("{}");
        }
        const body = await readBody(
          req,
          url.pathname === "/api/assets/upload"
            ? 2900000
            : url.pathname === "/api/studio/timeline"
              ? 32000
              : /^\/api\/action\/((records|bank|reviews|ads|contacts)-import|import-preview)$/.test(
                    url.pathname,
                  )
                ? 300000
                : // Bytes, so that 5,000 characters fit in any script.
                  /^\/api\/(action\/.*|feedback\/(import|create)|content|content-edit|audience\/(template|edit)|intelligence\/note)$/.test(
                      url.pathname,
                    )
                  ? 65536
                  : 8192,
        );
        const v = JSON.parse(body);
        if (
          url.pathname === "/api/google/start" ||
          url.pathname === "/api/google/revoke" ||
          url.pathname === "/api/google/finish"
        ) {
          const base = hosted ? origin : req.headers.origin;
          if (
            !cookie ||
            (!hosted && !session) ||
            !req.headers.origin ||
            !vault ||
            !/^[a-f0-9]{64}$/.test(vault) ||
            (!hosted &&
              ![
                `http://localhost:${port}`,
                `http://127.0.0.1:${port}`,
              ].includes(base))
          ) {
            res.writeHead(403);
            return res.end("{}");
          }
          const redirect = base + "/google/return",
            binding = digest(cookie);
          if (url.pathname.endsWith("/start"))
            return res.end(
              JSON.stringify({ url: startGoogle(vault, binding, redirect, v) }),
            );
          if (url.pathname.endsWith("/revoke")) {
            await revokeGoogle(db, vault, v);
            changeAccount(db, vault, {
              action: "disconnect",
              id: v.id,
              revision: v.revision,
            });
          } else
            await finishGoogle(db, vault, binding, redirect, v, () =>
              hosted
                ? accounts.tenant(req) === tenant
                : !!db
                    .prepare(
                      "SELECT 1 FROM sessions WHERE hash=? AND expires>?",
                    )
                    .get(binding, Date.now()),
            );
          db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
            url.pathname,
            new Date().toISOString(),
          );
          setImmediate(worker.tick);
          return res.end("{}");
        }
        let id = randomUUID();
        if (
          v.product &&
          !db.prepare("SELECT 1 FROM products WHERE id=?").get(v.product)
        )
          throw Error("Product not found");
        if (url.pathname === "/api/studio/timeline")
          return res.end(JSON.stringify(saveTimeline(db, v)));
        if (url.pathname.startsWith("/api/action/")) {
          const name = url.pathname.slice(12);
          if (!Object.hasOwn(actions, name)) {
            res.writeHead(404);
            return res.end("{}");
          }
          let result;
          try {
            result = await actions[name](db, v, reports());
          } catch (e) {
            // Only messages written for the owner. Runtime and database errors
            // can carry internal detail and keep the generic response.
            if (e.constructor !== Error || e.code) throw e;
            res.writeHead(400);
            return res.end(JSON.stringify({ error: e.message }));
          }
          db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
            url.pathname,
            new Date().toISOString(),
          );
          return res.end(JSON.stringify(result ?? {}));
        }
        if (url.pathname === "/api/activity-schedule") {
          scheduleActivity(db, v);
          setImmediate(worker.tick);
        } else if (url.pathname === "/api/google-activity") {
          await refreshActivity(db, vault, v, fetch, Date.now(), true);
        } else if (url.pathname === "/api/posthog-activity") {
          await refreshActivity(db, vault, v);
        } else if (url.pathname === "/api/provider-account") {
          changeAccount(db, vault, v);
          setImmediate(worker.tick);
        } else if (url.pathname === "/api/content-edit") {
          editContent(db, v);
        } else if (url.pathname === "/api/campaign-asset") {
          attachAsset(db, v);
        } else if (url.pathname === "/api/studio/edit-scene") {
          editScene(db, v);
        } else if (url.pathname === "/api/studio/move-scene") {
          moveScene(db, v);
        } else if (url.pathname === "/api/audience/template") {
          const templateId = saveEmailTemplate(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: templateId }));
        } else if (url.pathname === "/api/audience/edit") {
          updateTemplate(db, v);
          return res.end(JSON.stringify({ id: v.id }));
        } else if (url.pathname === "/api/audience/draft") {
          const contentId = draftFromTemplate(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: contentId }));
        } else if (url.pathname === "/api/costs/allocate") {
          saveAllocation(db, v);
        } else if (url.pathname === "/api/settings") {
          saveSettings(db, v);
        } else if (url.pathname === "/api/assets/upload") {
          const assetId = await uploadAsset(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: assetId }));
        } else if (url.pathname === "/api/costs/recurring") {
          const expenseId = createRecurring(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: expenseId }));
        } else if (url.pathname === "/api/costs/recurring-remove") {
          return res.end(JSON.stringify(remove_recurring(db, v)));
        } else if (url.pathname === "/api/costs/schedule") {
          scheduleRecurring(db, v);
          return res.end(JSON.stringify({ saved: true }));
        } else if (url.pathname === "/api/costs/post") {
          return res.end(JSON.stringify(postRecurring(db, v)));
        } else if (url.pathname === "/api/costs/usage") {
          addUsage(db, v);
        } else if (url.pathname === "/api/costs/budget") {
          setBudget(db, v);
        } else if (url.pathname === "/api/intelligence/note") {
          const noteId = createNote(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: noteId }));
        } else if (url.pathname === "/api/intelligence/experiment") {
          const experimentId = createExperiment(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: experimentId }));
        } else if (url.pathname === "/api/intelligence/result") {
          updateExperiment(db, v);
        } else if (url.pathname === "/api/feedback/import") {
          return res.end(JSON.stringify(importFeedback(db, v)));
        } else if (url.pathname === "/api/feedback/create") {
          const feedbackId = createFeedback(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: feedbackId }));
        } else if (url.pathname === "/api/feedback/update") {
          updateFeedback(db, v);
        } else if (url.pathname === "/api/feedback/note") {
          addFeedbackNote(db, v);
        } else if (url.pathname === "/api/studio/brand") {
          saveBrand(db, v);
        } else if (url.pathname === "/api/studio/create") {
          const projectId = createProject(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: projectId }));
        } else if (url.pathname === "/api/studio/project") {
          saveProject(db, v);
        } else if (url.pathname === "/api/studio/scene") {
          addScene(db, v);
        } else if (url.pathname === "/api/studio/export") {
          return res.end(JSON.stringify(exportProject(db, v.id, v.product)));
        } else if (url.pathname === "/api/campaign-brief") {
          campaignBrief(db, v);
        } else if (url.pathname === "/api/content") {
          const contentId = createContent(db, v);
          res.writeHead(201);
          return res.end(JSON.stringify({ id: contentId }));
        } else if (url.pathname === "/api/handoff") {
          const record = handoff(db, v);
          db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
            url.pathname,
            new Date().toISOString(),
          );
          return res.end(JSON.stringify(record));
        } else if (url.pathname === "/api/content-status") {
          transitionContent(db, v);
        } else if (url.pathname === "/api/notifications") {
          updateNotification(db, v.key, v.product, v.action);
        } else if (url.pathname === "/api/integrations/firebase-list") {
          return res.end(JSON.stringify(await firebaseProjects(v.accessToken)));
        } else if (url.pathname === "/api/integrations/firebase-disconnect") {
          disconnectFirebase(db, v);
        } else if (url.pathname === "/api/integrations/firebase") {
          if (
            !vault ||
            !/^[a-f0-9]{64}$/.test(vault) ||
            typeof v.project !== "string" ||
            !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(v.project) ||
            !validGoogleToken(v.accessToken)
          )
            throw Error("Invalid Firebase connection");
          db.prepare(
            "INSERT INTO firebase_connections(product,project,credential) VALUES (?,?,?) ON CONFLICT(product) DO UPDATE SET project=excluded.project,credential=excluded.credential,last_sync=NULL,status='not_synced',snapshot=NULL",
          ).run(v.product, v.project, seal(v.accessToken, vault, v.product));
        } else if (url.pathname === "/api/integrations/firebase-sync") {
          await syncFirebase(db, v.product, vault);
        } else if (url.pathname === "/api/finance/import") {
          return res.end(
            JSON.stringify(importHistory(db, v.product, v.events)),
          );
        } else if (url.pathname === "/api/finance/payout") {
          payout(db, v);
        } else if (url.pathname === "/api/finance/reconcile") {
          if (
            !/^\d{4}-(0[1-9]|1[0-2])$/.test(v.month) ||
            ![v.gross, v.refunds].every(
              (n) => Number.isSafeInteger(n) && n >= 0,
            ) ||
            typeof v.source !== "string" ||
            !v.source.trim() ||
            v.source.length > 200
          )
            throw Error("Invalid reconciliation");
          db.prepare(
            "INSERT INTO reconciliations VALUES (?,?,?,?,?,?) ON CONFLICT(product,month) DO UPDATE SET expected_gross=excluded.expected_gross,expected_refunds=excluded.expected_refunds,source=excluded.source,checked=excluded.checked",
          ).run(
            v.product,
            v.month,
            v.gross,
            v.refunds,
            v.source,
            new Date().toISOString(),
          );
        } else if (url.pathname === "/api/integrations/revenuecat") {
          if (
            !vault ||
            !/^[a-f0-9]{64}$/.test(vault) ||
            typeof v.secret !== "string" ||
            v.secret.length < 32 ||
            v.secret.length > 512 ||
            typeof v.app !== "string" ||
            !v.app ||
            v.app.length > 200
          )
            throw Error("Vault key, app ID and strong webhook secret required");
          const previous = accounts.db
            .prepare("SELECT id FROM connectors WHERE tenant=? AND product=?")
            .get(tenant || "legacy", v.product);
          const connectorId = previous?.id || randomUUID();
          accounts.db
            .prepare(
              "INSERT INTO connectors VALUES (?,?,?,?,?) ON CONFLICT(tenant,product) DO UPDATE SET secret=excluded.secret,app=excluded.app",
            )
            .run(
              connectorId,
              tenant || "legacy",
              v.product,
              seal(v.secret, vault, connectorId),
              v.app,
            );
          res.writeHead(201);
          return res.end(
            JSON.stringify({ webhook: "/webhooks/revenuecat/" + connectorId }),
          );
        } else if (url.pathname === "/api/integrations/github") {
          configureRepository(db, v);
        } else if (url.pathname === "/api/integrations/schedule") {
          scheduleRepository(db, v);
        } else if (url.pathname === "/api/integrations/sync") {
          if (!(await syncRepository(db, v.product, vault))) {
            res.writeHead(429);
            return res.end("{}");
          }
        } else if (url.pathname === "/api/products") {
          if (
            typeof v.name !== "string" ||
            !v.name.trim() ||
            v.name.length > 80
          )
            throw Error("Invalid product name");
          db.prepare("INSERT INTO products VALUES (?,?)").run(
            id,
            v.name.trim(),
          );
        } else if (url.pathname === "/api/campaigns") {
          if (
            typeof v.name !== "string" ||
            !v.name.trim() ||
            v.name.length > 200
          )
            throw Error("Invalid campaign");
          db.prepare(
            "INSERT INTO campaigns(id,product,name) VALUES (?,?,?)",
          ).run(id, v.product, v.name.trim());
          assignIdentifiers(db);
        } else if (url.pathname === "/api/campaign-status") {
          if (!["draft", "active", "completed"].includes(v.status))
            throw Error("Invalid status");
          const changed = db
            .prepare("UPDATE campaigns SET status=? WHERE id=? AND product=?")
            .run(v.status, v.id, v.product);
          if (changed.changes !== 1)
            throw Error("Campaign not found for product");
        } else if (url.pathname === "/api/entries") {
          if (
            !Number.isSafeInteger(v.cents) ||
            v.cents < 0 ||
            !validDate(v.date)
          )
            throw Error("Invalid amount or date");
          let saved;
          try {
            saved = savedBefore(
              db,
              v,
              (row) =>
                row.product === v.product &&
                row.kind === v.kind &&
                row.cents === v.cents &&
                row.date === v.date,
            );
          } catch (e) {
            if (e.constructor !== Error || e.code) throw e;
            res.writeHead(400);
            return res.end(JSON.stringify({ error: e.message }));
          }
          if (saved) {
            res.writeHead(201);
            return res.end(JSON.stringify({ id: saved }));
          }
          id = v.form ?? id;
          db.prepare("INSERT INTO entries VALUES (?,?,?,?,?)").run(
            id,
            v.product,
            v.kind,
            v.cents,
            v.date,
          );
        } else {
          res.writeHead(404);
          return res.end("{}");
        }
        db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
          url.pathname,
          new Date().toISOString(),
        );
        res.writeHead(201);
        return res.end(JSON.stringify({ id }));
      }
      res.writeHead(404);
      return res.end("{}");
    }
    const file = {
      "/": "index.html",
      "/google/return": "google-return.html",
      "/social/return": "social-return.html",
      "/social-return.js": "social-return.js",
      "/google-return.js": "google-return.js",
      "/editor.js": "editor.js",
      "/connections.js": "connections.js",
      "/insight.js": "insight.js",
      "/insight.css": "insight.css",
      "/blocks.js": "blocks.js",
      "/charts.js": "charts.js",
      "/format.js": "format.js",
      "/forms.js": "forms.js",
      "/simulate.js": "simulate.js",
      "/boards.js": "boards.js",
      "/links.js": "links.js",
      "/outbox.js": "outbox.js",
      "/calendar.js": "calendar.js",
      "/freshness.js": "freshness.js",
      "/simulator.js": "simulator.js",
      "/handoff.js": "handoff.js",
      "/statements.js": "statements.js",
      "/workspace.js": "workspace.js",
      "/appearance.js": "appearance.js",
      "/prism.svg": "prism.svg",
      "/ui.js": "ui.js",
      "/app.js": "app.js",
      "/discovery.js": "discovery.js",
      "/reporting.js": "reporting.js",
      "/style.css": "style.css",
    }[url.pathname];
    if (!file) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader(
      "Content-Type",
      file.endsWith(".svg")
        ? "image/svg+xml"
        : file.endsWith("css")
          ? "text/css"
          : file.endsWith("js")
            ? "text/javascript"
            : "text/html",
    );
    res.end(readFileSync("public/" + file));
  } catch {
    if (res.headersSent) return res.destroy();
    res.writeHead(400);
    res.end(
      JSON.stringify({
        error: "Invalid request. Check values and product association.",
      }),
    );
  } finally {
    if (tenantDB && tenantDB !== legacy) tenantDB.close();
  }
});
// A 100 MB video needs more than the default five minutes on a slow line.
// Other requests are limited while their body is read.
server.requestTimeout = 1800000;
server.listen(port, hosted ? "0.0.0.0" : "127.0.0.1", () =>
  console.log("Prism ready"),
);
function shutdown() {
  clearInterval(recurringTimer);
  worker.stop();
  server.close(() => {
    legacy.close();
    accounts.db.close();
    process.exit(0);
  });
  // A proxy may hold a connection that never carries a request. Give active
  // requests time to finish, then drop the rest before supervisors force a kill.
  setTimeout(() => server.closeAllConnections(), 5000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
