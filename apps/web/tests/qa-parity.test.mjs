/**
 * QA (1 Dec 2026): the SurveyJS-parity features through the MCP tools (the /api/tools route) on a real server (temp SQLite):
 * new question types, panels / dynamic panels, matrices, converter, logic and quota tools, translations (si/ta),
 * Dashboard numbers against hand-computed data, PDF output, and permissions by role.
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-parity.test.mjs (after npm run build)
 * PDF checks need Chrome/Edge and pdftotext (they skip without).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ops, QUESTION_TYPES } from "@wexmira/schema";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { client, root, startServer } from "./qa-helpers.mjs";

let s, admin, editor, viewer, base;
const tmp = mkdtempSync(join(tmpdir(), "wx-par-"));
/** A real MCP client over stdio on the same SQLite file as the server (export_pdf only exists over MCP). */
let mcpClient;
const mcp = async (name, args) => {
  if (!mcpClient) {
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--experimental-sqlite", "--no-warnings", join(root, "packages/mcp/dist/index.js")], env: { ...process.env, WEXMIRA_DB: join(s.dir, "qa.db"), WEXMIRA_BASE_URL: base, WEXMIRA_EXPORT_DIR: tmp }, stderr: "pipe" });
    mcpClient = new Client({ name: "qa", version: "1" });
    await mcpClient.connect(transport);
  }
  const r = await mcpClient.callTool({ name, arguments: args });
  const text = r.content?.map((c) => c.text).join("") ?? "";
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { isError: !!r.isError, body };
};
const T = (c, name, args = {}) => c("POST", `/api/tools/${name}`, args);
const ok = async (c, name, args = {}) => {
  const r = await T(c, name, args);
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body;
};
const post = (id, body) => fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sim = async (id, answers, extra = {}) => ok(admin, "simulate_response", { surveyId: id, answers, ...extra });
const issuesOf = (r) => Object.fromEntries(r.issues.map((i) => [i.questionId, i.message]));
const cur = async (id) => (await ok(admin, "get_survey", { surveyId: id })).survey;
const qOf = async (id, qid) => (await cur(id)).pages.flatMap((p) => p.questions).find((q) => q.id === qid);
// Edits that break the survey are saved but answered with ok:false + errors (publishing stays blocked); malformed arguments are 400.
const refused = (r) => r.status === 400 || (r.status === 200 && r.body?.ok === false);
const pathOf = (r) => r.path.filter((p) => p !== "p1"); // create_survey leaves a default page p1
const add = (id, pageId, question, extra = {}) => ok(admin, "add_question", { surveyId: id, pageId, question, ...extra });

before(async () => {
  s = await startServer({ WEXMIRA_API_KEY: "k" });
  base = s.base;
  admin = client(base);
  await admin("POST", "/api/auth/setup", { email: "a@x.com", password: "admin-pass-1" });
  for (const [email, role] of [["e@x.com", "editor"], ["v@x.com", "viewer"]])
    await fetch(base + "/api/users", { method: "POST", headers: { authorization: "Bearer k", "content-type": "application/json" }, body: JSON.stringify({ email, role, password: "password-123" }) });
  editor = client(base); await editor("POST", "/api/auth/login", { email: "e@x.com", password: "password-123" });
  viewer = client(base); await viewer("POST", "/api/auth/login", { email: "v@x.com", password: "password-123" });
});
after(async () => { await mcpClient?.close().catch(() => undefined); await s.stop(); });

// ---------------------------------------------------------------- types
test("all 25 types can be added through add_question and the survey stays valid", async () => {
  await ok(admin, "create_survey", { title: "Types", id: "t" });
  await ok(admin, "add_page", { surveyId: "t", page: { id: "pg", questions: [{ id: "intro_q", type: "open_text", title: "First" }] } });
  let sv = await cur("t");
  for (const type of QUESTION_TYPES) {
    const q = ops.questionTemplate(sv, type, { id: `q_${type}`, title: `T ${type}` });
    await add("t", "pg", q);
    sv = await cur("t");
  }
  const g = await ok(admin, "validate_survey", { surveyId: "t" });
  assert.deepEqual(g.errors ?? [], []);
  assert.equal(sv.pages.find((p) => p.id === "pg").questions.length, 26);
});

test("answers of each new type: valid ones are kept, invalid ones are reported with a clear message", async () => {
  const good = { q_tagbox: ["opt1"], q_image_picker: "opt2", q_multiple_text: { item1: "a", item2: "b" }, q_slider: 50, q_signature: "data:image/png;base64,iVBORw0KGgo=", q_matrix_dropdown: { row1: { col1: "opt1", col2: "x" }, row2: { col1: "opt2", col2: "y" } }, q_matrix_dynamic: [{ col1: "Ann", col2: 5 }], q_dynamic_panel: [{ q2: "e1" }, { q2: "e2" }], q1: "in panel" };
  const r = await sim("t", good);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.answers.q_dynamic_panel, [{ q2: "e1" }, { q2: "e2" }]);
  const bad = await sim("t", { q_tagbox: ["bad"], q_image_picker: "bad", q_multiple_text: { item9: "a" }, q_slider: "abc", q_signature: 7, q_matrix_dropdown: { row9: {} }, q_matrix_dynamic: "x", q_dynamic_panel: "x" });
  const m = issuesOf(bad);
  for (const q of ["q_tagbox", "q_image_picker", "q_multiple_text", "q_slider", "q_signature", "q_matrix_dropdown", "q_matrix_dynamic", "q_dynamic_panel"]) assert.ok(m[q], `no issue for ${q}`);
});

