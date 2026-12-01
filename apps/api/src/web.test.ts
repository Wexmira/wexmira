import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Store } from "@wexmira/db";
import { createApp } from "./app.js";

const store = await Store.open(":memory:");
const webDir = mkdtempSync(join(tmpdir(), "wx-web-"));
mkdirSync(join(webDir, "assets"));
writeFileSync(join(webDir, "index.html"), "<!doctype html><div id=root></div>");
writeFileSync(join(webDir, "assets", "app.js"), "console.log(1)");
const app = createApp({ store, apiKey: "k-test", webDir });
let base = "";

before(async () => {
  await new Promise<void>((r) => app.listen(0, r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(async () => {
  app.close();
  await store.close();
  rmSync(webDir, { recursive: true, force: true });
});

/** A tiny browser: keeps the session cookie and sends JSON. */
function browser() {
  let cookie = "";
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!.endsWith("=") ? "" : set.split(";")[0]!;
    const type = r.headers.get("content-type") ?? "";
    const data: any = type.includes("json") ? await r.json() : await r.text();
    return { status: r.status, body: data, headers: r.headers };
  };
}

const admin = browser();
const editor = browser();
const viewer = browser();

test("first visit: setup creates the admin and signs in; setup is then closed", async () => {
  const first = (await admin("GET", "/api/auth/state")).body;
  assert.deepEqual({ setupNeeded: first.setupNeeded, user: first.user }, { setupNeeded: true, user: null });
  assert.equal(first.instance["general.name"], "Wexmira", "public settings (name, branding) come with the state");
  assert.equal((await admin("GET", "/api/users")).status, 401);
  const r = await admin("POST", "/api/auth/setup", { email: "Owner@Example.com", name: "Owner", password: "owner-password" });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict/);
  assert.equal(r.body.user.role, "admin");
  const state = (await admin("GET", "/api/auth/state")).body;
  assert.equal(state.setupNeeded, false);
  assert.equal(state.user.email, "owner@example.com");
  assert.equal((await browser()("POST", "/api/auth/setup", { email: "x@example.com", password: "something-long" })).status, 409);
});

test("admins manage users; roles are enforced", async () => {
  for (const [email, role] of [["ed@example.com", "editor"], ["vi@example.com", "viewer"]]) {
    assert.equal((await admin("POST", "/api/users", { email, role, password: "password-123" })).status, 201);
  }
  assert.equal((await admin("POST", "/api/users", { email: "z@example.com", role: "boss", password: "password-123" })).status, 400);
  assert.equal((await editor("POST", "/api/auth/login", { email: "ed@example.com", password: "nope-nope" })).status, 401);
  assert.equal((await editor("POST", "/api/auth/login", { email: "ED@example.com", password: "password-123" })).status, 200);
  assert.equal((await viewer("POST", "/api/auth/login", { email: "vi@example.com", password: "password-123" })).status, 200);
  assert.equal((await editor("GET", "/api/users")).status, 403);
  const users = (await admin("GET", "/api/users")).body as { id: string; email: string; role: string }[];
  assert.deepEqual(users.map((u) => u.role), ["admin", "editor", "viewer"]);
  assert.ok(!("passwordHash" in users[0]!) && !JSON.stringify(users).includes("scrypt"));
  const me = users[0]!;
  assert.equal((await admin("DELETE", `/api/users/${me.id}`)).status, 400, "no deleting yourself");
  assert.equal((await admin("PATCH", `/api/users/${me.id}`, { role: "viewer" })).status, 409, "last admin stays admin");
});

test("the UI runs the MCP tool handlers: viewers read, editors edit, admins delete", async () => {
  const created = await editor("POST", "/api/tools/create_survey", { title: "Web survey", id: "web" });
  assert.equal(created.status, 200);
  assert.equal(created.body.id, "web");
  assert.match(created.body.outline, /web/i);
  const added = await editor("POST", "/api/tools/add_page", { surveyId: "web", page: { id: "p2", questions: [{ id: "nps", type: "nps", title: "Recommend?" }] } });
  assert.equal(added.status, 200);
  assert.equal(added.body.revision, 2);

  assert.equal((await viewer("POST", "/api/tools/get_survey", { surveyId: "web" })).body.revision, 2);
  const denied = await viewer("POST", "/api/tools/update_question", { surveyId: "web", questionId: "nps", patch: { title: "x" } });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /editor role/);

  const bad = await editor("POST", "/api/tools/add_question", { surveyId: "web", pageId: "p2", question: { id: "x", type: "nope" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "Invalid arguments");
  const conflict = await editor("POST", "/api/tools/update_question", { surveyId: "web", questionId: "nps", patch: { title: "Again?" }, expectedRevision: 1 });
  assert.equal(conflict.status, 409);
  const op = await editor("POST", "/api/tools/remove_page", { surveyId: "web", pageId: "nope" });
  assert.equal(op.status, 400);
  assert.match(op.body.error, /nope/);

  assert.equal((await editor("POST", "/api/tools/export_responses", { surveyId: "web", format: "csv" })).status, 403, "file exports are MCP-only");
  assert.equal((await editor("POST", "/api/tools/delete_survey", { surveyId: "web", confirm: true })).status, 403);
  const tools = (await viewer("GET", "/api/tools")).body as { name: string; allowed: boolean }[];
  assert.equal(tools.find((t) => t.name === "list_surveys")!.allowed, true);
  assert.equal(tools.find((t) => t.name === "add_page")!.allowed, false);

  const audit = await store.db.selectFrom("audit_log").select(["actor", "action"]).where("action", "=", "create_survey").execute();
  assert.deepEqual(audit.map((a) => ({ ...a })), [{ actor: "web:ed@example.com", action: "create_survey" }]);
  assert.equal((await admin("POST", "/api/tools/delete_survey", { surveyId: "web", confirm: true })).status, 200);
});

test("CSRF guard: cookie writes must be JSON from the same origin", async () => {
  const form = await editor("POST", "/api/tools/create_survey", undefined, { "content-type": "application/x-www-form-urlencoded" });
  assert.equal(form.status, 415);
  const cross = await editor("POST", "/api/tools/create_survey", { title: "X" }, { origin: "https://evil.example" });
  assert.equal(cross.status, 403);
});

test("bad encodings and odd headers are 4xx, not 500 (QA bugs 2-4)", async () => {
  const bad = browser();
  assert.equal((await bad("GET", "/api/surveys", undefined, { cookie: "wx_session=%E0%A4%A" })).status, 401, "malformed cookie = not signed in");
  assert.equal((await bad("GET", "/api/auth/state", undefined, { cookie: "wx_session=%E0%A4%A" })).body.user, null);
  assert.equal((await editor("GET", "/api/surveys/%E0%A4%A")).status, 400);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  assert.equal((await editor("POST", "/api/tools/list_surveys", {}, { origin: "null" })).status, 403);
  assert.equal((await editor("POST", "/api/tools/list_surveys", {}, { origin: "not a url" })).status, 403);
});

test("a body over 1 MB is refused with 413 and the connection keeps working (QA bug 5)", async () => {
  const { request, Agent } = await import("node:http");
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const call = (method: string, path: string, data?: string) =>
    new Promise<number>((ok, fail) => {
      const r = request(`${base}${path}`, { method, agent, headers: { authorization: "Bearer k-test", "content-type": "application/json" }, timeout: 5000 }, (res) => {
        res.resume();
        res.on("end", () => ok(res.statusCode!));
      });
      r.on("timeout", () => r.destroy(new Error(`${method} ${path} hung`)));
      r.on("error", fail);
      r.end(data);
    });
  try {
    assert.equal(await call("POST", "/api/tools/create_survey", JSON.stringify({ title: "x".repeat(2_000_000) })), 413);
    for (let i = 0; i < 4; i++) assert.equal(await call("GET", "/api/surveys"), 200, `request ${i} after the 413`);
  } finally {
    agent.destroy();
  }
});

test("user fields are type-checked and length-limited (QA bugs 6-7)", async () => {
  const u = (await admin("POST", "/api/users", { email: "strict@example.com", role: "viewer", password: "password-123" })).body;
  assert.equal((await admin("PATCH", `/api/users/${u.id}`, { disabled: "false" })).status, 400);
  assert.equal((await admin("PATCH", `/api/users/${u.id}`, { name: 42 })).status, 400);
  assert.equal((await admin("PATCH", `/api/users/${u.id}`, { password: ["password-123"] })).status, 400);
  assert.equal((await admin("POST", "/api/users", { email: "n@example.com", role: "viewer", password: "password-123", name: { x: 1 } })).status, 400);
  assert.equal((await admin("PATCH", `/api/users/${u.id}`, { name: null })).status, 200);
  const users = (await admin("GET", "/api/users")).body as { email: string; disabled: boolean }[];
  assert.equal(users.find((x) => x.email === "strict@example.com")!.disabled, false);
  assert.equal((await admin("POST", "/api/users", { email: "a".repeat(250) + "@x.com", role: "viewer", password: "password-123" })).status, 400);
  assert.equal((await admin("POST", "/api/users", { email: "n1@example.com", role: "viewer", password: "password-123", name: "n".repeat(201) })).status, 400);
  assert.equal((await admin("POST", "/api/users", { email: "n2@example.com", role: "viewer", password: "p".repeat(257) })).status, 400);
  assert.equal((await admin("POST", "/api/users", { email: "n3@example.com", role: "viewer", password: "p".repeat(256), name: "n".repeat(200) })).status, 201);
  assert.equal((await browser()("POST", "/api/auth/login", { email: "n3@example.com", password: "p".repeat(100_000) })).status, 401);
  assert.equal((await editor("POST", "/api/tools/create_survey", { title: "t".repeat(1001) })).status, 400);
  assert.equal((await editor("PATCH", "/api/me", { name: 5 })).status, 400);
});

test("sign-in limit counts per account, so one person's typos don't lock out others on the same address (QA bug 9)", async () => {
  await admin("POST", "/api/users", { email: "typo@example.com", role: "viewer", password: "password-123" });
  await admin("POST", "/api/users", { email: "other@example.com", role: "viewer", password: "password-123" });
  const typo = browser();
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await typo("POST", "/api/auth/login", { email: "typo@example.com", password: `bad-${i}` })).status;
  assert.equal(last, 429);
  assert.equal((await typo("POST", "/api/auth/login", { email: "TYPO@example.com", password: "password-123" })).status, 429, "the locked account stays locked, whatever the case");
  assert.equal((await browser()("POST", "/api/auth/login", { email: "other@example.com", password: "password-123" })).status, 200, "others on the same address can still sign in");
});

test("password change, disabled users and sign-out end sessions", async () => {
  assert.equal((await viewer("PATCH", "/api/me", { password: "new-password-1", currentPassword: "wrong" })).status, 403);
  assert.equal((await viewer("PATCH", "/api/me", { password: "new-password-1", currentPassword: "password-123" })).status, 200);
  assert.equal((await viewer("GET", "/api/tools")).status, 200, "the changed password started a fresh session");
  const ed = ((await admin("GET", "/api/users")).body as { id: string; email: string }[]).find((u) => u.email === "ed@example.com")!;
  await admin("PATCH", `/api/users/${ed.id}`, { disabled: true });
  assert.equal((await editor("GET", "/api/tools")).status, 401);
  await viewer("POST", "/api/auth/logout");
  assert.equal((await viewer("GET", "/api/tools")).status, 401);
});

test("the API key still works and the web app is served with client-side routes", async () => {
  const r = await fetch(`${base}/api/surveys`, { headers: { authorization: "Bearer k-test" } });
  assert.equal(r.status, 200);
  assert.equal((await fetch(`${base}/api/surveys`, { headers: { authorization: "Bearer wrong" } })).status, 401);
  const page = await fetch(`${base}/surveys/abc`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id=root/);
  assert.match(page.headers.get("content-security-policy")!, /default-src 'self'/);
  assert.equal((await fetch(`${base}/assets/app.js`)).headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal((await fetch(`${base}/../package.json`)).status, 200, "path traversal falls back to index.html");
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});
