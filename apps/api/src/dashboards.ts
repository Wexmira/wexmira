/**
 * Saved dashboards and their layouts over HTTP (the same handlers as the MCP tools):
 *
 *   GET    /api/surveys/:id/dashboards                         list_dashboards                       viewer
 *   GET    /api/surveys/:id/dashboards/:did/layout             get_dashboard_layout (?breakpoint=)    viewer
 *   PUT    /api/surveys/:id/dashboards/:did/layout             { layout | null, expectedRevision? }   editor
 *   GET    /api/surveys/:id/dashboards/:did/data               dashboard_data (?status=a,b &filters=<JSON> &language=)   viewer
 *   GET    /api/surveys/:id/dashboards/:did/pdf                the dashboard with its layout (?pageSize=A4|Letter &landscape=0 &status= &filters=)   viewer
 *   GET    /api/surveys/:id/dashboards/:did/preview.png        ?breakpoint=desktop|tablet|phone &colorScheme=dark   viewer
 *   GET    /api/surveys/:id/dashboards/:did/shares             read-only links (?includeRevoked=1)    editor
 *   POST   /api/surveys/:id/dashboards/:did/shares             { label?, expiresAt? } -> { url (once), share }   editor
 *   DELETE /api/surveys/:id/dashboard-shares/:shareId          revoke a link                          editor
 * Public (anyone with the link, no account):
 *   GET    /api/share/dashboards/:token                        the dashboard: layout + numbers, nothing else
 *   GET    /api/share/dashboards/:token/pdf                    its PDF
 * The web app shows shared dashboards at /share/d/:token.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { allTools, dashboardPayload, dashboardRender, ToolError, type Ctx, type ToolDef } from "@wexmira/mcp";
import { HttpError, readJson, send, type AppOptions, type Caller, type Route } from "./app.js";

const STATUSES = ["partial", "complete", "screenout", "quota_full"];

export function dashboardRoutes(route: Route, opts: AppOptions) {
  const { store } = opts;
  const ctxFor = (caller: Caller | null): Ctx => ({ store, baseUrl: opts.baseUrl ?? "", exportDir: "exports", actor: caller?.actor ?? "api", remote: true, ...(opts.webDir ? { webDir: opts.webDir } : {}) });
  const run = async (name: string, caller: Caller | null, args: unknown): Promise<unknown> => {
    const t = allTools(ctxFor(caller)).find((x) => x.name === name) as ToolDef;
    const parsed = t.input.safeParse(args);
    if (!parsed.success) throw new HttpError(400, "Invalid arguments", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    return guard(async () => t.handler(parsed.data));
  };
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ToolError) throw new HttpError(400, e.message, e.details);
      throw e;
    }
  };
  /** ?status=a,b and ?filters=<JSON list of conditions>. */
  const query = (url: URL) => {
    const p = url.searchParams;
    const status = p.get("status")?.split(",").map((x) => x.trim()).filter(Boolean);
    if (status?.some((x) => !STATUSES.includes(x))) throw new HttpError(400, `status must be among ${STATUSES.join(", ")}`);
    let filters: unknown;
    try {
      filters = p.get("filters") ? JSON.parse(p.get("filters")!) : undefined;
    } catch {
      throw new HttpError(400, "filters must be a JSON list of conditions");
    }
    return { ...(status ? { status } : {}), ...(filters !== undefined ? { filters } : {}), ...(p.get("language") ? { language: p.get("language") } : {}) };
  };
  const pdfReply = async (res: ServerResponse, ctx: Ctx, surveyId: string, dashboardId: string, url: URL, extra: Record<string, unknown> = {}) => {
    const p = url.searchParams;
    const pageSize = p.get("pageSize") ?? undefined;
    if (pageSize && pageSize !== "A4" && pageSize !== "Letter") throw new HttpError(400, "pageSize must be A4 or Letter");
    const r = await guard(() => dashboardRender(ctx, { surveyId, dashboardId, format: "pdf", ...(pageSize ? { pageSize: pageSize as "A4" | "Letter" } : {}), ...(p.get("landscape") === "0" ? { landscape: false } : {}), ...extra }));
    res.setHeader("content-disposition", `attachment; filename="${surveyId}-${dashboardId}-${r.payload.generatedAt.slice(0, 10)}.pdf"`);
    send(res, 200, r.pdf!, "application/pdf");
  };
  const body = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const b = await readJson(req, 2_000_000);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Send a JSON object");
    return b as Record<string, unknown>;
  };

  route("GET", "/api/surveys/:id/dashboards", async (_q, res, [id], _u, c) => send(res, 200, await run("list_dashboards", c, { surveyId: id })), "viewer");
  route(
    "GET",
    "/api/surveys/:id/dashboards/:did/layout",
    async (_q, res, [id, did], url, c) => send(res, 200, await run("get_dashboard_layout", c, { surveyId: id, dashboardId: did, ...(url.searchParams.get("breakpoint") ? { breakpoint: url.searchParams.get("breakpoint") } : {}) })),
    "viewer",
  );
  route(
    "PUT",
    "/api/surveys/:id/dashboards/:did/layout",
    async (req, res, [id, did], _u, c) => {
      const b = await body(req);
      if (!("layout" in b)) throw new HttpError(400, "Send { layout } (or { layout: null } for the layout made from the questions)");
      send(res, 200, await run("set_dashboard_layout", c, { surveyId: id, dashboardId: did, layout: b.layout, ...(b.expectedRevision !== undefined ? { expectedRevision: b.expectedRevision } : {}) }));
    },
    "editor",
  );
  route("GET", "/api/surveys/:id/dashboards/:did/data", async (_q, res, [id, did], url, c) => send(res, 200, await run("dashboard_data", c, { surveyId: id, dashboardId: did, ...query(url) })), "viewer");
  route("GET", "/api/surveys/:id/dashboards/:did/pdf", async (_q, res, [id, did], url, c) => pdfReply(res, ctxFor(c), id!, did!, url, query(url)), "viewer");
  route(
    "GET",
    "/api/surveys/:id/dashboards/:did/preview.png",
    async (_q, res, [id, did], url, c) => {
      const p = url.searchParams;
      const bp = p.get("breakpoint") ?? "desktop";
      if (!["desktop", "tablet", "phone"].includes(bp)) throw new HttpError(400, "breakpoint must be desktop, tablet or phone");
      const r = await guard(() => dashboardRender(ctxFor(c), { surveyId: id!, dashboardId: did!, format: "png", breakpoint: bp as "desktop", ...(p.get("colorScheme") === "dark" ? { colorScheme: "dark" as const } : {}) }));
      send(res, 200, r.png!, "image/png");
    },
    "viewer",
  );
  route(
    "GET",
    "/api/surveys/:id/dashboards/:did/shares",
    async (_q, res, [id, did], url, c) => send(res, 200, await run("list_dashboard_shares", c, { surveyId: id, dashboardId: did, ...(url.searchParams.get("includeRevoked") === "1" ? { includeRevoked: true } : {}) })),
    "editor",
  );
  route("POST", "/api/surveys/:id/dashboards/:did/shares", async (req, res, [id, did], _u, c) => send(res, 200, await run("share_dashboard", c, { ...(await body(req)), surveyId: id, dashboardId: did })), "editor");
  route("DELETE", "/api/surveys/:id/dashboard-shares/:shareId", async (_q, res, [id, shareId], _u, c) => send(res, 200, await run("revoke_dashboard_share", c, { surveyId: id, shareId })), "editor");

  // Read-only links: only what the dashboard shows (layout and numbers), never the survey draft or single responses.
  const shared = async (token: string) => {
    const row = await store.dashboardShare(token);
    if (!row) throw new HttpError(404, "This dashboard link is not valid (it may have been turned off or have expired).");
    return row;
  };
  route("GET", "/api/share/dashboards/:token", async (_q, res, [token]) => {
    const row = await shared(token!);
    const p = await guard(() => dashboardPayload(ctxFor(null), { surveyId: row.surveyId, dashboardId: row.dashboardId, shared: true }));
    send(res, 200, { ...p, shared: true });
  });
  route("GET", "/api/share/dashboards/:token/pdf", async (_q, res, [token], url) => {
    const row = await shared(token!);
    await pdfReply(res, ctxFor(null), row.surveyId, row.dashboardId, url, { shared: true });
  });
}