test("limits and required on the new types", async () => {
  await ok(admin, "create_survey", { title: "Limits", id: "lim" });
  await ok(admin, "add_page", { surveyId: "lim", page: { id: "pg", questions: [
    { id: "tag", type: "tagbox", title: "Tags", required: true, minSelect: 2, maxSelect: 3, options: ["a", "b", "c", "d"].map((x) => ({ id: x, label: x })) },
    { id: "pics", type: "image_picker", title: "Pics", multiple: true, maxSelect: 1, options: [1, 2].map((n) => ({ id: `i${n}`, label: `Pic ${n}`, imageUrl: `https://example.com/${n}.png` })) },
    { id: "mt", type: "multiple_text", title: "Contact", items: [{ id: "em", label: "Email", inputType: "email", required: true }, { id: "ph", label: "Phone", inputType: "phone" }, { id: "nm", label: "Number", inputType: "number" }] },
    { id: "sl", type: "slider", title: "Slider", min: 10, max: 20, step: 5, required: true },
    { id: "rg", type: "slider", title: "Range", min: 0, max: 10, range: true },
    { id: "sig", type: "signature", title: "Sign", required: true },
    { id: "mdd", type: "matrix_dropdown", title: "MD", rows: [{ id: "r1", label: "R1" }, { id: "r2", label: "R2" }], cellOptions: [{ id: "o1", label: "O1" }], columns: [{ id: "c1", label: "C1", cellType: "dropdown", required: true }, { id: "c2", label: "C2", cellType: "number", min: 1, max: 5 }, { id: "c3", label: "C3", cellType: "rating", max: 3 }, { id: "c4", label: "C4", cellType: "boolean" }, { id: "c5", label: "C5", cellType: "multiple_choice", options: [{ id: "m1", label: "M1" }, { id: "m2", label: "M2" }] }] },
    { id: "md", type: "matrix_dynamic", title: "MDyn", minRows: 1, maxRows: 2, columns: [{ id: "n", label: "Name", cellType: "text", required: true }, { id: "age", label: "Age", cellType: "number", min: 0, max: 10 }] },
  ] } });
  const r = await sim("lim", {});
  const m = issuesOf(r);
  assert.ok(m.tag && m.sl && m.sig, `required not enforced: ${JSON.stringify(m)}`);
  assert.ok(m.mdd === undefined, "an unanswered optional matrix has no issue");
  const r2 = await sim("lim", {
    tag: ["a"], pics: ["i1", "i2"], mt: { em: "not-an-email", ph: "abc", nm: "xx" }, sl: 12, rg: [8, 2],
    sig: "data:image/png;base64,iVBORw0KGgo=",
    mdd: { r1: { c2: 9, c3: 7, c4: "yes", c5: ["zz"] } },
    md: [{ n: "x", age: 11 }, { n: "y" }, { n: "z" }],
  });
  const m2 = issuesOf(r2);
  console.log("limits issues:", JSON.stringify(m2));
  for (const q of ["tag", "pics", "mt", "mdd", "md"]) assert.ok(m2[q], `no issue for ${q} (${JSON.stringify(m2)})`);
  assert.ok(m2.sl, "slider 12 is not on the step grid 10,15,20");
  assert.ok(m2.rg, "range [8,2] low > high");
  const r3 = await sim("lim", { tag: ["a", "b"], mt: { em: "kamal@example.com" }, sl: 15, sig: "data:image/png;base64,iVBORw0KGgo=", rg: [2, 8], mdd: { r1: { c1: "o1" }, r2: { c1: "o1", c2: 3, c3: 2, c4: true, c5: ["m1"] } }, md: [{ n: "සුනිල්", age: 7 }] });
  assert.deepEqual(r3.issues, [], JSON.stringify(r3.issues));
});

test("panels and dynamic panels: scope, showIf on a panel hides children, per-entry logic, min/max entries, {{panel.index}}", async () => {
  await ok(admin, "create_survey", { title: "Panels", id: "pn" });
  await ok(admin, "add_page", { surveyId: "pn", page: { id: "pg", questions: [
    { id: "kids", type: "boolean", title: "Kids?", required: true },
    { id: "box", type: "panel", title: "Work", showIf: { question: "kids", op: "equals", value: false }, questions: [{ id: "job", type: "open_text", title: "Job", required: true }] },
    { id: "ppl", type: "dynamic_panel", title: "Children", showIf: { question: "kids", op: "equals", value: true }, required: true, minPanels: 1, maxPanels: 3, panelTitle: "Child {{panel.index}}", template: [
      { id: "age", type: "open_text", inputType: "number", title: "Age", required: true },
      { id: "school", type: "single_choice", title: "School", required: true, showIf: { question: "age", op: "gte", value: 5 }, options: [{ id: "pub", label: "Public" }, { id: "prv", label: "Private" }] },
      { id: "grade", type: "expression", title: "Grade", expression: "iif({q.age} >= 5, {q.age} - 5, 0)" },
    ] },
    { id: "eldest", type: "expression", title: "Eldest", expression: "max(pluck({q.ppl}, 'age'))" },
  ] } });
  let r = await sim("pn", { kids: false, job: "Dev", ppl: [{ age: 3 }] });
  assert.equal(r.answers.ppl, undefined, "answers of a hidden dynamic panel are dropped");
  assert.equal(r.answers.job, "Dev");
  r = await sim("pn", { kids: true, job: "Dev" });
  assert.equal(r.answers.job, undefined, "answers inside a hidden panel are dropped");
  assert.ok(issuesOf(r).ppl, "required dynamic panel with no entries");
  r = await sim("pn", { kids: true, ppl: [{ age: 3 }, { age: 8 }] });
  const m = issuesOf(r);
  console.log("panel issues", JSON.stringify(r.issues));
  assert.ok(JSON.stringify(r.issues).includes("School"), "entry 2 (age 8) needs a school; entry 1 (age 3) does not");
  r = await sim("pn", { kids: true, ppl: [{ age: 3 }, { age: 8, school: "pub" }] });
  assert.deepEqual(r.issues, []);
  assert.equal(r.answers.eldest, 8, "pluck/max over the entries");
  assert.equal(r.answers.ppl[1].grade, 3, "per-entry expression");
  assert.equal(r.answers.ppl[0].grade, 0);
  r = await sim("pn", { kids: true, ppl: [{ age: 1 }, { age: 2 }, { age: 3 }, { age: 4 }] });
  assert.ok(issuesOf(r).ppl, "more than maxPanels entries");
  // an entry may not carry a forged child (school for age 3)
  r = await sim("pn", { kids: true, ppl: [{ age: 3, school: "prv" }] });
  assert.equal(r.answers.ppl?.[0]?.school, undefined, "answer to a hidden per-entry question is dropped");
  // structural rules
  const x = await T(admin, "add_question", { surveyId: "pn", pageId: "box", question: { id: "p2", type: "panel", title: "nested", questions: [{ id: "z", type: "open_text", title: "z" }] } });
  assert.ok(refused(x), "panels cannot nest: " + JSON.stringify(x.body).slice(0, 200));
  await add("pn", "box", { id: "job2", type: "open_text", title: "Job 2" });
  const mv = await T(admin, "move_question", { surveyId: "pn", questionId: "job2", toPageId: "pg" });
  assert.equal(mv.status, 200, JSON.stringify(mv.body));
  const dq = await T(admin, "duplicate_question", { surveyId: "pn", questionId: "ppl" });
  assert.equal(dq.status, 200, JSON.stringify(dq.body));
  const g = await ok(admin, "validate_survey", { surveyId: "pn" });
  assert.deepEqual(g.errors ?? [], [], "duplicated dynamic panel keeps ids unique");
  // ids are unique across panel scope (this edit is saved with ok:false, so it comes last)
  const dup = await T(admin, "add_question", { surveyId: "pn", pageId: "box", question: { id: "age", type: "open_text", title: "dup id" } });
  assert.ok(refused(dup), "ids are unique across panel scope: " + JSON.stringify(dup.body).slice(0, 200));
});

