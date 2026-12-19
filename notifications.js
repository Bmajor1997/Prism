export function notify(db, key, product, title, severity = "warning") {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO notifications(key,product,severity,title,created,updated) VALUES (?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET title=excluded.title,severity=excluded.severity,updated=excluded.updated,read=CASE WHEN notifications.active=0 THEN 0 ELSE notifications.read END,dismissed=CASE WHEN notifications.active=0 THEN 0 ELSE notifications.dismissed END,active=1`,
  ).run(key, product, severity, title, now, now);
}
export function refreshHealth(db) {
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
