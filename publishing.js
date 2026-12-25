import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  open,
  readdir,
  rm,
  stat,
  statfs,
} from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { seal, unseal } from "./security.js";
import { configured } from "./directory.js";
import { boundedJSON } from "./provider-response.js";
import { required, transaction } from "./money.js";
import { createContent, transitionContent } from "./marketing.js";
import { editContent } from "./creative-workflow.js";
import {
  call,
  platforms,
  refusal,
  socialAccess,
  SocialFailure,
} from "./social-oauth.js";
const minute = 60000;
const day = 86400000;
export const maxVideo = 100 * 1024 ** 2;
const idPattern = /^[0-9a-f-]{36}$/;
export const videoFolder = (root, tenant) =>
  join(root, "publish", tenant || "legacy");

// ---- Video files wait on this server only until their publication ends.
const receiving = new Set();
export async function receiveVideo(db, folder, stream, now = Date.now()) {
  // One at a time, so parallel uploads cannot pass the limit together.
  if (receiving.has(folder))
    throw Error("Another video is uploading. Wait for it to finish");
  receiving.add(folder);
  try {
    return await storeVideo(db, folder, stream, now);
  } finally {
    receiving.delete(folder);
  }
}
// The workspace databases share this disk and must always have room.
async function room(folder) {
  const disk = await statfs(folder);
  if (disk.bavail * disk.bsize < 2 * maxVideo)
    throw Error(
      "This server is low on storage. Ask the operator to free space",
    );
}
async function storeVideo(db, folder, stream, now) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await sweepVideos(db, folder, now);
  // One video for several platforms has several names but takes its place once.
  const waiting = await Promise.all(
    (await readdir(folder)).map((n) => stat(join(folder, n)).catch(() => null)),
  );
  if (new Set(waiting.filter(Boolean).map((f) => f.ino)).size >= 5)
    throw Error("Five videos are already waiting. Finish or cancel one first");
  await room(folder);
  const id = randomUUID(),
    path = join(folder, id);
  const out = createWriteStream(path, { mode: 0o600, flags: "wx" });
  let size = 0,
    head = Buffer.alloc(0),
    broken;
  // A full disk can fail between two chunks, when nothing else is listening.
  out.on("error", (e) => (broken = e));
  try {
    await once(out, "open");
    for await (const chunk of stream) {
      if (broken) throw broken;
      size += chunk.length;
      if (size > maxVideo) throw Error("Choose an MP4 up to 100 MiB");
      if (head.length < 12) {
        head = Buffer.concat([head, chunk]).subarray(0, 12);
        if (head.length >= 8 && head.toString("latin1", 4, 8) !== "ftyp")
          throw Error("Choose an MP4 video");
      }
      if (!out.write(chunk)) await once(out, "drain");
    }
    if (size < 12) throw Error("Choose an MP4 video");
    out.end();
    await once(out, "close");
    if (broken) throw broken;
    return { file: id };
  } catch (e) {
    out.destroy();
    await rm(path, { force: true });
    throw e;
  }
}
export async function sweepVideos(db, folder, now = Date.now()) {
  let names;
  try {
    names = await readdir(folder);
  } catch {
    return;
  }
  const used = new Set(
    db
      .prepare(
        "SELECT file FROM publications WHERE status IN ('scheduled','uploading','processing')",
      )
      .all()
      .map((r) => r.file),
  );
  for (const name of names) {
    if (!idPattern.test(name) || used.has(name)) continue;
    const path = join(folder, name);
    const info = await stat(path).catch(() => null);
    // Read again: the video may have been scheduled while waiting.
    const status = db
      .prepare("SELECT status FROM publications WHERE file=?")
      .get(name)?.status;
    if (["scheduled", "uploading", "processing"].includes(status)) continue;
    if (info && (status || info.mtimeMs < now - day))
      await rm(path, { force: true });
  }
}

