import { plan, planned } from "../public/calendar.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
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
  textMark,
} from "../publishing.js";
import { finishSocial, startSocial } from "../social-oauth.js";
import { transitionContent } from "../marketing.js";
import { seal } from "../security.js";
import { actions, readView } from "../views.js";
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
      assert.equal(JSON.parse(init.body).source_info.total_chunk_count, 7);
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
  assert.deepEqual(
    chunks,
    Array.from(
      { length: 7 },
      (_, i) =>
        `bytes ${10 * i * megabyte}-${10 * (i + 1) * megabyte - 1}/${total}`,
    ),
  );
  await run(request);
  assert.equal(row().status, "processing");
  assert.equal(chunks.length, 7, "no part is sent again");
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

const youtube =
  (calls, { session, status } = {}) =>
  async (url, init) => {
    calls.push(url);
    if (init.method === "POST") {
      await session?.();
      return reply(null, {
        headers: { location: "https://www.googleapis.com/upload/s" },
      });
    }
    if (url.endsWith("/upload/s")) return reply({ id: "video-id-1" });
    return status
      ? reply({}, { status })
      : reply({ items: [{ status: { uploadStatus: "uploaded" } }] });
  };
const accountId = (db) => db.prepare("SELECT id FROM social_accounts").get().id;

test("a decision made while a step runs stops the video", async (t) => {
  const { db, schedule, run, row } = await connected("youtube", t);
  await schedule();
  const account = accountId(db);
  const calls = [];
  await run(
    youtube(calls, {
      session: () => {
        // The run holds this row, so its account cannot be removed under it.
        const { claimed } = row();
        assert.throws(
          () =>
            disconnectSocial(
              db,
              { product: "a", account, confirm: "disconnect" },
              null,
              claimed,
            ),
          /right now/,
        );
        transitionContent(db, { product: "a", id: "c", status: "draft" });
      },
    }),
  );
  assert.equal(row().status, "cancelled");
  assert.equal(calls.length, 1, "no video bytes were sent");
  db.close();
});

test("withdrawn approval ends the wait even when approved again", async (t) => {
  const { db, schedule, run, row } = await connected("youtube", t);
  await schedule();
  for (const status of ["draft", "review", "approved"])
    transitionContent(db, { product: "a", id: "c", status });
  assert.equal(row().status, "cancelled");
  assert.equal(await run(() => assert.fail("nothing is due")), false);
  db.close();
});

test("an overdue publication is not posted late", async (t) => {
  const { db, schedule, run, row } = await connected("youtube", t);
  await schedule();
  const settings = JSON.parse(row().settings);
  db.prepare("UPDATE publications SET settings=?").run(
    JSON.stringify({ ...settings, planned: settings.planned - 2 * 86400000 }),
  );
  await run(() => assert.fail("must not contact the platform"));
  assert.equal(row().status, "cancelled");
  assert.match(row().note, /Schedule it again/);
  db.close();
});

test("refused access ends as unknown and never blocks disconnecting", async (t) => {
  const { db, schedule, run, row } = await connected("youtube", t);
  await schedule();
  await run(youtube([]));
  assert.equal(row().status, "processing");
  for (let i = 0; i < 5; i++) await run(youtube([], { status: 401 }));
  assert.equal(row().status, "unknown");
  resolveUnknown(db, { product: "a", id: row().id, outcome: "failed" });
  await schedule();
  await run(youtube([]));
  disconnectSocial(db, {
    product: "a",
    account: accountId(db),
    confirm: "disconnect",
  });
  assert.equal(row().status, "unknown");
  await assert.rejects(schedule(), /Reconnect/);
  db.close();
});

test("a used-up quota waits and unreadable progress is unknown", async (t) => {
  const { db, schedule, run, row } = await connected("youtube", t);
  await schedule();
  const quota = { error: { errors: [{ reason: "quotaExceeded" }] } };
  await run(async () => reply(quota, { status: 403 }));
  assert.equal(row().status, "scheduled");
  assert.match(row().note, /limit/);
  await run(youtube([]));
  db.exec("UPDATE publications SET state='damaged'");
  await run(() => assert.fail("must not contact the platform"));
  assert.equal(row().status, "unknown");
  db.close();
});

