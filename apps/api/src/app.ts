/**
 * HTTP API on node:http (no framework yet; see docs/PLAN.md).
 *
 * Public (respondents):
 *   GET  /health
 *   GET  /api/public/surveys/:id            published survey JSON (+ invite hidden fields with ?t=)
 *   POST /api/public/surveys/:id/responses  submit or continue ({ responseId?, token?, ...ResponseInput })
 *   GET  /u/:token                          unsubscribe confirmation page
 *   POST /u/:token                          RFC 8058 one-click unsubscribe (and the page's button)
 *   GET  /s/:id                             respondent page (the web app's runner; ?t= invitation, ?<hidden field>=value, ?lang=)
 * Admin (Authorization: Bearer $WEXMIRA_API_KEY, or a signed-in web user):
 *   GET  /api/surveys                       list
 *   GET  /api/surveys/:id                   draft + meta
 *   GET  /api/surveys/:id/responses         list (?status=complete,partial &version=1,2)
 *   versions, compare, draft, publish, restore, unpublish: see versions.ts
 *   GET  /api/surveys/:id/pdf?kind=blank|response|results  (+ responseId= language= pageSize=A4|Letter landscape=1 routing=0 draft=1 status=a,b filters=<JSON conditions>)
 *   GET  /api/surveys/:id/export?format=csv|xlsx|sav  (+ status=a,b since= until= labels=1 header=labels language= questions=a,b meta=0 version= versions=1,2)
 * Web UI (session cookie, see web.ts): /api/auth/*, /api/me, /api/users, /api/tools/:name
 * Admin dashboard (admin role, see admin.ts): /api/admin/* (settings, database, tokens, audit log, health)
 * API keys made in Admin > API keys work as Authorization: Bearer wxk_... with the key's role.
 * MCP over HTTP: POST /mcp with Authorization: Bearer wxm_... (an MCP access token); tools are limited to its role.
 * Pictures, themes, templates and previews: see look.ts (GET /media/:id is public).
 * Dashboards, layouts, dashboard PDFs and read-only links: see dashboards.ts (GET /api/share/dashboards/:token is public).
 * Everything else under GET / serves the web app (apps/web/dist) when webDir is set.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { roleAccess, StoreError, surveyAccessChecker, type PersonalAccess, type ResponseStatus, type Store, type UserRole, type UserRow } from "@wexmira/db";
import { ResponseInput } from "@wexmira/schema";
import { toCsv, toSav, toXlsx } from "@wexmira/exports";
import { exportData, handleMcpHttp, makePdf, PdfArgs, ToolError, visibleResponses, type ExportArgs } from "@wexmira/mcp";
import type { Secrets } from "@wexmira/db";
import { adminRoutes } from "./admin.js";
import { versionRoutes } from "./versions.js";
import { lookRoutes } from "./look.js";
import { dashboardRoutes } from "./dashboards.js";
import { toolRole, webRoutes } from "./web.js";
import { privacyRoutes } from "./privacy.js";

export interface AppOptions {
  store: Store;
  apiKey?: string;
  /** Built web app (apps/web/dist) to serve at /. */
  webDir?: string;
  /** Public URL, used in links returned by tools (publish_survey). */
  baseUrl?: string;
  /** Mark the session cookie Secure (serve over HTTPS). Default: baseUrl starts with https. */
  secureCookies?: boolean;
  /** WEXMIRA_SECRET, for copying a database (mail credentials) and the admin pages. */
  secrets?: Secrets;
  /** Environment shown on the database page (default process.env). */
  env?: Record<string, string | undefined>;
  /** Serve plain HTTP to other machines (default: only with WEXMIRA_ALLOW_HTTP=1; loopback is always allowed). */
  allowHttp?: boolean;
  /** Trust X-Forwarded-Proto / X-Forwarded-For from a TLS proxy in front (WEXMIRA_TRUST_PROXY=1). */
  trustProxy?: boolean;
}

/** The caller of a request: a signed-in web user, or the API key (acts as admin). */
export interface Caller {
  user: UserRow | null;
  role: UserRole;
  /** For the audit log. */
  actor: string;
  /** How much personal data the caller sees (user or token setting, else by role: viewers redacted). */
  personal: PersonalAccess;
  /** Admin, or a user marked privacy officer: GDPR requests, retention, breaches, records. */
  privacyOfficer: boolean;
  /** A token limited to some surveys. */
  surveyIds: string[] | null;
}

