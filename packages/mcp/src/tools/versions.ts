/**
 * Draft and versions: save a draft checkpoint, read, compare and restore
 * published versions, switch the live version, unpublish.
 * (publish_survey and list_versions live in data.ts.)
 */
import { z } from "zod";
import { Id, ops, Survey, validateSurvey } from "@wexmira/schema";
import { ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id.");
const which = z
  .union([z.number().int().min(1), z.enum(["draft", "live"])])
  .describe("A version number, 'live' (the version respondents get now) or 'draft'.");

export function versionTools(ctx: Ctx) {
  const actor = () => ctx.actor ?? "mcp";
  return [
    tool({
      name: "save_draft",
      title: "Save draft",
      description:
        "Every edit is already saved to the draft (respondents keep getting the live published version). save_draft records a checkpoint with an optional note, and with `survey` first replaces the whole draft. Publish later with publish_survey.",
      input: z.object({
        surveyId,
        survey: z.record(z.string(), z.unknown()).optional().describe("Full survey JSON to store as the draft (optional)."),
        note: z.string().max(500).optional().describe("What this draft is about, e.g. 'wording for Q3 under review'."),
        expectedRevision: z.number().int().optional().describe("Revision you last read; refused if someone saved in between."),
      }),
      handler: async ({ surveyId, survey, note, expectedRevision }) => {
        let doc: Survey | undefined;
        if (survey) {
          const shape = Survey.safeParse(survey);
          if (!shape.success) throw new ToolError("Survey JSON does not fit the format; nothing was saved.", shape.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
          doc = shape.data;
        }
        const row = await ctx.store.saveDraftCheckpoint(surveyId, { ...(doc ? { survey: doc } : {}), ...(note ? { note } : {}), ...(expectedRevision !== undefined ? { expectedRevision } : {}), actor: actor() });
        const check = validateSurvey((await ctx.store.getDraft(surveyId)).survey);
        const changes = await ctx.store.draftChanges(surveyId);
        return { ...row, ok: check.ok, errors: check.errors, warnings: check.warnings, unpublishedChanges: changes ? changes.summary : null };
      },
    }),
    tool({
      name: "get_version",
      title: "Get a published version",
      description: "The survey JSON of one published version (or the live one) with an outline, e.g. to preview it or copy parts of it.",
      input: z.object({ surveyId, version: z.union([z.number().int().min(1), z.literal("live")]).describe("Version number or 'live'.") }),
      readOnly: true,
      handler: async ({ surveyId, version }) => {
        const v = await ctx.store.getPublished(surveyId, version === "live" ? undefined : version);
        const meta = (await ctx.store.listVersions(surveyId)).find((x) => x.version === v.version);
        return { ...meta, version: v.version, outline: ops.outline(v.survey), survey: v.survey };
      },
    }),
    tool({
      name: "compare_versions",
      title: "Compare versions",
      description:
        "What changed between two versions (or a version and the draft): pages, questions, endings, quotas, variables, hidden fields, settings, theme and welcome page that were added, removed, changed (with the fields, before and after) or moved. Default: live version vs draft.",
      input: z.object({ surveyId, from: which.optional().describe("Default 'live'."), to: which.optional().describe("Default 'draft'.") }),
      readOnly: true,
      handler: async ({ surveyId, from, to }) => await ctx.store.compareVersions(surveyId, from ?? "live", to ?? "draft"),
    }),
    tool({
      name: "restore_version",
      title: "Restore a version",
      description:
        "target 'live': make this published version the one respondents get again (e.g. roll back a bad publish); responses already given stay with the version they answered. target 'draft': copy this version into the draft to edit it (the draft's current content is replaced; publish to make it a new version). Both are recorded in the version history. Confirm with the user first.",
      input: z.object({
        surveyId,
        version: z.number().int().min(1),
        target: z.enum(["live", "draft"]),
        note: z.string().max(500).optional().describe("Why (target live), for the version history."),
        expectedRevision: z.number().int().optional().describe("target draft: the revision you last read."),
      }),
      handler: async ({ surveyId, version, target, note, expectedRevision }) => {
        if (target === "live") {
          const row = await ctx.store.setLiveVersion(surveyId, version, actor(), note);
          await ctx.store.audit(actor(), "switch_live_version", surveyId, { version, note });
          return { ...row, message: `Version ${version} is live. New respondents get it; earlier responses keep their version.` };
        }
        const row = await ctx.store.restoreToDraft(surveyId, version, actor(), expectedRevision);
        await ctx.store.audit(actor(), "restore_version_to_draft", surveyId, { version });
        const check = validateSurvey((await ctx.store.getDraft(surveyId)).survey);
        return { ...row, ok: check.ok, errors: check.errors, warnings: check.warnings, message: `The draft now holds version ${version}. The live version is unchanged until you publish.` };
      },
    }),
    tool({
      name: "unpublish_survey",
      title: "Unpublish survey",
      description:
        "Take the survey offline: its link stops working and no responses are accepted. Versions, the draft and responses stay. Bring it back with restore_version (target live) or publish_survey. To only pause collection, set_survey_status closed is enough.",
      input: z.object({ surveyId, note: z.string().max(500).optional() }),
      handler: async ({ surveyId, note }) => {
        const row = await ctx.store.unpublish(surveyId, actor(), note);
        await ctx.store.audit(actor(), "unpublish_survey", surveyId, { note });
        return row;
      },
    }),
  ];
}
