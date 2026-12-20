import { randomBytes, createHash, randomUUID } from "node:crypto";
import { seal, unseal, digest } from "./security.js";
import { firebaseProjects, validGoogleToken } from "./firebase.js";
import { boundedJSON } from "./provider-response.js";

const scope = "https://www.googleapis.com/auth/firebase.readonly";
const pending = new Map();
const nonce = () => randomBytes(32).toString("base64url");

export function startGoogle(key, session, redirect, input, now = Date.now()) {
  const { client, clientSecret, label } = input;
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
      JSON.stringify({ client, clientSecret, verifier, label: label.trim() }),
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
      !data.scope?.split(" ").includes(scope))
  )
    throw Error("Invalid Google authorization");
  const refresh = data.refresh_token ?? config.refresh;
  if (!validGoogleToken(refresh)) throw Error("Offline grant required");
  return {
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
 SELECT ?,'googleFirebase',?,?,1440,? WHERE (SELECT COUNT(*) FROM provider_accounts)<20`,
    )
    .run(
      account,
      cfg.label,
      seal(JSON.stringify(grant), key, account + ":googleFirebase"),
      now,
    );
  if (!result.changes) throw Error("Account limit reached");
}

export async function googleDirectory(db, key, row, request, signal) {
  const context = row.id + ":googleFirebase";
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
          "UPDATE provider_accounts SET credential=? WHERE id=? AND claim=? AND revision=?",
        )
        .run(
          seal(JSON.stringify(grant), key, context),
          row.id,
          row.claim,
          row.revision,
        ).changes
    )
      throw Error("Account changed");
  }
  const projects = await firebaseProjects(grant.access, request, signal);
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
