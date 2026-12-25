import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
const result = spawnSync(
  process.execPath,
  [
    "--test",
    "--experimental-test-coverage",
    "--test-coverage-exclude=tests/**",
    "--test-coverage-exclude=domain.test.js",
    "domain.test.js",
    ...readdirSync("tests")
      .filter((f) => f.endsWith(".test.js"))
      .map((f) => "tests/" + f),
  ],
  { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } },
);
process.stdout.write(result.stdout || "");
process.stderr.write(result.stderr || "");
if (result.status !== 0) process.exit(result.status || 1);
// Floors, not goals: raise them when coverage rises, never lower them to pass.
// A missing subprocess report must never turn into a higher aggregate score.
for (const [file, floor] of [
  ["all files", 85],
  // Windows measures 74 to 76, a little below Linux.
  ["server.js", 70],
  ["finance.js", 95],
  ["security.js", 95],
  ["money.js", 95],
  ["profit.js", 95],
  ["revenuecat.js", 95],
  ["auth-limits.js", 95],
  ["identity.js", 80],
]) {
  const row = result.stdout
    .split("\n")
    .find((line) => line.includes(file) && line.includes("|"));
  const value = Number(row?.split("|")[1]);
  if (!Number.isFinite(value) || value < floor)
    throw Error("Missing or regressed line coverage for " + file);
}
