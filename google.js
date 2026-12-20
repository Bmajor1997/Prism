import { randomBytes, createHash, randomUUID } from "node:crypto";
import { seal, unseal, digest } from "./security.js";
import { firebaseProjects, validGoogleToken } from "./firebase.js";
import { boundedJSON } from "./provider-response.js";

export const googleServices = {
  googleFirebase: [
    "Google · Firebase",
    "Discover active Firebase projects",
    "firebase.readonly",
  ],
  googleAnalytics: [
    "Google Analytics",
    "Discover GA4 properties",
    "analytics.readonly",
    "https://analyticsadmin.googleapis.com/v1beta/accountSummaries",
    "accountSummaries",
  ],
  googleSearch: [
    "Search Console",
    "Discover accessible sites",
    "webmasters.readonly",
    "https://www.googleapis.com/webmasters/v3/sites",
    "siteEntry",
  ],
  googleCloud: [
    "Google Cloud",
    "Find visible projects. This scope permits broad read access across Cloud services.",
    "cloud-platform.read-only",
    "https://cloudresourcemanager.googleapis.com/v3/projects:search",
    "projects",
  ],
};
function scopeFor(provider) {
  if (typeof provider !== "string" || !Object.hasOwn(googleServices, provider))
    throw Error("Unsupported Google service");
  return "https://www.googleapis.com/auth/" + googleServices[provider][2];
}
const pending = new Map();
const nonce = () => randomBytes(32).toString("base64url");

export function startGoogle(key, session, redirect, input, now = Date.now()) {
  const { client, clientSecret, label, provider = "googleFirebase" } = input;
  const scope = scopeFor(provider);
  if (
    !session ||
    !key ||
    typeof client !== "string" ||
    !/^[-a-z0-9]{5,180}\.apps\.googleusercontent\.com$/.test(client) ||
    typeof clientSecret !== "string" ||
    !/^[-_A-Za-z0-9.]{12,512}$/.test(clientSecret) ||
    typeof label !== "string" ||
    !label.trim() ||
    label.includes(clientSecret) ||
    label.length > 64
  )
    throw Error("Check Google client configuration");
  for (const [id, p] of pending)
    if (p.expires <= now || p.session === session) pending.delete(id);
  if (pending.size >= 500) throw Error("Too many authorizations");
  const state = nonce(),
    verifier = nonce();
  const id = digest(state);
  pending.set(id, {
    session,
    redirect,
    expires: now + 600000,
    config: seal(
      JSON.stringify({
        client,
        clientSecret,
        verifier,
        provider,
        label: label.trim(),
      }),
      key,
      id,
    ),
  });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: client,
    redirect_uri: redirect,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    scope,
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return url.href;
}

