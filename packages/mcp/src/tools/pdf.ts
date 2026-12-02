/**
 * PDF generator: the paper questionnaire (blank, with routing notes), one
 * response filled in, or a results report. MCP writes a file (export_pdf);
 * the web UI downloads the same PDF from /api/surveys/:id/pdf.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { recordExportFile } from "@wexmira/db";
import { Condition, Id, LanguageCode, type Survey } from "@wexmira/schema";
import { analyze } from "@wexmira/exports";
import { htmlToPdf, PdfUnavailable, responseHtml, resultsHtml, surveyHtml } from "@wexmira/pdf";
import { ToolError, type Ctx, visibleResponses } from "../context.js";
import { tool } from "../registry.js";

export const PdfArgs = z.object({
  surveyId: Id,
  kind: z.enum(["blank", "response", "results"]).describe("blank: paper questionnaire; response: one filled response (responseId); results: results report."),
  responseId: z.string().optional(),
  language: LanguageCode.optional(),
  pageSize: z.enum(["A4", "Letter"]).optional(),
  landscape: z.boolean().optional(),
  routing: z.boolean().optional().describe("blank: print routing and display conditions as interviewer notes. Default true."),
  draft: z.boolean().optional().describe("blank: print the current draft instead of the published version. Default: published if there is one, else the draft."),
  filters: z.array(Condition).optional().describe("results: only responses matching every condition."),
  status: z.array(z.enum(["partial", "complete", "screenout", "quota_full"])).optional().describe("results: default complete only."),
});
export type PdfArgs = z.infer<typeof PdfArgs>;

export async function makePdf(ctx: Ctx, a: PdfArgs): Promise<{ buffer: Buffer; name: string }> {
  const day = new Date().toISOString().slice(0, 10);
  let html: string;
  let survey: Survey;
  let name: string;
  if (a.kind === "blank") {
    const row = await ctx.store.getSurveyRow(a.surveyId);
    survey = a.draft || row.status === "draft" ? (await ctx.store.getDraft(a.surveyId)).survey : await ctx.store.getPublished(a.surveyId).then((p) => p.survey).catch(async () => (await ctx.store.getDraft(a.surveyId)).survey);
    html = surveyHtml(survey, { ...(a.language ? { language: a.language } : {}), ...(a.routing !== undefined ? { routing: a.routing } : {}) });
    name = `${a.surveyId}-questionnaire${a.language ? `-${a.language}` : ""}.pdf`;
  } else if (a.kind === "response") {
    if (!a.responseId) throw new ToolError("responseId is needed for a response PDF.");
    const r = await ctx.store.getResponse(a.responseId);
    if (!r || r.surveyId !== a.surveyId) throw new ToolError(`No response '${a.responseId}' in survey '${a.surveyId}'.`);
    survey = (await ctx.store.getPublished(a.surveyId, r.version)).survey;
    const [shown] = await visibleResponses(ctx, a.surveyId, survey, [r]);
    html = responseHtml(survey, shown!, a.language ? { language: a.language } : {});
    name = `${a.surveyId}-response-${a.responseId.slice(0, 8)}.pdf`;
  } else {
    survey = (await ctx.store.getPublished(a.surveyId)).survey;
    const responses = await visibleResponses(ctx, a.surveyId, survey, await ctx.store.listResponses(a.surveyId, { status: a.status ?? ["complete"] }), { aggregate: true });
    let result;
    try {
      result = analyze(survey, responses, [], { ...(a.filters ? { filters: a.filters } : {}), ...(a.language ? { language: a.language } : {}), texts: 8 });
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : String(e));
    }
    html = resultsHtml(survey, { total: responses.length, ...result }, { ...(a.language ? { language: a.language } : {}), ...(a.filters ? { filters: a.filters } : {}), counts: await ctx.store.responseCounts(a.surveyId) });
    name = `${a.surveyId}-results-${day}.pdf`;
  }
  // Like the exports: a language the survey doesn't have is refused, not printed silently in the default language.
  if (a.language && !(survey.languages ?? [survey.defaultLanguage ?? "en"]).includes(a.language)) throw new ToolError(`The survey has no '${a.language}' translation.`);
  const title = typeof survey.title === "string" ? survey.title : (Object.values(survey.title)[0] ?? a.surveyId);
  try {
    const buffer = await htmlToPdf(html, { ...(a.pageSize ? { pageSize: a.pageSize } : {}), ...(a.landscape ? { landscape: true } : {}), header: title, footer: `${a.kind === "results" ? "Results" : a.kind === "response" ? "Response" : "Questionnaire"} · ${day} · Wexmira` });
    return { buffer, name };
  } catch (e) {
    if (e instanceof PdfUnavailable) throw new ToolError(e.message);
    throw e;
  }
}

export function pdfTools(ctx: Ctx) {
  return [
    tool({
      name: "export_pdf",
      title: "Export PDF",
      description:
        "Make a PDF: kind blank = the paper questionnaire (question numbers, option codes, routing notes for interviewers), response = one response filled in, results = a results report (NPS/CSAT with intervals, bars, matrices, top words). Sinhala and Tamil are shaped correctly. Needs Chrome, Chromium or Edge on the server. Returns the file path.",
      input: PdfArgs.extend({ path: z.string().optional().describe("Output file. Default: <export dir>/<survey>-<kind>.pdf.") }),
      personal: true,
      handler: async ({ path, ...a }) => {
        const { buffer, name } = await makePdf(ctx, a);
        const out = resolve(path ?? `${ctx.exportDir}/${name}`);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, buffer);
        if (a.kind !== "blank") await recordExportFile(ctx.store, { path: out, surveyId: a.surveyId, kind: `pdf-${a.kind}`, personal: a.kind === "response", actor: ctx.actor ?? "mcp" });
        return { path: out, bytes: buffer.length };
      },
    }),
  ];
}