// ---- Preparing content
// One message becomes one draft for each platform, in that platform's words.
// Every draft needs an approval of its own before it can be published.
export function preparePosts(db, v) {
  const posts = Object.keys(privacy)
    .filter((k) => ["same", "own"].includes(v[k]))
    .map((platform) => ({
      product: v.product,
      campaign: v.campaign,
      platform,
      title: v[platform] === "own" ? v[platform + "Title"] : v.name,
      body: v[platform] === "own" ? v[platform + "Body"] : v.body,
    }));
  if (!posts.length) throw Error("Choose at least one platform");
  for (const p of posts) {
    const said = platforms[p.platform].name + ": ";
    if (typeof p.title !== "string" || !p.title.trim())
      throw Error(said + "enter a title");
    if (typeof p.body !== "string") throw Error(said + "enter a caption");
    const problem = copyProblem(p.platform, p.title.trim(), p.body);
    if (problem) throw Error(said + problem);
  }
  transaction(db, () => posts.forEach((p) => createContent(db, p)));
  return {
    message:
      posts.length === 1
        ? "Draft saved. It needs approval before it can be published"
        : posts.length +
          " drafts saved. Each needs approval before it can be published",
  };
}
// Names one exact text, so that a later version is noticed.
export const textMark = (c) =>
  createHash("sha256")
    .update(JSON.stringify([c.title, c.body]))
    .digest("hex")
    .slice(0, 16);
const post = (db, v) =>
  db
    .prepare("SELECT * FROM marketing_content WHERE id=? AND product=?")
    .get(v.id, v.product);
export function editPost(db, v) {
  const row = post(db, v);
  if (!row || textMark(row) !== v.mark)
    throw Error(
      "This text has changed in another window. Copy your version, close this window and compare the two",
    );
  return {
    message: editContent(db, { ...v, title: v.name })
      ? "Text saved. It needs approval again"
      : "Nothing changed, so an approval still stands",
  };
}
// An approval belongs to the text that was on screen, not to a later version.
export function decidePost(db, v) {
  if (post(db, v)?.updated !== v.updated)
    throw Error("This text has changed. Close this window and read it again");
  if (!["review", "approved"].includes(v.status))
    throw Error("Choose what happens next");
  if (v.status === "approved" && v.confirm !== "approve")
    throw Error("Confirm the approval");
  transitionContent(db, v);
  return {
    message:
      v.status === "approved"
        ? "Approved. Nothing is published until you confirm a publication"
        : "Sent for review",
  };
}

