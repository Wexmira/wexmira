/**
 * GDPR routes.
 *
 * Respondents (public, no cookies):
 *   GET  /p/notice/:surveyId           the survey's privacy notice (?lang=); linked from emails and the runner
 *   GET  /p/:receipt                   privacy receipt page: the answers, consents, download, withdraw, correct, delete
 *   GET  /p/:receipt/data.json|.csv    a copy of that one response
 *   POST /p/:receipt/withdraw          withdraw consent (item=<id> or all)
 *   POST /p/:receipt/correct           ask for a correction (opens a rectification request)
 *   POST /p/:receipt/delete            delete the response (confirm=DELETE)
 *   GET  /pc/:token, POST /pc/:token   a parent confirms or refuses consent for a child's survey link
 * Admins and privacy officers (downloads; everything else goes through the privacy tools):
 *   GET  /api/privacy/subject-export?email=|responseId=|contactId=&format=json|csv|html
 *   GET  /api/privacy/ropa?format=md|csv, /api/privacy/subprocessors?format=md|csv
 *   GET  /api/privacy/dpia/:surveyId, /api/privacy/breaches/:id/notice?kind=authority|individuals
 *   GET  /api/privacy/backups/:name
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  backupPath,
  breachNotice,
  createSubjectRequest,
  dpiaDraft,
  eraseSubject,
  exportSubjectData,
  generateRopa,
  responseByReceipt,
  subprocessorRegister,
  withdrawConsent,
  type StoredResponse,
} from "@wexmira/db";
import { allQuestions, isAnswerable, LAWFUL_BASIS_LABELS, noticeText, text, type Survey } from "@wexmira/schema";
import { HttpError, readJson, send, type AppOptions, type Route } from "./app.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const HTML = "text/html; charset=utf-8";
const CSS =
  "body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;max-width:720px;margin:6vh auto;padding:0 20px;color:#1b1f24;line-height:1.55}h1{font-size:1.6rem}h2{font-size:1.1rem;margin-top:2em}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px;border-bottom:1px solid #e3e6eb;vertical-align:top}th{width:40%;font-weight:600}.muted{color:#5b6270}.box{border:1px solid #e3e6eb;border-radius:12px;padding:16px 18px;margin:16px 0;background:#fafbfc}button{font:inherit;padding:8px 16px;border-radius:8px;border:1px solid #c9ced6;background:#fff;cursor:pointer}button.primary{background:#4c4fd9;border-color:#4c4fd9;color:#fff}button.danger{color:#b42318;border-color:#f1b4ae}textarea{width:100%;font:inherit;padding:8px;border-radius:8px;border:1px solid #c9ced6}.ok{color:#0c7a54}a{color:#3d40c4}";
const page = (title: string, body: string, lang = "en") =>
  `<!doctype html><html lang="${esc(lang)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style><body>${body}<p class="muted" style="margin-top:3em;font-size:.85em">No cookies are used on this page.</p></body></html>`;
/** Public privacy pages: only this server's own content, never cached, never sent as a referrer. */
const sendPage = (res: ServerResponse, status: number, html: string) => {
  res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("referrer-policy", "no-referrer");
  send(res, status, html, HTML);
};

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size <= 20_000) chunks.push(c as Buffer);
  }
  if (size > 20_000) throw new HttpError(413, "Too much text");
  const raw = Buffer.concat(chunks).toString("utf8");
  if (String(req.headers["content-type"] ?? "").includes("json")) {
    try {
      return new URLSearchParams(Object.entries(JSON.parse(raw || "{}") as Record<string, string>).map(([k, v]): [string, string] => [k, String(v)]));
    } catch {
      throw new HttpError(400, "Invalid JSON");
    }
  }
  return new URLSearchParams(raw);
}

const answerText = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

