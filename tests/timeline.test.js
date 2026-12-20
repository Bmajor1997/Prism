import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrate } from "../database.js";
import { createProject } from "../studio.js";
import { history, saveTimeline } from "../timeline.js";
import { fitsLibrary, splitClip } from "../public/editor.js";

test("timeline split conserves duration and trim, rejects conflicting and cross-product edits", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO products VALUES('a','One'),('b','Two')");
  const id = createProject(db, {
    product: "a",
    format: "video",
    title: "Draft",
  });
  const draft = {
    product: "a",
    id,
    version: 0,
    ratio: "9:16",
    clips: [
      {
        kind: "video",
        name: "sample.webm",
        text: "",
        start: 2,
        duration: 4,
        offset: 1,
        volume: 1,
        fade: false,
      },
    ],
  };
  assert.throws(() => splitClip(draft, 0, 2));
  splitClip(draft, 0, 3.5);
  assert.deepEqual(
    draft.clips.map((c) => [c.start, c.duration, c.offset]),
    [
      [2, 1.5, 1],
      [3.5, 2.5, 2.5],
    ],
  );
  assert.throws(() => saveTimeline(db, { ...draft, product: "b" }));
  assert.throws(() => history(db, id, "b"));
  assert.equal(saveTimeline(db, draft).version, 1);
  assert.throws(() => saveTimeline(db, draft));
  for (const field of [
    { duration: -2 },
    { start: 299 },
    { volume: 2 },
    { kind: "remote" },
    { offset: Infinity },
  ]) {
    assert.throws(() =>
      saveTimeline(db, {
        ...draft,
        version: 1,
        clips: [{ ...draft.clips[0], ...field }],
      }),
    );
  }
  for (let version = 1; version < 14; version++)
    saveTimeline(db, { ...draft, version });
  const versions = history(db, id, "a");
  assert.equal(versions.length, 12);
  assert.equal(versions[0].version, 14);
  assert.deepEqual(versions[0].document.clips, draft.clips);
  const count = () =>
    db
      .prepare(
        "SELECT count(*) n FROM audit WHERE action='/api/studio/timeline'",
      )
      .get().n;
  assert.equal(count(), 14);
  db.exec(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit unavailable'); END",
  );
  assert.throws(
    () => saveTimeline(db, { ...draft, version: 14 }),
    /audit unavailable/,
  );
  assert.deepEqual(history(db, id, "a"), versions);
  assert.equal(count(), 14);
  db.close();
});

test("library quota charges a reused source once and rejects distinct oversized additions", () => {
  const mib = 1024 ** 2;
  const file = { name: "clip.mp4", size: 70 * mib };
  const files = new Map([[file.name, { file, size: file.size }]]);
  assert.equal(fitsLibrary(files, file), true);
  assert.equal(fitsLibrary(files, { ...file }), false);
  assert.equal(
    fitsLibrary(files, { name: "another.mp4", size: 58 * mib }),
    true,
  );
  assert.equal(
    fitsLibrary(files, { name: "another.mp4", size: 58 * mib + 1 }),
    false,
  );
});
