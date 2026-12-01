/**
 * Pictures, themes and previews over HTTP (the same handlers as the MCP tools):
 *
 *   GET    /media/:id(/:name)                     a media library picture (public: respondents' browsers load it)
 *   GET    /api/media?search=&surveyId=&limit=&offset=&usage=1     list                     viewer
 *   POST   /api/media                             { base64, name?, alt, surveyId? } or { url, ... }   editor
 *   GET    /api/media/:id                         details + which surveys use it             viewer
 *   PATCH  /api/media/:id                         { alt?, name? }                            editor
 *   DELETE /api/media/:id?force=1                 refused while used, unless force           editor
 *   GET    /api/themes?kind=theme|template        built-in and saved themes, or templates    viewer
 *   POST   /api/themes                            create_theme's arguments                   editor
 *   POST   /api/templates                         save_design_template's arguments           editor
 *   PATCH  /api/themes/:id                        update_theme's arguments                   editor
 *   DELETE /api/themes/:id                        a saved theme or template                  editor
 *   GET    /api/surveys/:id/look                  get_survey_look                            viewer
 *   POST   /api/surveys/:id/apply-theme           { themeId | theme, keep? }                 editor
 *   POST   /api/surveys/:id/apply-template        { templateId, parts? }                     editor
 *   GET    /api/surveys/:id/preview.png           ?screen=welcome|page|ending|closed &pageId= &endingId= &device=mobile &colorScheme=dark &language= &source=draft|live|<n>   viewer
 *   GET    /api/surveys/:id/preview.html          the same screen as stand-alone HTML        viewer
 */
import type { IncomingMessage } from "node:http";
import { StoreError } from "@wexmira/db";
import { allTools, ToolError, type Ctx, type ToolDef } from "@wexmira/mcp";
import { HttpError, readJson, send, type AppOptions, type Caller, type Route } from "./app.js";