export type Handler = (req: IncomingMessage, res: ServerResponse, params: string[], url: URL, caller: Caller | null) => Promise<void> | void;
/** false: public. "key": API key only. A role: a signed-in user with at least that role, or the API key. "privacy": admins and privacy officers. */
export type Access = false | "key" | UserRole | "privacy";
export type Route = (method: string, path: string, h: Handler, access?: Access) => void;

export const ROLE_RANK: Record<UserRole, number> = { viewer: 1, editor: 2, admin: 3 };

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
    /** Close the connection after the reply (the request body was not read to the end). */
    public close = false,
  ) {
    super(message);
  }
}

/** decodeURIComponent that turns malformed %-escapes into a 400 instead of a crash. */
export function decodePart(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new HttpError(400, "Malformed %-encoding in the URL");
  }
}

export const send = (res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

/** Bodies over this many bytes are refused, but read to the end so the keep-alive connection stays usable. */
const DRAIN_LIMIT = 20_000_000;

export async function readJson(req: IncomingMessage, limit = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Read the whole body even when it is too big: leaving it half read makes the next request on the connection hang.
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > Math.max(DRAIN_LIMIT, limit)) throw new HttpError(413, "Body too large", undefined, true);
    if (size <= limit) chunks.push(c as Buffer);
  }
  if (size > limit) throw new HttpError(413, "Body too large");
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

/**
 * Body cap for requests that may carry a base64 picture (upload_image over /api/media, /api/tools and /mcp):
 * the Storage picture limit as base64 (4/3) plus room for the rest of the JSON. upload_image checks the
 * decoded size itself.
 */
export async function imageBodyLimit(store: Store): Promise<number> {
  const maxMb = Number(await store.setting("storage.maxImageMb")) || 5;
  return Math.ceil((maxMb * 1024 * 1024 * 4) / 3) + 100_000;
}

