/**
 * Admin dashboard API: role checks, settings (masked secrets, env overrides),
 * overview, health, audit log, database page (test connection, backup,
 * restore, copy), API keys and MCP tokens (incl. MCP over HTTP with a real
 * MCP client), the bounce webhook, and the draft/version routes.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Secrets, Store } from "@wexmira/db";
import { connectionUrl } from "./admin.js";
import { createApp } from "./app.js";

const dir = mkdtempSync(join(tmpdir(), "wx-admin-"));
const secrets = new Secrets("admin-test-secret-0123");
const store = await Store.open(join(dir, "main.db"), secrets);
const env = { WEXMIRA_SETTING_SECURITY_MAX_FAILED_LOGINS: "", WEXMIRA_BACKUP_DIR: join(dir, "backups"), WEXMIRA_DB_URL: `sqlite:${join(dir, "main.db")}` };
store.env = env;
const app = createApp({ store, secrets, env, baseUrl: "https://surveys.test" });
const example = JSON.parse(readFileSync(fileURLToPath(new URL("../../../packages/schema/examples/cx-nps.json", import.meta.url)), "utf8"));
let base = "";

before(async () => {
  await new Promise<void>((r) => app.listen(0, r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(async () => {
  app.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function browser() {
  let cookie = "";
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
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
const tool = (who: ReturnType<typeof browser>, name: string, args: Record<string, unknown> = {}) => who("POST", `/api/tools/${name}`, args);

test("setup: an admin and an editor", async () => {
  assert.equal((await admin("POST", "/api/auth/setup", { email: "admin@example.com", password: "admin-pass-1", name: "Ana" })).status, 200);
  assert.equal((await admin("POST", "/api/users", { email: "ed@example.com", password: "editor-pass-1", role: "editor" })).status, 201);
  assert.equal((await editor("POST", "/api/auth/login", { email: "ed@example.com", password: "editor-pass-1" })).status, 200);
});

test("admin routes and admin tools are refused to editors", async () => {
  for (const [m, p] of [["GET", "/api/admin/overview"], ["GET", "/api/admin/settings"], ["PATCH", "/api/admin/settings"], ["GET", "/api/admin/health"], ["GET", "/api/admin/audit"], ["GET", "/api/admin/database"], ["GET", "/api/admin/database/backup"], ["GET", "/api/admin/tokens"], ["POST", "/api/admin/tokens"]] as const) {
    assert.equal((await editor(m, p, m === "GET" ? undefined : {})).status, 403, `${m} ${p}`);
  }
  for (const t of ["get_settings", "update_settings", "system_health", "list_audit_log", "admin_overview", "test_database_connection"]) assert.equal((await tool(editor, t, {})).status, 403, t);
  assert.equal((await fetch(`${base}/api/admin/overview`)).status, 401);
});

test("settings: masked secrets, write-only, env overrides read-only, validation, public part in the auth state", async () => {
  let r = await admin("PATCH", "/api/admin/settings", { "general.name": "CX Lab", "general.brandColor": "#0b7a75", "email.bounceWebhookSecret": "bounce-secret-123" });
  assert.equal(r.status, 200);
  const byKey = new Map<string, any>(r.body.settings.map((s: any) => [s.key, s]));
  assert.deepEqual([byKey.get("email.bounceWebhookSecret").value, byKey.get("email.bounceWebhookSecret").isSet], ["••••••••", true]);
  assert.ok(!JSON.stringify((await admin("GET", "/api/admin/settings")).body).includes("bounce-secret-123"));
  assert.equal(byKey.get("general.name").updatedBy, "web:admin@example.com");
  r = await admin("PATCH", "/api/admin/settings", { "security.sessionHours": -1, "general.brandColor": "blue" });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /at least 1.*colour/);
  env.WEXMIRA_SETTING_SECURITY_MAX_FAILED_LOGINS = "5";
  r = await admin("PATCH", "/api/admin/settings", { "security.maxFailedLogins": 9 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /WEXMIRA_SETTING_SECURITY_MAX_FAILED_LOGINS/);
  const state = (await fetch(`${base}/api/auth/state`).then((x) => x.json())) as { instance: Record<string, unknown> };
  assert.equal(state.instance["general.name"], "CX Lab");
  assert.equal(state.instance["general.brandColor"], "#0b7a75");
  assert.equal(state.instance["email.bounceWebhookSecret"], undefined, "only public settings before sign-in");

  // The failed sign-in limit follows the setting (5 from the environment).
  const stranger = browser();
  for (let i = 0; i < 5; i++) assert.equal((await stranger("POST", "/api/auth/login", { email: "ed@example.com", password: "nope-nope" })).status, 401);
  assert.equal((await stranger("POST", "/api/auth/login", { email: "ed@example.com", password: "editor-pass-1" })).status, 429);
  env.WEXMIRA_SETTING_SECURITY_MAX_FAILED_LOGINS = "";
});

test("bounce webhook: needs the secret, suppresses the address", async () => {
  const hook = (secret: string, b: unknown) => fetch(`${base}/api/hooks/bounce?secret=${encodeURIComponent(secret)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  assert.equal((await hook("wrong", { email: "x@example.com" })).status, 403);
  assert.equal((await hook("bounce-secret-123", { email: "nope" })).status, 400);
  assert.equal((await hook("bounce-secret-123", { email: "Gone@Example.com", type: "complaint" })).status, 200);
  assert.equal(await store.isSuppressed("gone@example.com"), true);
  assert.equal((await store.listSuppressions())[0]!.reason, "complaint");
});

test("versions over REST: draft, publish, compare, restore live and draft, unpublish, filter responses by version", async () => {
  assert.equal((await tool(editor, "create_survey", { survey: { ...example, id: "rest" } })).status, 200);
  let r = await editor("POST", "/api/surveys/rest/publish", { note: "first" });
  assert.deepEqual([r.status, r.body.version], [200, 1]);
  const d = (await editor("GET", "/api/surveys/rest")).body;
  r = await editor("POST", "/api/surveys/rest/draft", { survey: { ...d.survey, title: "Second title" }, note: "retitle", expectedRevision: d.row.revision });
  assert.deepEqual([r.status, r.body.draftNote], [200, "retitle"]);
  r = await editor("POST", "/api/surveys/rest/draft", { note: "stale", expectedRevision: d.row.revision });
  assert.equal(r.status, 409);
  r = await editor("GET", "/api/surveys/rest/compare");
  assert.deepEqual([r.body.from, r.body.to, r.body.changes[0].fields[0].after], [1, "draft", "Second title"]);
  assert.equal((await editor("GET", "/api/surveys/rest/compare?from=abc")).status, 400);
  assert.equal((await editor("POST", "/api/surveys/rest/publish", {})).body.version, 2);

  const answer = { answers: { nps: 10, csat: 5, role: "buyer", use_case: ["reporting"] }, finished: false };
  const post = (b: unknown) => fetch(`${base}/api/public/surveys/rest/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((x) => x.json() as Promise<{ responseId: string }>);
  await post(answer);
  r = await editor("POST", "/api/surveys/rest/versions/1/restore", { target: "live", note: "rollback" });
  assert.deepEqual([r.status, r.body.publishedVersion], [200, 1]);
  assert.equal(((await fetch(`${base}/api/public/surveys/rest`).then((x) => x.json())) as { version: number }).version, 1, "respondents get the live version");
  await post(answer);
  assert.deepEqual((await editor("GET", "/api/surveys/rest/responses?status=partial&version=2")).body.map((x: any) => x.version), [2]);
  assert.equal((await editor("GET", "/api/surveys/rest/responses?status=partial&version=x")).status, 400);
  r = await editor("GET", "/api/surveys/rest/versions");
  assert.equal(r.body.liveVersion, 1);
  assert.deepEqual(r.body.versions.map((v: any) => [v.version, v.live, v.responses]), [[1, true, 1], [2, false, 1]]);
  assert.deepEqual(r.body.history.map((h: any) => h.action), ["switch", "publish", "save_draft", "publish"]);
  assert.equal((await editor("GET", "/api/surveys/rest/versions/2")).body.survey.title, "Second title");
  r = await editor("GET", "/api/surveys/rest/export?format=csv&status=partial&versions=1&meta=1");
  assert.equal(r.body.trim().split("\n").length, 2, "header + the v1 response");

  r = await editor("POST", "/api/surveys/rest/versions/1/restore", { target: "draft" });
  assert.equal(r.status, 200);
  assert.equal((await editor("GET", "/api/surveys/rest")).body.survey.title, "How are we doing?");
  assert.equal((await editor("POST", "/api/surveys/rest/versions/1/restore", { target: "nowhere" })).status, 400);
  r = await editor("POST", "/api/surveys/rest/unpublish", {});
  assert.deepEqual([r.status, r.body.status], [200, "draft"]);
  assert.equal((await fetch(`${base}/api/public/surveys/rest`)).status, 410);
  assert.equal((await editor("POST", "/api/surveys/rest/unpublish", {})).status, 409);
  const viewer = browser();
  await admin("POST", "/api/users", { email: "v@example.com", password: "viewer-pass-1", role: "viewer" });
  await viewer("POST", "/api/auth/login", { email: "v@example.com", password: "viewer-pass-1" });
  assert.equal((await viewer("GET", "/api/surveys/rest/versions")).status, 200);
  assert.equal((await viewer("POST", "/api/surveys/rest/versions/2/restore", { target: "live" })).status, 403);
});

test("QA admin/versions fixes: blank instance name, strict version numbers, compare before publish, archived make-live", async () => {
  // Bug 1: the instance name can't be blank or carry control characters; null goes back to the default.
  for (const name of ["", "   ", "Acme\u0000CX"]) assert.equal((await admin("PATCH", "/api/admin/settings", { "general.name": name })).status, 400, JSON.stringify(name));
  assert.equal((await tool(admin, "update_settings", { settings: { "general.name": " " } })).status, 400);
  assert.equal((await admin("PATCH", "/api/admin/settings", { "general.name": "  ශ්‍රී CX  " })).status, 200);
  assert.equal((await admin("GET", "/api/auth/state")).body.instance["general.name"], "ශ්‍රී CX");
  assert.equal((await admin("PATCH", "/api/admin/settings", { "general.name": null })).status, 200);
  assert.equal((await admin("GET", "/api/auth/state")).body.instance["general.name"], "Wexmira");

  // Bug 5: compare on a never-published survey says so (409), not a bare 404.
  assert.equal((await tool(editor, "create_survey", { survey: { ...example, id: "qa-av" } })).status, 200);
  let r = await editor("GET", "/api/surveys/qa-av/compare");
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Nothing published yet/);
  assert.equal((await editor("GET", "/api/surveys/qa-av/compare?from=draft&to=draft")).status, 200);

  // Bug 4: version path segments are plain digits only.
  assert.equal((await editor("POST", "/api/surveys/qa-av/publish", {})).body.version, 1);
  assert.equal((await editor("GET", "/api/surveys/qa-av/versions/1")).status, 200);
  for (const v of ["01", "1e0", "0x1", "%201", "1.0", "0"]) assert.equal((await editor("GET", `/api/surveys/qa-av/versions/${v}`)).status, 400, v);
  assert.equal((await editor("GET", "/api/surveys/qa-av/compare?from=01")).status, 400);

  // Bug 3: an archived survey isn't reported as "already live".
  assert.equal((await editor("POST", "/api/surveys/qa-av/unpublish", {})).status, 200);
  assert.equal((await tool(editor, "set_survey_status", { surveyId: "qa-av", status: "archived" })).status, 200);
  r = await editor("POST", "/api/surveys/qa-av/versions/1/restore", { target: "live" });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /archived/);
  assert.doesNotMatch(r.body.error, /already live/);
});

test("overview, health and the audit log", async () => {
  const o = (await admin("GET", "/api/admin/overview")).body;
  assert.ok(o.surveys.total >= 1 && o.users === 3 && o.versions >= 2);
  assert.equal(o.responses.perDay.length, 14);
  const h = (await admin("GET", "/api/admin/health")).body;
  assert.equal(h.database.engine, "sqlite");
  assert.deepEqual(h.database.migrations.pending, []);
  assert.ok(h.disk === null || h.disk.freeBytes > 0);
  assert.ok(h.uptimeSeconds >= 0);
  const a = (await admin("GET", "/api/admin/audit?action=switch_live_version")).body;
  assert.equal(a.total, 1);
  assert.equal(a.entries[0].actor, "web:ed@example.com");
  assert.ok(a.actions.includes("update_settings"));
  assert.equal((await admin("GET", "/api/admin/audit?search=rest&limit=2")).body.entries.length, 2);
  assert.equal((await admin("GET", "/api/admin/audit?since=yesterday")).status, 400);
});

test("database page: engine, migrations, connection test from fields, backup, copy to another database, restore", async () => {
  const db = (await admin("GET", "/api/admin/database")).body;
  assert.deepEqual([db.engine, db.configuredBy, db.migrations.latest, db.migrations.pending], ["sqlite", "WEXMIRA_DB_URL", 7, []]);
  assert.equal(db.engines.length, 6);

  assert.equal(connectionUrl({ engine: "postgres", host: "db.local", database: "wx", user: "ana", password: "p@ss word" }), "postgres://ana:p%40ss%20word@db.local:5432/wx");
  assert.equal(connectionUrl({ engine: "mssql", host: "sql", database: "wx", user: "sa", password: "x", ssl: true }), "mssql://sa:x@sql:1433/wx?encrypt=true&trustServerCertificate=true");
  assert.throws(() => connectionUrl({ engine: "oracle" }), /engine must be/);
  let r = await admin("POST", "/api/admin/database/test", { engine: "postgres", host: "127.0.0.1", port: 1, database: "wx", user: "u", password: "topsecretpw" });
  assert.equal(r.body.ok, false);
  assert.ok(!JSON.stringify(r.body).includes("topsecretpw"), "no password in the reply");
  assert.equal(r.body.envLine, "WEXMIRA_DB_URL=postgres://u:***@127.0.0.1:1/wx");
  r = await admin("POST", "/api/admin/database/test", { engine: "sqlite", path: join(dir, "main.db") });
  assert.deepEqual([r.body.ok, r.body.contents, r.body.migrations.at(-1)], [true, "wexmira", 7]);

  const backup = await admin("GET", "/api/admin/database/backup");
  assert.match(backup.headers.get("content-disposition")!, /wexmira-backup-.*\.json/);
  assert.equal(backup.body.format, "wexmira-backup");
  assert.equal(backup.body.tables.users.length, 3);
  assert.ok(!JSON.stringify(backup.body.tables.users).includes("admin-pass-1"));

  // Copy into a new SQLite file; a second copy is refused (not empty) unless overwrite.
  const target = join(dir, "copy.db");
  r = await admin("POST", "/api/admin/database/copy", { engine: "sqlite", path: target });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.tables.surveys, backup.body.tables.surveys.length);
  assert.match(r.body.envLine, /^WEXMIRA_DB_URL=sqlite:/);
  assert.equal((await admin("POST", "/api/admin/database/copy", { engine: "sqlite", path: target })).status, 409);
  const copy = await Store.open(target, secrets);
  assert.deepEqual((await copy.listSurveys()).map((s) => s.id), (await store.listSurveys()).map((s) => s.id));
  assert.equal((await copy.listVersions("rest")).length, 2);
  await copy.close();
  assert.equal((await admin("POST", "/api/admin/database/copy", { engine: "sqlite", path: join(dir, "main.db") })).status, 400);

  // Restore needs ?confirm=RESTORE, keeps a safety backup and signs everyone out.
  await tool(editor, "create_survey", { title: "Made after the backup" });
  assert.equal((await admin("POST", "/api/admin/database/restore", backup.body)).status, 400);
  assert.equal((await admin("POST", "/api/admin/database/restore?confirm=RESTORE", { format: "nope" })).status, 400);
  r = await admin("POST", "/api/admin/database/restore?confirm=RESTORE", backup.body);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(existsSync(r.body.safetyBackup));
  assert.equal((await store.listSurveys()).some((s) => s.title === "Made after the backup"), false);
  assert.equal((await admin("GET", "/api/admin/overview")).status, 401, "sessions are gone after a restore");
  assert.equal((await admin("POST", "/api/auth/login", { email: "admin@example.com", password: "admin-pass-1" })).status, 200);
  assert.equal((await editor("POST", "/api/auth/login", { email: "ed@example.com", password: "editor-pass-1" })).status, 200);
});

test("API keys and MCP tokens: shown once, role-limited, MCP over HTTP, revocation", async () => {
  let r = await admin("POST", "/api/admin/tokens", { name: "Reporting", kind: "api", role: "viewer" });
  assert.equal(r.status, 201);
  const key = r.body.token as string;
  assert.match(key, /^wxk_/);
  r = await admin("POST", "/api/admin/tokens", { name: "Claude Code", kind: "mcp", role: "editor" });
  const mcpToken = r.body.token as string;
  assert.equal(r.body.mcpUrl, "https://surveys.test/mcp");
  assert.equal((await admin("POST", "/api/admin/tokens", { name: "x", kind: "api", role: "god" })).status, 400);
  const list = (await admin("GET", "/api/admin/tokens")).body;
  assert.equal(list.length, 2);
  assert.ok(!JSON.stringify(list).includes(key.slice(10)), "the list never shows the token");

  // The API key works with its role only, and not on /mcp.
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
  assert.equal((await fetch(`${base}/api/surveys`, { headers: bearer(key) })).status, 200);
  assert.equal((await fetch(`${base}/api/surveys/rest/unpublish`, { method: "POST", headers: { ...bearer(key), "content-type": "application/json" }, body: "{}" })).status, 403);
  assert.equal((await fetch(`${base}/api/surveys`, { headers: bearer(mcpToken) })).status, 401, "an MCP token is not an API key");
  assert.equal((await fetch(`${base}/mcp`, { method: "POST", headers: { ...bearer(key), "content-type": "application/json" }, body: "{}" })).status, 401);

  // A real MCP client over Streamable HTTP: editor tools yes, admin tools hidden.
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: bearer(mcpToken) } }));
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes("publish_survey") && names.includes("compare_versions"));
  assert.ok(!names.includes("update_settings") && !names.includes("delete_survey") && !names.includes("export_responses"));
  const res = (await client.callTool({ name: "list_versions", arguments: { surveyId: "rest" } })) as { content: { text: string }[] };
  assert.equal(JSON.parse(res.content[0]!.text).versions.length, 2);
  await client.callTool({ name: "save_draft", arguments: { surveyId: "rest", note: "from a remote agent" } });
  assert.equal((await store.surveyEvents("rest"))[0]!.actor, "mcp:Claude Code");
  await client.close();

  const id = list.find((t: any) => t.kind === "mcp").id;
  assert.equal((await admin("DELETE", `/api/admin/tokens/${id}`)).status, 200);
  assert.equal((await admin("DELETE", `/api/admin/tokens/${id}`)).status, 404);
  assert.equal((await fetch(`${base}/mcp`, { method: "POST", headers: { ...bearer(mcpToken), "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status, 401);
  assert.equal((await fetch(`${base}/mcp`)).status, 405);
  assert.equal((await admin("GET", "/api/admin/tokens?revoked=1")).body.length, 2);
});
