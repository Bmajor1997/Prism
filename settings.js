export const defaultSettings = {
  theme: "system",
  marketing: true,
  activity: true,
  compact: false,
  warning: true,
  critical: true,
  info: true,
};
export function readSettings(db) {
  const row = db
    .prepare("SELECT value FROM workspace_settings WHERE id=1")
    .get();
  return row
    ? { ...defaultSettings, ...JSON.parse(row.value) }
    : { ...defaultSettings };
}
export function saveSettings(db, value) {
  if (
    !value ||
    !["system", "light", "dark"].includes(value.theme) ||
    ["marketing", "activity", "compact", "warning", "critical", "info"].some(
      (key) => typeof value[key] !== "boolean",
    )
  )
    throw Error("Invalid workspace preferences");
  const clean = Object.fromEntries(
    Object.keys(defaultSettings).map((key) => [key, value[key]]),
  );
  db.prepare(
    "INSERT INTO workspace_settings VALUES (1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
  ).run(JSON.stringify(clean));
  return clean;
}
