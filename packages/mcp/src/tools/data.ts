/**
 * Publishing, responses and exports.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { allQuestions, Id, isAnswerable, LanguageCode, personalQuestionIds } from "@wexmira/schema";
import { recordExportFile } from "@wexmira/db";
import { codebook, previewRows, summarize, toCsv, toSav, toXlsx, type ExportOptions } from "@wexmira/exports";
import { missingMediaWarnings, personalMode, ToolError, visibleResponses, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id.");
const statuses = z.array(z.enum(["partial", "complete", "screenout", "quota_full"])).optional().describe("Default: complete only.");

/** Which responses and columns an export has; the same options for export_responses, preview_export and the web download. */
export const exportFilter = {
  status: statuses,
  since: z.string().datetime({ offset: true }).optional().describe("Only responses last changed at or after this time (ISO)."),
  until: z.string().datetime({ offset: true }).optional().describe("Only responses last changed before this time (ISO)."),
  version: z.number().int().optional().describe("Survey version for the column layout. Default: the live version."),
  versions: z.array(z.number().int().min(1)).optional().describe("Only responses given to these survey versions. Default: all versions."),
  language: LanguageCode.optional().describe("Language of variable and value labels. Default: the survey's default language."),
  questions: z.array(z.string()).optional().describe("Only these question ids (a panel id brings its questions). Default: all."),
  meta: z.boolean().optional().describe("Include response_id, status, started_at, completed_at, language. Default true."),
  excludePersonal: z.boolean().optional().describe("Leave out questions marked personal, special or criminal (set_data_class) and email/phone/file/signature questions. Default false (but callers without personal-data access always get them redacted)."),
  pseudonymiseIds: z.boolean().optional().describe("Replace response ids with stable pseudonyms (HMAC per survey: the same in every export of this survey, different across surveys). Still personal data."),
};

export interface ExportArgs {
  surveyId: string;
  status?: ("partial" | "complete" | "screenout" | "quota_full")[] | undefined;
  since?: string | undefined;
  until?: string | undefined;
  version?: number | undefined;
  versions?: number[] | undefined;
  language?: string | undefined;
  questions?: string[] | undefined;
  meta?: boolean | undefined;
  excludePersonal?: boolean | undefined;
  pseudonymiseIds?: boolean | undefined;
}

/** Load the published survey and the matching responses, checking question ids and the language. */
export async function exportData(ctx: Ctx, a: ExportArgs, labels = false) {
  const { survey, version } = await ctx.store.getPublished(a.surveyId, a.version);
  if (a.questions) {
    const known = new Set(allQuestions(survey).filter((q) => isAnswerable(q) || q.type === "panel").map((q) => q.id));
    const bad = a.questions.filter((id) => !known.has(id));
    if (bad.length) throw new ToolError(`Not questions of version ${version}: ${bad.join(", ")}`);
  }
  if (a.language && !(survey.languages ?? [survey.defaultLanguage ?? "en"]).includes(a.language)) throw new ToolError(`The survey has no '${a.language}' translation.`);
  const listed = await ctx.store.listResponses(a.surveyId, { status: a.status ?? ["complete"], ...(a.since ? { since: a.since } : {}), ...(a.until ? { until: a.until } : {}), ...(a.versions?.length ? { versions: a.versions } : {}) });
  // Export safeguards: callers without personal-data access get redacted rows; personal columns can be left out; ids pseudonymised.
  // Consent columns: each response's decision per consent item.
  const consents = (survey.privacy?.consent?.items ?? []).length ? await ctx.store.consentStates(a.surveyId) : new Map();
  let responses = (await visibleResponses(ctx, a.surveyId, survey, listed)).map((r) => (consents.has(r.id) ? { ...r, consents: consents.get(r.id) } : r));
  if (a.pseudonymiseIds) {
    await ctx.store.pepper();
    responses = responses.map((r) => ({ ...r, id: ctx.store.pseudonym(a.surveyId, r.id) }));
  }
  let questions = a.questions;
  if (a.excludePersonal) {
    const personal = personalQuestionIds(survey);
    const keep = (questions ?? allQuestions(survey).filter((q) => isAnswerable(q)).map((q) => q.id)).filter((id) => !personal.has(id));
    questions = keep;
  }
  const opts: ExportOptions = { labels, ...(a.language ? { language: a.language } : {}), ...(questions ? { questions } : {}), ...(a.meta === false ? { meta: false } : {}) };
  return { survey, version, responses, opts, personal: (await personalMode(ctx)) === "full" && !a.excludePersonal };
}

