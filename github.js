export async function releases(repository, request = fetch) {
  if (
    typeof repository !== "string" ||
    !/^[-a-zA-Z0-9_.]+\/[-a-zA-Z0-9_.]+$/.test(repository)
  )
    throw Error("Invalid repository");
  const response = await request(
    `https://api.github.com/repos/${repository}/releases?per_page=30`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
      },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!response.ok)
    throw Error(
      response.status === 403 || response.status === 429
        ? "GitHub rate limit or access denied"
        : "GitHub unavailable",
    );
  const rows = await response.json();
  if (!Array.isArray(rows)) throw Error("Invalid GitHub response");
  return rows
    .filter((r) => !r.draft)
    .map((r) => {
      if (
        !Number.isSafeInteger(r.id) ||
        typeof r.tag_name !== "string" ||
        typeof r.html_url !== "string" ||
        !r.html_url.startsWith(`https://github.com/${repository}/releases/`)
      )
        throw Error("Invalid release");
      return {
        id: String(r.id),
        title: (r.name || r.tag_name).slice(0, 300),
        url: r.html_url,
        published: r.published_at || null,
      };
    });
}

export function validRepository(repository) {
  return (
    typeof repository === "string" &&
    repository.length <= 200 &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(repository)
  );
}
function sourceLink(value, repository, path) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.host !== "github.com" ||
    url.username ||
    url.password ||
    !url.pathname
      .toLowerCase()
      .startsWith("/" + repository.toLowerCase() + "/" + path + "/")
  )
    throw Error("Invalid GitHub source URL");
  return url.href;
}
export function workflowHealth(runs) {
  if (!runs.length) return "unknown";
  const latest = new Map();
  for (const run of runs) {
    const key = run.workflow;
    if (!latest.has(key)) latest.set(key, run);
  }
  const values = [...latest.values()];
  if (
    values.some((r) =>
      ["failure", "timed_out", "action_required", "startup_failure"].includes(
        r.conclusion,
      ),
    )
  )
    return "attention";
  if (values.some((r) => r.status !== "completed")) return "in_progress";
  return "no_failures_observed";
}
export async function developmentSnapshot(repository, request = fetch) {
  if (!validRepository(repository)) throw Error("Invalid repository");
  const get = async (path) => {
    const r = await request(
      "https://api.github.com/repos/" + repository + path,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2026-03-10",
        },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!r.ok)
      throw Error(
        r.status === 403 || r.status === 429
          ? "GitHub rate limit or access denied"
          : "GitHub unavailable",
      );
    return r.json();
  };
  const [releaseRows, pullRows, issueRows, workflowRows] = await Promise.all([
    releases(repository, request),
    get("/pulls?state=open&sort=updated&direction=desc&per_page=20"),
    get("/issues?state=open&sort=updated&direction=desc&per_page=30"),
    get("/actions/runs?per_page=20"),
  ]);
  if (
    !Array.isArray(pullRows) ||
    !Array.isArray(issueRows) ||
    !Array.isArray(workflowRows.workflow_runs)
  )
    throw Error("Invalid GitHub response");
  const normalize = (r, path) => {
    if (!Number.isSafeInteger(r.id) || typeof r.title !== "string")
      throw Error("Invalid development item");
    return {
      id: String(r.id),
      title: r.title.slice(0, 300),
      url: sourceLink(r.html_url, repository, path),
      updated: typeof r.updated_at === "string" ? r.updated_at : null,
      state: r.state === "closed" ? "closed" : "open",
    };
  };
  const pulls = pullRows
    .slice(0, 20)
    .map((r) => ({ ...normalize(r, "pull"), draft: r.draft === true }));
  const issues = issueRows
    .filter((r) => !r.pull_request)
    .slice(0, 30)
    .map((r) => ({
      ...normalize(r, "issues"),
      labels: (Array.isArray(r.labels) ? r.labels : [])
        .map((l) => String(l?.name ?? l).slice(0, 60))
        .slice(0, 20),
    }));
  const workflows = workflowRows.workflow_runs.slice(0, 20).map((r) => {
    if (
      !Number.isSafeInteger(r.id) ||
      !Number.isSafeInteger(r.workflow_id) ||
      typeof r.name !== "string"
    )
      throw Error("Invalid workflow run");
    return {
      id: String(r.id),
      workflow: String(r.workflow_id),
      title: r.name.slice(0, 300),
      url: sourceLink(r.html_url, repository, "actions/runs"),
      status: String(r.status).slice(0, 50),
      conclusion: r.conclusion ? String(r.conclusion).slice(0, 50) : null,
      branch:
        typeof r.head_branch === "string" ? r.head_branch.slice(0, 200) : null,
    };
  });
  return {
    repository,
    releases: releaseRows,
    pulls,
    issues,
    workflows,
    health: workflowHealth(workflows),
    coverage:
      "Recent public samples only; issue endpoint also contains pull requests, which are excluded. Not repository-wide totals.",
  };
}
