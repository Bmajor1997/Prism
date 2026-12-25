import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  cancelPublication,
  disconnectSocial,
  publishDue,
  receiveVideo,
  resolveUnknown,
  schedulePublication,
  videoFolder,
} from "../publishing.js";
import { finishSocial, startSocial } from "../social-oauth.js";
import { readView } from "../views.js";
const vault = "c".repeat(64);
const megabyte = 1024 ** 2;
const reply = (body, init) =>
  new Response(body === null ? null : JSON.stringify(body), init);
const signal = () => new AbortController().signal;
const audience = {
  youtube: "public",
  instagram: "public",
  tiktok: "SELF_ONLY",
};
async function connected(platform, t, { size = 1000, expires = 5184000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "prism-pub-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','App')");
  const context = {
    vault,
    publishing: true,
    session: "s",
    base: "https://prism.example",
    root,
    folder: videoFolder(root, null),
    signedIn: () => true,
  };
  const { location } = startSocial(
    db,
    {
      product: "a",
      platform,
      client: "client-id",
      clientSecret: "client-secret",
    },
    context,
  );
  const state = new URL(location).searchParams.get("state");
  const grant = {
    access_token: "access-token",
    refresh_token: "refresh-token",
    expires_in: expires,
  };
  const oauth = async (url) => {
    if (url.includes("channels"))
      return reply({ items: [{ id: "chan", snippet: { title: "Me" } }] });
    if (url.includes("user/info"))
      return reply({ data: { user: { open_id: "open", display_name: "Me" } } });
    if (url.includes("/me?"))
      return reply({ user_id: "17841", username: "me" });
    return reply({
      ...grant,
      scope:
        platform === "tiktok"
          ? "user.info.basic,video.publish"
          : "https://www.googleapis.com/auth/youtube.upload",
    });
  };
  const finish = (extra = {}, c = {}) =>
    finishSocial(
      db,
      { state, code: "code", ...extra },
      { ...context, ...c },
      oauth,
    );
  await assert.rejects(finish({}, { session: "someone-else" }), /expired/);
  await assert.rejects(finish({ state: "x" }), /expired/);
  await finish();
  await assert.rejects(finish(), /expired/, "a state works once");
  db.prepare(
    "INSERT INTO marketing_content(id,product,title,body,platform,status,updated) VALUES('c','a','Title','Caption',?,'approved','v1')",
  ).run(platform);
  const bytes = Buffer.alloc(size, 7);
  bytes.write("ftyp", 4);
  const upload = async () =>
    (
      await receiveVideo(db, context.folder, [
        bytes.subarray(0, 5),
        bytes.subarray(5),
      ])
    ).file;
  const schedule = async (extra) =>
    schedulePublication(
      db,
      {
        product: "a",
        content: "c",
        account: db.prepare("SELECT id FROM social_accounts").get().id,
        privacy: audience[platform],
        kids: "no",
        confirm: "publish",
        file: extra?.file ?? (await upload()),
        ...extra,
      },
      context,
    );
  const start = Date.now();
  let minutes = 1;
  const run = (request) => {
    minutes += 90;
    return publishDue(db, null, context, signal(), {
      request,
      clock: () => start + minutes * 60000,
    });
  };
  const row = () =>
    db.prepare("SELECT * FROM publications ORDER BY rowid DESC").get();
  return { db, context, schedule, upload, run, row, bytes };
}

test("publishing needs approval, a valid video and explicit confirmation", async (t) => {
  const { db, context, schedule, upload, run, row } = await connected(
    "youtube",
    t,
  );
  assert.throws(
    () =>
      startSocial(
        db,
        { platform: "youtube" },
        { ...context, publishing: false },
      ),
    /switched off/,
  );
  await assert.rejects(
    receiveVideo(db, context.folder, [Buffer.from("not a video at all")]),
    /MP4/,
  );
  assert.equal(readdirSync(context.folder).length, 0);
  await assert.rejects(schedule({ confirm: "" }), /Confirm/);
  await assert.rejects(schedule({ kids: "" }), /children/);
  await assert.rejects(schedule({ file: "../../prism.sqlite" }), /MP4/);
  db.exec("UPDATE marketing_content SET status='draft'");
  await assert.rejects(schedule(), /Approve/);
  db.exec("UPDATE marketing_content SET status='approved'");
  const file = await upload();
  await schedule({ file });
  await assert.rejects(schedule(), /already/);
  assert.ok(
    !JSON.stringify(db.prepare("SELECT * FROM social_accounts").all()).match(
      /access-token|client-secret/,
    ),
  );
  db.exec("UPDATE marketing_content SET body='Changed'");
  await run(() => assert.fail("must not contact the platform"));
  assert.equal(row().status, "cancelled");
  assert.ok(!existsSync(join(context.folder, file)));
  assert.equal(
    await publishDue(db, null, { ...context, publishing: false }, signal()),
    false,
  );
  db.close();
});

