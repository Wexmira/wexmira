/**
 * QA: web API against the real server (temp SQLite): auth, roles incl. direct API access by a viewer,
 * user management, account, session expiry, bad input, Unicode, CSRF. Includes regression tests for the bugs in
 * qa/out/web-ui-bugs.md (fixed 1 Dec 2026).
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-api.test.mjs  (after npm run build)
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { client, startServer } from "./qa-helpers.mjs";

let s;
let base;
const admin = () => admin.c;
before(async () => {
  s = await startServer({ WEXMIRA_API_KEY: "qa-key" });
  base = s.base;
  admin.c = client(base);
});
after(() => s.stop());

const mk = async (email, role, name) => {
  const r = await fetch(base + "/api/users", { method: "POST", headers: { authorization: "Bearer qa-key", "content-type": "application/json" }, body: JSON.stringify({ email, role, password: "password-123", name }) });
  assert.equal(r.status, 201, `create ${email}`);
  return r.json();
};
let adminN = 0;
const freshAdmin = async () => {
  const email = `fresh-admin-${++adminN}@x.com`;
  await mk(email, "admin");
  return (await login(email)).c;
};
const login = async (email, password = "password-123") => {
  const c = client(base);
  const r = await c("POST", "/api/auth/login", { email, password });
  return { c, r };
};

test("setup: validation, once only, Sinhala name stored as-is", async () => {
  const c = admin.c;
  const first = (await c("GET", "/api/auth/state")).body;
  assert.deepEqual({ setupNeeded: first.setupNeeded, user: first.user }, { setupNeeded: true, user: null });
  assert.equal(first.instance["general.name"], "Wexmira", "public settings (name, branding) come with the state");
  assert.equal((await c("POST", "/api/auth/setup", { email: "a@x.com", password: "short" })).status, 400);
  assert.equal((await c("POST", "/api/auth/setup", { email: "notanemail", password: "long-enough-1" })).status, 400);
  assert.equal((await c("POST", "/api/auth/setup", {})).status, 400);
  assert.equal((await c("POST", "/api/auth/setup", [])).status, 400);
  assert.equal((await c("POST", "/api/auth/setup", "{bad")).status, 400);
  const ok = await c("POST", "/api/auth/setup", { email: "Admin@Example.com", name: "දිනුක <b>x</b>", password: "admin-pass-1" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.name, "දිනුක <b>x</b>");
  assert.equal((await client(base)("POST", "/api/auth/setup", { email: "b@x.com", password: "admin-pass-1" })).status, 409);
});

test("sign-in: wrong password and unknown email look the same; email is trimmed and case-insensitive; sign-out kills the cookie", async () => {
  const a = await login("admin@example.com", "nope");
  const b = await login("ghost@example.com", "nope");
  assert.equal(a.r.status, 401);
  assert.deepEqual(a.r.body, b.r.body);
  assert.equal((await login(" ADMIN@example.com ", "admin-pass-1")).r.status, 200);
  assert.equal((await client(base)("POST", "/api/auth/login", { email: "admin@example.com", password: 123 })).status, 400);
  const { c } = await login("admin@example.com", "admin-pass-1");
  assert.equal((await c("GET", "/api/surveys")).status, 200);
  const cookie = c.cookie();
  assert.equal((await c("POST", "/api/auth/logout", {})).status, 200);
  assert.equal((await c("GET", "/api/surveys")).status, 401);
  c.setCookie(cookie); // the old cookie must be dead on the server, not only deleted in the browser
  assert.equal((await c("GET", "/api/surveys")).status, 401);
});

test("anonymous callers get 401 on every admin route", async () => {
  const anon = client(base);
  for (const [m, p] of [["GET", "/api/tools"], ["GET", "/api/surveys"], ["GET", "/api/surveys/x"], ["GET", "/api/surveys/x/export"], ["GET", "/api/surveys/x/responses"], ["GET", "/api/users"], ["POST", "/api/users"], ["PATCH", "/api/me"], ["POST", "/api/tools/list_surveys"]]) {
    assert.equal((await anon(m, p, m === "GET" ? undefined : {})).status, 401, `${m} ${p}`);
  }
});

test("roles: viewer reads only (UI buttons and direct API calls), editor designs, admin does the rest", async () => {
  await mk("ed@x.com", "editor", "Ed");
  await mk("vi@x.com", "viewer", "Vi");
  const { c: ed } = await login("ed@x.com");
  const { c: vi } = await login("vi@x.com");
  const { c: ad } = await login("admin@example.com", "admin-pass-1");

  assert.equal((await ed("POST", "/api/tools/create_survey", { title: "Roles", id: "roles" })).status, 200);
  assert.equal((await ed("POST", "/api/tools/add_page", { surveyId: "roles", page: { id: "p2", questions: [{ id: "q1", type: "open_text", title: "Name?" }] } })).status, 200);

  // viewer: every read ok, every write refused with 403 (not 401, not 500)
  for (const t of ["list_surveys", "get_survey", "list_logic", "list_quotas", "validate_survey"]) {
    const r = await vi("POST", `/api/tools/${t}`, { surveyId: "roles" });
    assert.ok(r.status === 200, `viewer ${t} -> ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
  }
  const tools = (await vi("GET", "/api/tools")).body;
  for (const t of tools.filter((t) => !t.readOnly && t.role !== null)) {
    const r = await vi("POST", `/api/tools/${t.name}`, { surveyId: "roles", confirm: true });
    assert.equal(r.status, 403, `viewer must not run ${t.name}`);
    assert.equal(t.allowed, false);
  }
  assert.equal((await vi("POST", "/api/tools/update_question", { surveyId: "roles", questionId: "q1", patch: { title: "hacked" } })).status, 403);
  assert.match(JSON.stringify((await ed("POST", "/api/tools/get_survey", { surveyId: "roles" })).body), /Name\?/);
  for (const [m, p, b] of [["GET", "/api/users"], ["POST", "/api/users", { email: "n@x.com", role: "admin", password: "password-123" }], ["PATCH", "/api/users/zzz", { role: "admin" }], ["DELETE", "/api/users/zzz"]]) {
    assert.equal((await vi(m, p, b)).status, 403, `viewer ${m} ${p}`);
    assert.equal((await ed(m, p, b)).status, 403, `editor ${m} ${p}`);
  }
  // editor cannot do admin tools
  for (const t of ["delete_survey", "add_mail_account", "test_mail_account", "process_email_queue", "suppress_email"]) assert.equal((await ed("POST", `/api/tools/${t}`, { surveyId: "roles", confirm: true })).status, 403, t);
  assert.equal((await ed("POST", "/api/tools/export_responses", { surveyId: "roles", format: "csv" })).status, 403);
  // editor publishes; viewer may download exports and read responses, editor may delete responses
  assert.equal((await ed("POST", "/api/tools/publish_survey", { surveyId: "roles" })).status, 200);
  assert.equal((await vi("GET", "/api/surveys/roles/export?format=csv")).status, 200);
  assert.equal((await vi("GET", "/api/surveys/roles/export?format=xlsx")).status, 200);
  assert.equal((await vi("GET", "/api/surveys/roles/export?format=sav")).status, 200);
  assert.equal((await vi("GET", "/api/surveys/roles/export?format=zip")).status, 400);
  assert.equal((await vi("POST", "/api/tools/delete_response", { surveyId: "roles", responseId: "x" })).status, 403);
  // admin deletes (needs confirm)
  assert.equal((await ad("POST", "/api/tools/delete_survey", { surveyId: "roles" })).status, 400);
  assert.equal((await ad("POST", "/api/tools/delete_survey", { surveyId: "roles", confirm: true })).status, 200);
  assert.equal((await ad("POST", "/api/tools/get_survey", { surveyId: "roles" })).status, 404);
});

test("role change takes effect on the live session at once", async () => {
  const u = await mk("promo@x.com", "viewer");
  const { c } = await login("promo@x.com");
  assert.equal((await c("POST", "/api/tools/create_survey", { title: "x", id: "promo1" })).status, 403);
  const { c: ad } = await login("admin@example.com", "admin-pass-1");
  assert.equal((await ad("PATCH", `/api/users/${u.id}`, { role: "editor" })).status, 200);
  assert.equal((await c("POST", "/api/tools/create_survey", { title: "x", id: "promo1" })).status, 200);
  await ad("PATCH", `/api/users/${u.id}`, { role: "viewer" });
  assert.equal((await c("POST", "/api/tools/create_survey", { title: "y", id: "promo2" })).status, 403);
});

test("user management: duplicates, last-admin guard, disable, reset password, delete", async () => {
  const { c: ad } = await login("admin@example.com", "admin-pass-1");
  const me = (await ad("GET", "/api/auth/state")).body.user;
  assert.equal((await ad("POST", "/api/users", { email: "ED@x.com", role: "editor", password: "password-123" })).status, 409);
  assert.equal((await ad("POST", "/api/users", { email: "z@x.com", role: "boss", password: "password-123" })).status, 400);
  assert.equal((await ad("PATCH", `/api/users/${me.id}`, { role: "editor" })).status, 409);
  assert.equal((await ad("PATCH", `/api/users/${me.id}`, { disabled: true })).status, 409);
  assert.equal((await ad("DELETE", `/api/users/${me.id}`)).status, 400);
  assert.equal((await ad("PATCH", "/api/users/nope", { role: "viewer" })).status, 404);

  // a second admin: then the first can be demoted, and the second becomes the last
  const second = await mk("admin2@x.com", "admin");
  assert.equal((await ad("PATCH", `/api/users/${me.id}`, { role: "editor" })).status, 200);
  const { c: ad2 } = await login("admin2@x.com");
  assert.equal((await ad2("PATCH", `/api/users/${second.id}`, { disabled: true })).status, 409);
  assert.equal((await ad2("PATCH", `/api/users/${second.id}`, { role: "viewer" })).status, 409);
  assert.equal((await ad2("DELETE", `/api/users/${me.id}`)).status, 200, "deleting a non-admin is fine");
  assert.equal((await ad("GET", "/api/surveys")).status, 401, "a deleted user's session is gone");

  // disable / enable / reset password
  const t = await mk("target@x.com", "editor");
  const { c: tc } = await login("target@x.com");
  assert.equal((await tc("GET", "/api/surveys")).status, 200);
  await ad2("PATCH", `/api/users/${t.id}`, { disabled: true });
  assert.equal((await tc("GET", "/api/surveys")).status, 401, "disabled user is signed out");
  assert.equal((await login("target@x.com")).r.status, 401, "disabled user can't sign in");
  await ad2("PATCH", `/api/users/${t.id}`, { disabled: false });
  assert.equal((await login("target@x.com")).r.status, 200);
  const { c: tc2 } = await login("target@x.com");
  assert.equal((await ad2("PATCH", `/api/users/${t.id}`, { password: "x" })).status, 400);
  assert.equal((await ad2("PATCH", `/api/users/${t.id}`, { password: "reset-pass-9" })).status, 200);
  assert.equal((await tc2("GET", "/api/surveys")).status, 401, "reset signs out");
  assert.equal((await login("target@x.com")).r.status, 401);
  assert.equal((await login("target@x.com", "reset-pass-9")).r.status, 200);
  assert.equal((await ad2("DELETE", `/api/users/${t.id}`)).status, 200);
  assert.equal((await login("target@x.com", "reset-pass-9")).r.status, 401);
  const list = (await ad2("GET", "/api/users")).body;
  assert.ok(list.every((u) => !("passwordHash" in u) && !("password_hash" in u)));
});

test("account: name, password change needs the current password, email/role can't be self-edited", async () => {
  await mk("acct@x.com", "viewer", "Acct");
  const { c } = await login("acct@x.com");
  assert.equal((await c("PATCH", "/api/me", { name: "Sinhala සිංහල 🙂" })).body.user.name, "Sinhala සිංහල 🙂");
  assert.equal((await c("PATCH", "/api/me", { password: "new-pass-123", currentPassword: "wrong" })).status, 403);
  assert.equal((await c("PATCH", "/api/me", { password: "new-pass-123" })).status, 403, "missing current password");
  assert.equal((await c("PATCH", "/api/me", { password: "x", currentPassword: "password-123" })).status, 400);
  const other = (await login("acct@x.com")).c; // second session
  assert.equal((await c("PATCH", "/api/me", { password: "new-pass-123", currentPassword: "password-123" })).status, 200);
  assert.equal((await c("GET", "/api/surveys")).status, 200, "this session continues");
  assert.equal((await other("GET", "/api/surveys")).status, 401, "other sessions end");
  assert.equal((await login("acct@x.com")).r.status, 401);
  assert.equal((await login("acct@x.com", "new-pass-123")).r.status, 200);
  const r = await c("PATCH", "/api/me", { email: "evil@x.com", role: "admin" });
  assert.equal(r.body.user.email, "acct@x.com");
  assert.equal(r.body.user.role, "viewer");
  assert.equal((await client(base)("PATCH", "/api/me", { name: "x" })).status, 401);
});

test("session expiry: an expired session is refused and a signed-in user is not kept forever", async () => {
  await mk("exp@x.com", "viewer");
  const { c } = await login("exp@x.com");
  assert.equal((await c("GET", "/api/surveys")).status, 200);
  const db = new DatabaseSync(join(s.dir, "qa.db"));
  db.exec("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE user_id = (SELECT id FROM users WHERE email='exp@x.com')");
  db.close();
  assert.equal((await c("GET", "/api/surveys")).status, 401);
  assert.equal((await c("GET", "/api/auth/state")).body.user, null);
  const sc = (await client(base)("POST", "/api/auth/login", { email: "exp@x.com", password: "password-123" })).headers.get("set-cookie");
  assert.match(sc, /Max-Age=604800/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /SameSite=Strict/);
});

test("a tampered cookie is just 'not signed in'", async () => {
  const c = client(base);
  c.setCookie("wx_session=not-a-token");
  assert.equal((await c("GET", "/api/surveys")).status, 401);
});

test("a cookie with malformed percent-encoding must be 401, not 500", async () => {
  const c = client(base);
  c.setCookie("wx_session=%E0%A4%A");
  assert.equal((await c("GET", "/api/surveys")).status, 401, "malformed percent-encoding in the cookie must not 500");
});

test("bad input, long text, special characters and Unicode survive the tool endpoint", async () => {
  const ad = await freshAdmin();
  const title = "සමීක්ෂණය 🙂 <script>alert(1)</script> \"q\" 'a' & ; -- ' OR 1=1 --";
  const r = await ad("POST", "/api/tools/create_survey", { title, id: "uni" });
  assert.equal(r.status, 200);
  assert.equal(r.body.title, title);
  assert.equal((await ad("POST", "/api/tools/get_survey", { surveyId: "uni" })).body.survey.title ?? title, title);
  assert.equal((await ad("POST", "/api/tools/create_survey", { title: "" })).status, 400);
  assert.equal((await ad("POST", "/api/tools/create_survey", { title: "t", id: "../../etc" })).status, 400);
  assert.equal((await ad("POST", "/api/tools/create_survey", { title: "dup", id: "uni" })).status, 409);
  assert.equal((await ad("POST", "/api/tools/create_survey", "[1,2]")).status, 400);
  assert.equal((await ad("POST", "/api/tools/create_survey", "{bad")).status, 400);
  assert.equal((await ad("POST", "/api/tools/__proto__", {})).status, 404);
  const dup = await ad("POST", "/api/tools/duplicate_survey", { surveyId: "uni" });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.title, `${title} (copy)`);
  const ex = await ad("POST", "/api/tools/add_page", { surveyId: "uni", page: { id: "p2", questions: [{ id: "q", type: "open_text", title: "ස".repeat(5000) }] } });
  assert.equal(ex.status, 200);
});

test("after a 413 (body over 1 MB) the next requests on the same connection must not hang", async () => {
  const ad = await freshAdmin();
  assert.equal((await ad("POST", "/api/tools/create_survey", { title: "x".repeat(2_000_000) })).status, 413);
  for (let i = 0; i < 4; i++) assert.equal((await ad("GET", "/api/surveys")).status, 200, `request ${i} after the 413`); // one of these hangs ~15 s (client timeout)
});

test("same-origin guard", async () => {
  const ad = await freshAdmin();
  assert.equal((await ad("POST", "/api/tools/list_surveys", {}, { origin: "http://evil.example" })).status, 403);
  assert.equal((await ad("POST", "/api/tools/list_surveys", {}, { origin: new URL(base).origin })).status, 200);
  assert.equal((await ad("POST", "/api/tools/list_surveys", undefined, { "content-type": "text/plain" })).status, 415);
  assert.equal((await client(base)("POST", "/api/auth/login", { email: "x@x.com", password: "y" }, { origin: "http://evil.example" })).status, 403);
});

test("'Origin: null' (sandboxed iframe / file://) must be refused with 403, not 500", async () => {
  const ad = await freshAdmin();
  assert.equal((await ad("POST", "/api/tools/list_surveys", {}, { origin: "null" })).status, 403);
});

test("malformed percent-encoding in a URL must be 400/404, not 500", async () => {
  const ad = await freshAdmin();
  assert.ok((await ad("GET", "/api/surveys/%E0%A4%A")).status < 500);
  assert.ok((await fetch(`${base}/%E0%A4%A`)).status < 500);
});

test("PATCH /api/users/:id with disabled:'false' (string) must not disable the user", async () => {
  const ad = await freshAdmin();
  const u = await mk("strict@x.com", "viewer");
  const r = await ad("PATCH", `/api/users/${u.id}`, { disabled: "false" });
  assert.ok(r.status === 400 || r.body.disabled === false);
});

test("absurd lengths (1000-char name, 300-char email, 100k-char password) should be refused", async () => {
  const ad = await freshAdmin();
  assert.equal((await ad("POST", "/api/users", { email: "a".repeat(300) + "@x.com", role: "viewer", password: "password-123" })).status, 400);
  assert.equal((await ad("POST", "/api/users", { email: "n1@x.com", role: "viewer", password: "password-123", name: "n".repeat(1000) })).status, 400);
  assert.equal((await ad("POST", "/api/users", { email: "n2@x.com", role: "viewer", password: "p".repeat(100000) })).status, 400);
});

test("API key keeps working as admin; wrong key is refused; sign-in rate limit comes last (it locks this IP)", async () => {
  const key = (k, p) => fetch(base + p, { headers: { authorization: `Bearer ${k}` } }).then((r) => r.status);
  assert.equal(await key("qa-key", "/api/users"), 200);
  assert.equal(await key("wrong", "/api/users"), 401);
  const rl = client(base);
  let last;
  for (let i = 0; i < 11; i++) last = await rl("POST", "/api/auth/login", { email: "admin2@x.com", password: `bad${i}` });
  assert.equal(last.status, 429);
  assert.equal((await rl("POST", "/api/auth/login", { email: "admin2@x.com", password: "password-123" })).status, 429, "even the right password is refused while limited");
});
