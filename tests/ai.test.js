import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import {
  aiConfig,
  createConversation,
  saveNote,
  ask,
  openAIText,
} from "../ai.js";
const config = {
  enabled: true,
  model: "test-model",
  inputRate: 1,
  outputRate: 2,
  budget: 1000000,
  key: "not-a-real-key",
};
function database() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO products VALUES (?,?)").run("a", "A");
  return db;
}
test("AI notes persist without provider access and conversation product cannot be spoofed", async () => {
  const db = database();
  const id = createConversation(db, { title: "Growth ideas", product: "a" });
  saveNote(db, { id, product: "a", body: "Draft locally" });
  assert.throws(() =>
    saveNote(db, { id, product: "other", body: "Wrong scope" }),
  );
  assert.equal(db.prepare("SELECT count(*) n FROM ai_messages").get().n, 1);
  await assert.rejects(
    ask(db, { id, product: "a", body: "Question", authorize: false }, config),
    /authorization/,
  );
  assert.equal(aiConfig({}).enabled, false);
  db.close();
});
test("AI reserves cost before a request and records actual tokens with no external tools or business records", async () => {
  const db = database();
  const id = createConversation(db, { title: "Ideas", product: "a" });
  let called = 0;
  const provider = async (input) => {
    called++;
    assert.ok(input[0].content.includes("no tools"));
    assert.ok(!JSON.stringify(input).includes("private-credential"));
    return { text: "Draft suggestion", input: 10, output: 20 };
  };
  await ask(
    db,
    { id, product: "a", body: "Draft a headline", authorize: true },
    config,
    provider,
  );
  assert.equal(called, 1);
  assert.equal(
    db.prepare("SELECT cost_micro_usd FROM ai_usage").get().cost_micro_usd,
    50,
  );
  assert.equal(
    db.prepare("SELECT body FROM ai_messages WHERE role='assistant'").get()
      .body,
    "Draft suggestion",
  );
  await assert.rejects(
    ask(
      db,
      { id, product: "a", body: "Next", authorize: true },
      { ...config, budget: 1 },
      provider,
    ),
    /budget/,
  );
  assert.equal(called, 1);
  db.close();
});
test("AI failures retain conservative usage reservation and are not automatically retried", async () => {
  const db = database();
  const id = createConversation(db, { title: "Ideas" });
  let calls = 0;
  await assert.rejects(
    ask(db, { id, body: "Question", authorize: true }, config, async () => {
      calls++;
      throw Error("Timeout");
    }),
  );
  assert.equal(calls, 1);
  const row = db.prepare("SELECT * FROM ai_usage").get();
  assert.equal(row.status, "failed");
  assert.ok(row.cost_micro_usd > 0);
  assert.equal(
    db
      .prepare("SELECT count(*) n FROM ai_messages WHERE role='assistant'")
      .get().n,
    0,
  );
  db.close();
});
test("OpenAI adapter disables storage and bounds output", async () => {
  const request = async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 512);
    assert.equal(body.tools, undefined);
    return {
      ok: true,
      json: async () => ({
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "Hello" }],
          },
        ],
        usage: { input_tokens: 2, output_tokens: 3 },
      }),
    };
  };
  const result = await openAIText(
    [{ role: "user", content: "Hello" }],
    config,
    request,
  );
  assert.equal(result.text, "Hello");
});
