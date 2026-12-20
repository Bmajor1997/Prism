import { recordDevelopmentAlerts } from "./notifications.js";
import { randomUUID } from "node:crypto";
import { developmentSnapshot, validRepository } from "./github.js";
import { boundedJSON } from "./directory.js";
import { unseal } from "./security.js";

function mapping(db, product, account, resource) {
  const row = db
    .prepare(
      `SELECT r.name,a.credential,a.revision FROM provider_mappings m
 JOIN provider_accounts a ON a.id=m.account
 JOIN provider_resources r ON r.account=a.id AND r.resource=m.resource
 WHERE m.scope=? AND m.account=? AND m.resource=? AND m.scope<>'' AND a.provider='github' AND r.available=1`,
    )
    .get(product, account, resource);
  if (!row || !validRepository(row.name))
    throw Error("Map an available GitHub repository first");
  return row;
}
export function configureRepository(
  db,
  { product, repository, account, resource },
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (account !== undefined) {
      const row = mapping(db, product, account, resource);
      if (row.name !== repository) throw Error("Repository changed");
    }
    if (!validRepository(repository)) throw Error("Invalid repository");
    const attempt = db
      .prepare("SELECT last_attempt FROM integrations WHERE product=?")
      .get(product)?.last_attempt;
    db.prepare("DELETE FROM repository_bindings WHERE product=?").run(product);
    db.prepare(
      "INSERT INTO integrations(product,repository,last_attempt) VALUES (?,?,?) ON CONFLICT(product) DO UPDATE SET repository=excluded.repository,last_sync=NULL,error=NULL,request_id=NULL",
    ).run(product, repository, attempt ?? null);
    if (account !== undefined)
      db.prepare("INSERT INTO repository_bindings VALUES (?,?,?)").run(
        product,
        account,
        resource,
      );
    db.prepare("DELETE FROM development_snapshots WHERE product=?").run(
      product,
    );
    db.prepare("DELETE FROM development_events WHERE product=?").run(product);
    db.prepare(
      "UPDATE notifications SET active=0 WHERE product=? AND (key GLOB 'github:build:*' OR key GLOB 'github:release:*')",
    ).run(product);
    db.prepare("UPDATE notifications SET active=0 WHERE key='github:'||?").run(
      product,
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

async function authenticated(row, binding, key, request, current) {
  const token = unseal(binding.credential, key, row.account + ":github");
  const endpoint = "https://api.github.com/repos/" + row.repository;
  const signal = AbortSignal.timeout(20000);
  const read = async (url, options = {}) => {
    if (url !== endpoint && !url.startsWith(endpoint + "/"))
      throw Error("Unexpected endpoint");
    const response = await request(url, {
      headers: { ...options.headers, Authorization: "Bearer " + token },
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("GitHub access denied or unavailable");
    }
    const data = await boundedJSON(response);
    if (JSON.stringify(data).includes(token)) throw Error("Invalid response");
    return { ok: true, json: async () => data };
  };
  const verify = async () => {
    const meta = await (await read(endpoint)).json();
    if (String(meta.id) !== row.resource || meta.full_name !== row.repository)
      throw Error("Repository identity changed");
  };
  await verify();
  current();
  const snapshot = await developmentSnapshot(row.repository, read);
  current();
  await verify();
  snapshot.coverage =
    "Authenticated GitHub samples. Pull requests are excluded from issues. Counts cover only the most recent page.";
  return snapshot;
}

export async function syncRepository(db, product, key, request = fetch) {
  const id = randomUUID(),
    now = new Date().toISOString();
  let row;
  db.exec("BEGIN IMMEDIATE");
  try {
    row = db
      .prepare(
        "SELECT i.repository,b.account,b.resource FROM integrations i LEFT JOIN repository_bindings b USING(product) WHERE i.product=?",
      )
      .get(product);
    if (!row) throw Error("Missing integration");
    if (
      !db
        .prepare(
          "UPDATE integrations SET request_id=?,last_attempt=? WHERE product=? AND repository=? AND (last_attempt IS NULL OR last_attempt<=?)",
        )
        .run(
          id,
          now,
          product,
          row.repository,
          new Date(Date.parse(now) - 300000).toISOString(),
        ).changes
    ) {
      db.exec("ROLLBACK");
      return false;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  try {
    const linked =
      row.account && mapping(db, product, row.account, row.resource);
    if (linked && linked.name !== row.repository)
      throw Error("Repository changed");
    const checkBinding = () => {
      if (
        !db
          .prepare(
            "SELECT 1 FROM integrations WHERE product=? AND request_id=?",
          )
          .get(product, id)
      )
        throw Error("Repository replaced");
      const selected = mapping(db, product, row.account, row.resource);
      if (
        selected.revision !== linked.revision ||
        selected.name !== row.repository
      )
        throw Error("Repository unlinked");
    };
    const snapshot = linked
      ? await authenticated(row, linked, key, request, checkBinding)
      : await developmentSnapshot(row.repository, request);
    db.exec("BEGIN IMMEDIATE");
    try {
      const stamp = new Date().toISOString();
      if (
        !db
          .prepare(
            "UPDATE integrations SET last_sync=?,error=NULL,request_id=NULL WHERE product=? AND request_id=?",
          )
          .run(stamp, product, id).changes
      )
        throw Error("Integration changed");
      if (linked) {
        const current = mapping(db, product, row.account, row.resource);
        if (
          current.revision !== linked.revision ||
          current.name !== row.repository
        )
          throw Error("Mapping changed");
      }
      recordDevelopmentAlerts(db, product, snapshot);
      db.prepare(
        "INSERT INTO development_snapshots VALUES(?,?,?,?) ON CONFLICT(product) DO UPDATE SET repository=excluded.repository,synced=excluded.synced,payload=excluded.payload",
      ).run(product, row.repository, stamp, JSON.stringify(snapshot));
      for (const event of snapshot.releases)
        db.prepare(
          "INSERT INTO development_events VALUES(?,?,?,?,?) ON CONFLICT(product,source_id) DO UPDATE SET title=excluded.title,url=excluded.url,published=excluded.published",
        ).run(product, event.id, event.title, event.url, event.published);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  } catch {
    db.prepare(
      "UPDATE integrations SET error=?,request_id=NULL WHERE product=? AND request_id=?",
    ).run(
      "GitHub sync failed. Verify repository mapping, permissions and rate limits.",
      product,
      id,
    );
    throw Error("GitHub sync failed");
  }
  return true;
}