test("YouTube resumes from the bytes it holds and reports a forced audience", async (t) => {
  const { db, schedule, run, row, bytes } = await connected("youtube", t, {
    size: 20 * megabyte,
  });
  await schedule();
  let held = 0,
    inits = 0,
    drop = true;
  const received = [];
  const request = async (url, init) => {
    if (url.includes("uploadType=resumable") && init.method === "POST") {
      inits++;
      return reply(null, {
        status: 200,
        headers: { location: "https://www.googleapis.com/upload/session-1" },
      });
    }
    if (url.endsWith("session-1")) {
      const range = init.headers["Content-Range"];
      if (!range.startsWith("bytes */")) {
        const at = Number(/bytes (\d+)/.exec(range)[1]);
        assert.equal(at, held);
        received.push(init.body);
        held += init.body.length;
        if (drop && held > 10 * megabyte) {
          drop = false;
          throw Error("connection lost after the bytes arrived");
        }
      }
      if (held === bytes.length) return reply({ id: "video-id-1" });
      return new Response(null, {
        status: 308,
        headers: held ? { range: "bytes=0-" + (held - 1) } : {},
      });
    }
    if (url.includes("part=status"))
      return reply({
        items: [
          { status: { uploadStatus: "processed", privacyStatus: "private" } },
        ],
      });
    assert.fail(url);
  };
  await run(request);
  assert.equal(row().status, "uploading");
  assert.ok(!row().state.includes("session-1"));
  await run(request);
  assert.equal(row().status, "processing");
  await run(request);
  assert.equal(inits, 1);
  assert.ok(Buffer.concat(received).equals(bytes));
  assert.equal(row().status, "published");
  assert.match(row().note, /private/);
  assert.equal(row().url, "https://www.youtube.com/watch?v=video-id-1");
  db.close();
});

test("an upload that ends without an answer is unknown and never repeated", async (t) => {
  const { db, schedule, run, row } = await connected("youtube", t);
  await schedule();
  let inits = 0;
  await run(async (url, init) => {
    if (init.method === "POST") {
      inits++;
      return reply(null, {
        headers: { location: "https://www.googleapis.com/upload/s" },
      });
    }
    return reply(null, { status: 404 });
  });
  assert.equal(row().status, "unknown");
  assert.equal(await run(() => assert.fail("no retry")), false);
  await assert.rejects(schedule(), /already/);
  resolveUnknown(db, { product: "a", id: row().id, outcome: "failed" });
  await schedule();
  assert.equal(inits, 1);
  db.close();
});

test("upload addresses outside the platform are refused", async (t) => {
  const { db, schedule, run, row } = await connected("youtube", t);
  await schedule();
  for (const location of [
    "https://evil.example/x",
    "http://www.googleapis.com/x",
    "https://googleapis.com.evil.example/",
  ])
    await run(async (url) => {
      assert.ok(url.startsWith("https://www.googleapis.com/upload/youtube/"));
      return reply(null, { headers: { location } });
    });
  assert.equal(row().status, "scheduled");
  assert.match(
    cancelPublication(db, { product: "a", id: row().id }).message,
    /cancelled/,
  );
  db.close();
});

test("Instagram asks the container before publishing again", async (t) => {
  const { db, schedule, run, row } = await connected("instagram", t);
  await schedule();
  let code = "IN_PROGRESS",
    publishes = 0;
  const request = async (url) => {
    if (url.endsWith("/17841/media"))
      return reply({
        id: "555555",
        uri: "https://rupload.facebook.com/ig-api-upload/v23.0/555555",
      });
    if (url.includes("rupload")) return reply({ success: true });
    if (url.includes("555555?fields")) return reply({ status_code: code });
    if (url.endsWith("media_publish")) {
      publishes++;
      code = "PUBLISHED";
      throw Error("answer lost");
    }
    assert.fail(url);
  };
  await run(request);
  await run(request);
  assert.equal(row().status, "processing");
  code = "FINISHED";
  await run(request);
  assert.equal(row().status, "processing");
  await run(request);
  assert.equal(row().status, "published");
  assert.equal(publishes, 1);
  db.close();
});

