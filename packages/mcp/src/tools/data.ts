/**
 * Publishing, responses and exports.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Id } from "@wexmira/schema";
import { summarize, toCsv, toSav, toXlsx } from "@wexmira/exports";
import { ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id.");
const statuses = z.array(z.enum(["partial", "complete", "screenout", "quota_full"])).optional().describe("Default: complete only.");

export function dataTools(ctx: Ctx) {
  return [
    tool({
      name: "publish_survey",
      title: "Publish survey",
      description: "Freeze the draft as a new version and open it for responses. Refused while the draft has errors. Earlier responses keep pointing at the version they answered.",
      input: z.object({ surveyId, note: z.string().optional().describe("What changed, for the version history.") }),
      handler: async ({ surveyId, note }) => {
        const r = await ctx.store.publish(surveyId, note);
        await ctx.store.audit(ctx.actor ?? "mcp", "publish_survey", surveyId, r);
        return { ...r, link: `${ctx.baseUrl.replace(/\/$/, "")}/s/${surveyId}` };
      },
    }),
    tool({
      name: "set_survey_status",
      title: "Open, close or archive",
      description: "open: accept responses (needs a published version). closed: stop accepting. archived: hide from lists. draft: back from archived, for surveys never published.",
      input: z.object({ surveyId, status: z.enum(["draft", "open", "closed", "archived"]) }),
      handler: async ({ surveyId, status }) => {
        const published = (await ctx.store.getSurveyRow(surveyId)).publishedVersion !== null;
        if (status === "open" && !published) throw new ToolError("Publish the survey first.");
        if (status === "draft" && published) throw new ToolError("A published survey can be open, closed or archived, not draft.");
        return await ctx.store.setStatus(surveyId, status);
      },
    }),
    tool({
      name: "delete_survey",
      title: "Delete survey",
      description: "Permanently delete a survey with all its versions, responses, quota counts and campaigns. Consider archiving instead (set_survey_status archived). Confirm with the user first.",
      input: z.object({ surveyId, confirm: z.literal(true).describe("Must be true.") }),
      destructive: true,
      handler: async ({ surveyId }) => {
        const r = await ctx.store.deleteSurvey(surveyId);
        await ctx.store.audit(ctx.actor ?? "mcp", "delete_survey", surveyId, r);
        return { deleted: surveyId, responsesDeleted: r.responses };
      },
    }),
    tool({
      name: "list_versions",
      title: "Version history",
      description: "Published versions of a survey with dates and notes.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => await ctx.store.listVersions(surveyId),
    }),
    tool({
      name: "response_summary",
      title: "Response counts",
      description: "Responses by status (complete, partial, screenout, quota_full), quota counts and completion rate.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => {
        const counts = await ctx.store.responseCounts(surveyId);
        const started = Object.values(counts).reduce((a, b) => a + b, 0);
        return { counts, started, completionRate: started ? counts.complete / started : null, quotas: await ctx.store.quotaCounts(surveyId) };
      },
    }),
    tool({
      name: "response_stats",
      title: "Results per question",
      description:
        "Per-question results: counts per option (choice, yes/no), scale distribution and mean (rating, NPS with promoters/detractors, CSAT top-two-box %, CES mean, numbers, sliders), matrix row x column counts and the latest text answers.",
      input: z.object({ surveyId, status: statuses, language: z.string().optional(), samples: z.number().int().min(0).max(50).optional().describe("Text answers to include per question. Default 5.") }),
      readOnly: true,
      handler: async ({ surveyId, status, language, samples }) => {
        const { survey, version } = await ctx.store.getPublished(surveyId);
        const responses = await ctx.store.listResponses(surveyId, { status: status ?? ["complete"] });
        return { version, responses: responses.length, questions: summarize(survey, responses, { ...(language ? { language } : {}), ...(samples !== undefined ? { samples } : {}) }) };
      },
    }),
    tool({
      name: "list_responses",
      title: "List responses",
      description: "Stored responses (answers, hidden fields, variables, ending). Paged with limit/offset.",
      input: z.object({ surveyId, status: statuses, since: z.string().optional().describe("ISO time; only responses updated since."), limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional() }),
      readOnly: true,
      handler: async ({ surveyId, status, since, limit, offset }) =>
        await ctx.store.listResponses(surveyId, { status: status ?? ["complete"], ...(since ? { since } : {}), limit: limit ?? 50, offset: offset ?? 0 }),
    }),
    tool({
      name: "delete_response",
      title: "Delete response",
      description: "Permanently delete one response (e.g. a GDPR erasure request). Its quota slot is released.",
      input: z.object({ responseId: z.string() }),
      destructive: true,
      handler: async ({ responseId }) => {
        await ctx.store.deleteResponse(responseId);
        await ctx.store.audit(ctx.actor ?? "mcp", "delete_response", responseId);
        return { deleted: responseId };
      },
    }),
    tool({
      name: "export_responses",
      title: "Export responses",
      description:
        "Write responses to a file: csv (UTF-8, Excel-friendly), xlsx (Responses + Variables + Value labels sheets) or sav (SPSS, with variable and value labels). Same columns and codes in all three. Returns the file path.",
      input: z.object({
        surveyId,
        format: z.enum(["csv", "xlsx", "sav"]),
        status: statuses,
        labels: z.boolean().optional().describe("csv/xlsx: write option labels instead of codes. Default false."),
        version: z.number().int().optional().describe("Survey version for the column layout. Default: latest published."),
        path: z.string().optional().describe("Output file. Default: <export dir>/<survey>-<date>.<format>."),
      }),
      handler: async ({ surveyId, format, status, labels, version, path }) => {
        const { survey } = await ctx.store.getPublished(surveyId, version);
        const responses = await ctx.store.listResponses(surveyId, { status: status ?? ["complete"] });
        const out = resolve(path ?? `${ctx.exportDir}/${surveyId}-${new Date().toISOString().slice(0, 10)}.${format}`);
        mkdirSync(resolve(out, ".."), { recursive: true });
        let warnings: string[] = [];
        if (format === "csv") writeFileSync(out, toCsv(survey, responses, { labels: labels ?? false }), "utf8");
        else if (format === "xlsx") writeFileSync(out, await toXlsx(survey, responses, { labels: labels ?? false }));
        else {
          const r = toSav(survey, responses);
          writeFileSync(out, r.buffer);
          warnings = r.warnings;
        }
        return { path: out, rows: responses.length, warnings };
      },
    }),
  ];
}
