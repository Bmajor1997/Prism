import { unseal } from "./security.js";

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
