/**
 * Dashboard analytics over MCP: per-question results with intervals, cross-tabs
 * with significance, NPS by segment, the open-text table, and saved dashboards
 * (the same ones the web Dashboard shows). Filters are survey Conditions.
 */
import { z } from "zod";
import { Condition, Dashboard, Id, LanguageCode, listDashboards, removeDashboard, setDashboard } from "@wexmira/schema";
import { analyze, crosstab, npsBySegment } from "@wexmira/exports";
import { edit, ToolError, visibleResponses, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id.");
const filters = z
  .array(Condition)
  .optional()
  .describe('Only responses matching every condition, e.g. [{ "question": "role", "op": "equals", "value": "buyer" }, { "hidden": "segment", "op": "equals", "value": "smb" }].');
const status = z.array(z.enum(["partial", "complete", "screenout", "quota_full"])).optional().describe("Default: complete only.");
const expectedRevision = z.number().int().optional();

async function load(ctx: Ctx, id: string, st?: ("partial" | "complete" | "screenout" | "quota_full")[]) {
  const { survey, version } = await ctx.store.getPublished(id);
  const responses = await visibleResponses(ctx, id, (await ctx.store.getPublished(id)).survey, await ctx.store.listResponses(id, { status: st ?? ["complete"] }), { aggregate: true });
  return { survey, version, responses };
}

const wrap = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    throw new ToolError(e instanceof Error ? e.message : String(e));
  }
};

export function analyticsTools(ctx: Ctx) {
  return [
    tool({
      name: "analyze_question",
      title: "Analyse questions",
      description:
        "Results for one or more questions (all when questionIds is empty) on the filtered base: counts with % and 95% Wilson intervals, mean/median/sd with a 95% interval, NPS (promoters, passives, detractors, 95% interval), CSAT top-two-box % with interval, CES mean, numeric histograms, word counts and the latest open-text answers.",
      input: z.object({ surveyId, questionIds: z.array(Id).optional(), filters, status, language: LanguageCode.optional(), texts: z.number().int().min(0).max(500).optional().describe("Open-text answers per question. Default 50.") }),
      readOnly: true,
      handler: async ({ surveyId, questionIds, filters: f, status: st, language, texts }) => {
        const { survey, version, responses } = await load(ctx, surveyId, st);
        return { version, total: responses.length, ...wrap(() => analyze(survey, responses, questionIds ?? [], { ...(f ? { filters: f } : {}), ...(language ? { language } : {}), ...(texts !== undefined ? { texts } : {}) })) };
      },
    }),
    tool({
      name: "crosstab",
      title: "Cross-tab",
      description:
        "Cross-tabulate two questions (choice, yes/no or scale; NPS as detractor/passive/promoter groups unless npsGroups is false): counts, column %, column letters for significant differences (95%, two-proportion z-test) and a chi-square test for single-answer tables.",
      input: z.object({ surveyId, row: Id.describe("Question shown in rows."), column: Id.describe("Question shown in columns (the banner)."), filters, status, language: LanguageCode.optional(), npsGroups: z.boolean().optional() }),
      readOnly: true,
      handler: async ({ surveyId, row, column, filters: f, status: st, language, npsGroups }) => {
        const { survey, responses } = await load(ctx, surveyId, st);
        return wrap(() => crosstab(survey, responses, row, column, { ...(f ? { filters: f } : {}), ...(language ? { language } : {}), ...(npsGroups !== undefined ? { npsGroups } : {}) }));
      },
    }),
    tool({
      name: "nps_by_segment",
      title: "NPS by segment",
      description: "NPS with a 95% interval for each answer of a segment question (e.g. role, region, plan), plus the total. Small segments have wide intervals; read them with care.",
      input: z.object({ surveyId, nps: Id.describe("The NPS question."), segment: Id, filters, status, language: LanguageCode.optional() }),
      readOnly: true,
      handler: async ({ surveyId, nps, segment, filters: f, status: st, language }) => {
        const { survey, responses } = await load(ctx, surveyId, st);
        return wrap(() => npsBySegment(survey, responses, nps, segment, { ...(f ? { filters: f } : {}), ...(language ? { language } : {}) }));
      },
    }),
    tool({
      name: "open_text_table",
      title: "Open-text answers",
      description: "The open-text answers of a question (newest first, with response ids) and its most frequent words, on the filtered base. Use search to find answers containing a word.",
      input: z.object({ surveyId, questionId: Id, filters, status, search: z.string().optional(), limit: z.number().int().min(1).max(1000).optional().describe("Default 100.") }),
      readOnly: true,
      personal: true,
      handler: async ({ surveyId, questionId, filters: f, status: st, search, limit }) => {
        const { survey, responses } = await load(ctx, surveyId, st);
        const a = wrap(() => analyze(survey, responses, [questionId], { ...(f ? { filters: f } : {}), texts: 100_000 })).questions[0];
        if (!a || a.kind !== "text") throw new ToolError(`'${questionId}' is not an open-text or date question.`);
        const s = search?.toLowerCase();
        const rows = (a.texts ?? []).filter((t) => !s || t.text.toLowerCase().includes(s));
        return { questionId, title: a.title, answered: a.answered, matching: rows.length, words: a.words ?? [], answers: rows.slice(0, limit ?? 100) };
      },
    }),
    tool({
      name: "list_dashboards",
      title: "List dashboards",
      description: "Saved dashboards of a survey (filters, questions, chart types, cross-tabs), as shown on the web Dashboard tab.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => listDashboards((await ctx.store.getDraft(surveyId)).survey),
    }),
    tool({
      name: "save_dashboard",
      title: "Save dashboard",
      description: `Add or replace (by id) a saved dashboard. Chart types: bar, column, pie, doughnut, histogram, gauge, stacked, wordcloud, table. Stored in the survey's metadata.dashboards.`,
      input: z.object({ surveyId, dashboard: Dashboard, expectedRevision }),
      handler: async ({ surveyId, dashboard, expectedRevision: r }) => edit(ctx, surveyId, (s) => setDashboard(s, dashboard), r),
    }),
    tool({
      name: "delete_dashboard",
      title: "Delete dashboard",
      description: "Remove a saved dashboard.",
      input: z.object({ surveyId, dashboardId: Id, expectedRevision }),
      destructive: true,
      handler: async ({ surveyId, dashboardId, expectedRevision: r }) => edit(ctx, surveyId, (s) => removeDashboard(s, dashboardId), r),
    }),
  ];
}