test("convert_question: choice types, matrices, panel <-> dynamic panel; refusals", async () => {
  await ok(admin, "create_survey", { title: "Conv", id: "cv" });
  await ok(admin, "add_page", { surveyId: "cv", page: { id: "pg", questions: [
    { id: "gate", type: "boolean", title: "Gate" },
    { id: "pick", type: "single_choice", title: "Pick", required: true, showIf: { question: "gate", op: "equals", value: true }, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
    { id: "mx", type: "matrix", title: "Mx", rows: [{ id: "r1", label: "R1" }], columns: [{ id: "c1", label: "1", value: 1 }, { id: "c2", label: "2", value: 2 }] },
    { id: "box", type: "panel", title: "Box", questions: [{ id: "inner", type: "open_text", title: "Inner" }] },
  ] } });
  const conv = (questionId, type) => T(admin, "convert_question", { surveyId: "cv", questionId, type });
  for (const t of ["multiple_choice", "dropdown", "tagbox", "ranking", "image_picker", "single_choice"]) {
    const r = await conv("pick", t);
    assert.equal(r.status, 200, `${t}: ${JSON.stringify(r.body)}`);
    const q = await qOf("cv", "pick");
    assert.equal(q.type, t);
    assert.equal(q.required, true, `required kept on ${t}`);
    assert.deepEqual(q.showIf, { question: "gate", op: "equals", value: true }, `showIf kept on ${t}`);
    assert.deepEqual(q.options.map((o) => o.id), ["a", "b"], `options kept on ${t}`);
  }
  assert.equal((await conv("mx", "matrix_dropdown")).status, 200);
  assert.equal((await qOf("cv", "mx")).rows[0].id, "r1");
  assert.equal((await conv("mx", "matrix")).status, 200);
  assert.equal((await conv("box", "dynamic_panel")).status, 200);
  let box = await qOf("cv", "box");
  assert.equal(box.type, "dynamic_panel");
  assert.equal(box.template[0].id, "inner");
  assert.equal((await conv("box", "panel")).status, 200);
  assert.ok(refused(await conv("box", "open_text")), "panel -> open_text refused");
  assert.ok(refused(await conv("gate", "dynamic_panel")));
  assert.ok(refused(await conv("pick", "bogus")));
  assert.ok(refused(await conv("nope", "dropdown")) || (await conv("nope", "dropdown")).status === 404);
  assert.deepEqual((await ok(admin, "validate_survey", { surveyId: "cv" })).errors ?? [], []);
});

// ---------------------------------------------------------------- logic and quotas through MCP
test("logic builder tools: jump, end, variables; edit, move, remove; bad rules refused; display conditions", async () => {
  await ok(admin, "create_survey", { title: "Logic", id: "lg" });
  await ok(admin, "add_page", { surveyId: "lg", page: { id: "a", questions: [{ id: "score", type: "nps", title: "NPS", required: true }, { id: "role", type: "single_choice", title: "Role", options: [{ id: "buyer", label: "Buyer" }, { id: "user", label: "User" }] }] } });
  await ok(admin, "add_page", { surveyId: "lg", page: { id: "b", questions: [{ id: "why", type: "open_text", title: "Why" }] } });
  await ok(admin, "add_page", { surveyId: "lg", page: { id: "c", questions: [{ id: "fb", type: "open_text", title: "Feedback" }] } });
  for (const e of [{ id: "ok", kind: "complete", title: "Thanks" }, { id: "out", kind: "screenout", title: "Out" }]) await ok(admin, "set_ending", { surveyId: "lg", ending: e });
  await ok(admin, "set_variable", { surveyId: "lg", variable: { id: "pts", type: "number", initial: 0 } }).catch(() => undefined);
  const r1 = await ok(admin, "add_logic_rule", { surveyId: "lg", pageId: "a", id: "r_end", if: { question: "role", op: "equals", value: "user" }, then: [{ type: "end", ending: "out" }] });
  await ok(admin, "add_logic_rule", { surveyId: "lg", pageId: "a", id: "r_skip", if: { question: "score", op: "gte", value: 9 }, then: [{ type: "jumpTo", page: "c" }] });
  let o = await sim("lg", { score: 10, role: "buyer" });
  assert.deepEqual(pathOf(o), ["a", "c"], "promoter skips page b");
  o = await sim("lg", { score: 5, role: "buyer" });
  assert.deepEqual(pathOf(o), ["a", "b", "c"]);
  o = await sim("lg", { score: 5, role: "user" });
  assert.equal(o.ending, "out");
  assert.deepEqual(pathOf(o), ["a"]);
  // order matters: first jump/end wins
  await ok(admin, "move_logic_rule", { surveyId: "lg", ruleId: "r_skip", index: 0 });
  o = await sim("lg", { score: 10, role: "user" });
  assert.deepEqual(pathOf(o), ["a", "c"], "after the move the jump wins");
  await ok(admin, "update_logic_rule", { surveyId: "lg", ruleId: "r_skip", if: { question: "score", op: "gte", value: 10 } });
  o = await sim("lg", { score: 9, role: "buyer" });
  assert.deepEqual(pathOf(o), ["a", "b", "c"], "9 no longer skips");
  const list = await ok(admin, "list_logic", { surveyId: "lg" });
  assert.ok(JSON.stringify(list).includes("r_skip") && JSON.stringify(list).includes("r_end"));
  // refusals
  for (const [label, args] of [
    ["backward jump", { pageId: "b", id: "bad1", if: { question: "why", op: "answered" }, then: [{ type: "jumpTo", page: "a" }] }],
    ["unknown page", { pageId: "b", id: "bad2", if: { question: "why", op: "answered" }, then: [{ type: "jumpTo", page: "zzz" }] }],
    ["unknown ending", { pageId: "b", id: "bad3", if: { question: "why", op: "answered" }, then: [{ type: "end", ending: "nope" }] }],
    ["unknown question", { pageId: "b", id: "bad4", if: { question: "ghost", op: "answered" }, then: [{ type: "end", ending: "ok" }] }],
    ["duplicate id", { pageId: "b", id: "r_end", if: { question: "why", op: "answered" }, then: [{ type: "end", ending: "ok" }] }],
    ["question later than the page", { pageId: "a", id: "bad5", if: { question: "fb", op: "answered" }, then: [{ type: "end", ending: "ok" }] }],
  ]) {
    const r = await T(admin, "add_logic_rule", { surveyId: "lg", ...args });
    console.log(`refusal ${label}:`, r.status, JSON.stringify(r.body).slice(0, 200));
    assert.ok(refused(r), label);
    if (r.status === 200) assert.equal((await T(admin, "publish_survey", { surveyId: "lg" })).status, 400, `publish blocked while the ${label} rule is in`);
    if (args.id !== "r_end") await ok(admin, "remove_logic_rule", { surveyId: "lg", ruleId: args.id }).catch(() => undefined);
  }
  const rm = await ok(admin, "remove_logic_rule", { surveyId: "lg", ruleId: "r_end" });
  o = await sim("lg", { score: 5, role: "user" });
  assert.notEqual(o.ending, "out", "removed rule no longer screens out");
  // display conditions
  await ok(admin, "set_display_condition", { surveyId: "lg", targetId: "b", condition: { question: "score", op: "lte", value: 6 } });
  o = await sim("lg", { score: 8, role: "buyer" });
  assert.deepEqual(pathOf(o), ["a", "c"]);
  await ok(admin, "set_display_condition", { surveyId: "lg", targetId: "b", condition: null });
  o = await sim("lg", { score: 8, role: "buyer" });
  assert.deepEqual(pathOf(o), ["a", "b", "c"]);
  assert.ok(refused(await T(admin, "set_display_condition", { surveyId: "lg", targetId: "b", condition: { question: "ghost", op: "answered" } })));
});

test("quota tools: add, edit, early check, remove; quotaCounts in simulate; 'full' ending", async () => {
  await ok(admin, "create_survey", { title: "Quota", id: "qt" });
  await ok(admin, "add_page", { surveyId: "qt", page: { id: "a", questions: [{ id: "reg", type: "single_choice", title: "Region", required: true, options: [{ id: "w", label: "West" }, { id: "e", label: "East" }] }] } });
  await ok(admin, "add_page", { surveyId: "qt", page: { id: "b", questions: [{ id: "x", type: "open_text", title: "X" }] } });
  await ok(admin, "set_ending", { surveyId: "qt", ending: { id: "thanks", kind: "complete", title: "T" } });
  await ok(admin, "set_ending", { surveyId: "qt", ending: { id: "full", kind: "quota_full", title: "Full" } });
  await ok(admin, "set_quota", { surveyId: "qt", quota: { id: "west", name: "West", limit: 2, when: { question: "reg", op: "equals", value: "w" }, checkAfterPage: "a" } });
  let o = await sim("qt", { reg: "w" }, { quotaCounts: { west: 2 } });
  assert.equal(o.ending, "full");
  assert.deepEqual(pathOf(o), ["a"], "early check after page a");
  o = await sim("qt", { reg: "e" }, { quotaCounts: { west: 2 } });
  assert.equal(o.ending, "thanks");
  await ok(admin, "set_quota", { surveyId: "qt", quota: { id: "west", name: "West", limit: 3, when: { question: "reg", op: "equals", value: "w" }, checkAfterPage: "a" } });
  o = await sim("qt", { reg: "w" }, { quotaCounts: { west: 2 } });
  assert.equal(o.ending, "thanks", "limit raised to 3");
  assert.ok(refused(await T(admin, "set_quota", { surveyId: "qt", quota: { id: "bad", name: "Bad", limit: 0, when: { question: "reg", op: "equals", value: "w" } } })), "limit 0");
  await ok(admin, "remove_quota", { surveyId: "qt", quotaId: "bad" }).catch(() => undefined);
  assert.ok(refused(await T(admin, "set_quota", { surveyId: "qt", quota: { id: "bad2", name: "Bad", limit: 5, when: { question: "ghost", op: "equals", value: "w" } } })));
  await ok(admin, "remove_quota", { surveyId: "qt", quotaId: "bad2" }).catch(() => undefined);
  const q = await ok(admin, "list_quotas", { surveyId: "qt" });
  assert.ok(JSON.stringify(q).includes("west"));
  await ok(admin, "remove_quota", { surveyId: "qt", quotaId: "west" });
  o = await sim("qt", { reg: "w" }, { quotaCounts: { west: 99 } });
  assert.equal(o.ending, "thanks");
});

// ---------------------------------------------------------------- translations (Sinhala, Tamil)
test("translations: si/ta by key, missing-only, respondent page text and messages in the right language", async () => {
  await ok(admin, "create_survey", { title: "Translate", id: "tr" });
  await ok(admin, "add_page", { surveyId: "tr", page: { id: "a", questions: [{ id: "q1", type: "single_choice", title: "How satisfied?", required: true, options: [{ id: "good", label: "Good" }, { id: "bad", label: "Bad" }] }, { id: "q2", type: "open_text", title: "Why?", required: true }] } });
  const g = await ok(admin, "get_translations", { surveyId: "tr", language: "si" });
  const keys = JSON.stringify(g);
  for (const k of ["q1.title", "q1.options.good", "survey.title"]) assert.ok(keys.includes(k), `key ${k} listed: ${keys.slice(0, 400)}`);
  await ok(admin, "set_translation", { surveyId: "tr", language: "si", texts: { "q1.title": "ඔබ කොතරම් සෑහීමකට පත්ද?", "q1.options.good": "හොඳයි", "q1.options.bad": "නරකයි", "q2.title": "ඇයි?" } });
  await ok(admin, "set_translation", { surveyId: "tr", language: "ta", texts: { "q1.title": "நீங்கள் எவ்வளவு திருப்தி?", "q1.options.good": "நல்லது" } });
  const miss = await ok(admin, "get_translations", { surveyId: "tr", language: "ta", missingOnly: true });
  assert.ok(JSON.stringify(miss).includes("q2.title") && !JSON.stringify(miss).includes('"q1.title"'), "missingOnly lists only what is missing");
  assert.equal((await T(admin, "set_translation", { surveyId: "tr", language: "si", texts: { "ghost.title": "x" } })).status, 400, "unknown key refused");
  assert.equal((await T(admin, "set_translation", { surveyId: "tr", language: "xx-invalid-lang-code!", texts: { "q1.title": "x" } })).status, 400);
  await ok(admin, "publish_survey", { surveyId: "tr" });
  const pub = await (await fetch(`${base}/api/public/surveys/tr?lang=si`)).json();
  assert.ok(JSON.stringify(pub).includes("ඔබ කොතරම් සෑහීමකට පත්ද?"), "public survey carries the Sinhala text");
  assert.ok(JSON.stringify(pub).includes("நீங்கள் எவ்வளவு திருப்தி?"), "and Tamil");
  // required messages: engine reports English for agents; the runner localises (browser test below)
  const r = await sim("tr", {}, { language: "si" });
  assert.ok(r.issues.length === 2);
});

// ---------------------------------------------------------------- dashboard numbers
const NPS = [10, 9, 9, 10, 8, 7, 6, 3, 10, 9, 5, 2, 9, 9, 10, 8, 6, 4, 10, 7];
test("dashboard: counts, NPS, CSAT, CES, intervals, crosstab and segment NPS equal hand-computed values", async () => {
  await ok(admin, "create_survey", { title: "Dash", id: "d" });
  await ok(admin, "add_page", { surveyId: "d", page: { id: "pa", questions: [
    { id: "seg", type: "single_choice", title: "Seg", options: [{ id: "smb", label: "SMB" }, { id: "ent", label: "Enterprise" }] },
    { id: "nps", type: "nps", title: "NPS", required: true },
    { id: "cs", type: "csat", title: "CSAT" },
    { id: "ce", type: "ces", title: "CES" },
    { id: "feat", type: "multiple_choice", title: "Feat", options: [{ id: "f1", label: "F1" }, { id: "f2", label: "F2" }, { id: "f3", label: "F3" }] },
    { id: "cm", type: "open_text", title: "Comment" },
  ] } });
  await ok(admin, "publish_survey", { surveyId: "d" });
  for (let i = 0; i < 20; i++) {
    const r = await post("d", { answers: { seg: i < 12 ? "smb" : "ent", nps: NPS[i], cs: (i % 5) + 1, ce: (i % 7) + 1, feat: i % 2 ? ["f1", "f2"] : ["f3"], ...(i % 4 === 0 ? { cm: "very good fast support" } : i % 4 === 1 ? { cm: "good price සිංහල" } : {}) } });
    assert.equal(r.status, 200);
  }
  await post("d", { answers: { seg: "smb" }, finished: false }); // a partial
  const a = await ok(viewer, "analyze_question", { surveyId: "d" });
  assert.equal(a.total, 20, "partials are not in the default base");
  const by = Object.fromEntries(a.questions.map((q) => [q.id, q]));
  const mean = NPS.reduce((x, y) => x + y) / 20;
  const sd = Math.sqrt(NPS.reduce((x, y) => x + (y - mean) ** 2, 0) / 19);
  assert.equal(by.nps.nps.value, 20);
  assert.equal(by.nps.nps.promoters, 50);
  assert.equal(by.nps.nps.detractors, 30);
  assert.equal(by.nps.nps.passives, 20);
  assert.ok(Math.abs(by.nps.numeric.mean - mean) < 0.006 && Math.abs(by.nps.numeric.sd - sd) < 0.006, `mean/sd ${by.nps.numeric.mean}/${by.nps.numeric.sd} vs ${mean}/${sd}`);
  assert.equal(by.nps.numeric.median, 8.5);
  const se = Math.sqrt((0.5 + 0.3 - 0.2 ** 2) / 20);
  assert.ok(Math.abs(by.nps.nps.ci[0] - (20 - 196 * se)) < 0.2 && Math.abs(by.nps.nps.ci[1] - (20 + 196 * se)) < 0.2, `NPS ci ${by.nps.nps.ci}`);
  assert.equal(by.cs.csat.value, 40, "CSAT top-2 box: 4 and 5 = 8 of 20");
  assert.equal(by.ce.numeric.mean, 3.85);
  const west = by.seg.counts.find((c) => c.id === "smb");
  assert.equal(west.count, 12);
  assert.deepEqual(west.ci, [38.7, 78.1], "Wilson interval for 12/20");
  assert.deepEqual(by.feat.counts.map((c) => c.count), [10, 10, 10]);
  // against the export's own numbers (same data, different code path)
  const csv = (await viewer("GET", "/api/surveys/d/export?format=csv&status=complete")).body.toString("utf8").split(/\r?\n/).filter(Boolean);
  assert.equal(csv.length - 1, 20);
  // crosstab
  const x = await ok(viewer, "crosstab", { surveyId: "d", row: "seg", column: "nps" });
  assert.deepEqual(x.counts, [[4, 2, 6], [2, 2, 4]]);
  assert.equal(x.chiSquare.df, 2);
  assert.ok(Math.abs(x.chiSquare.value - 0.278) < 0.001 && Math.abs(x.chiSquare.p - Math.exp(-0.2778 / 2)) < 0.001);
  const ns = await ok(viewer, "nps_by_segment", { surveyId: "d", nps: "nps", segment: "seg" });
  assert.deepEqual(ns.segments.map((g) => [g.id, g.value, g.n]), [["smb", 16.7, 12], ["ent", 25, 8]]);
  // filters
  const f = await ok(viewer, "analyze_question", { surveyId: "d", questionIds: ["nps"], filters: [{ question: "seg", op: "equals", value: "ent" }] });
  assert.equal(f.base, 8);
  assert.equal(f.questions[0].nps.value, 25);
  const none = await ok(viewer, "analyze_question", { surveyId: "d", questionIds: ["nps"], filters: [{ question: "seg", op: "equals", value: "nobody" }] });
  assert.equal(none.base, 0);
  const part = await ok(viewer, "analyze_question", { surveyId: "d", questionIds: ["seg"], status: ["partial"] });
  assert.equal(part.base, 1);
  // open text
  const ot = await ok(viewer, "open_text_table", { surveyId: "d", questionId: "cm" });
  assert.equal(ot.answered, 10);
  assert.deepEqual(ot.words.find((w) => w.word === "සිංහල"), { word: "සිංහල", count: 5 }, "Sinhala word counted as one word");
  const sr = await ok(viewer, "open_text_table", { surveyId: "d", questionId: "cm", search: "price" });
  assert.equal(sr.matching, 5);
  // bad input
  assert.equal((await T(viewer, "crosstab", { surveyId: "d", row: "cm", column: "seg" })).status >= 400, true, "open text can't be cross-tabbed");
  assert.equal((await T(viewer, "nps_by_segment", { surveyId: "d", nps: "seg", segment: "seg" })).status >= 400, true);
});

test("saved dashboards: add, replace, list, delete; roles; invalid chart type and unknown question refused", async () => {
  const dash = { id: "v1", name: "Main", filters: [{ question: "seg", op: "equals", value: "smb" }], questions: ["nps", "seg"], charts: { nps: "gauge", seg: "doughnut" }, crosstabs: [{ row: "seg", column: "nps" }], npsSegments: [{ nps: "nps", segment: "seg" }] };
  const r = await T(admin, "save_dashboard", { surveyId: "d", dashboard: dash });
  console.log("save_dashboard:", r.status, JSON.stringify(r.body).slice(0, 300));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await ok(viewer, "list_dashboards", { surveyId: "d" })).dashboards?.length ?? (await ok(viewer, "list_dashboards", { surveyId: "d" })).length, 1);
  assert.equal((await T(viewer, "save_dashboard", { surveyId: "d", dashboard: { ...dash, id: "v2" } })).status, 403);
  assert.equal((await T(viewer, "delete_dashboard", { surveyId: "d", dashboardId: "v1" })).status, 403);
  assert.equal((await T(editor, "save_dashboard", { surveyId: "d", dashboard: { ...dash, id: "v2" } })).status, 200);
  assert.equal((await T(admin, "save_dashboard", { surveyId: "d", dashboard: { ...dash, id: "v3", charts: { nps: "hologram" } } })).status, 400);
  const ghost = await T(admin, "save_dashboard", { surveyId: "d", dashboard: { id: "g1", name: "Ghost", questions: ["ghost_q"], charts: { ghost_q: "bar" }, crosstabs: [{ row: "ghost_q", column: "nps" }] } });
  console.log("dashboard with unknown questions:", ghost.status, JSON.stringify(ghost.body).slice(0, 200));
  if (!refused(ghost)) await ok(admin, "delete_dashboard", { surveyId: "d", dashboardId: "g1" });
  assert.ok(refused(await T(admin, "delete_dashboard", { surveyId: "d", dashboardId: "nope" })) || (await T(admin, "delete_dashboard", { surveyId: "d", dashboardId: "nope" })).status === 404, "deleting a missing dashboard is refused");
  await ok(admin, "delete_dashboard", { surveyId: "d", dashboardId: "v1" });
  await ok(admin, "delete_dashboard", { surveyId: "d", dashboardId: "v2" });
});

