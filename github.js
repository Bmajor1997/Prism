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