/** "1,3" -> [1, 3] (responses given to these survey versions). */
function versionList(v: string | null): number[] | undefined {
  if (!v) return undefined;
  const list = v.split(",").map((x) => Number(x.trim()));
  if (list.some((n) => !Number.isInteger(n) || n < 1)) throw new HttpError(400, "versions must be whole numbers, e.g. 1,2");
  return list;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><body style="font-family:system-ui,sans-serif;max-width:560px;margin:10vh auto;padding:0 20px;color:#1b1f24">${body}</body></html>`;

export function createApp(opts: AppOptions) {
  const { store, apiKey } = opts;
  const routes: { method: string; re: RegExp; access: Access; h: Handler }[] = [];
  const route: Route = (method, path, h, access = false) => routes.push({ method, re: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`), access, h });
  const web = webRoutes(route, opts);
  adminRoutes(route, opts);
  versionRoutes(route, store);
  lookRoutes(route, opts);
  dashboardRoutes(route, opts);
  privacyRoutes(route, opts);

  const authorised = (req: IncomingMessage) => {
    if (!apiKey) return false;
    const got = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
    const want = Buffer.from(apiKey);
    return got.length === want.length && timingSafeEqual(got, want);
  };

  /**
   * An invitation token (email or personal link) for this survey, with the
   * hidden-field values it fills: the contact's attributes the survey declares.
   * A token for another survey counts as no token.
   */
  const inviteContext = async (surveyId: string, token: string | null) => {
    if (!token) return null;
    const invite = await store.findInvite(token);
    if (!invite || invite.surveyId !== surveyId) return null;
    const contact = invite.contactId ? await store.getContact(invite.contactId) : null;
    const { survey } = await store.getPublished(surveyId);
    const hidden: Record<string, string> = {};
    for (const h of survey.hiddenFields ?? []) {
      const v = contact?.attributes[h.id] ?? (h.id === "email" ? contact?.email : undefined);
      if (v !== undefined) hidden[h.id] = v;
    }
    return { invite, contact, hidden };
  };

  route("GET", "/health", async (_q, res) => send(res, 200, { ok: true }));

  route("GET", "/api/public/surveys/:id", async (_q, res, [id], url) => {
    const row = await store.getSurveyRow(id!);
    // A closed survey still shows its designed closed page (from the live version) in its own look.
    const closed = async (message: string) => {
      const live = row.publishedVersion ? await store.getPublished(id!).catch(() => null) : null;
      const s = live?.survey;
      return new HttpError(410, message, s ? { closedPage: s.closedPage ?? null, theme: s.theme ?? null, title: s.title, defaultLanguage: s.defaultLanguage ?? "en", languages: s.languages ?? null } : undefined);
    };
    if (row.status !== "open") throw await closed(`This survey is ${row.status}`);
    const c = await store.collectionStatus(id!);
    if (!c.accepting) throw await closed(`This survey is closed: ${c.reason}`);
    const { version, survey } = await store.getPublished(id!);
    const invite = await inviteContext(id!, url.searchParams.get("t"));
    if (c.identification === "required" && !invite) throw new HttpError(403, "This survey needs your personal invitation link");
    if (c.oneResponsePerPerson && invite?.invite.respondedAt) throw new HttpError(409, "You have already answered this survey. Thank you!");
    send(res, 200, { version, survey, hidden: invite?.hidden ?? {}, invited: !!invite, savePartial: c.savePartial, oneResponsePerPerson: c.oneResponsePerPerson });
  });

  route("POST", "/api/public/surveys/:id/responses", async (req, res, [id]) => {
    const body = (await readJson(req)) as Record<string, unknown>;
    const { responseId, token, ...rest } = body;
    const input = ResponseInput.safeParse(rest);
    if (!input.success) throw new HttpError(400, "Invalid response", input.error.issues);
    const invite = await inviteContext(id!, typeof token === "string" ? token : null);
    const ua = req.headers["user-agent"];
    const r = await store.submitResponse(
      id!,
      { ...input.data, hidden: { ...(input.data.hidden ?? {}), ...(invite?.hidden ?? {}) } },
      {
        ...(typeof responseId === "string" ? { responseId } : {}),
        ...(invite?.contact ? { contactId: invite.contact.id } : {}),
        ...(invite ? { inviteId: invite.invite.token } : {}),
        // Kept only when the survey opts in (privacy.collection) and is not anonymous.
        ip: clientIp(req),
        ...(typeof ua === "string" ? { userAgent: ua } : {}),
        source: "web",
      },
    );
    if (r.issues.length) throw new HttpError(422, "Some answers need attention", r.issues);
    send(res, 200, { responseId: r.response!.id, status: r.response!.status, ending: r.response!.ending, ...(r.receipt ? { receipt: r.receipt, receiptUrl: `/p/${r.receipt}` } : {}) });
  });

  route("GET", "/u/:token", async (_q, res, [token]) => {
    const row = await store.findByToken(token!);
    if (!row) return send(res, 404, page("Link not found", "<h1>Link not found</h1><p>This unsubscribe link is not valid.</p>"), "text/html; charset=utf-8");
    const done = await store.isSuppressed(row.toEmail);
    send(
      res,
      200,
      page(
        "Unsubscribe",
        done
          ? `<h1>You're unsubscribed</h1><p>${esc(row.toEmail)} will not get more survey emails from this sender.</p>`
          : `<h1>Unsubscribe</h1><p>Stop survey emails to <b>${esc(row.toEmail)}</b>?</p><form method="post"><button style="font-size:16px;padding:10px 18px">Unsubscribe</button></form>`,
      ),
      "text/html; charset=utf-8",
    );
  });

  // RFC 8058: mail clients POST "List-Unsubscribe=One-Click" here without user interaction.
  route("POST", "/u/:token", async (req, res, [token]) => {
    for await (const _ of req); // drain the form body
    const row = await store.findByToken(token!);
    if (!row) throw new HttpError(404, "Unknown token");
    await store.suppress(row.toEmail, "unsubscribe", `token ${token}`);
    await store.audit("respondent", "unsubscribe", row.toEmail);
    send(res, 200, page("Unsubscribed", `<h1>You're unsubscribed</h1><p>${esc(row.toEmail)} will not get more survey emails from this sender.</p>`), "text/html; charset=utf-8");
  });

  // With the web app built, /s/:id is its respondent page (served by serveStatic); without it, a plain fallback.
  if (!opts.webDir || !existsSync(join(opts.webDir, "index.html"))) {
    route("GET", "/s/:id", async (_q, res, [id]) => {
      const row = await store.getSurveyRow(id!);
      send(res, 200, page(row.title, `<h1>${esc(row.title)}</h1><p>The respondent app (apps/web) is not built: run <code>npm run build:web</code>. Survey JSON: <code>/api/public/surveys/${esc(id!)}</code></p>`), "text/html; charset=utf-8");
    });
  }

  route("GET", "/api/surveys", async (_q, res) => send(res, 200, await store.listSurveys()), "viewer");
  route("GET", "/api/surveys/:id", async (_q, res, [id]) => send(res, 200, await store.getDraft(id!)), "viewer");
  route(
    "GET",
    "/api/surveys/:id/responses",
    async (_q, res, [id], url, caller) => {
      const versions = versionList(url.searchParams.get("version"));
      const rows = await store.listResponses(id!, { status: (url.searchParams.get("status")?.split(",") ?? ["complete"]) as ResponseStatus[], ...(versions ? { versions } : {}) });
      const survey = rows.length ? (await store.getPublished(id!).catch(() => store.getDraft(id!))).survey : null;
      await store.audit(caller!.actor, "read_personal_data", id, { route: "responses", rows: rows.length, access: caller!.personal });
      send(res, 200, survey ? await visibleResponses({ store, baseUrl: "", exportDir: "", personalData: caller!.personal }, id!, survey, rows) : rows);
    },
    "viewer",
  );
  route(
    "GET",
    "/api/surveys/:id/export",
    async (_q, res, [id], url, caller) => {
      const p = url.searchParams;
      const format = p.get("format") ?? "csv";
      if (!["csv", "xlsx", "sav"].includes(format)) throw new HttpError(400, "format must be csv, xlsx or sav");
      const list = (k: string) => p.get(k)?.split(",").map((x) => x.trim()).filter(Boolean);
      const time = (k: string) => {
        const v = p.get(k);
        if (!v) return undefined;
        if (Number.isNaN(Date.parse(v))) throw new HttpError(400, `${k} must be an ISO date or time`);
        return new Date(v).toISOString();
      };
      const status = list("status") ?? ["complete"];
      const bad = status.filter((x) => !["partial", "complete", "screenout", "quota_full"].includes(x));
      if (bad.length) throw new HttpError(400, `Unknown status: ${bad.join(", ")}`);
      const version = p.get("version") ? Number(p.get("version")) : undefined;
      if (version !== undefined && !Number.isInteger(version)) throw new HttpError(400, "version must be a whole number");
      const args: ExportArgs = {
        surveyId: id!,
        status: status as ExportArgs["status"],
        since: time("since"),
        until: time("until"),
        version,
        versions: versionList(p.get("versions")),
        language: p.get("language") || undefined,
        questions: list("questions"),
        meta: p.get("meta") === "0" ? false : undefined,
        excludePersonal: p.get("excludePersonal") === "1" || undefined,
        pseudonymiseIds: p.get("pseudonymise") === "1" || undefined,
      };
      let data;
      try {
        data = await exportData({ store, baseUrl: opts.baseUrl ?? "", exportDir: "", personalData: caller!.personal }, args, p.get("labels") === "1");
      } catch (e) {
        if (e instanceof ToolError) throw new HttpError(400, e.message);
        throw e;
      }
      const { survey, responses, opts: x } = data;
      // Every download is recorded: who, which survey, how many rows, with or without personal data.
      await store.audit(caller!.actor, "download_export", id, { format, rows: responses.length, personal: data.personal, excludePersonal: !!args.excludePersonal, pseudonymised: !!args.pseudonymiseIds });
      const name = `${id}-${new Date().toISOString().slice(0, 10)}.${format}`;
      res.setHeader("content-disposition", `attachment; filename="${name}"`);
      if (format === "csv") return send(res, 200, toCsv(survey, responses, { ...x, ...(p.get("header") === "labels" ? { header: "labels" as const } : {}) }), "text/csv; charset=utf-8");
      if (format === "xlsx") return send(res, 200, await toXlsx(survey, responses, x), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      return send(res, 200, toSav(survey, responses, x).buffer, "application/x-spss-sav");
    },
    "viewer",
  );

  route(
    "GET",
    "/api/surveys/:id/pdf",
    async (_q, res, [id], url, caller) => {
      const p = url.searchParams;
      let filters: unknown;
      try {
        filters = p.get("filters") ? JSON.parse(p.get("filters")!) : undefined;
      } catch {
        throw new HttpError(400, "filters must be a JSON list of conditions");
      }
      const args = PdfArgs.safeParse({
        surveyId: id,
        kind: p.get("kind") ?? "blank",
        ...(p.get("responseId") ? { responseId: p.get("responseId") } : {}),
        ...(p.get("language") ? { language: p.get("language") } : {}),
        ...(p.get("pageSize") ? { pageSize: p.get("pageSize") } : {}),
        ...(p.get("landscape") === "1" ? { landscape: true } : {}),
        ...(p.get("routing") === "0" ? { routing: false } : {}),
        ...(p.get("draft") === "1" ? { draft: true } : {}),
        ...(p.get("status") ? { status: p.get("status")!.split(",") } : {}),
        ...(filters !== undefined ? { filters } : {}),
      });
      if (!args.success) throw new HttpError(400, "Invalid PDF options", args.error.issues);
      let pdf;
      try {
        pdf = await makePdf({ store, baseUrl: opts.baseUrl ?? "", exportDir: "", personalData: caller!.personal }, args.data);
        if (args.data.kind !== "blank") await store.audit(caller!.actor, "export_pdf", id, { kind: args.data.kind, access: caller!.personal });
      } catch (e) {
        if (e instanceof ToolError) throw new HttpError(400, e.message);
        throw e;
      }
      res.setHeader("content-disposition", `attachment; filename="${pdf.name}"`);
      send(res, 200, pdf.buffer, "application/pdf");
    },
    "viewer",
  );

  /** Who is calling: the API key from the environment (admin), an API key made in the admin (its role) or the session cookie's user. */
  const callerOf = async (req: IncomingMessage): Promise<Caller | null> => {
    if (req.headers.authorization) {
      if (authorised(req)) return { user: null, role: "admin", actor: "api", personal: "full", privacyOfficer: true, surveyIds: null };
      const key = await store.tokenCaller((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""), "api");
      return key ? { user: null, role: key.role, actor: `key:${key.name}`, personal: key.personalData ?? roleAccess(key.role), privacyOfficer: key.role === "admin", surveyIds: key.surveyIds } : null;
    }
    const user = await web.sessionUser(req);
    return user ? { user, role: user.role, actor: `web:${user.email}`, personal: user.personalData ?? roleAccess(user.role), privacyOfficer: user.role === "admin" || user.privacyOfficer, surveyIds: null } : null;
  };

  // Remote MCP for coding agents, with an MCP access token (Admin > API keys & MCP tokens).
  route("POST", "/mcp", async (req, res) => {
    const token = await store.tokenCaller((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""), "mcp");
    if (!token) {
      for await (const _ of req); // drain
      res.setHeader("www-authenticate", 'Bearer realm="wexmira"');
      throw new HttpError(401, "Send an MCP access token: Authorization: Bearer wxm_...");
    }
    const body = await readJson(req, Math.max(4_000_000, await imageBodyLimit(store)));
    const check = await surveyAccessChecker(store, { user: null, surveyIds: token.surveyIds });
    const ctx = {
      store,
      baseUrl: opts.baseUrl ?? "http://localhost:8787",
      exportDir: (await store.setting<string>("exports.dir")) || "exports",
      actor: `mcp:${token.name}`,
      remote: true,
      // What an agent sees: the token's own setting, else the instance's privacy.mcpPersonalData (default redacted).
      personalData: token.personalData ?? ((await store.setting<string>("privacy.mcpPersonalData")) as PersonalAccess),
      privacyAdmin: token.role === "admin",
      ...(token.surveyIds ? { surveyAccess: check } : {}),
      ...(opts.webDir ? { webDir: opts.webDir } : {}),
    };
    // Tools that write files on this server (export_responses, export_pdf) and GDPR administration need an admin token.
    await handleMcpHttp(ctx, req, res, body, (t) => ROLE_RANK[token.role] >= ROLE_RANK[t.privacy ? "admin" : (toolRole(t) ?? "admin")]);
  });
  for (const m of ["GET", "DELETE"]) route(m, "/mcp", async (_q, res) => send(res, 405, { error: "This MCP endpoint is stateless: POST JSON-RPC messages" }));

  const env = opts.env ?? process.env;
  const allowHttp = opts.allowHttp ?? env.WEXMIRA_ALLOW_HTTP === "1";
  const trustProxy = opts.trustProxy ?? env.WEXMIRA_TRUST_PROXY === "1";
  const httpsBase = (opts.baseUrl ?? "").startsWith("https://");
  /** The respondent's address (behind a trusted proxy: the first X-Forwarded-For entry). */
  function clientIp(req: IncomingMessage): string | undefined {
    const fwd = trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0]!.trim() : "";
    return fwd || req.socket.remoteAddress || undefined;
  }
  const isLoopback = (a: string | undefined) => !a || a === "::1" || /^(::ffff:)?127\./.test(a);
  const encrypted = (req: IncomingMessage) => !!(req.socket as { encrypted?: boolean }).encrypted || (trustProxy && /^https$/i.test(String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]!.trim()));

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    // Transport security (GDPR Art. 32): other machines only over HTTPS (a TLS proxy in front), unless allowed.
    if (!allowHttp && !isLoopback(req.socket.remoteAddress) && !encrypted(req) && url.pathname !== "/health") {
      for await (const _ of req);
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      return res.end("Wexmira serves other machines only over HTTPS: put it behind a TLS proxy (and set WEXMIRA_TRUST_PROXY=1), or set WEXMIRA_ALLOW_HTTP=1 on a trusted network.");
    }
    if (httpsBase || encrypted(req)) res.setHeader("strict-transport-security", "max-age=31536000; includeSubDomains");
    res.setHeader("referrer-policy", "same-origin");
    try {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        let caller: Caller | null = null;
        if (r.access === "key") {
          if (!authorised(req)) throw new HttpError(401, apiKey ? "Bad or missing API key" : "Set WEXMIRA_API_KEY to use the admin API");
          caller = { user: null, role: "admin", actor: "api", personal: "full", privacyOfficer: true, surveyIds: null };
        } else if (r.access) {
          caller = await callerOf(req);
          if (!caller) throw new HttpError(401, req.headers.authorization ? "Bad API key" : "Sign in first");
          if (r.access === "privacy") {
            if (!caller.privacyOfficer) throw new HttpError(403, "This needs an admin or a privacy officer");
          } else if (ROLE_RANK[caller.role] < ROLE_RANK[r.access]) throw new HttpError(403, `This needs the ${r.access} role`);
          // Per-survey access lists and token scopes.
          const sid = /^\/api\/surveys\/([^/]+)/.exec(url.pathname)?.[1];
          if (sid && (caller.user || caller.surveyIds)) {
            const can = await surveyAccessChecker(store, { user: caller.user, surveyIds: caller.surveyIds });
            if (!can(decodePart(sid), req.method !== "GET")) throw new HttpError(403, "You don't have access to this survey");
          }
          // Cookie-authenticated writes must be JSON from our own origin (CSRF guard).
          if (caller.user && req.method !== "GET") web.checkSameOrigin(req);
        }
        await r.h(req, res, m.slice(1).map(decodePart), url, caller);
        return;
      }
      if (req.method === "GET" && opts.webDir && serveStatic(opts.webDir, url.pathname, res, !(await store.setting<boolean>("privacy.allowExternalAssets")))) return;
      throw new HttpError(404, "Not found");
    } catch (e) {
      if (e instanceof HttpError && e.close) res.setHeader("connection", "close");
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...(e.details ? { details: e.details } : {}) });
      if (e instanceof StoreError) {
        const status = { not_found: 404, conflict: 409, invalid: 400, closed: 410, forbidden: 403 }[e.code];
        return send(res, status, { error: e.message, ...(e.details ? { details: e.details } : {}) });
      }
      console.error(e);
      send(res, 500, { error: "Internal error" });
    }
  });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

