import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ops, run, surveyJsonSchema, validateSurvey, type Survey } from "./index.js";

const example = JSON.parse(readFileSync(new URL("../examples/cx-nps.json", import.meta.url), "utf8")) as Survey;

test("example survey validates", () => {
  const r = validateSurvey(example);
  assert.deepEqual(r.errors, []);
  assert.ok(r.ok);
});

test("branching: detractor path skips promoter and passive pages", () => {
  const r = run(example, { answers: { role: "user", nps: 3, detractor_why: ["price"] } });
  assert.deepEqual(r.path, ["screener", "loyalty", "detractor", "drivers"]);
  assert.equal(r.ending, "thanks");
  assert.equal(r.variables.detractor_score, 1);
  assert.deepEqual(r.quotas, ["q_users"]);
});

test("screenout rule ends early", () => {
  const r = run(example, { answers: { role: "neither" } });
  assert.deepEqual(r.path, ["screener"]);
  assert.equal(r.ending, "screenout");
});

test("full quota exits right after the screener page", () => {
  const r = run(example, { answers: { role: "buyer", nps: 10 }, quotaCounts: { q_buyers: 200 } });
  assert.deepEqual(r.path, ["screener"]);
  assert.equal(r.ending, "quota_full");
  assert.equal(r.quotaFull, "q_buyers");
  assert.deepEqual(r.quotas, []);
});

test("required answers are enforced", () => {
  const r = run(example, { answers: { role: "user" } });
  assert.equal(r.finished, false);
  assert.equal(r.issues[0]?.questionId, "nps");
});

test("validation catches backward jumps and unknown references", () => {
  const bad = ops.addLogicRule(example, "drivers", { if: { question: "nps", op: "answered" }, then: [{ type: "jumpTo", page: "screener" }] });
  const r = validateSurvey(ops.upsertQuota(bad, { id: "q_x", limit: 5, when: { question: "nope", op: "answered" } }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.message.includes("later page")));
  assert.ok(r.errors.some((e) => e.message.includes("Unknown question 'nope'")));
});

test("ops: build a survey step by step and edit its routing", () => {
  let s = ops.newSurvey("Onboarding check", { id: "onb" });
  s = ops.setWelcome(s, { title: "Welcome!", estimatedMinutes: 1 });
  s = ops.addPage(s, { id: "p2", questions: [{ id: "csat", type: "csat", title: "How satisfied are you?", required: true }] });
  s = ops.addPage(s, { id: "p3", questions: [{ id: "why", type: "open_text", title: "What went wrong?" }] });
  s = ops.addLogicRule(s, "p2", { if: { question: "csat", op: "gte", value: 4 }, then: [{ type: "end" }] });
  assert.equal(s.pages[1]!.logic![0]!.id, "rule1");
  assert.ok(validateSurvey(s).ok);
  assert.deepEqual(run(s, { answers: { csat: 5 } }).path, ["p1", "p2"]);

  s = ops.updateLogicRule(s, "rule1", { if: { question: "csat", op: "gte", value: 5 } });
  assert.deepEqual(run(s, { answers: { csat: 4 } }).path, ["p1", "p2", "p3"]);

  s = ops.renameId(s, "csat", "sat");
  assert.deepEqual((s.pages[1]!.logic![0]!.if as { question: string }).question, "sat");
  assert.ok(validateSurvey(s).ok);

  s = ops.removeLogicRule(s, "rule1");
  assert.equal(s.pages[1]!.logic, undefined);
  assert.match(ops.outline(s), /Welcome: Welcome!/);
});

test("renameId only renames element ids, never option or row ids", () => {
  // 'support' is an option id and a matrix row id, not an element id.
  assert.throws(() => ops.renameId(example, "support", "support_x"), ops.OpError);
  const s = ops.renameId(example, "detractor", "detr");
  assert.ok(validateSurvey(s).ok);
  const json = JSON.stringify(s);
  assert.ok(json.includes('"page":"detr"'));
  assert.ok(json.includes('"id":"support"'));
});

test("JSON Schema export works", () => {
  const js = surveyJsonSchema();
  assert.equal(typeof js, "object");
  assert.ok(JSON.stringify(js).includes("schemaVersion"));
});
