import { randomUUID } from "node:crypto";
const bounded = (v, max) => typeof v === "string" && v.length <= max;
export function sourceURL(value) {
  if (value === "") return "";
  const url = new URL(value);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw Error("Public HTTP source URL required");
  return url.href;
}
export function createNote(db, v) {
  if (
    !["research", "competitor"].includes(v.kind) ||
    !["unverified", "verified", "estimate", "ai"].includes(v.evidence) ||
    !bounded(v.title, 200) ||
    !v.title.trim() ||
    !bounded(v.body, 5000) ||
    !v.body.trim() ||
    !bounded(v.source, 2000)
  )
    throw Error("Invalid research note");
  const source = sourceURL(v.source);
  if (v.evidence === "verified" && !source)
    throw Error("Verified notes require a source");
  const id = randomUUID();
  db.prepare("INSERT INTO intelligence_notes VALUES (?,?,?,?,?,?,?,?)").run(
    id,
    v.product,
    v.kind,
    v.title.trim(),
    v.body,
    source,
    v.evidence,
    new Date().toISOString(),
  );
  return id;
}
export function createExperiment(db, v) {
  if (
    !bounded(v.title, 200) ||
    !v.title.trim() ||
    !bounded(v.hypothesis, 2000) ||
    !v.hypothesis.trim() ||
    !bounded(v.metric, 200) ||
    !v.metric.trim()
  )
    throw Error("Invalid experiment");
  const id = randomUUID();
  db.prepare(
    "INSERT INTO growth_experiments(id,product,title,hypothesis,metric,updated) VALUES (?,?,?,?,?,?)",
  ).run(
    id,
    v.product,
    v.title.trim(),
    v.hypothesis,
    v.metric,
    new Date().toISOString(),
  );
  return id;
}
export function updateExperiment(db, v) {
  if (
    !["planned", "running", "completed", "stopped"].includes(v.status) ||
    !bounded(v.result, 3000)
  )
    throw Error("Invalid experiment result");
  if (v.status === "completed" && !v.result.trim())
    throw Error("Completed experiment requires results");
  if (
    db
      .prepare(
        "UPDATE growth_experiments SET status=?,result=?,updated=? WHERE id=? AND product=?",
      )
      .run(v.status, v.result, new Date().toISOString(), v.id, v.product)
      .changes !== 1
  )
    throw Error("Experiment not found");
}
