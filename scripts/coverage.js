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
// A missing subprocess report must never turn into a higher aggregate score.
for (const [file, floor] of [
  ["server.js", 55],
  ["finance.js", 75],
  ["security.js", 75],
]) {
  const row = result.stdout
    .split("\n")
    .find((line) => line.includes(file) && line.includes("|"));
  const value = Number(row?.split("|")[1]);
  if (!Number.isFinite(value) || value < floor)
    throw Error("Missing or regressed line coverage for " + file);
}