test("refused requests keep no video and owner outcomes are labelled", async (t) => {
  const { db, context, schedule, run, row } = await connected("youtube", t);
  for (let i = 0; i < 6; i++)
    await assert.rejects(schedule({ kids: "" }), /children/);
  assert.equal(readdirSync(context.folder).length, 0);
  db.prepare("UPDATE marketing_content SET body=?").run("é".repeat(2600));
  await assert.rejects(schedule(), /too long/);
  db.exec("UPDATE marketing_content SET body='Caption'");
  await schedule();
  await actions["publish-cancel"](db, { product: "a", id: row().id }, context);
  assert.equal(readdirSync(context.folder).length, 0);
  await schedule();
  await run(async (url, init) =>
    init.method === "POST"
      ? reply(null, {
          headers: { location: "https://www.googleapis.com/upload/s" },
        })
      : reply(null, { status: 404 }),
  );
  resolveUnknown(db, { product: "a", id: row().id, outcome: "published" });
  const v = readView(
    db,
    new URLSearchParams({ name: "publishing", month: "2026-03", product: "a" }),
    Date.now(),
    { publishing: false, base: "x" },
  );
  assert.equal(v.cards[0][1], 0);
  assert.match(v.cards[0][3], /1 more recorded by you/);
  assert.equal(v.tables[0].rows[0][5], "Published, recorded by you");
  // Text can still be prepared here, for a package that is posted by hand.
  assert.deepEqual(
    v.forms.map((f) => f.action),
    ["publish-prepare", "publish-edit", "social-disconnect"],
  );
  db.close();
});

