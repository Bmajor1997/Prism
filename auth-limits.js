import { isIP } from "node:net";

const normalize = (value) => String(value || "").replace(/^::ffff:/, "");
export function authLimiter(proxyAddresses = "") {
  const trusted = new Set(
    proxyAddresses
      .split(",")
      .filter(Boolean)
      .map((ip) => {
        const address = normalize(ip.trim());
        if (!isIP(address)) throw Error("Invalid trusted proxy address");
        return address;
      }),
  );
  const attempts = new Map();
  return (req, path, now = Date.now()) => {
    let client = normalize(req.socket.remoteAddress);
    if (trusted.has(client)) {
      client = normalize(req.headers["x-prism-client-ip"]);
      if (!isIP(client)) throw Error("Missing trusted proxy client address");
    }
    // Ignore forwarded headers on direct connections. Each action has its own
    // client budget, so recovery and registration cannot exhaust login attempts.
    const key = path + ":" + client;
    for (const [id, bucket] of attempts)
      if (bucket.end <= now) attempts.delete(id);
    const bucket = attempts.get(key) || { n: 0, end: now + 60000 };
    attempts.set(key, bucket);
    return ++bucket.n <= 10;
  };
}