/** The questions' titles and option labels for one response, in its language. */
function labelled(survey: Survey, r: StoredResponse) {
  const lang = r.language ?? survey.defaultLanguage ?? "en";
  const qs = new Map(allQuestions(survey).filter(isAnswerable).map((q) => [q.id, q]));
  return Object.entries(r.answers)
    .filter(([k]) => !k.startsWith("__"))
    .map(([id, v]) => {
      const q = qs.get(id);
      const opts = q && "options" in q && Array.isArray(q.options) ? new Map((q.options as { id: string; label: string | Record<string, string> }[]).map((o) => [o.id, text(o.label, lang)])) : null;
      const show = (x: unknown) => (opts && typeof x === "string" && opts.has(x) ? opts.get(x)! : answerText(x));
      return { id, question: q && "title" in q && q.title ? text(q.title, lang) : id, answer: Array.isArray(v) ? v.map(show).join(", ") : show(v) };
    });
}

/** Instance defaults when the survey's notice leaves them out. */
async function instanceInfo(opts: AppOptions) {
  const s = (k: string) => opts.store.setting<string>(k);
  return { controller: await s("privacy.controllerName"), contact: await s("privacy.controllerContact"), dpo: await s("privacy.dpoContact"), authority: await s("privacy.authorityName"), authorityUrl: await s("privacy.authorityUrl"), policyUrl: await s("privacy.policyUrl") };
}

function noticeHtml(survey: Survey, lang: string, info: Awaited<ReturnType<typeof instanceInfo>>): string {
  const p = survey.privacy;
  const T = (v: string | Record<string, string> | undefined) => text(v, lang, survey.defaultLanguage ?? "en");
  const paras = (s: string) => s.split(/\n{2,}/).map((x) => `<p>${esc(x).replace(/\n/g, "<br>")}</p>`).join("");
  const controllers = p?.controllers?.length ? p.controllers : info.controller ? [{ name: info.controller, contact: info.contact || undefined, dpoContact: info.dpo || undefined }] : [];
  const authority = p?.authority ?? (info.authority ? { name: info.authority, url: info.authorityUrl || undefined } : null);
  return [
    `<h1>${esc(T(p?.notice?.title) || "Privacy notice")}</h1>`,
    `<p class="muted">${esc(T(survey.title))}${p?.notice?.policyVersion ? ` · version ${esc(p.notice.policyVersion)}` : ""}</p>`,
    p?.notice ? paras(T(p.notice.short)) + (p.notice.full ? paras(T(p.notice.full)) : "") : `<p>This survey has no notice of its own.${info.controller ? ` It is run by ${esc(info.controller)}.` : ""}</p>`,
    controllers.length ? `<h2>Who is responsible</h2><ul>${controllers.map((c) => `<li>${esc(c.name)}${c.contact ? `, ${esc(c.contact)}` : ""}${c.dpoContact ? `<br>Data protection officer: ${esc(c.dpoContact)}` : ""}</li>`).join("")}</ul>` : "",
    p?.purposes?.length ? `<h2>Why we use your answers</h2><ul>${p.purposes.map((x) => `<li>${esc(T(x.text))} <span class="muted">(${esc(LAWFUL_BASIS_LABELS[x.lawfulBasis])})</span></li>`).join("")}</ul>` : "",
    p?.recipients?.length ? `<h2>Who receives them</h2><p>${esc(p.recipients.join("; "))}</p>` : "",
    p?.transfers?.length ? `<h2>Transfers outside the EEA</h2><ul>${p.transfers.map((t) => `<li>${esc(t.country)}: ${esc(t.safeguard)}</li>`).join("")}</ul>` : "",
    p?.retentionText || p?.retention?.responsesDays ? `<h2>How long we keep them</h2><p>${esc(p.retentionText ? T(p.retentionText) : `${p.retention!.responsesDays} days after you answer.`)}</p>` : "",
    `<h2>Your rights</h2><p>${esc(T(p?.rightsText) || "You can ask to see, correct, restrict or delete your answers, object to their use, get them in a portable file and withdraw consent at any time. After answering you get a privacy receipt link to do this yourself.")}</p>`,
    authority ? `<p>You can complain to ${authority.url ? `<a href="${esc(authority.url)}">${esc(authority.name)}</a>` : esc(authority.name)}.</p>` : "",
    p?.notice?.policyUrl || info.policyUrl ? `<p><a href="${esc(p?.notice?.policyUrl || info.policyUrl)}">Full privacy policy</a></p>` : "",
  ].join("");
}