test("TikTok checks the allowed audience and trusts only its status", async (t) => {
  const { db, schedule, run, row } = await connected("tiktok", t, {
    size: 70 * megabyte,
  });
  await schedule();
  const chunks = [];
  let options = ["SELF_ONLY"],
    inits = 0,
    state = { status: "PROCESSING_UPLOAD" };
  const request = async (url, init) => {
    if (url.includes("creator_info"))
      return reply({
        data: { privacy_level_options: options },
        error: { code: "ok" },
      });
    if (url.includes("video/init")) {
      inits++;
      assert.equal(JSON.parse(init.body).source_info.total_chunk_count, 2);
      return reply({
        data: {
          publish_id: "p1",
          upload_url: "https://open-upload.tiktokapis.com/video",
        },
      });
    }
    if (url.includes("open-upload")) {
      chunks.push(init.headers["Content-Range"]);
      return reply(null, { status: 201 });
    }
    if (url.includes("status/fetch")) return reply({ data: state });
    assert.fail(url);
  };
  await run(request);
  const total = 70 * megabyte;
  assert.deepEqual(chunks, [
    `bytes 0-${30 * megabyte - 1}/${total}`,
    `bytes ${30 * megabyte}-${total - 1}/${total}`,
  ]);
  await run(request);
  assert.equal(row().status, "processing");
  assert.equal(chunks.length, 2, "no part is sent again");
  state = { status: "PUBLISH_COMPLETE" };
  await run(request);
  assert.equal(row().status, "published");
  assert.equal(inits, 1);
  db.exec("UPDATE publications SET status='failed'");
  options = [];
  await schedule();
  await run(request);
  assert.equal(row().status, "failed");
  assert.match(row().note, /audit/);
  db.close();
});

test("expired access renews once and disconnecting keeps history without keys", async (t) => {
  const { db, schedule, run, row } = await connected("youtube", t, {
    expires: 3600,
  });
  await schedule();
  let renewals = 0;
  await run(async (url, init) => {
    if (url.includes("oauth2")) {
      renewals++;
      assert.equal(init.body.get("refresh_token"), "refresh-token");
      return reply({ access_token: "second-token", expires_in: 86400 });
    }
    assert.equal(init.headers.Authorization, "Bearer second-token");
    return reply(null, { status: 503 });
  });
  assert.equal(renewals, 1);
  assert.equal(row().status, "scheduled");
  const { id } = db.prepare("SELECT id FROM social_accounts").get();
  disconnectSocial(db, { product: "a", account: id, confirm: "disconnect" });
  assert.equal(
    db.prepare("SELECT credential FROM social_accounts").get().credential,
    "",
  );
  assert.equal(row().status, "cancelled");
  for (const publishing of [true, false])
    for (const product of ["", "a"])
      for (const table of readView(
        db,
        new URLSearchParams({ name: "publishing", month: "2026-03", product }),
        Date.now(),
        { publishing, base: "x" },
      ).tables)
        for (const r of table.rows)
          assert.equal(r.length, table.columns.length);
  db.close();
});

test("the upload route requires sign-in, the switch and the same origin", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "prism-upload-"));
  const child = spawn(
    process.execPath,
    ["--no-warnings", "tests/server-child.js"],
    {
      env: {
        ...process.env,
        PORT: "14379",
        PRISM_MODE: "local",
        PRISM_TOKEN: "x".repeat(30),
        PRISM_DATA_DIR: dir,
        PRISM_VAULT_KEY: vault,
        PRISM_SOCIAL_PUBLISHING: "enabled",
      },
      stdio: ["ignore", "pipe", "inherit", "ipc"],
    },
  );
  t.after(async () => {
    const exit = once(child, "exit");
    child.disconnect();
    await exit;
    rmSync(dir, { recursive: true, force: true });
  });
  await once(child.stdout, "data");
  const video = Buffer.alloc(200000);
  video.write("ftyp", 4);
  const post = (headers, body = video) =>
    fetch("http://127.0.0.1:14379/api/publish-file", {
      method: "POST",
      headers: { "Content-Type": "video/mp4", ...headers },
      body,
    });
  const signed = { Authorization: "Bearer " + "x".repeat(30) };
  assert.equal((await post({})).status, 401);
  assert.equal(
    (await post({ ...signed, Origin: "https://evil.example" })).status,
    403,
  );
  assert.equal((await post(signed, Buffer.alloc(100))).status, 400);
  const saved = await (await post(signed)).json();
  assert.deepEqual(readdirSync(join(dir, "publish", "legacy")), [saved.file]);
});
