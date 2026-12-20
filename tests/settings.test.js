import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { defaultSettings, readSettings, saveSettings } from "../settings.js";
test("workspace preferences persist in their owning database and discard unknown fields", () => {
  const a = new DatabaseSync(":memory:"),
    b = new DatabaseSync(":memory:");
  migrate(a);
  migrate(b);
  assert.deepEqual(readSettings(a), defaultSettings);
  saveSettings(a, {
    ...defaultSettings,
    theme: "dark",
    marketing: false,
    secret: "never-persist",
  });
  assert.equal(readSettings(a).theme, "dark");
  assert.equal(readSettings(a).marketing, false);
  assert.equal(readSettings(a).secret, undefined);
  assert.equal(readSettings(b).theme, "dark");
  saveSettings(a, { ...defaultSettings, theme: "system" });
  assert.equal(readSettings(a).theme, "system");
  assert.equal(readSettings(b).theme, "dark");
  assert.throws(() => saveSettings(a, { ...defaultSettings, theme: "bad" }));
  assert.throws(() =>
    saveSettings(a, { ...defaultSettings, warning: "false" }),
  );
  a.close();
  b.close();
});
