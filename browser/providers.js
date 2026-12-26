// Loaded into the journey server, so no test reaches a real provider. Each
// answer is read from a file when it is needed: a test can make a provider
// refuse access or fail while Prism is running. A list is answered in order and
// its last answer repeats.
import { appendFileSync, readFileSync } from "node:fs";

const file = process.env.PRISM_PROVIDERS;
const given = new Map();
globalThis.fetch = async (url, options = {}) => {
  const { origin, pathname } = new URL(url);
  const call = (options.method ?? "GET") + " " + origin + pathname;
  appendFileSync(file + ".calls", call + "\n");
  const found = JSON.parse(readFileSync(file, "utf8"))[call];
  if (!found) throw Error("No provider is reachable in this test");
  const answers = [found].flat();
  const key = call + JSON.stringify(found);
  const turn = given.get(key) ?? 0;
  given.set(key, turn + 1);
  const {
    status = 200,
    headers,
    body = {},
  } = answers[Math.min(turn, answers.length - 1)];
  return Response.json(body, { status, headers });
};
// Background work starts every 30 or 60 seconds. A test does not wait that long.
const later = globalThis.setInterval;
globalThis.setInterval = (work, ms, ...rest) =>
  later(work, [30000, 60000].includes(ms) ? 200 : ms, ...rest);
