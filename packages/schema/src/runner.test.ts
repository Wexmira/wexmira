import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { run, runnerState, type Survey } from "./index.js";

const cx = JSON.parse(readFileSync(new URL("../examples/cx-nps.json", import.meta.url), "utf8")) as Survey;

test("runnerState walks the same path as run(), one page at a time", () => {
  const answers = { role: "user", nps: 3, detractor_why: ["price"], attributes: { ease: "c4" } };
  let s = runnerState(cx, { answers: {} }, 0);
  assert.equal(s.pageId, "screener");
  assert.deepEqual(s.issues, []);

  s = runnerState(cx, { answers: {} }, 1);
  assert.equal(s.pageId, "screener", "a required answer is missing: stay on the page");
  assert.equal(s.issues[0]!.questionId, "role");

  const pages: string[] = [];
  for (let n = 0; ; n++) {
    s = runnerState(cx, { answers }, n);
    if (!s.pageId) break;
    pages.push(s.pageId);
  }
  const full = run(cx, { answers });
  assert.deepEqual(pages, full.path);
  assert.deepEqual(s.path, full.path);
  assert.equal(s.ending, full.ending);
  assert.equal(s.ctx.variables.detractor_score, 1);
});

test("runnerState: screen-outs, quotas and live answers on the current page", () => {
  const out = runnerState(cx, { answers: { role: "neither" } }, 1);
  assert.equal(out.pageId, null);
  assert.equal(out.ending, "screenout");

  const full = runnerState(cx, { answers: { role: "buyer" }, quotaCounts: { q_buyers: 200 } }, 1);
  assert.equal(full.ending, "quota_full");
  assert.equal(full.quotaFull, "q_buyers");

  const here = runnerState(cx, { answers: { role: "buyer" } }, 0);
  assert.equal(here.ctx.answers.role, "buyer", "the current page's answers are in the context for showIf and piping");
});

test("displayAnswer shows labels for yes/no, matrix and multiple text answers", async () => {
  const { displayAnswer, findQuestion } = await import("./index.js");
  assert.equal(displayAnswer(cx, findQuestion(cx, "contact_ok")!, true, "en"), "Yes");
  assert.equal(displayAnswer(cx, findQuestion(cx, "attributes")!, { speed: "c3", ease: "c4" }, "en"), "Ease of use: Satisfied; Speed: Neutral");
  assert.equal(displayAnswer(cx, findQuestion(cx, "role")!, "buyer", "en"), "I chose or pay for the product");
});

test("run() lists questions the respondent saw and left empty, not ones they never saw (QA 1 Dec 2026)", () => {
  const s: Survey = {
    schemaVersion: 1,
    title: "T",
    pages: [
      { id: "p1", questions: [{ id: "go", type: "boolean", title: "Go?" }, { id: "mc", type: "multiple_choice", title: "MC", options: [{ id: "a", label: "A" }] }] },
      { id: "p2", showIf: { question: "go", op: "equals", value: true }, questions: [{ id: "later", type: "multiple_choice", title: "L", options: [{ id: "a", label: "A" }] }] },
    ],
  };
  assert.deepEqual(run(s, { answers: { go: false } }).skipped, ["mc"]);
  assert.deepEqual(run(s, { answers: { go: true, mc: ["a"] } }).skipped, ["later"]);
});
