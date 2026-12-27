import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";
import { seed } from "./browser/seed.js";
const port = Number(process.env.PRISM_TEST_PORT || 14312);
process.env.PRISM_SAMPLE_URL = "http://127.0.0.1:" + (port + 1);
const token = "browser-test-token-for-regression";
const server = (port, folder, env = {}) => ({
  command: "node server.js",
  url: "http://127.0.0.1:" + port,
  reuseExistingServer: false,
  env: {
    PORT: String(port),
    PRISM_TOKEN: token,
    PRISM_DATA_DIR: folder,
    ...env,
  },
});
// The sample records describe one fixed day, so no result depends on today.
const clock = "2026-11-20T10:00:00Z";
process.env.PRISM_SAMPLE_CLOCK = clock;
const temporary = (name) => mkdtempSync(join(tmpdir(), name));
// Workers read this file too. Only the first process prepares the records.
const samples = process.env.PRISM_SAMPLES ?? temporary("prism-samples-");
if (!process.env.PRISM_SAMPLES) {
  seed(samples, Date.parse(clock));
  process.env.PRISM_SAMPLES = samples;
}
export default defineConfig({
  testDir: "./browser",
  fullyParallel: false,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:" + port, trace: "retain-on-failure" },
  reporter: [
    ["list"],
    ["html", { open: "never" }],
    ["json", { outputFile: "test-results/ui-results.json" }],
  ],
  // Every journey also runs in the engines of Firefox and Safari. CI installs them; PRISM_MATRIX asks for them.
  projects: [
    { name: "chromium" },
    ...(process.env.PRISM_MATRIX
      ? ["firefox", "webkit"].map((name) => ({
          name,
          testMatch: "journeys.spec.js",
          use: { browserName: name },
        }))
      : []),
  ],
  webServer: [
    server(port, temporary("prism-browser-")),
    // A second workspace with synthetic records in every state a report can
    // show. Its saved credentials cannot be opened, so it contacts no provider.
    server(port + 1, samples, {
      PRISM_CLOCK: clock,
      NODE_OPTIONS: "--import ./browser/clock.js",
      PRISM_VAULT_KEY: "ab".repeat(32),
      PRISM_SOCIAL_PUBLISHING: "enabled",
    }),
  ],
});