test("only one video uploads at a time", async (t) => {
  const { db, context, upload } = await connected("youtube", t);
  const results = await Promise.allSettled([upload(), upload(), upload()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(readdirSync(context.folder).length, 1);
  db.close();
});

test("ended access asks for a reconnection and idle Instagram access is renewed", async (t) => {
  const old = await connected("youtube", t, { expires: 3600 });
  await old.schedule();
  await old.run(async () => reply({}, { status: 400 }));
  assert.equal(old.row().status, "failed");
  assert.match(old.row().note, /Reconnect/);
  assert.equal(
    old.db.prepare("SELECT error FROM social_accounts").get().error,
    "Reconnect needed",
  );
  old.db.close();
  const idle = await connected("instagram", t, { expires: 3 * 86400 });
  let renewals = 0;
  await idle.run(async (url) => {
    assert.ok(url.includes("refresh_access_token"));
    renewals++;
    return reply({ access_token: "second-token", expires_in: 5184000 });
  });
  assert.equal(renewals, 1);
  idle.db.close();
});

test("an upload that announced larger parts finishes with them", async (t) => {
  const { db, schedule, run, row } = await connected("tiktok", t, {
    size: 70 * megabyte,
  });
  await schedule();
  const { id } = row();
  db.prepare(
    "UPDATE publications SET status='uploading',state=? WHERE id=?",
  ).run(
    seal(
      JSON.stringify({
        publish: "p1",
        target: "https://open-upload.tiktokapis.com/video",
        part: 1,
      }),
      vault,
      "publication:" + id,
    ),
    id,
  );
  const parts = [];
  await run(async (url, init) => {
    assert.ok(url.includes("open-upload"), url);
    parts.push(init.headers["Content-Range"]);
    return reply(null, { status: 201 });
  });
  const total = 70 * megabyte;
  assert.deepEqual(parts, [`bytes ${30 * megabyte}-${total - 1}/${total}`]);
  db.close();
});

test("text that changed after the form was opened is not published", async (t) => {
  const { db, schedule, row } = await connected("tiktok", t);
  db.exec(
    "UPDATE marketing_content SET status='draft',updated='2026-03-02T10:00:00.000Z' WHERE id='c'",
  );
  await assert.rejects(
    schedule({ seen: "2026-03-02T09:00:00.000Z" }),
    /has changed/,
  );
  assert.equal(row(), undefined);
  db.exec("UPDATE marketing_content SET status='approved'");
  await schedule({ seen: "2026-03-02T11:00:00.000Z" });
  assert.equal(row().status, "scheduled");
  db.close();
});

test("a refused early renewal keeps the access that still works", async (t) => {
  const early = await connected("instagram", t, { expires: 5 * 86400 });
  await early.schedule();
  const asked = [];
  await early.run(async (url) => {
    asked.push(url);
    if (url.includes("refresh_access_token")) return reply({}, { status: 400 });
    if (url.endsWith("/media"))
      return reply({ id: "123456", uri: "https://rupload.facebook.com/v" });
    return reply({ success: true });
  });
  assert.ok(asked.some((url) => url.includes("rupload")));
  assert.equal(early.row().status, "processing");
  const error = (c) =>
    c.db.prepare("SELECT error FROM social_accounts").get().error;
  assert.equal(error(early), null);
  early.db.close();
  // A run that is stopped during that question decides nothing.
  const stopped = await connected("instagram", t, { expires: 5 * 86400 });
  await stopped.schedule();
  const stop = new AbortController();
  await publishDue(stopped.db, null, stopped.context, stop.signal, {
    request: async (url) => {
      if (url.includes("refresh_access_token"))
        return reply({}, { status: 400 });
      stop.abort();
      throw stop.signal.reason;
    },
    clock: () => Date.now() + 60000,
  });
  assert.equal(stopped.row().status, "scheduled");
  assert.equal(error(stopped), null);
  stopped.db.close();
  // Access that was withdrawn is reported at once.
  const gone = await connected("instagram", t, { expires: 5 * 86400 });
  await gone.run(async () => reply({}, { status: 400 }));
  assert.equal(error(gone), "Reconnect needed");
  gone.db.close();
  // On the last day the owner has to know.
  const late = await connected("instagram", t, { expires: 86400 });
  await late.run(async () => reply({}, { status: 400 }));
  assert.equal(error(late), "Reconnect needed");
  late.db.close();
});

test("TikTok sends an interrupted earlier part again and keeps exact post IDs", async (t) => {
  const { db, schedule, run, row } = await connected("tiktok", t, {
    size: 70 * megabyte,
  });
  await schedule();
  const parts = [];
  const request = async (url, init) => {
    if (url.includes("creator_info"))
      return reply({ data: { privacy_level_options: ["SELF_ONLY"] } });
    if (url.includes("video/init"))
      return reply({
        data: {
          publish_id: "p1",
          upload_url: "https://open-upload.tiktokapis.com/video",
        },
      });
    if (url.includes("open-upload")) {
      parts.push(init.headers["Content-Range"].split("-")[0]);
      return reply(null, { status: parts.length === 1 ? 503 : 201 });
    }
    return new Response(
      '{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7412345678901234567]}}',
    );
  };
  await run(request);
  assert.equal(row().status, "uploading");
  await run(request);
  assert.deepEqual(parts, [
    "bytes 0",
    ...[0, 1, 2, 3, 4, 5, 6].map((i) => `bytes ${i * 10 * megabyte}`),
  ]);
  await run(request);
  assert.equal(row().external, "7412345678901234567");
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

test("the queue explains each state and offers only what is safe", async (t) => {
  const { db, schedule, row } = await connected("youtube", t);
  const look = () =>
    readView(
      db,
      new URLSearchParams({
        name: "publishing",
        month: "2026-03",
        product: "a",
      }),
      Date.now(),
      { publishing: true, base: "x" },
    );
  const stage = (v, name) =>
    v.visuals[0].stages.find((s) => s.name === name).items;
  const before = look();
  assert.equal(stage(before, "Ready to publish").length, 1);
  assert.ok(before.forms.some((f) => f.key === "publish-schedule"));
  await schedule();
  const waiting = look();
  assert.deepEqual(
    stage(waiting, "Scheduled")[0].actions.map((a) => a[0]),
    ["publish-cancel"],
  );
  assert.equal(stage(waiting, "Ready to publish").length, 0);
  assert.ok(!waiting.forms.some((f) => f.key === "publish-schedule"));
  // An unknown outcome can be recorded and never sent again from here.
  db.exec("UPDATE publications SET status='unknown',finished=1");
  const unknown = look();
  const [item] = stage(unknown, "Needs attention");
  assert.deepEqual(
    item.actions.map((a) => a[0]),
    ["publish-resolve"],
  );
  assert.match(item.advice, /never sends it again/);
  assert.equal(unknown.cards[0][1], 0);
  db.exec("UPDATE publications SET status='failed'");
  assert.deepEqual(
    stage(look(), "Needs attention")[0].actions.map((a) => a[0]),
    ["publish-schedule"],
  );
  assert.ok(row());
  db.close();
});
test("a connected account never claims that its application is approved", async (t) => {
  const { db } = await connected("youtube", t);
  const v = readView(
    db,
    new URLSearchParams({ name: "publishing", month: "2026-03", product: "a" }),
    Date.now(),
    { publishing: true, base: "x" },
  );
  const { items } = v.visuals.find((b) => b.type === "sources");
  assert.deepEqual(items.map((i) => i.status[0]).sort(), [
    "Connected",
    "Not connected",
    "Not connected",
  ]);
  const own = items.find((i) => i.status[0] === "Connected");
  assert.deepEqual(own.facts[1], [
    "Application approval",
    "Check on the platform",
  ]);
  db.close();
});

test("a failure is offered again only on its own account, and stays listed", async (t) => {
  const { db, schedule } = await connected("youtube", t);
  await schedule();
  db.exec(`UPDATE publications SET status='failed',finished=1,created=1;
 INSERT INTO social_accounts SELECT 'second',product,platform,'other','Second',credential,NULL,created FROM social_accounts;
 UPDATE social_accounts SET error='Reconnect this account' WHERE id<>'second'`);
  const look = () =>
    readView(
      db,
      new URLSearchParams({
        name: "publishing",
        month: "2026-03",
        product: "a",
      }),
      Date.now(),
      { publishing: true, base: "x" },
    );
  const failed = () =>
    look().visuals[0].stages.find((s) => s.name === "Needs attention").items;
  // The other account could take it, but that is not what failed.
  assert.ok(look().forms.some((f) => f.key === "publish-schedule"));
  assert.deepEqual(failed()[0].actions, []);
  db.exec("UPDATE social_accounts SET error=NULL");
  assert.equal(failed()[0].actions.length, 1);
  // Many newer publications of other content do not push it out.
  const [p] = db.prepare("SELECT * FROM publications").all();
  for (let i = 0; i < 101; i++) {
    db.prepare(
      "INSERT INTO marketing_content SELECT 'c'||?,product,campaign,title,body,platform,status,scheduled,updated FROM marketing_content WHERE id=?",
    ).run(i, p.content);
    db.prepare(
      "INSERT INTO publications(id,product,account,content,title,caption,settings,file,bytes,hash,status,due,created,finished) SELECT 'p'||?1,product,account,'c'||?1,title,caption,settings,'f'||?1,bytes,hash,'cancelled',due,99,99 FROM publications WHERE id=?2",
    ).run(i, p.id);
  }
  assert.equal(failed().length, 1);
  // Content that was withdrawn leaves nothing to decide.
  db.prepare("UPDATE marketing_content SET status='draft' WHERE id=?").run(
    p.content,
  );
  assert.equal(failed().length, 0);
  db.close();
});
test("the dialog offers only accounts that have not received the content", async (t) => {
  const { db, schedule } = await connected("youtube", t);
  await schedule();
  const [used] = db.prepare("SELECT id FROM social_accounts").all();
  db.exec(
    "INSERT INTO social_accounts SELECT 'second',product,platform,'other','Second',credential,NULL,created FROM social_accounts",
  );
  const v = readView(
    db,
    new URLSearchParams({ name: "publishing", month: "2026-03", product: "a" }),
    Date.now(),
    { publishing: true, base: "x" },
  );
  const offered = v.forms
    .find((f) => f.key === "publish-schedule")
    .fields.filter((f) => f.name === "youtubeAccount")
    .flatMap((f) => f.options.map((o) => o[0]));
  assert.deepEqual(offered, ["second"]);
  assert.ok(!offered.includes(used.id));
  db.close();
});
test("a limit a platform reported is shown with its date, not as today's state", async (t) => {
  const { db, schedule } = await connected("youtube", t);
  await schedule();
  const account = () =>
    readView(
      db,
      new URLSearchParams({
        name: "publishing",
        month: "2026-03",
        product: "a",
      }),
      Date.now(),
      { publishing: true, base: "x" },
    )
      .visuals.find((b) => b.type === "sources")
      .items.find((i) => i.facts[0][0] === "First connected");
  const limit = () =>
    account().facts.find((f) => f[0] === "Last held to private");
  assert.equal(limit(), undefined);
  db.prepare(
    "UPDATE publications SET status='published',finished=?,note='YouTube set this video to private.'",
  ).run(Date.parse("2026-03-05"));
  assert.equal(limit()[1], "2026-03-05T00:00:00.000Z");
  assert.equal(account().status[0], "Connected");
  db.exec("UPDATE publications SET note='YouTube set this video to public.'");
  assert.equal(limit(), undefined);
  db.exec(
    "UPDATE publications SET status='failed',note='TikTok does not allow this audience for the account'",
  );
  assert.equal(limit(), undefined);
  assert.ok(account().facts.some((f) => f[0] === "Last audience refused"));
  db.close();
});
test("the calendar closes a plan that was published in another month", () => {
  const content = [
    {
      id: "c",
      scheduled: "2026-03-31T10:00:00Z",
      status: "scheduled",
      updated: "2026-03-01T00:00:00Z",
    },
  ];
  const publication = (status) => [
    {
      content: "c",
      status,
      due: 0,
      created: Date.parse("2026-03-02"),
      finished: Date.parse("2026-04-01"),
    },
  ];
  assert.equal(planned(content, publication("published"), "2026-03").length, 0);
  assert.equal(planned(content, publication("published"), "2026-04").length, 1);
  assert.equal(planned(content, publication("failed"), "2026-03").length, 1);
  assert.equal(planned(content, publication("cancelled"), "2026-03").length, 1);
  // Setting the date after confirming does not make a second entry.
  content[0].updated = "2026-03-03T00:00:00Z";
  for (const status of ["waiting", "processing", "unknown", "published"])
    assert.equal(planned(content, publication(status), "2026-03").length, 0);
  // Changed and planned again after it was published.
  content[0].updated = "2026-04-02T00:00:00Z";
  content[0].scheduled = "2026-04-20T10:00:00Z";
  assert.equal(planned(content, publication("published"), "2026-04").length, 2);
});

test("the calendar draws only a real month", () => {
  assert.match(plan([], "2026-02"), /datetime="2026-02-28"/);
  assert.equal(plan([], '2026-02"><img src=x>'), "");
});

// A second platform beside the connected one, with its own approved text.
function second(db) {
  db.exec(`INSERT INTO social_accounts SELECT 'ig',product,'instagram','ig1','Studio',credential,NULL,created FROM social_accounts;
 INSERT INTO marketing_content(id,product,title,body,platform,status,updated) VALUES('c2','a','Label','For Instagram','instagram','approved','v1')`);
  return {
    content: undefined,
    account: undefined,
    privacy: undefined,
    youtube: "c",
    youtubeAccount: db
      .prepare("SELECT id FROM social_accounts WHERE platform='youtube'")
      .get().id,
    youtubePrivacy: "private",
    instagram: "c2",
    instagramAccount: "ig",
    instagramPrivacy: "public",
  };
}
test("one video goes to several platforms as separate publications", async (t) => {
  const { db, context, schedule } = await connected("youtube", t);
  const both = second(db);
  await schedule(both);
  const rows = db.prepare("SELECT * FROM publications ORDER BY rowid").all();
  assert.deepEqual(
    rows.map((r) => [r.content, r.caption, JSON.parse(r.settings).privacy]),
    [
      ["c", "Caption", "private"],
      ["c2", "For Instagram", "public"],
    ],
  );
  assert.notEqual(rows[0].file, rows[1].file);
  assert.equal(rows[0].hash, rows[1].hash);
  // Ending one leaves the video that the other still needs.
  await actions["publish-cancel"](
    db,
    { product: "a", id: rows[0].id },
    context,
  );
  assert.deepEqual(readdirSync(context.folder), [rows[1].file]);
  assert.equal(readFileSync(join(context.folder, rows[1].file)).length, 1000);
  db.close();
});
test("when one platform is refused, none is scheduled and no video stays", async (t) => {
  const { db, context, schedule } = await connected("youtube", t);
  const both = second(db);
  await assert.rejects(
    schedule({ ...both, instagramPrivacy: "private" }),
    /Instagram: Choose an audience/,
  );
  db.exec("UPDATE marketing_content SET status='review' WHERE id='c2'");
  await assert.rejects(schedule(both), /Instagram: Approve this content first/);
  db.exec("UPDATE marketing_content SET status='approved' WHERE id='c2'");
  await assert.rejects(schedule({ ...both, confirm: "" }), /Confirm/);
  await assert.rejects(
    schedule({ ...both, youtube: "", instagram: "" }),
    /at least one/,
  );
  assert.equal(db.prepare("SELECT count(*) n FROM publications").get().n, 0);
  assert.equal(readdirSync(context.folder).length, 0);
  db.close();
});
test("a post is prepared for each platform and approved only as it was read", async (t) => {
  const { db, context, schedule, row } = await connected("youtube", t);
  const run = (name, v) => actions[name](db, { product: "a", ...v }, context);
  const post = {
    name: "Hello",
    body: "Shared",
    youtube: "own",
    youtubeTitle: "For YouTube",
    youtubeBody: "Own words",
    instagram: "same",
    tiktok: "no",
  };
  const saved = () =>
    db
      .prepare(
        "SELECT * FROM marketing_content WHERE id<>'c' ORDER BY platform DESC",
      )
      .all();
  assert.throws(
    () => run("publish-prepare", { ...post, body: "x".repeat(2300) }),
    /Instagram: The caption is too long/,
  );
  assert.equal(saved().length, 0, "nothing is half saved");
  run("publish-prepare", post);
  assert.deepEqual(
    saved().map((c) => [c.platform, c.title, c.body, c.status]),
    [
      ["youtube", "For YouTube", "Own words", "draft"],
      ["instagram", "Hello", "Shared", "draft"],
    ],
  );
  const [first] = saved();
  const decide = (v) =>
    run("publish-decide", { id: first.id, updated: saved()[0].updated, ...v });
  // Review cannot be skipped, and an approval must be confirmed.
  assert.throws(() => decide({ status: "approved", confirm: "approve" }));
  decide({ status: "review" });
  assert.throws(() => decide({ status: "approved" }), /Confirm the approval/);
  assert.throws(
    () => decide({ status: "approved", confirm: "approve", updated: "old" }),
    /has changed/,
  );
  decide({ status: "approved", confirm: "approve" });
  assert.equal(saved()[0].status, "approved");
  // Editing approved text ends its waiting publication and the approval.
  await schedule();
  await assert.rejects(
    async () =>
      run("publish-edit", { id: "c", name: "Late", body: "", mark: "old" }),
    /has changed/,
  );
  // A change of status alone does not get in the way of an edit.
  const mark = textMark(
    db.prepare("SELECT * FROM marketing_content WHERE id='c'").get(),
  );
  db.exec("UPDATE marketing_content SET updated='later' WHERE id='c'");
  const same = await run("publish-edit", {
    id: "c",
    mark,
    name: "Title",
    body: "Caption",
  });
  assert.match(same.message, /Nothing changed/);
  assert.equal(row().status, "scheduled");
  await run("publish-edit", {
    id: "c",
    mark,
    name: "Title",
    body: "New words",
  });
  assert.equal(row().status, "cancelled");
  assert.equal(readdirSync(context.folder).length, 0);
  assert.equal(
    db.prepare("SELECT status FROM marketing_content WHERE id='c'").get()
      .status,
    "draft",
  );
  db.close();
});
