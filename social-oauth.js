import { createHash, randomBytes, randomUUID } from "node:crypto";
import { digest, seal, unseal } from "./security.js";
import { configured } from "./directory.js";
import { boundedJSON } from "./provider-response.js";
import { required, transaction } from "./money.js";

export const platforms = {
  youtube: {
    name: "YouTube",
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    client: "client_id",
    scope:
      "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
    extra: { access_type: "offline", prompt: "consent" },
  },
  instagram: {
    name: "Instagram",
    authorize: "https://www.instagram.com/oauth/authorize",
    client: "client_id",
    scope: "instagram_business_basic,instagram_business_content_publish",
    extra: {},
  },
  tiktok: {
    name: "TikTok",
    authorize: "https://www.tiktok.com/v2/auth/authorize/",
    client: "client_key",
    scope: "user.info.basic,video.publish",
    extra: {},
  },
};
export class SocialFailure extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
const limits = [
  "quotaExceeded",
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "dailyLimitExceeded",
];
// Google reports a used-up quota as 403. It passes, unlike refused access.
export async function refusal(response, message) {
  const body = await boundedJSON(response).catch(() => null);
  const limited =
    response.status === 429 ||
    limits.includes(body?.error?.errors?.[0]?.reason);
  return new SocialFailure(
    limited
      ? "The platform's limit is reached. It will be tried again."
      : message,
    limited ? 429 : response.status,
  );
}
export async function call(request, url, init, signal) {
  const response = await request(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (!response.ok)
    throw await refusal(
      response,
      [401, 403].includes(response.status)
        ? "Access was refused. Reconnect the account and check its approval."
        : "The platform refused the request.",
    );
  return boundedJSON(response);
}
const form = (values) => ({
  method: "POST",
  body: new URLSearchParams(values),
});
const token = (v) =>
  typeof v === "string" && /^[\x21-\x7e]{8,4096}$/.test(v) ? v : null;
const bearer = (access) => ({ headers: { Authorization: "Bearer " + access } });

const pending = new Map();
export function startSocial(db, v, context, now = Date.now()) {
  const { vault, session, base, publishing } = context;
  const p = Object.hasOwn(platforms, v.platform) && platforms[v.platform];
  if (!publishing)
    throw Error(
      "Publishing is switched off on this server. The operator must set PRISM_SOCIAL_PUBLISHING=enabled",
    );
  if (!p || !configured(vault) || !session || !base)
    throw Error("Sign in again before connecting an account");
  if (
    !/^[\w.-]{5,200}$/.test(v.client) ||
    !/^[\x21-\x7e]{8,512}$/.test(v.clientSecret)
  )
    throw Error("Check the client ID and secret");
  for (const [id, row] of pending)
    if (row.expires <= now || row.session === session) pending.delete(id);
  if (pending.size >= 500) throw Error("Try again in a few minutes");
  const state = randomBytes(32).toString("base64url"),
    verifier = randomBytes(32).toString("base64url"),
    redirect = base + "/social/return",
    id = digest(state);
  pending.set(id, {
    session,
    redirect,
    expires: now + 600000,
    config: seal(
      JSON.stringify({
        platform: v.platform,
        product: v.product,
        client: v.client,
        clientSecret: v.clientSecret,
        verifier,
      }),
      vault,
      id,
    ),
  });
  const url = new URL(p.authorize);
  url.search = new URLSearchParams({
    [p.client]: v.client,
    redirect_uri: redirect,
    response_type: "code",
    scope: p.scope,
    state,
    ...p.extra,
    ...(v.platform === "youtube" && {
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }),
  });
  return { location: url.href };
}
const checked = (data, now, refresh) => {
  const access = token(data.access_token);
  if (!access || !(data.expires_in >= 60)) throw Error("Invalid authorization");
  return {
    access,
    refresh: token(data.refresh_token) ?? refresh ?? null,
    expires: now + data.expires_in * 1000,
  };
};
const connect = {
  async youtube(c, code, redirect, request, signal, now) {
    const data = await call(
      request,
      "https://oauth2.googleapis.com/token",
      form({
        client_id: c.client,
        client_secret: c.clientSecret,
        code,
        code_verifier: c.verifier,
        grant_type: "authorization_code",
        redirect_uri: redirect,
      }),
      signal,
    );
    if (!data.scope?.includes("youtube.upload"))
      throw Error("Upload access was not granted");
    const grant = checked(data, now);
    if (!grant.refresh) throw Error("Offline access was not granted");
    const { items } = await call(
      request,
      "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
      bearer(grant.access),
      signal,
    );
    if (items?.length !== 1) throw Error("Choose an account with one channel");
    return { grant, id: items[0].id, name: items[0].snippet?.title };
  },
  async instagram(c, code, redirect, request, signal, now) {
    const first = await call(
      request,
      "https://api.instagram.com/oauth/access_token",
      form({
        client_id: c.client,
        client_secret: c.clientSecret,
        code: code.replace(/#_$/, ""),
        grant_type: "authorization_code",
        redirect_uri: redirect,
      }),
      signal,
    );
    const short = token((first.data?.[0] ?? first).access_token);
    if (!short) throw Error("Invalid authorization");
    const long = await call(
      request,
      "https://graph.instagram.com/access_token?" +
        new URLSearchParams({
          grant_type: "ig_exchange_token",
          client_secret: c.clientSecret,
          access_token: short,
        }),
      {},
      signal,
    );
    const grant = checked(long, now);
    const me = await call(
      request,
      "https://graph.instagram.com/v23.0/me?fields=user_id,username",
      bearer(grant.access),
      signal,
    );
    const profile = me.data?.[0] ?? me;
    return { grant, id: String(profile.user_id), name: profile.username };
  },
  async tiktok(c, code, redirect, request, signal, now) {
    const data = await call(
      request,
      "https://open.tiktokapis.com/v2/oauth/token/",
      form({
        client_key: c.client,
        client_secret: c.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirect,
      }),
      signal,
    );
    if (!data.scope?.split(",").includes("video.publish"))
      throw Error("Publishing access was not granted");
    const grant = checked(data, now);
    const me = await call(
      request,
      "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",
      bearer(grant.access),
      signal,
    );
    return {
      grant,
      id: me.data?.user?.open_id,
      name: me.data?.user?.display_name,
    };
  },
};
export async function finishSocial(
  db,
  v,
  { vault, session, base, signedIn },
  request = fetch,
  now = Date.now(),
) {
  const id = digest(String(v.state)),
    row = pending.get(id);
  if (
    !row ||
    row.session !== session ||
    row.redirect !== base + "/social/return" ||
    row.expires <= now ||
    !required(v.code, 4096)
  )
    throw Error("This authorization expired. Start again");
  pending.delete(id);
  const c = JSON.parse(unseal(row.config, vault, id));
  let result;
  try {
    result = await connect[c.platform](
      c,
      v.code,
      row.redirect,
      request,
      AbortSignal.timeout(30000),
      now,
    );
  } catch (e) {
    throw Error(
      "The platform did not confirm this account. Check the client settings and start again",
      { cause: e },
    );
  }
  if (!signedIn()) throw Error("Sign in again before connecting an account");
  if (!/^[\w-]{1,200}$/.test(result.id) || !required(result.name, 200))
    throw Error("The account could not be identified");
  const { client, clientSecret } = c;
  transaction(db, () => {
    const account =
      db
        .prepare(
          "SELECT id FROM social_accounts WHERE product=? AND platform=? AND external=?",
        )
        .get(c.product, c.platform, result.id)?.id ?? randomUUID();
    db.prepare(
      `INSERT INTO social_accounts VALUES (?,?,?,?,?,?,NULL,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,credential=excluded.credential,error=NULL`,
    ).run(
      account,
      c.product,
      c.platform,
      result.id,
      result.name,
      seal(
        JSON.stringify({ client, clientSecret, ...result.grant }),
        vault,
        "social:" + account,
      ),
      new Date(now).toISOString(),
    );
  });
  return { message: platforms[c.platform].name + " account connected" };
}
const renewal = (account, grant, request, signal) =>
  account.platform === "instagram"
    ? call(
        request,
        "https://graph.instagram.com/refresh_access_token?" +
          new URLSearchParams({
            grant_type: "ig_refresh_token",
            access_token: grant.access,
          }),
        {},
        signal,
      )
    : call(
        request,
        account.platform === "youtube"
          ? "https://oauth2.googleapis.com/token"
          : "https://open.tiktokapis.com/v2/oauth/token/",
        form({
          [platforms[account.platform].client]: grant.client,
          client_secret: grant.clientSecret,
          grant_type: "refresh_token",
          refresh_token: grant.refresh,
        }),
        signal,
      );
// Renews access shortly before it ends. Instagram renews its own token and
// only while that token is still valid.
export async function socialAccess(db, vault, account, request, signal, now) {
  const context = "social:" + account.id;
  const grant = JSON.parse(unseal(account.credential, vault, context));
  const early = account.platform === "instagram" ? 7 * 86400000 : 300000;
  if (grant.expires - now > early) return grant.access;
  let data;
  try {
    data = await renewal(account, grant, request, signal);
  } catch (e) {
    const left = grant.expires - now;
    const instagram = account.platform === "instagram";
    const refused =
      e instanceof SocialFailure && [400, 401, 403].includes(e.status);
    // One refused early renewal proves nothing, so ask whether the saved access
    // still works. It is tried again every hour, until the last day.
    const works =
      left > 60000 &&
      (!refused ||
        (instagram &&
          (await call(
            request,
            "https://graph.instagram.com/v23.0/me?fields=user_id",
            bearer(grant.access),
            signal,
          ).then(
            () => true,
            (e) =>
              !(e instanceof SocialFailure) ||
              ![400, 401, 403].includes(e.status),
          ))));
    // A run that is being stopped has learned nothing about the access.
    signal.throwIfAborted();
    if (refused && (!works || left < 86400000))
      db.prepare(
        "UPDATE social_accounts SET error='Reconnect needed' WHERE id=? AND credential=?",
      ).run(account.id, account.credential);
    if (works) return grant.access;
    if (!refused) throw e;
    throw new SocialFailure(
      "Access to this account has ended. Reconnect it, then publish again.",
      e.status,
    );
  }
  const next = { ...grant, ...checked(data, now, grant.refresh) };
  const saved = db
    .prepare(
      "UPDATE social_accounts SET credential=?,error=NULL WHERE id=? AND credential=?",
    )
    .run(
      seal(JSON.stringify(next), vault, context),
      account.id,
      account.credential,
    );
  if (!saved.changes) throw Error("Account changed");
  return next.access;
}
