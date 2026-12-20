// Windows terminates a child immediately on kill(), losing V8 coverage.
// Close through the same drain handler used by a production SIGTERM.
import "../server.js";
process.on("disconnect", () => process.emit("SIGTERM"));

// Child API tests must never contact an external provider.
globalThis.fetch = async (url, options) => {
  if (
    url.startsWith("https://api.github.com/user/repos?") &&
    options?.headers.Authorization === "Bearer test-only-directory-token"
  )
    return Response.json([
      { id: 12, full_name: "fixture/private", private: true },
    ]);
  throw Error("External requests are disabled in API tests");
};
