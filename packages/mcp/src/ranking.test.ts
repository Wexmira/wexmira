/**
 * set_ranking over a real stdio MCP session: agents set "rank how many" (all
 * items or top N with a minimum), the items and random order, and responses
 * are checked against that setting.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "wx-rank-"));
let client: Client;

async function raw(name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { isError: !!r.isError, body: JSON.parse(r.content[0]!.text) };
}
async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await raw(name, args);
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
  return r.body;
}
const question = async () => (await call("get_survey", { surveyId: "rk" })).survey.pages[0].questions[0];

before(async () => {
  client = new Client({ name: "rank", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-sqlite", "--no-warnings", fileURLToPath(new URL("./index.js", import.meta.url))],
      env: { ...(process.env as Record<string, string>), WEXMIRA_DB_URL: join(dir, "rk.db"), WEXMIRA_SECRET: "rank-secret-0123456789", WEXMIRA_EXPORT_DIR: dir },
      stderr: "ignore",
    }),
  );
  await call("create_survey", {
    survey: {
      schemaVersion: 1,
      id: "rk",
      title: "Ranking",
      pages: [{ id: "p", questions: [{ id: "prio", type: "ranking", title: "Priorities", required: true, options: ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, label: id.toUpperCase() })) }] }],
    },
  });
});
after(async () => {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

test("set_ranking: top N with a minimum, back to all, new items and random order", async () => {
  let r = await call("set_ranking", { surveyId: "rk", questionId: "prio", mode: "top", top: 4, min: 2 });
  assert.equal(r.instruction, "Pick and rank 2 to 4 items: 1 is the top.");
  assert.deepEqual([(await question()).rankMode, (await question()).rankTop, (await question()).rankMin], ["top", 4, 2]);

  r = await call("set_ranking", { surveyId: "rk", questionId: "prio", top: 3 });
  assert.equal(r.instruction, "Pick and rank your top 3: 1 is the top.", "a new top resets the minimum to exactly N");

  r = await call("set_ranking", { surveyId: "rk", questionId: "prio", mode: "all" });
  assert.equal(r.instruction, "Put all 6 items in order: 1 is the top.");
  const q = await question();
  assert.equal(q.rankMode, undefined);
  assert.equal(q.rankTop, undefined);

  r = await call("set_ranking", { surveyId: "rk", questionId: "prio", items: [{ id: "x", label: "X" }, { id: "y", label: "Y" }, { id: "z", label: "Z" }, { id: "w", label: "W" }], randomize: true });
  assert.equal(r.instruction, "Put all 4 items in order: 1 is the top.");
  assert.equal((await question()).randomize, true);

  const tooMany = await raw("set_ranking", { surveyId: "rk", questionId: "prio", mode: "top", top: 9 });
  assert.ok(tooMany.isError);
  assert.match(JSON.stringify(tooMany.body), /only 4 items/);
  const minTooBig = await raw("set_ranking", { surveyId: "rk", questionId: "prio", mode: "top", top: 2, min: 3 });
  assert.match(JSON.stringify(minTooBig.body), /larger than top/);
  const notRanking = await raw("set_ranking", { surveyId: "rk", questionId: "nope" });
  assert.ok(notRanking.isError);
});

test("responses follow the setting: a top-2 ranking takes exactly two items", async () => {
  await call("set_ranking", { surveyId: "rk", questionId: "prio", mode: "top", top: 2 });
  const bad = await call("simulate_response", { surveyId: "rk", answers: { prio: ["x", "y", "z", "w"] } });
  assert.match(JSON.stringify(bad.issues), /Rank 2 options/, "every item sent to a top-2 question is refused");
  const good = await call("simulate_response", { surveyId: "rk", answers: { prio: ["z", "x"] } });
  assert.deepEqual(good.issues, []);
  assert.deepEqual(good.answers.prio, ["z", "x"]);
  const check = await call("validate_survey", { surveyId: "rk" });
  assert.equal(check.ok, true);
  const tools = (await client.listTools()).tools;
  const t = tools.find((x) => x.name === "set_ranking")!;
  assert.ok(t, "set_ranking is listed");
  assert.match(t.description!, /top N/);
});