async function exchange(config, params, signal, request) {
  const res = await request("https://oauth2.googleapis.com/token", {
    method: "POST",
    redirect: "error",
    signal,
    body: new URLSearchParams({
      client_id: config.client,
      client_secret: config.clientSecret,
      ...params,
    }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw Error("Reauthorize Google access");
  }
  const data = await boundedJSON(res);
  if (
    !validGoogleToken(data.access_token) ||
    data.token_type !== "Bearer" ||
    !Number.isSafeInteger(data.expires_in) ||
    data.expires_in < 60 ||
    data.expires_in > 86400 ||
    ((params.code || data.scope !== undefined) &&
      !data.scope
        ?.split(" ")
        .includes(scopeFor(config.provider ?? "googleFirebase")))
  )
    throw Error("Invalid Google authorization");
  const refresh = data.refresh_token ?? config.refresh;
  if (!validGoogleToken(refresh)) throw Error("Offline grant required");
  return {
    provider: config.provider ?? "googleFirebase",
    client: config.client,
    clientSecret: config.clientSecret,
    refresh,
    access: data.access_token,
    expires: Date.now() + data.expires_in * 1000,
  };
}

export async function finishGoogle(
  db,
  key,
  session,
  redirect,
  { state, code },
  stillSignedIn,
  request = fetch,
  now = Date.now(),
) {
  if (
    typeof state !== "string" ||
    typeof code !== "string" ||
    !code ||
    code.length > 4096
  )
    throw Error("Invalid authorization");
  const id = digest(state),
    p = pending.get(id);
  if (
    !session ||
    !p ||
    p.session !== session ||
    p.redirect !== redirect ||
    p.expires <= now
  )
    throw Error("Authorization expired");
  pending.delete(id);
  const cfg = JSON.parse(unseal(p.config, key, id));
  const grant = await exchange(
    cfg,
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect,
      code_verifier: cfg.verifier,
    },
    AbortSignal.timeout(15000),
    request,
  );
  if (!stillSignedIn()) throw Error("Session expired");
  const account = randomUUID();
  const result = db
    .prepare(
      `INSERT INTO provider_accounts(id,provider,label,credential,minutes,due)
 SELECT ?,?,?,?,1440,? WHERE (SELECT COUNT(*) FROM provider_accounts)<20`,
    )
    .run(
      account,
      cfg.provider,
      cfg.label,
      seal(JSON.stringify(grant), key, account + ":" + cfg.provider),
      now,
    );
  if (!result.changes) throw Error("Account limit reached");
}

export async function googleAccess(db, key, row, request, signal) {
  const context = row.id + ":" + row.provider;
  let grant = JSON.parse(unseal(row.credential, key, context));
  if (grant.expires <= Date.now() + 60000) {
    grant = await exchange(
      grant,
      { grant_type: "refresh_token", refresh_token: grant.refresh },
      signal,
      request,
    );
    signal.throwIfAborted();
    if (
      !db
        .prepare(
          "UPDATE provider_accounts SET credential=? WHERE id=? AND claim IS ? AND revision=? AND credential=?",
        )
        .run(
          seal(JSON.stringify(grant), key, context),
          row.id,
          row.claim,
          row.revision,
          row.credential,
        ).changes
    )
      throw Error("Account changed");
  }
  return grant.access;
}
export async function googleDirectory(db, key, row, request, signal) {
  const access = await googleAccess(db, key, row, request, signal);
  if (row.provider !== "googleFirebase")
    return discoverResources(row.provider, access, request, signal);
  const projects = await firebaseProjects(access, request, signal);
  return {
    resources: new Map(
      projects.map((p) => [
        p.id,
        { id: p.id, name: p.label, detail: "Firebase · " + p.id },
      ]),
    ),
    remaining: null,
  };
}

async function discoverResources(provider, token, request, signal) {
  const [, , , endpoint, field] = googleServices[provider];
  const resources = new Map(),
    seen = new Set();
  function add(id, name, detail) {
    if (
      !id ||
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 256 ||
      id.includes(token) ||
      name.includes(token) ||
      resources.size >= 1000
    )
      throw Error("Invalid Google resource");
    resources.set(id, { id, name, detail });
  }
  let cursor;
  for (let i = 0; i < 10; i++) {
    signal.throwIfAborted();
    const url = new URL(endpoint);
    if (provider !== "googleSearch") url.searchParams.set("pageSize", "100");
    if (cursor) url.searchParams.set("pageToken", cursor);
    const res = await request(url.href, {
      headers: { Authorization: "Bearer " + token },
      signal,
      redirect: "error",
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error("Check service permissions");
    }
    const body = await boundedJSON(res);
    if (body.error || typeof body !== "object" || Array.isArray(body))
      throw Error("Invalid response");
    const items = body[field] ?? [];
    if (!Array.isArray(items)) throw Error("Invalid resources");
    for (const item of items) {
      if (provider === "googleAnalytics") {
        const properties = item.propertySummaries ?? [];
        if (!Array.isArray(properties)) throw Error("Invalid properties");
        for (const property of properties) {
          const id = /^properties\/(\d{1,25})$/.exec(property.property)?.[1];
          add(id, property.displayName, "GA4 · " + id);
        }
      } else if (provider === "googleCloud") {
        if (
          typeof item.projectId !== "string" ||
          !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(item.projectId)
        )
          throw Error("Invalid project");
        if (item.state === "ACTIVE")
          add(
            item.projectId,
            item.displayName || item.projectId,
            "Project · " + item.projectId,
          );
      } else {
        if (item.permissionLevel === "siteUnverifiedUser") continue;
        if (
          !["siteOwner", "siteFullUser", "siteRestrictedUser"].includes(
            item.permissionLevel,
          ) ||
          typeof item.siteUrl !== "string" ||
          !/^(sc-domain:|https?:\/\/)\S+$/.test(item.siteUrl)
        )
          throw Error("Invalid site");
        add(digest(item.siteUrl), item.siteUrl, item.permissionLevel);
      }
    }
    cursor = body.nextPageToken;
    if (!cursor) return { resources, remaining: null };
    if (
      provider === "googleSearch" ||
      typeof cursor !== "string" ||
      cursor.length > 2048 ||
      seen.has(cursor)
    )
      throw Error("Invalid pagination");
    seen.add(cursor);
  }
  throw Error("Directory limit exceeded");
}

// A provider may revoke every grant for this client project and user.
// Local disconnect is deliberately a separate, network-free action.
const revoking = new Set();
export async function revokeGoogle(
  db,
  key,
  { id, revision, confirm },
  request = fetch,
) {
  if (
    typeof id !== "string" ||
    confirm !== "revoke-google-grant" ||
    revoking.has(id)
  )
    throw Error("Confirm the Google grant");
  const row = db
    .prepare(
      "SELECT provider,credential FROM provider_accounts WHERE id=? AND revision=?",
    )
    .get(id, Number(revision));
  if (!row || !Object.hasOwn(googleServices, row.provider))
    throw Error("Google account changed");
  const { refresh } = JSON.parse(
    unseal(row.credential, key, id + ":" + row.provider),
  );
  if (!validGoogleToken(refresh)) throw Error("Invalid grant");
  revoking.add(id);
  try {
    const result = await request("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ token: refresh }),
    });
    await result.body?.cancel();
    if (result.status !== 200) throw Error();
  } catch {
    throw Error("Google revocation unconfirmed");
  } finally {
    revoking.delete(id);
  }
}
