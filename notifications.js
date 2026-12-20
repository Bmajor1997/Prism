export function notify(db, key, product, title, severity = "warning") {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO notifications(key,product,severity,title,created,updated) VALUES (?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET title=excluded.title,severity=excluded.severity,updated=excluded.updated,read=CASE WHEN notifications.active=0 OR (excluded.severity='critical' AND notifications.severity!='critical') THEN 0 ELSE notifications.read END,dismissed=CASE WHEN notifications.active=0 OR (excluded.severity='critical' AND notifications.severity!='critical') THEN 0 ELSE notifications.dismissed END,active=1`,
  ).run(key, product, severity, title, now, now);
}
export function refreshHealth(db) {
  refreshDirectoryAlerts(db);
  for (const i of db.prepare("SELECT * FROM integrations").all()) {
    const key = "github:" + i.product;
    if (i.error)
      notify(db, key, i.product, "GitHub synchronization needs attention");
    else db.prepare("UPDATE notifications SET active=0 WHERE key=?").run(key);
  }
  for (const i of db.prepare("SELECT * FROM firebase_connections").all()) {
    const key = "firebase:" + i.product;
    if (i.status.startsWith("Sync failed"))
      notify(
        db,
        key,
        i.product,
        "Firebase synchronization failed; refresh credentials or review permissions",
      );
    else db.prepare("UPDATE notifications SET active=0 WHERE key=?").run(key);
  }
}
export function updateNotification(db, key, product, action) {
  const sql = {
    read: "UPDATE notifications SET read=1 WHERE key=? AND product=?",
    dismiss: "UPDATE notifications SET dismissed=1 WHERE key=? AND product=?",
    unread: "UPDATE notifications SET read=0 WHERE key=? AND product=?",
  }[action];
  if (!sql) throw Error("Invalid notification action");
  if (db.prepare(sql).run(key, product).changes !== 1)
    throw Error("Notification not found");
}

// Directory alerts belong only to explicitly assigned products. An empty
// scope is business-wide and must never be expanded into product records.
export function refreshDirectoryAlerts(db, now = Date.now()) {
  const active = new Map(
    db
      .prepare(
        "SELECT key,title FROM notifications WHERE key GLOB 'directory:*' AND active=1",
      )
      .all()
      .map((row) => [row.key, row.title]),
  );
  const rows = db
    .prepare(
      `SELECT a.id,a.label,a.error,m.scope,MAX(1-r.available) missing
FROM provider_accounts a JOIN provider_mappings m ON m.account=a.id
JOIN provider_resources r ON r.account=m.account AND r.resource=m.resource
WHERE m.scope<>'' GROUP BY a.id,m.scope
HAVING a.error IS NOT NULL OR missing=1 OR a.last_success+2*a.minutes*60000<=?`,
    )
    .all(now);
  for (const row of rows) {
    const key = "directory:" + row.id + ":" + row.scope;
    const reason =
      row.error ||
      (row.missing ? "Mapped resource unavailable" : "Discovery overdue");
    const title = row.label + " · " + reason;
    if (active.get(key) !== title)
      notify(
        db,
        key,
        row.scope,
        title,
        reason === "Check key and permissions" ? "critical" : "warning",
      );
    active.delete(key);
  }
  const resolve = db.prepare(
    "UPDATE notifications SET active=0,updated=? WHERE key=?",
  );
  for (const key of active.keys())
    resolve.run(new Date(now).toISOString(), key);
}
