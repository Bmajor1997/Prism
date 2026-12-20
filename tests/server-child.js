// Windows terminates a child immediately on kill(), losing V8 coverage.
// Close through the same drain handler used by a production SIGTERM.
import "../server.js";
process.on("disconnect", () => process.emit("SIGTERM"));
