import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { releases } from "../github.js";
test("migrations are repeatable and preserve existing financial records", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  db.prepare("INSERT INTO entries VALUES (?,?,?,?,?)").run(
    "e",
    "a",
    "revenue",
    123,
    "2026-12-18",
  );
  migrate(db);
  assert.equal(
    db.prepare("SELECT count(*) n FROM schema_migrations").get().n,
    36,
  );
  assert.equal(db.prepare("SELECT cents FROM entries").get().cents, 123);
  db.close();
});
test("GitHub normalization restricts host, rejects errors and preserves provenance", async () => {
  let calls = 0;
  const request = async (url) => {
    calls++;
    assert.equal(
      url,
      "https://api.github.com/repos/owner/repo/releases?per_page=30",
    );
    return {
      ok: true,
      json: async () => [
        {
          id: 42,
          tag_name: "v1",
          html_url: "https://github.com/owner/repo/releases/tag/v1",
          published_at: "2026-12-18",
        },
      ],
    };
  };
  assert.equal((await releases("owner/repo", request))[0].id, "42");
  await assert.rejects(releases("https://evil.invalid", request));
  assert.equal(calls, 1);
  await assert.rejects(
    releases("owner/repo", async () => ({ ok: false, status: 429 })),
    /rate limit/,
  );
});
test("a failed upgrade restores the previous database version", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec(
    "INSERT INTO products VALUES('kept','Kept');DROP TABLE campaign_reviews;DROP TABLE ad_reports;DROP TABLE campaign_links;DROP TABLE campaign_tracking;DELETE FROM schema_migrations WHERE version>31",
  );
  const before = db
    .prepare("SELECT name FROM sqlite_schema ORDER BY name")
    .all();
  assert.throws(() => migrate(db), /already exists/);
  assert.deepEqual(
    db.prepare("SELECT name FROM sqlite_schema ORDER BY name").all(),
    before,
  );
  assert.equal(
    db.prepare("SELECT max(version) v FROM schema_migrations").get().v,
    31,
  );
  assert.equal(db.prepare("SELECT count(*) n FROM products").get().n, 1);
  db.close();
});