export function lookRoutes(route: Route, opts: AppOptions) {
  const { store } = opts;
  const ctxFor = (caller: Caller | null): Ctx => ({ store, baseUrl: opts.baseUrl ?? "", exportDir: "exports", actor: caller?.actor ?? "api", remote: true, ...(opts.webDir ? { webDir: opts.webDir } : {}) });
  /** Run one tool's handler with checked arguments; tool errors become 400s. */
  const run = async (name: string, caller: Caller | null, args: unknown): Promise<unknown> => {
    const t = allTools(ctxFor(caller)).find((x) => x.name === name) as ToolDef;
    const parsed = t.input.safeParse(args);
    if (!parsed.success) throw new HttpError(400, "Invalid arguments", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    try {
      return await t.handler(parsed.data);
    } catch (e) {
      if (e instanceof ToolError) throw new HttpError(400, e.message, e.details);
      throw e;
    }
  };
  const body = async (req: IncomingMessage, limit = 1_000_000): Promise<Record<string, unknown>> => {
    const b = await readJson(req, limit);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Send a JSON object");
    return b as Record<string, unknown>;
  };

  // Pictures are public (survey pages show them) and never run as documents: sandboxed, no sniffing, no scripts.
  const picture: Parameters<Route>[2] = async (req, res, [id]) => {
    let m;
    try {
      m = await store.mediaData(id!);
    } catch (e) {
      if (e instanceof StoreError) return send(res, 404, { error: "No such picture" });
      throw e;
    }
    const etag = `"${m.row.sha256.slice(0, 32)}"`;
    const headers = {
      "content-type": m.row.mime,
      "cache-control": "public, max-age=86400",
      etag,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      "cross-origin-resource-policy": "cross-origin",
      "content-disposition": `inline; filename="${m.row.name}"`,
    };
    if (req.headers["if-none-match"] === etag) return void res.writeHead(304, headers).end();
    res.writeHead(200, headers);
    res.end(m.data);
  };
  route("GET", "/media/:id", picture);
  route("GET", "/media/:id/:name", picture);

  route(
    "GET",
    "/api/media",
    async (_q, res, _p, url, caller) => {
      const p = url.searchParams;
      const n = (k: string) => (p.get(k) ? Number(p.get(k)) : undefined);
      send(res, 200, await run("list_media", caller, { ...(p.get("search") ? { search: p.get("search") } : {}), ...(p.get("surveyId") ? { surveyId: p.get("surveyId") } : {}), ...(n("limit") !== undefined ? { limit: n("limit") } : {}), ...(n("offset") !== undefined ? { offset: n("offset") } : {}), ...(p.get("usage") === "1" ? { withUsage: true } : {}) }));
    },
    "viewer",
  );
  route(
    "POST",
    "/api/media",
    async (req, res, _p, _u, caller) => {
      const maxMb = Number(await store.setting("storage.maxImageMb")) || 5;
      const b = await body(req, Math.ceil(maxMb * 1024 * 1024 * 1.4) + 100_000);
      if (b.path !== undefined) throw new HttpError(400, "path is only for a local MCP server: send base64 or url");
      send(res, 201, await run("upload_image", caller, b));
    },
    "editor",
  );
  route("GET", "/api/media/:id", async (_q, res, [id], _u, caller) => send(res, 200, await run("get_media", caller, { mediaId: id })), "viewer");
  route("PATCH", "/api/media/:id", async (req, res, [id], _u, caller) => send(res, 200, await run("update_media", caller, { ...(await body(req)), mediaId: id })), "editor");
  route("DELETE", "/api/media/:id", async (_q, res, [id], url, caller) => send(res, 200, await run("delete_media", caller, { mediaId: id, ...(url.searchParams.get("force") === "1" ? { force: true } : {}) })), "editor");

  route("GET", "/api/themes", async (_q, res, _p, url, caller) => send(res, 200, await run("list_themes", caller, url.searchParams.get("kind") ? { kind: url.searchParams.get("kind") } : {})), "viewer");
  route("POST", "/api/themes", async (req, res, _p, _u, caller) => send(res, 201, await run("create_theme", caller, await body(req))), "editor");
  route("POST", "/api/templates", async (req, res, _p, _u, caller) => send(res, 201, await run("save_design_template", caller, await body(req))), "editor");
  route("GET", "/api/themes/:id", async (_q, res, [id], _u, caller) => send(res, 200, await run("get_theme", caller, { themeId: id })), "viewer");
  route("PATCH", "/api/themes/:id", async (req, res, [id], _u, caller) => send(res, 200, await run("update_theme", caller, { ...(await body(req)), themeId: id })), "editor");
  route("DELETE", "/api/themes/:id", async (_q, res, [id], _u, caller) => send(res, 200, await run("delete_theme", caller, { themeId: id })), "editor");

  route("GET", "/api/surveys/:id/look", async (_q, res, [id], _u, caller) => send(res, 200, await run("get_survey_look", caller, { surveyId: id })), "viewer");
  route("POST", "/api/surveys/:id/apply-theme", async (req, res, [id], _u, caller) => send(res, 200, await run("apply_theme", caller, { ...(await body(req)), surveyId: id })), "editor");
  route("POST", "/api/surveys/:id/apply-template", async (req, res, [id], _u, caller) => send(res, 200, await run("apply_design_template", caller, { ...(await body(req)), surveyId: id })), "editor");

  const preview = (format: "png" | "html"): Parameters<Route>[2] => async (_q, res, [id], url, caller) => {
    const p = url.searchParams;
    const source = p.get("source");
    const args: Record<string, unknown> = { surveyId: id, format };
    for (const k of ["screen", "pageId", "endingId", "device", "colorScheme", "language"]) if (p.get(k)) args[k] = p.get(k);
    if (source) args.source = /^\d+$/.test(source) ? Number(source) : source;
    if (p.get("fullPage") === "0") args.fullPage = false;
    const shot = (await run("preview_survey_screenshot", caller, args)) as { image?: { data: string }; html?: string };
    if (format === "png") return send(res, 200, Buffer.from(shot.image!.data, "base64"), "image/png");
    res.setHeader("content-security-policy", "default-src 'none'; img-src * data:; style-src 'unsafe-inline' https:; font-src https: data:");
    send(res, 200, shot.html!, "text/html; charset=utf-8");
  };
  route("GET", "/api/surveys/:id/preview.png", preview("png"), "viewer");
  route("GET", "/api/surveys/:id/preview.html", preview("html"), "viewer");
}