export function dataTools(ctx: Ctx) {
  return [
    tool({
      name: "publish_survey",
      title: "Publish survey",
      description:
        "Freeze the draft as a new immutable version (v1, v2, ...), make it the live version respondents get and open the survey. Refused while the draft has errors. Earlier responses keep pointing at the version they answered; the draft stays editable. See what will change first with compare_versions (live vs draft).",
      input: z.object({ surveyId, note: z.string().max(2000).optional().describe("What changed, for the version history.") }),
      handler: async ({ surveyId, note }) => {
        const r = await ctx.store.publish(surveyId, note, ctx.actor ?? "mcp");
        await ctx.store.audit(ctx.actor ?? "mcp", "publish_survey", surveyId, r);
        const missing = await missingMediaWarnings(ctx.store, (await ctx.store.getDraft(surveyId)).survey);
        return { ...r, link: `${ctx.baseUrl.replace(/\/$/, "")}/s/${surveyId}`, warnings: [...r.warnings, ...missing] };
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
      description:
        "Published versions (number, date, author, note, responses, which one is live), whether the draft has unpublished changes, and the history of publishes, live switches, restores, unpublishes and draft saves.",
      input: z.object({ surveyId, events: z.number().int().min(0).max(500).optional().describe("History entries to include, newest first. Default 50.") }),
      readOnly: true,
      handler: async ({ surveyId, events }) => {
        const row = await ctx.store.getSurveyRow(surveyId);
        const changes = await ctx.store.draftChanges(surveyId);
        return {
          surveyId,
          status: row.status,
          liveVersion: row.status === "draft" ? null : row.publishedVersion,
          draft: { revision: row.revision, savedAt: row.draftSavedAt, savedRevision: row.draftSavedRevision, note: row.draftNote, unpublishedChanges: changes ? !changes.same : null, changeSummary: changes?.summary ?? null },
          versions: await ctx.store.listVersions(surveyId),
          history: (await ctx.store.surveyEvents(surveyId, events ?? 50)),
        };
      },
    }),
    tool({
      name: "response_summary",
      title: "Response counts",
      description: "Responses by status (complete, partial, screenout, quota_full), quota counts and completion rate. Restricted responses (GDPR Art. 18) are left out like in results and exports; restricted counts them.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => {
        const counts = await ctx.store.responseCounts(surveyId, undefined, { restricted: "exclude" });
        const held = Object.values(await ctx.store.responseCounts(surveyId, undefined, { restricted: "only" })).reduce((a, b) => a + b, 0);
        const started = Object.values(counts).reduce((a, b) => a + b, 0);
        return { counts, started, restricted: held, completionRate: started ? counts.complete / started : null, quotas: await ctx.store.quotaCounts(surveyId), byVersion: await ctx.store.responseCountsByVersion(surveyId) };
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
        const responses = await visibleResponses(ctx, surveyId, survey, await ctx.store.listResponses(surveyId, { status: status ?? ["complete"] }), { aggregate: true });
        return { version, responses: responses.length, questions: summarize(survey, responses, { ...(language ? { language } : {}), ...(samples !== undefined ? { samples } : {}) }) };
      },
    }),
    tool({
      name: "list_responses",
      title: "List responses",
      description: "Stored responses (answers, hidden fields, variables, ending). Paged with limit/offset. Personal answers are redacted unless the caller has full personal-data access (privacy.mcpPersonalData for agents); restricted responses (GDPR) are left out.",
      input: z.object({
        surveyId,
        status: statuses,
        since: z.string().optional().describe("ISO time; only responses updated since."),
        versions: exportFilter.versions,
        limit: z.number().int().min(1).max(500).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      readOnly: true,
      personal: true,
      handler: async ({ surveyId, status, since, versions, limit, offset }) => {
        const rows = await ctx.store.listResponses(surveyId, { status: status ?? ["complete"], ...(since ? { since } : {}), ...(versions?.length ? { versions } : {}), limit: limit ?? 50, offset: offset ?? 0 });
        const survey = rows.length ? (await ctx.store.getPublished(surveyId).catch(() => ctx.store.getDraft(surveyId))).survey : null;
        return survey ? await visibleResponses(ctx, surveyId, survey, rows) : rows;
      },
    }),
    tool({
      name: "delete_response",
      title: "Delete response",
      description: "Permanently delete one response (e.g. a GDPR erasure request). Its quota slot is released.",
      input: z.object({ responseId: z.string() }),
      destructive: true,
      // Deleting a person's answers is GDPR administration: admins and privacy officers only.
      privacy: true,
      handler: async ({ responseId }) => {
        await ctx.store.deleteResponse(responseId);
        // The erasure ledger keeps the id, so restoring an older backup can't bring the response back.
        await ctx.store.db.insertInto("erasure_ledger").values({ id: crypto.randomUUID(), kind: "response", key_hash: responseId, request_id: null, erased_at: new Date().toISOString() }).execute();
        await ctx.store.audit(ctx.actor ?? "mcp", "delete_response", responseId);
        return { deleted: responseId };
      },
    }),
    tool({
      name: "export_responses",
      title: "Export responses",
      description:
        "Write responses to a file: csv (UTF-8 with BOM, Excel-friendly), xlsx (Responses + Variables + Value labels sheets) or sav (SPSS, with variable labels, value labels and measure levels). Same columns and codes in all three. Filter by status, date range and questions; labels in another language. Returns the file path.",
      input: z.object({
        surveyId,
        format: z.enum(["csv", "xlsx", "sav"]),
        ...exportFilter,
        labels: z.boolean().optional().describe("csv/xlsx: write option labels instead of codes. Default false."),
        header: z.enum(["names", "labels"]).optional().describe("csv: first row with variable names (default) or question labels."),
        path: z.string().optional().describe("Output file. Default: <export dir>/<survey>-<date>.<format>."),
      }),
      personal: true,
      handler: async ({ format, labels, header, path, ...filter }) => {
        const { survey, responses, opts, personal } = await exportData(ctx, filter, labels ?? false);
        const out = resolve(path ?? `${ctx.exportDir}/${filter.surveyId}-${new Date().toISOString().slice(0, 10)}.${format}`);
        mkdirSync(resolve(out, ".."), { recursive: true });
        let warnings: string[] = [];
        if (format === "csv") writeFileSync(out, toCsv(survey, responses, { ...opts, ...(header ? { header } : {}) }), "utf8");
        else if (format === "xlsx") writeFileSync(out, await toXlsx(survey, responses, opts));
        else {
          const r = toSav(survey, responses, opts);
          writeFileSync(out, r.buffer);
          warnings = r.warnings;
        }
        // Tracked so it expires (privacy.exportsHours) and erasure requests find it.
        await recordExportFile(ctx.store, { path: out, surveyId: filter.surveyId, kind: format, rows: responses.length, personal, actor: ctx.actor ?? "mcp" });
        await ctx.store.audit(ctx.actor ?? "mcp", "export_responses", filter.surveyId, { format, rows: responses.length, personal, path: out });
        const hours = await ctx.store.setting<number>("privacy.exportsHours");
        return { path: out, rows: responses.length, columns: codebook(survey, opts).length, warnings, ...(hours ? { deletedAfterHours: hours } : {}) };
      },
    }),
    tool({
      name: "get_codebook",
      title: "Export codebook",
      description:
        "The variables an export will have (identical in CSV, XLSX and SAV): name, label, type (number, string, datetime), SPSS measure level and value labels (code = label), e.g. to explain the data file or to write analysis code against it.",
      input: z.object({ surveyId, version: exportFilter.version, language: exportFilter.language, questions: exportFilter.questions, meta: exportFilter.meta }),
      readOnly: true,
      handler: async (a) => {
        const { survey, version, opts } = await exportData(ctx, { ...a, status: [] }, false);
        return { version, variables: codebook(survey, opts) };
      },
    }),
    tool({
      name: "preview_export",
      title: "Preview an export",
      description: "How many responses an export with these filters has, its columns and the first rows as they will appear in CSV/XLSX (codes, or labels with labels: true).",
      input: z.object({ surveyId, ...exportFilter, labels: z.boolean().optional(), rows: z.number().int().min(0).max(50).optional().describe("Rows to show. Default 5.") }),
      readOnly: true,
      personal: true,
      handler: async ({ labels, rows, ...filter }) => {
        const { survey, version, responses, opts } = await exportData(ctx, filter, labels ?? false);
        return { version, total: responses.length, columns: codebook(survey, opts).map((c) => c.name), rows: previewRows(survey, responses.slice(0, rows ?? 5), opts) };
      },
    }),
  ];
}