// ---- Owner decisions
export const privacy = {
  youtube: ["private", "unlisted", "public"],
  instagram: ["public"],
  tiktok: [
    "SELF_ONLY",
    "MUTUAL_FOLLOW_FRIENDS",
    "FOLLOWER_OF_CREATOR",
    "PUBLIC_TO_EVERYONE",
  ],
};
export const captionLimit = { youtube: 5000, instagram: 2200, tiktok: 2200 };
// Limits of each platform on the text itself. Null when it fits.
export function copyProblem(platform, title, body) {
  // YouTube counts bytes, the others count characters.
  if (
    (platform === "youtube" ? Buffer.byteLength(body) : body.length) >
    captionLimit[platform]
  )
    return "The caption is too long for this platform";
  if (
    platform === "youtube" &&
    (title.length > 100 || /[<>]/.test(title + body))
  )
    return "YouTube needs a title up to 100 characters without < or >";
  return null;
}
// Everything except the video, so a mistake is found before a long upload.
function check(db, v, context, now = Date.now()) {
  const { vault, publishing } = context;
  if (!publishing) throw Error("Publishing is switched off on this server");
  if (!configured(vault)) throw Error("Provider storage is not configured");
  if (v.confirm !== "publish") throw Error("Confirm publication");
  const account = db
    .prepare("SELECT * FROM social_accounts WHERE id=? AND product=?")
    .get(v.account, v.product);
  const content = db
    .prepare("SELECT * FROM marketing_content WHERE id=? AND product=?")
    .get(v.content, v.product);
  if (!account || !content || content.platform !== account.platform)
    throw Error("Choose content and an account for the same platform");
  if (!account.credential || account.error)
    throw Error("Reconnect this account first");
  if (!["approved", "scheduled"].includes(content.status))
    throw Error("Approve this content first");
  // The form showed the exact text. A later version was never read there.
  if (v.seen && content.updated > v.seen)
    throw Error("This text has changed. Close this window and read it again");
  if (!privacy[account.platform].includes(v.privacy))
    throw Error("Choose an audience this platform supports");
  const problem = copyProblem(account.platform, content.title, content.body);
  if (problem) throw Error(problem);
  if (account.platform === "youtube" && !["yes", "no"].includes(v.kids))
    throw Error("YouTube needs a children's content choice");
  let due = now;
  if (v.starts) {
    due = Date.parse(v.starts + (/Z$/.test(v.starts) ? "" : "Z"));
    if (!Number.isFinite(due) || due < now - minute || due > now + 30 * day)
      throw Error("Choose a UTC time within the next 30 days");
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM publications WHERE content=? AND account=? AND status IN ('scheduled','uploading','processing','published','unknown')",
      )
      .get(content.id, account.id)
  )
    throw Error("This content is already scheduled or published here");
  return { account, content, due };
}
// One form can send one video to several platforms. Each platform has its own
// approved content, account and audience, and becomes its own publication.
function publicationTargets(v) {
  if (v.content) return [v];
  const targets = Object.keys(privacy)
    .filter((k) => v[k])
    .map((k) => ({
      product: v.product,
      content: v[k],
      account: v[k + "Account"],
      privacy: v[k + "Privacy"],
      kids: v.kids,
      starts: v.starts,
      confirm: v.confirm,
      seen: v.seen,
    }));
  if (!targets.length) throw Error("Choose at least one approved item");
  return targets;
}
function checkPublications(db, targets, context, now) {
  return targets.map((v) => {
    try {
      return { v, ...check(db, v, context, now) };
    } catch (e) {
      // With several platforms the owner must know which one was refused.
      if (targets.length === 1 || e.constructor !== Error) throw e;
      const platform = db
        .prepare("SELECT platform FROM marketing_content WHERE id=?")
        .get(v.content)?.platform;
      throw Error((platforms[platform]?.name ?? "Content") + ": " + e.message, {
        cause: e,
      });
    }
  });
}
// The first check of a form, before its video is uploaded.
export const checkForm = (db, v, context) => {
  checkPublications(db, publicationTargets(v), context);
};
// Every platform is scheduled, or none is.
export async function schedulePublication(db, v, context, now = Date.now()) {
  const { file } = v;
  if (!idPattern.test(file)) throw Error("Choose an MP4 video");
  const path = (name) => join(context.folder, name);
  const files = [file];
  const used = (name) =>
    db.prepare("SELECT 1 FROM publications WHERE file=?").get(name);
  try {
    const targets = publicationTargets(v);
    checkPublications(db, targets, context, now);
    const info = await stat(path(file)).catch(() => null);
    if (!info || used(file)) throw Error("Choose the video again");
    const hash = await fileDigest(path(file));
    // Each publication removes its own video when it ends, so each has a name
    // of its own. The names share one copy of the bytes where the disk can.
    while (files.length < targets.length) {
      const name = randomUUID();
      files.push(name);
      await link(path(file), path(name)).catch(async () => {
        await room(context.folder);
        await copyFile(path(file), path(name));
      });
    }
    transaction(db, () => {
      const checked = checkPublications(db, targets, context, now);
      if (used(file)) throw Error("Choose the video again");
      const insert = db.prepare(
        `INSERT INTO publications(id,product,account,content,title,caption,settings,file,bytes,hash,due,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      checked.forEach(({ v, account, content, due }, i) =>
        insert.run(
          randomUUID(),
          v.product,
          account.id,
          content.id,
          content.title,
          content.body,
          JSON.stringify({
            privacy: v.privacy,
            kids: v.kids === "yes",
            planned: due,
          }),
          files[i],
          info.size,
          hash,
          due,
          now,
        ),
      );
    });
    return {
      message:
        targets.length === 1
          ? "Publication scheduled. It is not published until the platform confirms it"
          : targets.length +
            " publications scheduled. None is published until its platform confirms it",
    };
  } catch (e) {
    // A refused request must not leave its video counting towards the limit.
    for (const name of files)
      if (!used(name)) await rm(path(name), { force: true });
    throw e;
  }
}
async function fileDigest(path) {
  const hash = createHash("sha256");
  const file = await open(path);
  try {
    for await (const chunk of file.createReadStream()) hash.update(chunk);
  } finally {
    await file.close().catch(() => {});
  }
  return hash.digest("hex");
}
// A claim older than this was left by an interrupted run.
const claimLife = 2 * minute;
export function cancelPublication(db, v, _context, now = Date.now()) {
  const changed = db
    .prepare(
      "UPDATE publications SET status='cancelled',finished=? WHERE id=? AND product=? AND status='scheduled' AND (claimed IS NULL OR claimed<?)",
    )
    .run(now, v.id, v.product, now - claimLife).changes;
  if (!changed) throw Error("Only a waiting publication can be cancelled");
  return { message: "Publication cancelled" };
}
export const ownerNote = "Outcome recorded by the owner";
export function resolveUnknown(db, v) {
  if (!["published", "failed"].includes(v.outcome))
    throw Error("Choose what you found");
  const changed = db
    .prepare(
      "UPDATE publications SET status=?,note=?,finished=? WHERE id=? AND product=? AND status='unknown'",
    )
    .run(v.outcome, ownerNote, Date.now(), v.id, v.product).changes;
  if (!changed) throw Error("Choose a publication with an unknown outcome");
  return { message: "Outcome recorded" };
}
export function disconnectSocial(db, v, _context, now = Date.now()) {
  if (v.confirm !== "disconnect") throw Error("Confirm removal");
  return transaction(db, () => {
    const found = db
      .prepare("SELECT 1 FROM social_accounts WHERE id=? AND product=?")
      .get(v.account, v.product);
    if (!found) throw Error("Account not found");
    if (
      db
        .prepare(
          "SELECT 1 FROM publications WHERE account=? AND status IN ('scheduled','uploading','processing') AND claimed>=?",
        )
        .get(v.account, now - claimLife)
    )
      throw Error("A video is being sent right now. Try again in a minute");
    db.prepare(
      "UPDATE publications SET status='unknown',note='The account was disconnected before the platform confirmed this video. Check the account.',finished=? WHERE account=? AND status IN ('uploading','processing')",
    ).run(now, v.account);
    db.prepare(
      "UPDATE publications SET status='cancelled',finished=? WHERE account=? AND status='scheduled'",
    ).run(now, v.account);
    // History stays, so the row is kept without its credential.
    db.prepare(
      "UPDATE social_accounts SET credential='',error='Disconnected' WHERE id=?",
    ).run(v.account);
    return {
      message:
        "Account disconnected. You can also remove access on the platform",
    };
  });
}

// ---- Platform steps. Each returns the next saved state. A step throws
// Uncertain when a post may exist, so it is never sent twice.
class Uncertain extends Error {}
// The owner cancelled, edited or disconnected while a step was running.
class Stopped extends Error {}
const next = (status, state, wait = minute) => ({ status, state, wait });
const done = (id, url, note) => ({ status: "published", id, url, note });
const failed = (note) => ({ status: "failed", note });
const allowed = (value, host) => {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !(url.hostname === host || url.hostname.endsWith("." + host))
  )
    throw Error("Unexpected upload address");
  return url.href;
};
const json = (access, body) => ({
  method: "POST",
  headers: {
    Authorization: "Bearer " + access,
    "Content-Type": "application/json; charset=UTF-8",
  },
  body: JSON.stringify(body),
});
async function slice(path, start, length) {
  const file = await open(path);
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, start);
    if (bytesRead !== length) throw Error("Video file is incomplete");
    return buffer;
  } finally {
    await file.close();
  }
}
const send = (c, url, init) =>
  c.request(url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.any([c.signal, AbortSignal.timeout(40000)]),
  });

// TikTok accepts one part up to 64 MB, or parts of at least 5 MB where the
// last may be larger.
// Small parts finish within one request on an ordinary line.
const tiktokPart = (bytes) => (bytes < 20 * 1024 ** 2 ? bytes : 10 * 1024 ** 2);
// Uploads that began before parts became smaller keep the size they announced.
const formerPart = (bytes) =>
  bytes <= 60 * 1024 ** 2 ? bytes : 30 * 1024 ** 2;

const steps = {
  async youtube(c) {
    const auth = { Authorization: "Bearer " + c.access };
    let { session, id } = c.state;
    if (!session) {
      const response = await send(
        c,
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        {
          method: "POST",
          headers: {
            ...auth,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Length": String(c.row.bytes),
            "X-Upload-Content-Type": "video/mp4",
          },
          body: JSON.stringify({
            snippet: { title: c.row.title, description: c.row.caption },
            status: {
              privacyStatus: c.settings.privacy,
              selfDeclaredMadeForKids: c.settings.kids,
            },
          }),
        },
      );
      if (!response.ok)
        throw await refusal(response, "YouTube refused the upload.");
      await response.body?.cancel();
      session = allowed(response.headers.get("location"), "googleapis.com");
      c.save("uploading", { session });
    }
    if (!id) {
      // Ask what YouTube already holds before sending any bytes.
      const range = async (init) => {
        const response = await send(c, session, { method: "PUT", ...init });
        if (response.status === 308) {
          await response.body?.cancel();
          const held = /^bytes=0-(\d+)$/.exec(response.headers.get("range"));
          return { offset: held ? Number(held[1]) + 1 : 0 };
        }
        if (response.ok) return { id: (await boundedJSON(response)).id };
        await response.body?.cancel();
        if ([404, 410].includes(response.status))
          throw new Uncertain("The upload session ended without an answer.");
        throw new SocialFailure("YouTube paused the upload.", response.status);
      };
      let at = await range({
        headers: { "Content-Range": "bytes */" + c.row.bytes },
      });
      const size = 8 * 1024 ** 2;
      while (!at.id) {
        if (!c.time()) return next("uploading", { session }, 0);
        const length = Math.min(size, c.row.bytes - at.offset);
        if (length <= 0) return next("uploading", { session });
        const before = at.offset;
        at = await range({
          headers: {
            "Content-Range": `bytes ${at.offset}-${at.offset + length - 1}/${c.row.bytes}`,
          },
          body: await slice(c.path, at.offset, length),
        });
        if (!at.id && at.offset <= before)
          return next("uploading", { session });
      }
      id = at.id;
      if (!/^[\w-]{5,40}$/.test(id)) throw new Uncertain("Unexpected answer.");
      return next("processing", { session, id });
    }
    const { items } = await call(
      c.request,
      "https://www.googleapis.com/youtube/v3/videos?part=status&id=" + id,
      { headers: auth },
      c.signal,
    );
    const status = items?.[0]?.status;
    if (!status) return next("processing", c.state, 5 * minute);
    if (["failed", "rejected", "deleted"].includes(status.uploadStatus))
      return failed("YouTube could not process this video.");
    if (status.uploadStatus !== "processed") return next("processing", c.state);
    return done(
      id,
      "https://www.youtube.com/watch?v=" + id,
      status.privacyStatus === c.settings.privacy
        ? null
        : "YouTube set this video to " +
            status.privacyStatus +
            ". Unverified API projects can only upload private videos.",
    );
  },

  async instagram(c) {
    const base = "https://graph.instagram.com/v23.0/";
    const auth = { headers: { Authorization: "Bearer " + c.access } };
    let { container } = c.state;
    if (!container) {
      const made = await call(
        c.request,
        base + c.account.external + "/media",
        json(c.access, {
          media_type: "REELS",
          upload_type: "resumable",
          caption: c.row.caption,
        }),
        c.signal,
      );
      if (!/^\d{5,40}$/.test(made.id)) throw Error("Unexpected answer");
      const target = allowed(made.uri, "rupload.facebook.com");
      // A container that never receives its video is discarded by Instagram.
      const response = await send(c, target, {
        method: "POST",
        headers: {
          Authorization: "OAuth " + c.access,
          offset: "0",
          file_size: String(c.row.bytes),
        },
        body: await slice(c.path, 0, c.row.bytes),
      });
      await response.body?.cancel();
      if (!response.ok)
        throw new SocialFailure(
          "Instagram refused the video.",
          response.status,
        );
      container = made.id;
      return next("processing", { container });
    }
    const { status_code: status } = await call(
      c.request,
      base + container + "?fields=status_code",
      auth,
      c.signal,
    );
    if (status === "IN_PROGRESS") return next("processing", c.state);
    if (status === "PUBLISHED")
      return done(
        null,
        null,
        "Published. Instagram did not return its address.",
      );
    if (status !== "FINISHED")
      return failed("Instagram could not process this video.");
    let media;
    try {
      media = await call(
        c.request,
        base + c.account.external + "/media_publish",
        json(c.access, { creation_id: container }),
        c.signal,
      );
    } catch (e) {
      if (e instanceof SocialFailure && e.status < 500) throw e;
      // The container's own status settles whether the post was created.
      return next("processing", c.state);
    }
    const link = await call(
      c.request,
      base + String(media.id) + "?fields=permalink",
      auth,
      c.signal,
    ).catch(() => ({}));
    return done(
      String(media.id),
      /^https:\/\/www\.instagram\.com\//.test(link.permalink)
        ? link.permalink
        : null,
    );
  },

  async tiktok(c) {
    const base = "https://open.tiktokapis.com/v2/post/publish/";
    const post = async (path, body) => {
      const answer = await call(
        c.request,
        base + path,
        json(c.access, body),
        c.signal,
      );
      if (answer.error && answer.error.code !== "ok")
        throw new SocialFailure("TikTok refused the request.", 400);
      return answer.data ?? {};
    };
    if (!c.state.publish) {
      const creator = await post("creator_info/query/", {});
      if (!creator.privacy_level_options?.includes(c.settings.privacy))
        return failed(
          "TikTok does not allow this audience for the account. Apps that have not passed TikTok's audit can only post privately.",
        );
      const chunk = tiktokPart(c.row.bytes);
      const made = await post("video/init/", {
        post_info: {
          title: c.row.caption,
          privacy_level: c.settings.privacy,
          disable_comment: creator.comment_disabled === true,
          disable_duet: creator.duet_disabled === true,
          disable_stitch: creator.stitch_disabled === true,
        },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: c.row.bytes,
          chunk_size: chunk,
          total_chunk_count: Math.floor(c.row.bytes / chunk),
        },
      });
      if (!required(made.publish_id, 200)) throw Error("Unexpected answer");
      const target = allowed(made.upload_url, "tiktokapis.com");
      c.save("uploading", {
        publish: made.publish_id,
        target,
        part: 0,
        size: chunk,
      });
    }
    // TikTok posts by itself once every part arrives. Earlier parts can be sent
    // again, but a last part without a clear answer is settled by its status.
    const { publish, target } = c.state;
    if (target) {
      const size = c.state.size ?? formerPart(c.row.bytes);
      const total = Math.floor(c.row.bytes / size);
      for (let part = c.state.part; part < total; part++) {
        if (!c.time()) return next("uploading", undefined, 0);
        const start = part * size;
        const length = part === total - 1 ? c.row.bytes - start : size;
        const last = part === total - 1;
        c.save("uploading", last ? { target: null } : { part });
        const response = await send(c, target, {
          method: "PUT",
          headers: {
            "Content-Type": "video/mp4",
            "Content-Range": `bytes ${start}-${start + length - 1}/${c.row.bytes}`,
          },
          body: await slice(c.path, start, length),
        }).catch(() => null);
        await response?.body?.cancel();
        const code = response?.status ?? 503;
        if (!last && (code === 429 || code >= 500))
          throw new SocialFailure("TikTok paused the upload.", code);
        if (!response?.ok) return next("processing", { publish });
        c.save("uploading", { target, part: part + 1 });
      }
      return next("processing", { publish });
    }
    const state = await post("status/fetch/", { publish_id: c.state.publish });
    if (state.status === "FAILED")
      return failed("TikTok could not publish this video.");
    if (state.status === "PUBLISH_COMPLETE") {
      const id = state.publicaly_available_post_id?.[0];
      return done(
        id ? String(id) : c.state.publish,
        null,
        id
          ? null
          : "Published. TikTok only returns an address for public posts.",
      );
    }
    return next("processing", c.state);
  },
};

// Runs about once an hour for each workspace, also while publishing is off.
const checked = new Map();
async function upkeep(db, tenant, folder, options, signal, request, now) {
  if (now - (checked.get(folder) ?? 0) < 60 * minute) return;
  checked.set(folder, now);
  await sweepVideos(db, folder, now);
  if (!options.publishing || !configured(options.vault)) return;
  // Instagram access can only be renewed while it is valid, so an account that
  // publishes nothing still needs this.
  for (const account of db
    .prepare(
      "SELECT * FROM social_accounts WHERE platform='instagram' AND credential<>'' AND error IS NULL",
    )
    .all()) {
    if (signal.aborted) return;
    await socialAccess(db, options.vault, account, request, signal, now).catch(
      () => {},
    );
  }
}

export async function publishDue(
  db,
  tenant,
  { vault, publishing, root },
  signal,
  { request = fetch, clock = Date.now, budget = 25000 } = {},
) {
  if (signal.aborted) return false;
  const now = clock(),
    began = Date.now();
  const folder = videoFolder(root, tenant);
  await upkeep(db, tenant, folder, { publishing, vault }, signal, request, now);
  if (!publishing || !configured(vault)) return false;
  const row = transaction(db, () => {
    const found = db
      .prepare(
        "SELECT * FROM publications WHERE status IN ('scheduled','uploading','processing') AND due<=? AND (claimed IS NULL OR claimed<?) ORDER BY due,id LIMIT 1",
      )
      .get(now, now - claimLife);
    if (found)
      db.prepare(
        "UPDATE publications SET claimed=?,attempts=attempts+1 WHERE id=?",
      ).run(now, found.id);
    return found;
  });
  if (!row) return false;
  const context = "publication:" + row.id;
  let state = {};
  const write = (status, fields = {}) =>
    db
      .prepare(
        `UPDATE publications SET status=?,state=COALESCE(?,state),due=COALESCE(?,due),claimed=?,external=COALESCE(?,external),url=COALESCE(?,url),note=?,finished=? WHERE id=? AND claimed=? AND status IN ('scheduled','uploading','processing')`,
      )
      .run(
        status,
        fields.state
          ? seal(JSON.stringify(fields.state), vault, context)
          : null,
        fields.due ?? null,
        fields.claimed ?? null,
        fields.id ?? null,
        fields.url ?? null,
        fields.note ?? null,
        ["published", "failed", "cancelled", "unknown"].includes(status)
          ? clock()
          : null,
        row.id,
        now,
      ).changes;
  const account = db
    .prepare("SELECT * FROM social_accounts WHERE id=?")
    .get(row.account);
  const approved = () => {
    const content = db
      .prepare("SELECT status,title,body FROM marketing_content WHERE id=?")
      .get(row.content);
    return (
      row.status !== "scheduled" ||
      (["approved", "scheduled"].includes(content.status) &&
        content.title === row.title &&
        content.body === row.caption)
    );
  };
  const changed = {
    status: "cancelled",
    note: "The content changed after approval.",
  };
  const settings = JSON.parse(row.settings);
  const path = join(folder, row.file);
  const started = () => !!(state.session || state.container || state.publish);
  let result,
    failures = 0;
  try {
    if (row.state)
      try {
        state = JSON.parse(unseal(row.state, vault, context));
      } catch {
        throw new Uncertain("The saved progress cannot be read.");
      }
    if (!account.credential)
      result = started()
        ? { status: "unknown", note: "The account was disconnected." }
        : failed("The account was disconnected.");
    else if (!approved()) result = changed;
    else if (
      row.status === "scheduled" &&
      now - (settings.planned ?? row.due) > day
    )
      result = {
        status: "cancelled",
        note: "The planned time passed more than a day ago. Schedule it again.",
      };
    else if (
      row.status === "scheduled" &&
      (await fileDigest(path).catch(() => null)) !== row.hash
    )
      result = failed("The video is no longer available. Choose it again.");
    else {
      const access = await socialAccess(
        db,
        vault,
        account,
        request,
        signal,
        now,
      );
      // Hashing and renewal take time. The owner may have decided otherwise.
      if (!approved()) result = changed;
      else
        result = await steps[account.platform]({
          request,
          signal,
          access,
          account,
          row,
          state,
          path,
          settings,
          time: () => Date.now() - began < budget && !signal.aborted,
          save: (status, value) => {
            Object.assign(state, value);
            if (!write(status, { state, claimed: now })) throw new Stopped();
          },
        });
    }
  } catch (e) {
    if (e instanceof Stopped) return true;
    failures = (state.failures ?? 0) + 1;
    const status = e instanceof SocialFailure ? e.status : 0;
    const permanent = status >= 400 && status < 500 && status !== 429;
    const tired =
      row.attempts >= (row.status === "processing" ? 200 : 30) ||
      now - row.created > 32 * day;
    if (permanent && started() && failures >= 5)
      result = {
        status: "unknown",
        note: "The platform keeps refusing access. Check the account, then record the outcome.",
      };
    else if (e instanceof Uncertain || (tired && started()))
      result = {
        status: "unknown",
        note: "The platform gave no final answer. Check the account before trying again.",
      };
    else if ((permanent && !started()) || tired)
      result = failed(
        e instanceof SocialFailure
          ? e.message
          : "The platform could not be reached.",
      );
    else
      result = {
        ...next(
          started() && row.status !== "processing" ? "uploading" : row.status,
          state,
          Math.min(60, 2 ** Math.min(failures, 6)) * minute,
        ),
        note: e instanceof SocialFailure ? e.message : "Waiting to try again.",
      };
  }
  // A platform that never finishes must not be polled forever.
  if (["uploading", "processing"].includes(result.status) && row.attempts > 200)
    result = {
      status: "unknown",
      note: "Processing did not finish. Check the account before trying again.",
    };
  write(result.status, {
    ...result,
    state: { ...(result.state ?? state), failures },
    due: result.wait === undefined ? null : now + result.wait,
  });
  await sweepVideos(db, folder, now);
  // Asking for a status is quick, so other work can still use this turn.
  return row.status !== "processing";
}
