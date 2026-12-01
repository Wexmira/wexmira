import assert from "node:assert/strict";
import { test } from "node:test";
import type { Survey } from "@wexmira/schema";
import { summarize, type ExportResponse } from "./index.js";

const s: Survey = {
  schemaVersion: 1,
  title: "T",
  pages: [
    {
      id: "p1",
      questions: [
        { id: "role", type: "single_choice", title: "Role", allowOther: true, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
        { id: "feat", type: "multiple_choice", title: "Features", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] },
        { id: "nps", type: "nps", title: "NPS" },
        { id: "sat", type: "csat", title: "Sat" },
        { id: "ok", type: "boolean", title: "OK?" },
        { id: "m", type: "matrix", title: "M", rows: [{ id: "r1", label: "R1" }], columns: [{ id: "c1", label: "C1" }, { id: "c2", label: "C2" }] },
        { id: "why", type: "open_text", title: "Why" },
        { id: "note", type: "statement", title: "Thanks" },
      ],
    },
  ],
};

const r = (answers: Record<string, unknown>, i: number): ExportResponse => ({ id: `r${i}`, status: "complete", startedAt: "", completedAt: "", language: "en", answers });

test("summarize counts options, scores NPS and CSAT, fills matrices and keeps text samples", () => {
  const stats = summarize(s, [
    r({ role: "a", feat: ["x", "y"], nps: 10, sat: 5, ok: true, m: { r1: "c1" }, why: "fast" }, 1),
    r({ role: "other", feat: ["x"], nps: 8, sat: 2, ok: false, m: { r1: "c2" }, why: "cheap" }, 2),
    r({ role: "a", nps: 3, sat: 4, ok: true }, 3),
  ]);
  const by = Object.fromEntries(stats.map((q) => [q.id, q]));
  assert.deepEqual(Object.keys(by), ["role", "feat", "nps", "sat", "ok", "m", "why"], "statements are skipped");
  assert.deepEqual(by.role!.counts!.map((c) => [c.id, c.count]), [["a", 2], ["b", 0], ["other", 1]]);
  assert.deepEqual(by.feat!.counts!.map((c) => c.count), [2, 1]);
  assert.equal(by.feat!.answered, 2);
  assert.equal(by.nps!.mean, 7);
  assert.equal(by.nps!.score!.value, 0, "1 promoter, 1 passive, 1 detractor");
  assert.equal(by.nps!.counts!.length, 11);
  assert.equal(by.sat!.score!.value, 66.67);
  assert.deepEqual(by.ok!.counts!.map((c) => [c.label, c.count]), [["Yes", 2], ["No", 1]]);
  assert.deepEqual(by.m!.matrix!.rows[0]!.counts, { c1: 1, c2: 1 });
  assert.deepEqual(by.why!.samples, ["cheap", "fast"]);
});

test("results titles: piping tokens show as [id], not raw {{...}} (QA final pass bug 8)", () => {
  const piped: Survey = {
    schemaVersion: 1,
    title: "P",
    hiddenFields: [{ id: "segment" }],
    pages: [{ id: "p1", questions: [{ id: "why", type: "open_text", title: "What do you like most, {{hidden.segment}} customer?" }, { id: "pick", type: "single_choice", title: "Hi {{ q.why }}", options: [{ id: "a", label: "Like {{var.x}}" }] }] }],
  };
  const st = summarize(piped, []);
  assert.equal(st.find((q) => q.id === "why")!.title, "What do you like most, [segment] customer?");
  const pick = st.find((q) => q.id === "pick")! as { title: string; counts?: { label: string }[] };
  assert.equal(pick.title, "Hi [why]");
  assert.equal(pick.counts?.[0]?.label, "Like [x]");
});