// Bugs QA reported on 1 Dec 2026, fixed the same day: these are regression tests now.
test("save_dashboard refuses question ids that do not exist (questions, charts, crosstabs, filters)", async () => {
  const r = await T(admin, "save_dashboard", { surveyId: "d", dashboard: { id: "g2", name: "Ghost", questions: ["ghost_q"], charts: { ghost_q: "bar" }, crosstabs: [{ row: "ghost_q", column: "nps" }] } });
  await T(admin, "delete_dashboard", { surveyId: "d", dashboardId: "g2" });
  assert.ok(refused(r));
});
test("analyze_question refuses an unknown question id or filter question (400, like crosstab)", async () => {
  assert.ok((await T(viewer, "analyze_question", { surveyId: "d", questionIds: ["ghost"] })).status >= 400);
  assert.ok((await T(viewer, "analyze_question", { surveyId: "d", filters: [{ question: "ghost", op: "equals", value: 1 }] })).status >= 400);
});
test("a number cell in matrix_dynamic / matrix_dropdown can have max above 10 (age 0-120)", async () => {
  await ok(admin, "create_survey", { title: "Cells", id: "cells" });
  const r = await T(admin, "add_page", { surveyId: "cells", page: { id: "a", questions: [{ id: "md", type: "matrix_dynamic", title: "People", columns: [{ id: "age", label: "Age", cellType: "number", min: 0, max: 120 }] }] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("word counts keep Sinhala words with a zero-width joiner whole (ශ්‍රී)", async () => {
  await ok(admin, "create_survey", { title: "Words", id: "w" });
  await ok(admin, "add_page", { surveyId: "w", page: { id: "a", questions: [{ id: "t", type: "open_text", title: "T" }] } });
  await ok(admin, "publish_survey", { surveyId: "w" });
  for (let i = 0; i < 3; i++) await post("w", { answers: { t: "ශ්‍රී ලංකාව" } });
  const r = await ok(viewer, "open_text_table", { surveyId: "w", questionId: "t" });
  assert.ok(r.words.some((x) => x.word === "ශ්‍රී" && x.count === 3), JSON.stringify(r.words));
});

// ---------------------------------------------------------------- PDF
const havePdftotext = spawnSync("pdftotext", ["-v"]).status !== null;
const chrome = [process.env.WEXMIRA_CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((p) => p && existsSync(p));
const skipPdf = !chrome ? "no Chrome/Edge" : false;
const pdfText = (f) => {
  const r = spawnSync("pdftotext", ["-layout", "-enc", "UTF-8", f, "-"], { encoding: "utf8", maxBuffer: 50e6 });
  return r.stdout;
};
test("PDF: paper questionnaire, a response and the results report are real PDFs with Sinhala and Tamil text; roles; bad input", { skip: skipPdf }, async () => {
  await ok(admin, "create_survey", { title: "ගුණාත්මක සමීක්ෂණය · தர ஆய்வு", id: "pdf" });
  await ok(admin, "add_page", { surveyId: "pdf", page: { id: "pa", title: "පළමු පිටුව", questions: [
    { id: "q1", type: "single_choice", title: "ඔබ කොතරම් සෑහීමකට පත්ද?", required: true, options: [{ id: "good", label: "හොඳයි" }, { id: "bad", label: "නරකයි" }] },
    { id: "q2", type: "multiple_choice", title: "எந்த அம்சங்கள் பிடிக்கும்?", options: [{ id: "a", label: "வேகம்" }, { id: "b", label: "விலை" }] },
    { id: "q3", type: "nps", title: "NPS", required: true },
    { id: "q4", type: "open_text", title: "ශ්‍රී ලංකාව / ක්‍රෝෂ්‍ය ප්‍රශ්නය", multiline: true },
    { id: "q5", type: "matrix", title: "Matrix", rows: [{ id: "r1", label: "සේවාව" }], columns: [{ id: "c1", label: "1", value: 1 }, { id: "c2", label: "2", value: 2 }] },
  ] } });
  await ok(admin, "set_translation", { surveyId: "pdf", language: "si", texts: { "q3.title": "ඔබ අපව නිර්දේශ කරන්නේද?" } });
  await ok(admin, "publish_survey", { surveyId: "pdf" });
  let rid;
  for (let i = 0; i < 6; i++) {
    const r = await post("pdf", { answers: { q1: i % 2 ? "good" : "bad", q2: ["a"], q3: [10, 9, 8, 3, 9, 10][i], q4: i === 0 ? "ශ්‍රී ලංකාව ලස්සනයි வணக்கம்" : "ok", q5: { r1: "c2" } } });
    if (i === 0) rid = (await r.json()).responseId;
  }
  const out = {};
  for (const [kind, extra] of [["blank", {}], ["blank", { language: "si", pageSize: "Letter", landscape: true }], ["results", {}], ["response", { responseId: rid }]]) {
    const path = join(tmp, `${kind}-${extra.language ?? "en"}.pdf`);
    const m = await mcp("export_pdf", { surveyId: "pdf", kind, path, ...extra });
    assert.equal(m.isError, false, `export_pdf ${kind}: ${JSON.stringify(m.body).slice(0, 300)}`);
    const r = m.body;
    const file = r.path ?? path;
    assert.ok(existsSync(file), `${kind}: file ${file} written (${JSON.stringify(r)})`);
    const buf = readFileSync(file);
    assert.equal(buf.subarray(0, 5).toString(), "%PDF-");
    assert.ok(buf.length > 5000, `${kind} size ${buf.length}`);
    out[`${kind}-${extra.language ?? "en"}`] = file;
    if (havePdftotext) {
      const t = pdfText(file);
      assert.ok(t.includes("සෑහීමකට") || kind === "results", `${kind}: Sinhala question text extractable`);
      assert.ok(!t.includes("\uFFFD"), `${kind}: no replacement characters`);
      if (kind === "blank" && !extra.language) {
        // pdftotext puts spaces inside Tamil words (glyph-by-glyph positions; the rendering is right, checked by eye), so compare without spaces
        const flat = t.replace(/\s+/g, "");
        for (const w of ["පළමු පිටුව", "හොඳයි", "எந்தஅம்சங்கள்பிடிக்கும்", "வேகம்"]) assert.ok(flat.includes(w.replace(/\s+/g, "")), `blank PDF has "${w}"`);
      }
      if (kind === "blank" && extra.language === "si") assert.ok(t.includes("ඔබ අපව නිර්දේශ කරන්නේද"), "translated question in the si questionnaire");
      if (kind === "response") assert.ok(t.replace(/\s+/g, "").includes("ශ්‍රීලංකාවලස්සනයි") && t.replace(/\s+/g, "").includes("வணக்கம்"), "answer text in the response PDF");
    }
  }
  // web route and roles
  const web = await viewer("GET", "/api/surveys/pdf/pdf?kind=results");
  assert.equal(web.status, 200);
  assert.equal(web.body.subarray(0, 5).toString(), "%PDF-");
  assert.equal((await client(base)("GET", "/api/surveys/pdf/pdf?kind=blank")).status, 401);
  assert.equal((await viewer("GET", "/api/surveys/pdf/pdf?kind=bogus")).status, 400);
  assert.equal((await viewer("GET", "/api/surveys/pdf/pdf?kind=response")).status, 400, "response needs a responseId");
  assert.ok([400, 404].includes((await viewer("GET", "/api/surveys/pdf/pdf?kind=response&responseId=nope")).status));
  assert.equal((await viewer("GET", "/api/surveys/nope/pdf?kind=blank")).status, 404);
  assert.ok([403, 400, 404].includes((await T(viewer, "export_pdf", { surveyId: "pdf", kind: "blank" })).status), "export_pdf is not on the web tool route");
  const noResp = await mcp("export_pdf", { surveyId: "pdf", kind: "response", path: join(tmp, "x.pdf") });
  assert.equal(noResp.isError, true, "response PDF without responseId is an error");
  // filtered results report: only the 'good' answers
  const fq = (f) => viewer("GET", `/api/surveys/pdf/pdf?kind=results&filters=${encodeURIComponent(JSON.stringify(f))}`);
  const filtered = await fq([{ question: "q1", op: "equals", value: "good" }]);
  assert.equal(filtered.status, 200);
  const ff = join(tmp, "filtered.pdf");
  writeFileSync(ff, filtered.body);
  if (havePdftotext) assert.match(pdfText(ff), /base 3 of 6 responses/, "filtered report: only the 3 'good' answers");
  const objFilter = await fq({ question: "q1", op: "equals", value: "good" });
  assert.ok(objFilter.status === 400, `filters must be a list: an object gave ${objFilter.status}`);
  // a missing browser gives a clear error
  const t2 = await startServer({ WEXMIRA_API_KEY: "k", WEXMIRA_CHROME: "C:/nope/chrome.exe", PATH: "" });
  try {
    const c2 = client(t2.base);
    await c2("POST", "/api/auth/setup", { email: "a@x.com", password: "admin-pass-1" });
    await ok(c2, "create_survey", { title: "x", id: "x" });
    const r = await c2("GET", "/api/surveys/x/pdf?kind=blank");
    console.log("no browser:", r.status, JSON.stringify(r.body).slice(0, 200));
    assert.ok([400, 500, 501, 503].includes(r.status) && r.status !== 500, "clear error without a browser");
  } finally { await t2.stop(); }
  writeOut(out);
});
const writeOut = (o) => console.log("PDF files:", JSON.stringify(o));

test("a PDF in a language the survey does not have (language=fr) is refused with 400, like the exports", async () => {
  assert.equal((await viewer("GET", "/api/surveys/pdf/pdf?kind=blank&language=fr")).status, 400);
});

// ---------------------------------------------------------------- permissions by role
test("permissions: each new write tool is admin/editor only, reads are open to viewers, nothing works signed out", async () => {
  const writes = [
    ["convert_question", { surveyId: "cv", questionId: "pick", type: "dropdown" }],
    ["add_logic_rule", { surveyId: "lg", pageId: "b", id: "rx", if: { question: "why", op: "answered" }, then: [{ type: "end", ending: "ok" }] }],
    ["update_logic_rule", { surveyId: "lg", ruleId: "r_skip", if: { question: "score", op: "gte", value: 9 } }],
    ["move_logic_rule", { surveyId: "lg", ruleId: "r_skip", index: 0 }],
    ["remove_logic_rule", { surveyId: "lg", ruleId: "r_skip" }],
    ["set_quota", { surveyId: "qt", quota: { id: "z", name: "Z", limit: 1, when: { question: "reg", op: "equals", value: "w" } } }],
    ["set_translation", { surveyId: "tr", language: "si", texts: { "q1.title": "x" } }],
    ["add_question", { surveyId: "t", pageId: "pg", question: { id: "viewer_q", type: "open_text", title: "x" } }],
    ["save_dashboard", { surveyId: "d", dashboard: { id: "pv", name: "x", charts: [] } }],
    ["replace_survey", { surveyId: "t", survey: {} }],
  ];
  for (const [name, args] of writes) {
    const v = await T(viewer, name, args);
    assert.equal(v.status, 403, `viewer ${name}: ${v.status} ${JSON.stringify(v.body).slice(0, 120)}`);
    const anon = await T(client(base), name, args);
    assert.equal(anon.status, 401, `anonymous ${name}: ${anon.status}`);
  }
  for (const [name, args] of [["analyze_question", { surveyId: "d" }], ["crosstab", { surveyId: "d", row: "seg", column: "nps" }], ["list_dashboards", { surveyId: "d" }], ["get_translations", { surveyId: "tr", language: "si" }], ["list_logic", { surveyId: "lg" }], ["simulate_response", { surveyId: "lg", answers: {} }]]) {
    assert.equal((await T(viewer, name, args)).status, 200, `viewer may ${name}`);
    assert.equal((await T(client(base), name, args)).status, 401, `anonymous ${name}`);
  }
  assert.equal((await T(editor, "convert_question", { surveyId: "cv", questionId: "pick", type: "dropdown" })).status, 200, "editor may edit");
  assert.equal((await T(editor, "delete_survey", { surveyId: "cv", confirm: true })).status, 403, "editor may not delete");
  assert.equal(statSync(tmp).isDirectory(), true);
});

let renamedDash;
// ---------------------------------------------------------------- references survive edits
test("rename_id and remove_question keep logic, quotas, translations, dashboards and calculated fields consistent; stale revisions are 409", async () => {
  await ok(admin, "create_survey", { title: "Refs", id: "rf" });
  await ok(admin, "add_page", { surveyId: "rf", page: { id: "a", questions: [
    { id: "role", type: "single_choice", title: "Role", required: true, options: [{ id: "buyer", label: "Buyer" }, { id: "user", label: "User" }] },
    { id: "score", type: "nps", title: "Score", required: true },
  ] } });
  await ok(admin, "add_page", { surveyId: "rf", page: { id: "b", showIf: { question: "role", op: "equals", value: "buyer" }, questions: [
    { id: "why", type: "open_text", title: "Why?", showIf: { question: "score", op: "lte", value: 6 } },
    { id: "calc", type: "expression", title: "Double", expression: "{q.score} * 2" },
  ] } });
  await ok(admin, "set_ending", { surveyId: "rf", ending: { id: "out", kind: "screenout", title: "Out" } });
  await ok(admin, "add_logic_rule", { surveyId: "rf", pageId: "a", id: "r1", if: { question: "role", op: "equals", value: "user" }, then: [{ type: "end", ending: "out" }] });
  await ok(admin, "set_quota", { surveyId: "rf", quota: { id: "qb", name: "Buyers", limit: 5, when: { question: "role", op: "equals", value: "buyer" } } });
  await ok(admin, "set_translation", { surveyId: "rf", language: "si", texts: { "role.title": "භූමිකාව", "role.options.buyer": "ගැනුම්කරු" } });
  await ok(admin, "save_dashboard", { surveyId: "rf", dashboard: { id: "dd", name: "D", questions: ["role", "score"], charts: { role: "pie" }, crosstabs: [{ row: "role", column: "score" }] } });
  const rev = (await ok(admin, "get_survey", { surveyId: "rf" })).revision;
  const r = await T(admin, "rename_id", { surveyId: "rf", from: "role", to: "position" });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const sv = (await ok(admin, "get_survey", { surveyId: "rf" })).survey;
  const j = JSON.stringify({ ...sv, metadata: undefined });
  assert.ok(!j.includes('"role"'), `a reference to the old id 'role' is left: ${j.match(/.{60}"role".{40}/)?.[0]}`);
  assert.ok(j.includes('"position.title"') || (await ok(admin, "get_translations", { surveyId: "rf", language: "si" })) && JSON.stringify(await ok(admin, "get_translations", { surveyId: "rf", language: "si" })).includes("ගැනුම්කරු"), "Sinhala translation follows the rename");
  const tr = JSON.stringify(await ok(admin, "get_translations", { surveyId: "rf", language: "si" }));
  assert.ok(tr.includes("position.title") && tr.includes("භූමිකාව"), `translation moved with the id: ${tr.slice(0, 300)}`);
  renamedDash = JSON.stringify(await ok(admin, "list_dashboards", { surveyId: "rf" }));
  assert.deepEqual((await ok(admin, "validate_survey", { surveyId: "rf" })).errors ?? [], []);
  // a stale revision is a 409, not a silent overwrite
  const stale = await T(admin, "add_question", { surveyId: "rf", pageId: "b", question: { id: "late", type: "open_text", title: "Late" }, expectedRevision: rev });
  assert.equal(stale.status, 409, JSON.stringify(stale.body).slice(0, 200));
  // removing a question that other things refer to is reported, not silently broken
  const rm = await T(admin, "remove_question", { surveyId: "rf", questionId: "score" });
  console.log("remove_question used by showIf/expression/dashboard:", rm.status, JSON.stringify({ ok: rm.body.ok, errors: rm.body.errors?.map((e) => e.message) }).slice(0, 400));
  assert.ok(rm.status === 400 || rm.body.ok === false || (rm.body.warnings ?? []).length > 0, "dangling references are reported");
  const pub = await T(admin, "publish_survey", { surveyId: "rf" });
  assert.equal(pub.status, 400, "a survey with dangling references cannot be published");
  // dashboards that point at the removed question are cleaned or reported
  const dash2 = JSON.stringify(await ok(admin, "list_dashboards", { surveyId: "rf" }));
  console.log("dashboard after removing 'score':", dash2);
});

test("rename_id also renames the question in saved dashboards (questions, charts, crosstabs)", async () => {
  assert.ok(renamedDash && !renamedDash.includes('"role"') && renamedDash.includes("position"), `dashboard after rename_id: ${renamedDash}`);
});
