import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./browser",
  fullyParallel: false,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:14312", trace: "retain-on-failure" },
  reporter: [["list"], ["html", { open: "never" }]],
  webServer: {
    command: "node server.js",
    url: "http://127.0.0.1:14312",
    reuseExistingServer: false,
    env: {
      PORT: "14312",
      PRISM_TOKEN: "browser-test-token-for-regression",
      PRISM_DATA_DIR: mkdtempSync(join(tmpdir(), "prism-browser-")),
    },
  },
});