/** Respondent pages load only from this server: no third-party fonts, pictures or scripts (no IP leaks, no tracking). */
const RESPONDENT_CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors *";

/** Serve a file from the built web app; unknown paths get index.html (client-side routes). */
function serveStatic(dir: string, pathname: string, res: ServerResponse, strictRespondent = true): boolean {
  if (pathname.startsWith("/api/")) return false;
  const root = resolve(dir);
  let file = normalize(join(root, decodePart(pathname)));
  if (file !== root && !file.startsWith(root + sep)) return false;
  if (!existsSync(file) || !statSync(file).isFile()) file = join(root, "index.html");
  if (!existsSync(file)) return false;
  const hashed = file.includes(`${sep}assets${sep}`);
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    "x-content-type-options": "nosniff",
    // Respondent pages (/s/...) may be embedded in other sites (get_share_links gives the iframe code); the admin app may not.
    ...(file.endsWith("index.html")
      ? {
          "content-security-policy":
            pathname.startsWith("/s/") && strictRespondent
              ? RESPONDENT_CSP
              : `default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://fonts.bunny.net; font-src 'self' data: https://fonts.gstatic.com https://fonts.bunny.net; frame-ancestors ${pathname.startsWith("/s/") ? "*" : "'none'"}`,
          ...(pathname.startsWith("/s/") ? { "referrer-policy": "no-referrer" } : {}),
        }
      : {}),
  });
  res.end(readFileSync(file));
  return true;
}