export function privacyRoutes(route: Route, opts: AppOptions) {
  const { store } = opts;
  // Simple per-address limit for the public pages (receipt tokens are long and random; this stops scanning).
  const hits = new Map<string, { n: number; until: number }>();
  const limit = (req: IncomingMessage) => {
    const ip = req.socket.remoteAddress ?? "?";
    const h = hits.get(ip);
    if (!h || h.until < Date.now()) hits.set(ip, { n: 1, until: Date.now() + 10 * 60_000 });
    else if (++h.n > 120) throw new HttpError(429, "Too many requests; try again later");
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < Date.now()) hits.delete(k);
  };

  route("GET", "/p/notice/:id", async (req, res, [id], url) => {
    limit(req);
    const row = await store.getSurveyRow(id!).catch(() => null);
    if (!row) return sendPage(res, 404, page("Not found", "<h1>Not found</h1>"));
    const survey = row.publishedVersion ? (await store.getPublished(id!)).survey : (await store.getDraft(id!)).survey;
    const lang = url.searchParams.get("lang") ?? survey.defaultLanguage ?? "en";
    sendPage(res, 200, page("Privacy notice", noticeHtml(survey, lang, await instanceInfo(opts)), lang));
  });

  const byReceipt = async (req: IncomingMessage, token: string) => {
    limit(req);
    const r = await responseByReceipt(store, token);
    if (!r) throw new HttpError(404, "This privacy receipt is not valid (or the answers were already deleted).");
    const { survey } = await store.getPublished(r.surveyId, r.version);
    return { r, survey };
  };
  const notFound = (res: ServerResponse, e: unknown) => {
    if (e instanceof HttpError && e.status === 404) return sendPage(res, 404, page("Privacy receipt", `<h1>Privacy receipt</h1><p>${esc(e.message)}</p>`)), true;
    return false;
  };

  route("GET", "/p/:token", async (req, res, [token], url) => {
    let found;
    try {
      found = await byReceipt(req, token!);
    } catch (e) {
      if (notFound(res, e)) return;
      throw e;
    }
    const { r, survey } = found;
    const lang = r.language ?? survey.defaultLanguage ?? "en";
    const consents = (await store.db.selectFrom("consent_records").selectAll().where("response_id", "=", r.id).orderBy("created_at").execute()) as Record<string, unknown>[];
    const items = new Map((survey.privacy?.consent?.items ?? []).map((i) => [i.id, text(i.label, lang)]));
    const done = url.searchParams.get("done");
    const base = `/p/${encodeURIComponent(token!)}`;
    const body = [
      `<h1>Your privacy receipt</h1>`,
      `<p class="muted">${esc(text(survey.title, lang))} · answered ${esc((r.completedAt ?? r.startedAt).slice(0, 10))}${r.restrictedAt ? " · restricted (not used)" : ""}</p>`,
      done ? `<p class="box ok" role="status">${esc({ withdrawn: "Your consent is withdrawn. Your answers are no longer used and will be deleted.", correct: "Thank you: your correction request was recorded and will be handled within one month." }[done] ?? "Done.")}</p>` : "",
      `<p>Keep this link private: anyone with it can see and delete these answers. <a href="/p/notice/${encodeURIComponent(r.surveyId)}?lang=${esc(lang)}">Privacy notice</a></p>`,
      `<h2>Your answers</h2><table>${labelled(survey, r).map((a) => `<tr><th>${esc(a.question)}</th><td>${esc(a.answer)}</td></tr>`).join("") || `<tr><td class="muted">No answers stored.</td></tr>`}</table>`,
      `<p><a href="${base}/data.json">Download (JSON)</a> · <a href="${base}/data.csv">Download (CSV)</a></p>`,
      consents.length
        ? `<h2>Consent</h2><ul>${consents
            .map((c) => `<li>${esc(items.get(String(c.item_id)) ?? String(c.item_id))}: ${Number(c.granted) === 1 ? (c.withdrawn_at ? `withdrawn ${esc(String(c.withdrawn_at).slice(0, 10))}` : `given ${esc(String(c.created_at).slice(0, 10))}`) : "not given"}</li>`)
            .join("")}</ul>${consents.some((c) => Number(c.granted) === 1 && !c.withdrawn_at) ? `<form method="post" action="${base}/withdraw"><button>Withdraw my consent</button></form>` : ""}`
        : "",
      `<h2>Ask for a correction</h2><form method="post" action="${base}/correct"><textarea name="message" rows="3" required maxlength="2000" aria-label="What should be corrected"></textarea><p><button>Send</button></p></form>`,
      `<h2>Delete my answers</h2><form method="post" action="${base}/delete"><input type="hidden" name="confirm" value="DELETE"><p class="muted">This can't be undone.</p><button class="danger">Delete my answers</button></form>`,
    ].join("");
    sendPage(res, 200, page("Your privacy receipt", body, lang));
  });

  const copy = async (req: IncomingMessage, token: string) => {
    const { r, survey } = await byReceipt(req, token);
    const consents = await store.db.selectFrom("consent_records").select(["item_id", "granted", "policy_version", "created_at", "withdrawn_at"]).where("response_id", "=", r.id).execute();
    await store.audit("respondent", "export_subject_data", r.id, { via: "receipt" });
    return {
      format: "wexmira-subject-data",
      formatVersion: 1,
      generatedAt: new Date().toISOString(),
      survey: { id: r.surveyId, title: text(survey.title, r.language ?? survey.defaultLanguage ?? "en"), version: r.version },
      response: { id: r.id, status: r.status, language: r.language, startedAt: r.startedAt, completedAt: r.completedAt, answers: labelled(survey, r), comments: r.comments, otherText: r.otherText, hiddenFields: r.hidden },
      consents: consents.map((c) => ({ itemId: String(c.item_id), granted: Number(c.granted) === 1, policyVersion: c.policy_version ? String(c.policy_version) : null, at: String(c.created_at), withdrawnAt: c.withdrawn_at ? String(c.withdrawn_at) : null })),
      notice: noticeText(survey, r.language ?? survey.defaultLanguage ?? "en") || null,
    };
  };
  route("GET", "/p/:token/data.json", async (req, res, [token]) => {
    const d = await copy(req, token!);
    res.setHeader("content-disposition", 'attachment; filename="my-answers.json"');
    send(res, 200, JSON.stringify(d, null, 2));
  });
  route("GET", "/p/:token/data.csv", async (req, res, [token]) => {
    const d = await copy(req, token!);
    const cell = (v: unknown) => {
      const s = answerText(v);
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const rows = [["question_id", "question", "answer"], ...d.response.answers.map((a) => [a.id, a.question, a.answer]), ...d.consents.map((c) => [`consent:${c.itemId}`, "Consent", c.withdrawnAt ? "withdrawn" : c.granted ? "given" : "not given"])];
    res.setHeader("content-disposition", 'attachment; filename="my-answers.csv"');
    send(res, 200, `﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`, "text/csv; charset=utf-8");
  });

  route("POST", "/p/:token/withdraw", async (req, res, [token]) => {
    const f = await readForm(req);
    const { r } = await byReceipt(req, token!);
    await withdrawConsent(store, { responseId: r.id, narrow: true }, { ...(f.get("item") ? { itemId: f.get("item")! } : {}), channel: "receipt", actor: "respondent" });
    res.writeHead(303, { location: `/p/${encodeURIComponent(token!)}?done=withdrawn` });
    res.end();
  });
  route("POST", "/p/:token/correct", async (req, res, [token]) => {
    const f = await readForm(req);
    const { r } = await byReceipt(req, token!);
    const message = (f.get("message") ?? "").trim();
    if (!message) throw new HttpError(400, "Say what should be corrected");
    await createSubjectRequest(store, { type: "rectification", responseId: r.id, notes: `From the privacy receipt page: ${message.slice(0, 2000)}`, verification: "holds the response's privacy receipt" }, "respondent");
    res.writeHead(303, { location: `/p/${encodeURIComponent(token!)}?done=correct` });
    res.end();
  });
  route("POST", "/p/:token/delete", async (req, res, [token]) => {
    const f = await readForm(req);
    if (f.get("confirm") !== "DELETE") throw new HttpError(400, "Confirm with confirm=DELETE");
    const { r } = await byReceipt(req, token!);
    const request = await createSubjectRequest(store, { type: "erasure", responseId: r.id, notes: "Deleted by the respondent on the privacy receipt page.", verification: "holds the response's privacy receipt" }, "respondent");
    const out = await eraseSubject(store, { responseId: r.id, narrow: true }, { actor: "respondent", requestId: request.id });
    await store.db.updateTable("subject_requests").set({ status: "done", closed_at: new Date().toISOString(), handled_by: "respondent", result_json: JSON.stringify(out), updated_at: new Date().toISOString() }).where("id", "=", request.id).execute();
    sendPage(res, 200, page("Deleted", `<h1>Your answers are deleted</h1><p>They are removed from this survey. Copies in backups are deleted when the backups expire, and they can't be restored into the survey.</p>`));
  });

  // Parental consent for children's survey links.
  route("GET", "/pc/:token", async (req, res, [token]) => {
    limit(req);
    const link = await store.db.selectFrom("survey_links").selectAll().where("token", "=", token!).executeTakeFirst();
    if (!link || !String(link.label ?? "").startsWith("parental consent")) return sendPage(res, 404, page("Not found", "<h1>This link is not valid</h1>"));
    const surveyId = String(link.survey_id);
    const row = await store.getSurveyRow(surveyId);
    const survey = row.publishedVersion ? (await store.getPublished(surveyId)).survey : (await store.getDraft(surveyId)).survey;
    const lang = survey.defaultLanguage ?? "en";
    const decided = await store.db.selectFrom("consent_records").select(["granted", "withdrawn_at"]).where("contact_id", "=", `link:${token}`).where("source", "=", "parent").orderBy("created_at", "desc").executeTakeFirst();
    const state = decided ? (Number(decided.granted) === 1 && !decided.withdrawn_at ? "given" : "refused") : null;
    const childLink = `/s/${encodeURIComponent(surveyId)}?t=${encodeURIComponent(token!)}`;
    sendPage(
      res,
      200,
      page(
        "Parental consent",
        `<h1>Consent for your child</h1><p>${esc(text(survey.title, lang))}${String(link.label).includes(":") ? ` · ${esc(String(link.label).split(":").slice(1).join(":").trim())}` : ""}</p><div class="box">${noticeHtml(survey, lang, await instanceInfo(opts))}</div>${
          state === "given"
            ? `<p class="ok">You gave your consent. Your child can answer here: <a href="${esc(childLink)}">${esc(childLink)}</a></p><form method="post"><input type="hidden" name="decision" value="refuse"><button class="danger">Withdraw consent</button></form>`
            : `<form method="post"><p><button class="primary" name="decision" value="give">I am the parent or guardian and I consent</button> <button name="decision" value="refuse">I do not consent</button></p></form>${state === "refused" ? `<p class="muted">You refused or withdrew consent.</p>` : ""}`
        }`,
        lang,
      ),
    );
  });
  route("POST", "/pc/:token", async (req, res, [token]) => {
    limit(req);
    const f = await readForm(req);
    const link = await store.db.selectFrom("survey_links").selectAll().where("token", "=", token!).executeTakeFirst();
    if (!link || !String(link.label ?? "").startsWith("parental consent")) throw new HttpError(404, "Unknown link");
    const pending = await store.db.selectFrom("consent_records").select(["subject_hash", "policy_version", "language"]).where("contact_id", "=", `link:${token}`).orderBy("created_at").executeTakeFirst();
    const give = f.get("decision") === "give";
    const now = new Date().toISOString();
    if (!give) await store.db.updateTable("consent_records").set({ withdrawn_at: now, withdrawal_channel: "parent" }).where("contact_id", "=", `link:${token}`).where("granted", "=", 1).where("withdrawn_at", "is", null).execute();
    await store.db
      .insertInto("consent_records")
      .values({ id: randomUUID(), survey_id: String(link.survey_id), survey_version: null, response_id: null, contact_id: `link:${token}`, subject_hash: pending?.subject_hash ?? null, item_id: "parental_consent", purpose_id: null, granted: give ? 1 : 0, policy_version: pending?.policy_version ?? null, notice_sha256: null, language: pending?.language ?? null, source: "parent", created_at: now })
      .execute();
    await store.audit("respondent", give ? "parental_consent_given" : "parental_consent_refused", String(link.survey_id));
    res.writeHead(303, { location: `/pc/${encodeURIComponent(token!)}` });
    res.end();
  });

  // ----- privacy settings for admins and privacy officers (only the privacy group) ----
  route("GET", "/api/privacy/settings", async (_q, res) => send(res, 200, { settings: await store.listSettings({ group: "privacy" }), secretsConfigured: !!opts.secrets }), "privacy");
  route(
    "PATCH",
    "/api/privacy/settings",
    async (req, res, _p, _u, caller) => {
      const patch = (await readJson(req)) as Record<string, unknown>;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new HttpError(400, "Send a JSON object");
      const other = Object.keys(patch).filter((k) => !k.startsWith("privacy."));
      if (other.length) throw new HttpError(403, `Only privacy settings here: ${other.join(", ")}`);
      const r = await store.updateSettings(patch, caller!.actor);
      send(res, 200, { ...r, settings: await store.listSettings({ group: "privacy" }) });
    },
    "privacy",
  );

  // ----- downloads for admins and privacy officers ---------------------------
  const attach = (res: ServerResponse, name: string, body: string, type: string) => {
    res.setHeader("content-disposition", `attachment; filename="${name}"`);
    send(res, 200, body, type);
  };
  route(
    "GET",
    "/api/privacy/subject-export",
    async (_q, res, _p, url, caller) => {
      const p = url.searchParams;
      const ref = { ...(p.get("email") ? { email: p.get("email")! } : {}), ...(p.get("responseId") ? { responseId: p.get("responseId")! } : {}), ...(p.get("contactId") ? { contactId: p.get("contactId")! } : {}) };
      if (!Object.keys(ref).length) throw new HttpError(400, "Give email, responseId or contactId");
      const r = await exportSubjectData(store, ref, caller!.actor);
      const f = p.get("format") ?? "json";
      if (f === "csv") return attach(res, "subject-data.csv", r.csv, "text/csv; charset=utf-8");
      if (f === "html") return attach(res, "subject-data.html", r.html, HTML);
      attach(res, "subject-data.json", JSON.stringify(r.data, null, 2), "application/json; charset=utf-8");
    },
    "privacy",
  );
  route(
    "GET",
    "/api/privacy/ropa",
    async (_q, res, _p, url, caller) => {
      const r = await generateRopa(store, { all: url.searchParams.get("all") === "1" });
      await store.audit(caller!.actor, "generate_ropa", undefined, { entries: r.entries.length });
      if (url.searchParams.get("format") === "csv") return attach(res, "record-of-processing.csv", r.csv, "text/csv; charset=utf-8");
      attach(res, "record-of-processing.md", r.markdown, "text/markdown; charset=utf-8");
    },
    "privacy",
  );
  route(
    "GET",
    "/api/privacy/subprocessors",
    async (_q, res, _p, url) => {
      const r = await subprocessorRegister(store);
      if (url.searchParams.get("format") === "csv") return attach(res, "sub-processors.csv", r.csv, "text/csv; charset=utf-8");
      attach(res, "sub-processors.md", r.markdown, "text/markdown; charset=utf-8");
    },
    "privacy",
  );
  route("GET", "/api/privacy/dpia/:id", async (_q, res, [id]) => attach(res, `dpia-${id}.md`, (await dpiaDraft(store, id!)).markdown, "text/markdown; charset=utf-8"), "privacy");
  route(
    "GET",
    "/api/privacy/breaches/:id/notice",
    async (_q, res, [id], url) => {
      const kind = url.searchParams.get("kind") === "individuals" ? "individuals" : "authority";
      attach(res, `breach-notice-${kind}.md`, await breachNotice(store, id!, kind), "text/markdown; charset=utf-8");
    },
    "privacy",
  );
  route(
    "GET",
    "/api/privacy/backups/:name",
    async (_q, res, [name], _u, caller) => {
      const file = backupPath((await store.setting<string>("privacy.backupDir")) || "backups", name!);
      if (!existsSync(file)) throw new HttpError(404, "No such backup");
      await store.audit(caller!.actor, "download_backup", name);
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" });
      createReadStream(file).pipe(res);
    },
    "admin",
  );
}
