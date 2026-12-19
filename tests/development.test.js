import { test } from "node:test";
import assert from "node:assert/strict";
import {
  developmentSnapshot,
  workflowHealth,
  validRepository,
} from "../github.js";
test("development snapshots exclude pull requests from issues and preserve safe provenance", async () => {
  const request = async (url) => {
    let data = [];
    if (url.includes("/pulls?"))
      data = [
        {
          id: 1,
          title: "Fix",
          html_url: "https://github.com/owner/repo/pull/1",
          state: "open",
          draft: true,
        },
      ];
    else if (url.includes("/issues?"))
      data = [
        {
          id: 1,
          title: "PR",
          html_url: "https://github.com/owner/repo/pull/1",
          pull_request: {},
        },
        {
          id: 2,
          title: "Bug",
          html_url: "https://github.com/owner/repo/issues/2",
        },
      ];
    else if (url.includes("/actions/runs?"))
      data = {
        workflow_runs: [
          {
            id: 3,
            workflow_id: 10,
            name: "Tests",
            html_url: "https://github.com/owner/repo/actions/runs/3",
            status: "completed",
            conclusion: "failure",
          },
        ],
      };
    return { ok: true, json: async () => data };
  };
  const snapshot = await developmentSnapshot("owner/repo", request);
  assert.equal(snapshot.pulls.length, 1);
  assert.equal(snapshot.issues.length, 1);
  assert.equal(snapshot.health, "attention");
  assert.equal(snapshot.pulls[0].draft, true);
  assert.equal(validRepository("../repo"), false);
  await assert.rejects(
    developmentSnapshot("owner/repo", async () => ({ ok: false, status: 403 })),
    /rate limit/,
  );
});
test("workflow health uses latest sampled run per workflow and unknown is not healthy", () => {
  assert.equal(workflowHealth([]), "unknown");
  assert.equal(
    workflowHealth([
      { workflow: "w", status: "completed", conclusion: "success" },
      { workflow: "w", status: "completed", conclusion: "failure" },
    ]),
    "no_failures_observed",
  );
  assert.equal(
    workflowHealth([
      { workflow: "w", status: "in_progress", conclusion: null },
    ]),
    "in_progress",
  );
});
