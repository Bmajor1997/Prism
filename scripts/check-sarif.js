import { readdirSync, readFileSync } from "node:fs";
let runs = 0;
for (const file of readdirSync("sarif").filter((f) => f.endsWith(".sarif"))) {
  for (const run of JSON.parse(readFileSync("sarif/" + file, "utf8")).runs) {
    const rules = [
      ...(run.tool.driver.rules ?? []),
      ...(run.tool.extensions ?? []).flatMap((e) => e.rules ?? []),
    ];
    if (
      !rules.length ||
      !Array.isArray(run.results) ||
      run.invocations?.some((i) => i.executionSuccessful === false)
    )
      throw Error("Incomplete analysis");
    runs++;
    for (const finding of run.results) {
      const rule = rules.find((r) => r.id === finding.ruleId);
      if (!rule) throw Error("Unmapped analysis rule");
      if (
        Number(rule.properties?.["security-severity"]) >= 7 ||
        (finding.level ?? rule.defaultConfiguration?.level) === "error"
      ) {
        const location = finding.locations?.[0]?.physicalLocation;
        console.error(
          "Blocking static analysis result",
          rule.id,
          location?.artifactLocation?.uri,
          location?.region?.startLine,
        );
        process.exitCode = 1;
      }
    }
  }
}
if (!runs) throw Error("Missing analysis report");
