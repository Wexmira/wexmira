/**
 * Look over HTTP: pictures served safely and publicly, the media library and
 * themes as REST routes and web tools (roles, no file paths from afar), the
 * designed closed page for closed surveys, previews, and the remote MCP
 * endpoint refusing local file paths.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Store } from "@wexmira/db";
import { PNG_1PX } from "@wexmira/db/testing";
import { findBrowser } from "@wexmira/pdf";
import { createApp } from "./app.js";

const dir = mkdtempSync(join(tmpdir(), "wx-look-api-"));
const store = await Store.open(join(dir, "look.db"));
store.env = {};
const webDir = fileURLToPath(new URL("../../web/dist", import.meta.url));
const app = createApp({ store, baseUrl: "https://surveys.test", webDir });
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
  return async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!.endsWith("=") ? "" : set.split(";")[0]!;
    const type = r.headers.get("content-type") ?? "";
    const data: any = type.includes("json") ? await r.json() : type.startsWith("image/") ? Buffer.from(await r.arrayBuffer()) : await r.text();
    return { status: r.status, body: data, headers: r.headers };
  };
}
const admin = browser();
const viewer = browser();
let picture: { id: string; url: string } = { id: "", url: "" };

test("setup: admin, viewer and a survey", async () => {
  assert.equal((await admin("POST", "/api/auth/setup", { email: "admin@example.com", password: "admin-pass-1" })).status, 200);
  assert.equal((await admin("POST", "/api/users", { email: "v@example.com", password: "viewer-pass-1", role: "viewer" })).status, 201);
  assert.equal((await viewer("POST", "/api/auth/login", { email: "v@example.com", password: "viewer-pass-1" })).status, 200);
  const r = await admin("POST", "/api/tools/create_survey", { title: "Look API", id: "look" });
  assert.equal(r.status, 200);
});

test("media: upload as base64, served publicly with safe headers, listed, guarded, deleted", async () => {
  let r = await admin("POST", "/api/media", { base64: PNG_1PX, name: "dot.png", alt: "A dot", surveyId: "look" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  picture = r.body;
  assert.equal(r.body.createdBy, "web:admin@example.com");
  assert.equal((await viewer("POST", "/api/media", { base64: PNG_1PX, alt: "x" })).status, 403, "viewers can't upload");
  assert.equal((await admin("POST", "/api/media", { path: "C:/Windows/win.ini", alt: "x" })).status, 400);
  // The web tools refuse server file paths too: a remote caller.
  r = await admin("POST", "/api/tools/upload_image", { path: join(dir, "x.png"), alt: "x" });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /only works for an MCP server on your own machine/);

  // Public, sandboxed, cacheable; no sign-in needed (respondents' browsers load it).
  const pic = await fetch(base + picture.url);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get("content-type"), "image/png");
  assert.equal(pic.headers.get("x-content-type-options"), "nosniff");
  assert.match(pic.headers.get("content-security-policy")!, /sandbox/);
  assert.ok(Buffer.from(await pic.arrayBuffer()).equals(Buffer.from(PNG_1PX, "base64")));
  assert.equal((await fetch(base + `/media/${picture.id}`, { headers: { "if-none-match": pic.headers.get("etag")! } })).status, 304);
  assert.equal((await fetch(base + "/media/nope")).status, 404);

  r = await viewer("GET", "/api/media?usage=1&surveyId=look");
  assert.equal(r.body.total, 1);
  assert.equal(r.body.items[0].absoluteUrl, `https://surveys.test${picture.url}`);
  assert.equal((await admin("PATCH", `/api/media/${picture.id}`, { alt: "A small dot" })).body.alt, "A small dot");

  assert.equal((await admin("POST", "/api/tools/update_survey_theme", { surveyId: "look", theme: { logoUrl: picture.url, logoAlt: "Dot" } })).status, 200);
  r = await admin("DELETE", `/api/media/${picture.id}`);
  assert.equal(r.status, 409);
  assert.deepEqual(r.body.details, [{ surveyId: "look", title: "Look API", draft: true, versions: [] }]);
  assert.equal((await viewer("DELETE", `/api/media/${picture.id}?force=1`)).status, 403);
});

test("picture size limit is the Storage setting on every route, counted on the decoded bytes (QA21-5)", async () => {
  await store.updateSettings({ "storage.maxImageMb": 2 }, "test");
  try {
    const png = Buffer.from(PNG_1PX, "base64");
    const pad = (mb: number, fill: number) => Buffer.concat([png, Buffer.alloc(Math.round(mb * 1024 * 1024) - png.length, fill)]).toString("base64");
    // 1.5 MB is over the old 1 MB JSON cap of /api/tools but under the 2 MB setting.
    let r = await admin("POST", "/api/tools/upload_image", { base64: pad(1.5, 1), alt: "big" });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    r = await admin("POST", "/api/media", { base64: pad(1.5, 2), alt: "big" });
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 200));
    // Just over 2 MB decoded is refused by the tool itself (the body cap leaves room for JSON).
    for (const path of ["/api/media", "/api/tools/upload_image"]) {
      r = await admin("POST", path, { base64: pad(2.05, 3), alt: "too big" });
      assert.equal(r.status, 400, path);
      assert.match(r.body.error, /largest allowed is 2 MB/);
    }
  } finally {
    await store.updateSettings({ "storage.maxImageMb": null }, "test");
  }
});

test("themes and templates over REST", async () => {
  let r = await viewer("GET", "/api/themes");
  assert.ok(r.body.themes.some((t: { id: string }) => t.id === "builtin:night"));
  r = await admin("POST", "/api/themes", { name: "Teal", theme: { primaryColor: "#0c8599", radius: 14 } });
  assert.equal(r.status, 201);
  const teal = r.body.id;
  assert.equal((await admin("PATCH", `/api/themes/${teal}`, { theme: { radius: 4 } })).body.data.radius, 4);
  assert.equal((await admin("POST", "/api/themes", { name: "Bad", theme: { primaryColor: "teal" } })).status, 400);
  r = await admin("POST", "/api/surveys/look/apply-theme", { themeId: teal, keep: ["logo"] });
  assert.equal(r.status, 200);
  r = await viewer("GET", "/api/surveys/look/look");
  assert.deepEqual([r.body.theme.primaryColor, r.body.theme.logoUrl], ["#0c8599", picture.url]);
  r = await admin("POST", "/api/templates", { surveyId: "look", name: "Look pages", parts: ["theme"] });
  assert.equal(r.status, 201);
  assert.equal((await admin("POST", "/api/surveys/look/apply-template", { templateId: r.body.id })).status, 200);
  assert.equal((await admin("DELETE", `/api/themes/${teal}`)).status, 200);
  assert.equal((await viewer("POST", "/api/themes", { name: "x", theme: {} })).status, 403);
});

test("a closed survey answers with its designed closed page and look", async () => {
  await admin("POST", "/api/tools/design_closed_page", { surveyId: "look", title: "Closed for now", message: "Back in January.", buttons: [{ label: "Our site", url: "https://example.com" }] });
  assert.equal((await admin("POST", "/api/surveys/look/publish", { note: "v1" })).status, 200);
  assert.equal((await fetch(`${base}/api/public/surveys/look`)).status, 200);
  await admin("POST", "/api/tools/set_collection_settings", { surveyId: "look", responseLimit: 1 });
  await fetch(`${base}/api/public/surveys/look/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: {} }) });
  const r = await fetch(`${base}/api/public/surveys/look`);
  assert.equal(r.status, 410);
  const body: any = await r.json();
  assert.equal(body.details.closedPage.title, "Closed for now");
  assert.equal(body.details.theme.primaryColor, "#0c8599");
});

test("remote MCP can't read files on the server", async () => {
  const { token } = await store.createApiToken({ name: "agent", kind: "mcp", role: "editor" });
  const client = new Client({ name: "remote", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const r = (await client.callTool({ name: "upload_image", arguments: { path: "C:/Windows/win.ini", alt: "x" } })) as { isError?: boolean; content: { text: string }[] };
  assert.equal(r.isError, true);
  assert.match(r.content[0]!.text, /only works for an MCP server on your own machine/);
  const ok = (await client.callTool({ name: "upload_image", arguments: { base64: PNG_1PX, alt: "dot" } })) as { isError?: boolean };
  assert.ok(!ok.isError);
  await client.close();
});

const canShoot = !!findBrowser() && existsSync(join(webDir, "index.html"));
test("preview.png and preview.html render a screen", { skip: canShoot ? false : "needs Chrome/Edge and the built web app" }, async () => {
  let r = await viewer("GET", "/api/surveys/look/preview.png?screen=closed&device=mobile");
  assert.equal(r.status, 200, String(r.body));
  assert.equal(r.headers.get("content-type"), "image/png");
  assert.equal((r.body as Buffer).subarray(1, 4).toString(), "PNG");
  r = await viewer("GET", "/api/surveys/look/preview.html?screen=closed");
  assert.equal(r.status, 200);
  assert.match(r.body, /Closed for now/);
  assert.match(r.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.equal((await viewer("GET", "/api/surveys/look/preview.png?screen=page&pageId=nope")).status, 400);
});
