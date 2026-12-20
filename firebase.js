import { boundedJSON } from "./provider-response.js";
import { digest, unseal } from "./security.js";

export async function syncFirebase(
  db,
  product,
  vault,
  provider = firebaseProject,
) {
  const connection = db
    .prepare("SELECT * FROM firebase_connections WHERE product=?")
    .get(product);
  if (!connection) throw Error("Missing Firebase connection");
  try {
    const result = await provider(
      connection.project,
      unseal(connection.credential, vault, product),
    );
    const changed = db
      .prepare(
        "UPDATE firebase_connections SET snapshot=?,last_sync=?,status='connected' WHERE product=? AND project=? AND credential=?",
      )
      .run(
        JSON.stringify(result),
        new Date().toISOString(),
        product,
        connection.project,
        connection.credential,
      );
    if (!changed.changes)
      throw Error("Firebase connection changed during sync; retry");
  } catch (error) {
    db.prepare(
      "UPDATE firebase_connections SET status=? WHERE product=? AND project=? AND credential=?",
    ).run(
      "Sync failed; refresh access token or check permissions",
      product,
      connection.project,
      connection.credential,
    );
    throw error;
  }
}

export async function firebaseProject(project, token, request = fetch) {
  if (
    typeof project !== "string" ||
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)
  )
    throw Error("Invalid project");
  const response = await request(
    "https://firebase.googleapis.com/v1beta1/projects/" + project,
    {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!response.ok)
    throw Error("Firebase authorization or availability failure");
  const value = await response.json();
  if (value.projectId !== project || typeof value.state !== "string")
    throw Error("Invalid Firebase response");
  return {
    projectId: project,
    displayName: String(value.displayName || project),
    state: value.state,
  };
}

export function firebaseConnections(db) {
  return db
    .prepare(
      "SELECT product,project,last_sync,status,snapshot,credential FROM firebase_connections",
    )
    .all()
    .map(({ credential, ...row }) => ({
      ...row,
      revision: digest(credential),
    }));
}

export function disconnectFirebase(
  db,
  { product, project, revision, confirm },
) {
  const row = db
    .prepare(
      "SELECT credential FROM firebase_connections WHERE product=? AND project=?",
    )
    .get(product, project);
  if (
    !row ||
    confirm !== "disconnect" ||
    digest(row.credential) !== revision ||
    !db
      .prepare(
        "DELETE FROM firebase_connections WHERE product=? AND project=? AND credential=?",
      )
      .run(product, project, row.credential).changes
  )
    throw Error("Firebase assignment changed");
  db.prepare("UPDATE notifications SET active=0 WHERE key=? AND product=?").run(
    "firebase:" + product,
    product,
  );
}

export function validGoogleToken(value) {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9._~+/-]{20,4096}=*$/.test(value) &&
    value.length <= 4096
  );
}

export async function firebaseProjects(token, request = fetch, parent) {
  if (!validGoogleToken(token)) throw Error("Invalid token");
  const timeout = AbortSignal.timeout(15000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  const projects = new Map(),
    seen = new Set();
  let cursor = "";
  for (let i = 0; i < 10; i++) {
    signal.throwIfAborted();
    const url = new URL("https://firebase.googleapis.com/v1beta1/projects");
    url.searchParams.set("pageSize", "100");
    if (cursor) url.searchParams.set("pageToken", cursor);
    const res = await request(url.href, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal,
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error("Check project list access");
    }
    const body = await boundedJSON(res);
    const rows = body.results ?? [];
    if (!Array.isArray(rows) || rows.length > 100)
      throw Error("Invalid project list");
    for (const item of rows) {
      const id = item.projectId;
      if (
        typeof id !== "string" ||
        !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(id) ||
        id.includes(token)
      )
        throw Error("Invalid project");
      const label = item.displayName || id;
      if (
        typeof label !== "string" ||
        label.length > 256 ||
        label.includes(token)
      )
        throw Error("Invalid project name");
      if (item.state === "ACTIVE") projects.set(id, { id, label });
    }
    cursor = body.nextPageToken;
    if (!cursor) return Array.from(projects.values());
    if (typeof cursor !== "string" || cursor.length > 2048 || seen.has(cursor))
      throw Error("Invalid project cursor");
    seen.add(cursor);
  }
  throw Error("Too many projects");
}
