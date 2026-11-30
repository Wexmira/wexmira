/**
 * HTTP API on node:http (no framework yet; see docs/PLAN.md).
 *
 * Public (respondents):
 *   GET  /health
 *   GET  /api/public/surveys/:id            published survey JSON (+ invite hidden fields with ?t=)
 *   POST /api/public/surveys/:id/responses  submit or continue ({ responseId?, token?, ...ResponseInput })
 *   GET  /u/:token                          unsubscribe confirmation page
 *   POST /u/:token                          RFC 8058 one-click unsubscribe (and the page's button)
 *   GET  /s/:id                             respondent page (placeholder until the web runner, M3)
 * Admin (Authorization: Bearer $WEXMIRA_API_KEY):
 *   GET  /api/surveys                       list
 *   GET  /api/surveys/:id                   draft + meta
 *   GET  /api/surveys/:id/responses         list (?status=complete,partial)
 *   GET  /api/surveys/:id/export?format=csv|xlsx|sav&labels=1
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { StoreError, type ResponseStatus, type Store } from "@wexmira/db";
import { ResponseInput } from "@wexmira/schema";
import { toCsv, toSav, toXlsx } from "@wexmira/exports";

export interface AppOptions {
  store: Store;
  apiKey?: string;
}

type Handler = (req: IncomingMessage, res: ServerResponse, params: string[], url: URL) => Promise<void> | void;

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

const send = (res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

async function readJson(req: IncomingMessage, limit = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, "Body too large");
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><body style="font-family:system-ui,sans-serif;max-width:560px;margin:10vh auto;padding:0 20px;color:#1b1f24">${body}</body></html>`;

export function createApp({ store, apiKey }: AppOptions) {
  const routes: { method: string; re: RegExp; admin: boolean; h: Handler }[] = [];
  const route = (method: string, path: string, h: Handler, admin = false) =>
    routes.push({ method, re: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`), admin, h });

  const authorised = (req: IncomingMessage) => {
    if (!apiKey) return false;
    const got = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
    const want = Buffer.from(apiKey);
    return got.length === want.length && timingSafeEqual(got, want);
  };

  /** Hidden-field values from an invitation token: the contact's attributes that the survey declares. */
  const inviteContext = async (surveyId: string, token: string | null) => {
    if (!token) return null;
    const row = await store.findByToken(token);
    if (!row) return null;
    const contact = row.contactId ? await store.getContact(row.contactId) : null;
    const { survey } = await store.getPublished(surveyId);
    const hidden: Record<string, string> = {};
    for (const h of survey.hiddenFields ?? []) {
      const v = contact?.attributes[h.id] ?? (h.id === "email" ? contact?.email : undefined);
      if (v !== undefined) hidden[h.id] = v;
    }
    return { row, contact, hidden };
  };

  route("GET", "/health", async (_q, res) => send(res, 200, { ok: true }));

  route("GET", "/api/public/surveys/:id", async (_q, res, [id], url) => {
    const row = await store.getSurveyRow(id!);
    if (row.status !== "open") throw new HttpError(410, `This survey is ${row.status}`);
    const { version, survey } = await store.getPublished(id!);
    const invite = await inviteContext(id!, url.searchParams.get("t"));
    send(res, 200, { version, survey, hidden: invite?.hidden ?? {} });
  });

  route("POST", "/api/public/surveys/:id/responses", async (req, res, [id]) => {
    const body = (await readJson(req)) as Record<string, unknown>;
    const { responseId, token, ...rest } = body;
    const input = ResponseInput.safeParse(rest);
    if (!input.success) throw new HttpError(400, "Invalid response", input.error.issues);
    const invite = await inviteContext(id!, typeof token === "string" ? token : null);
    const r = await store.submitResponse(
      id!,
      { ...input.data, hidden: { ...(input.data.hidden ?? {}), ...(invite?.hidden ?? {}) } },
      {
        ...(typeof responseId === "string" ? { responseId } : {}),
        ...(invite?.contact ? { contactId: invite.contact.id } : {}),
        ...(invite ? { inviteId: invite.row.token } : {}),
      },
    );
    if (r.issues.length) throw new HttpError(422, "Some answers need attention", r.issues);
    send(res, 200, { responseId: r.response!.id, status: r.response!.status, ending: r.response!.ending });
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

  route("GET", "/s/:id", async (_q, res, [id]) => {
    const row = await store.getSurveyRow(id!);
    send(res, 200, page(row.title, `<h1>${esc(row.title)}</h1><p>The respondent app (apps/web) is not built yet. Survey JSON: <code>/api/public/surveys/${esc(id!)}</code></p>`), "text/html; charset=utf-8");
  });

  route("GET", "/api/surveys", async (_q, res) => send(res, 200, await store.listSurveys()), true);
  route("GET", "/api/surveys/:id", async (_q, res, [id]) => send(res, 200, await store.getDraft(id!)), true);
  route(
    "GET",
    "/api/surveys/:id/responses",
    async (_q, res, [id], url) => send(res, 200, await store.listResponses(id!, { status: (url.searchParams.get("status")?.split(",") ?? ["complete"]) as ResponseStatus[] })),
    true,
  );
  route(
    "GET",
    "/api/surveys/:id/export",
    async (_q, res, [id], url) => {
      const format = url.searchParams.get("format") ?? "csv";
      const labels = url.searchParams.get("labels") === "1";
      const { survey } = await store.getPublished(id!);
      const responses = await store.listResponses(id!, { status: (url.searchParams.get("status")?.split(",") ?? ["complete"]) as ResponseStatus[] });
      const name = `${id}-${new Date().toISOString().slice(0, 10)}.${format}`;
      res.setHeader("content-disposition", `attachment; filename="${name}"`);
      if (format === "csv") return send(res, 200, toCsv(survey, responses, { labels }), "text/csv; charset=utf-8");
      if (format === "xlsx") return send(res, 200, await toXlsx(survey, responses, { labels }), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      if (format === "sav") return send(res, 200, toSav(survey, responses).buffer, "application/x-spss-sav");
      throw new HttpError(400, "format must be csv, xlsx or sav");
    },
    true,
  );

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        if (r.admin && !authorised(req)) throw new HttpError(401, apiKey ? "Bad or missing API key" : "Set WEXMIRA_API_KEY to use the admin API");
        await r.h(req, res, m.slice(1).map(decodeURIComponent), url);
        return;
      }
      throw new HttpError(404, "Not found");
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...(e.details ? { details: e.details } : {}) });
      if (e instanceof StoreError) {
        const status = { not_found: 404, conflict: 409, invalid: 400, closed: 410 }[e.code];
        return send(res, status, { error: e.message, ...(e.details ? { details: e.details } : {}) });
      }
      console.error(e);
      send(res, 500, { error: "Internal error" });
    }
  });
}
