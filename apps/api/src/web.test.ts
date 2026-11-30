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
  assert.deepEqual((await admin("GET", "/api/auth/state")).body, { setupNeeded: true, user: null });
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
