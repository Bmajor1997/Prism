// Timeline documents hold editing decisions only. Media bytes stay on the editor device.
function validate(input) {
  const { ratio, clips } = input;
  if (
    !["9:16", "16:9", "1:1"].includes(ratio) ||
    !Array.isArray(clips) ||
    clips.length > 24
  )
    throw Error("Invalid timeline");
  return {
    ratio,
    clips: clips.map(
      ({ kind, name, start, offset, duration, volume, text, fade }) => {
        if (
          !["image", "video", "music", "voice", "text", "logo"].includes(
            kind,
          ) ||
          typeof name !== "string" ||
          name.length > 128 ||
          typeof text !== "string" ||
          text.length > 240 ||
          (kind !== "text" && !name) ||
          typeof fade !== "boolean" ||
          ![start, offset, duration, volume].every(Number.isFinite) ||
          start < 0 ||
          duration < 0.1 ||
          start + duration > 300 ||
          offset < 0 ||
          offset > 3600 ||
          volume < 0 ||
          volume > 1
        )
          throw Error("Invalid clip");
        return { kind, name, start, offset, duration, volume, text, fade };
      },
    ),
  };
}
function project(db, id, product) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM creative_projects WHERE id=? AND product=? AND format='video'",
      )
      .get(id, product)
  )
    throw Error("Unknown video project");
}
export function history(db, id, product) {
  project(db, id, product);
  return db
    .prepare(
      "SELECT version,document,created FROM timeline_versions WHERE project=? ORDER BY version DESC LIMIT 12",
    )
    .all(id)
    .map((row) => ({ ...row, document: JSON.parse(row.document) }));
}
export function saveTimeline(db, input) {
  const { id, product, version } = input;
  const document = JSON.stringify(validate(input));
  if (Buffer.byteLength(document) > 24000) throw Error("Timeline too large");
  db.exec("BEGIN IMMEDIATE");
  try {
    project(db, id, product);
    if (
      db
        .prepare(
          "SELECT coalesce(max(version),0) v FROM timeline_versions WHERE project=?",
        )
        .get(id).v !== version
    )
      throw Error("Version conflict");
    db.prepare("INSERT INTO timeline_versions VALUES(?,?,?,?)").run(
      id,
      version + 1,
      document,
      new Date().toISOString(),
    );
    db.prepare(
      "DELETE FROM timeline_versions WHERE project=? AND version<=?",
    ).run(id, version - 11);
    db.prepare("INSERT INTO audit(action,created) VALUES (?,?)").run(
      "/api/studio/timeline",
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return { version: version + 1 };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
