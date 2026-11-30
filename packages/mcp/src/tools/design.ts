/**
 * Survey design tools: surveys, welcome page, pages, questions, endings
 * (end / screenout / quota-full pages), ids. One tool per edit operation.
 */
import { z } from "zod";
import {
  Condition,
  Ending,
  Quota,
  HiddenField,
  Id,
  LanguageCode,
  LocalizedText,
  Page,
  QUESTION_TYPES,
  Question,
  Settings,
  Survey,
  Theme,
  Variable,
  Welcome,
  ops,
  surveyJsonSchema,
  validateSurvey,
} from "@wexmira/schema";
import { edit, ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id (see list_surveys).");
const expectedRevision = z
  .number()
  .int()
  .optional()
  .describe("Revision you last read. If someone else saved in between, the edit is refused instead of overwriting their change.");

export function designTools(ctx: Ctx) {
  return [
    tool({
      name: "list_surveys",
      title: "List surveys",
      description: "All surveys (not archived) with status, revision and published version.",
      input: z.object({ status: z.enum(["draft", "open", "closed", "archived"]).optional() }),
      readOnly: true,
      handler: ({ status }) => ctx.store.listSurveys(status ? { status } : {}),
    }),
    tool({
      name: "get_survey",
      title: "Get survey",
      description:
        "The draft survey JSON, its revision, a one-line-per-element outline and open validation problems. Use format 'outline' for a cheap overview before editing.",
      input: z.object({ surveyId, format: z.enum(["full", "outline"]).optional().describe("Default full.") }),
      readOnly: true,
      handler: ({ surveyId, format }) => {
        const { row, survey } = ctx.store.getDraft(surveyId);
        const check = validateSurvey(survey);
        return {
          ...row,
          outline: ops.outline(survey),
          errors: check.errors,
          warnings: check.warnings,
          ...(format === "outline" ? {} : { survey }),
        };
      },
    }),
    tool({
      name: "get_survey_format",
      title: "Survey format reference",
      description:
        "Question types and the JSON Schema of the survey format (or one part of it). Read this before writing survey JSON by hand.",
      input: z.object({
        part: z
          .enum(["survey", "question", "page", "condition", "ending", "quota", "welcome", "theme", "settings"])
          .optional()
          .describe("Default: question types only, plus the list of parts."),
      }),
      readOnly: true,
      handler: ({ part }) => {
        if (!part) return { questionTypes: QUESTION_TYPES, parts: ["survey", "question", "page", "condition", "ending", "quota", "welcome", "theme", "settings"] };
        const map = { survey: Survey, question: Question, page: Page, condition: Condition, ending: Ending, quota: Quota, welcome: Welcome, theme: Theme, settings: Settings };
        return surveyJsonSchema(map[part]);
      },
    }),
    tool({
      name: "create_survey",
      title: "Create survey",
      description:
        "Create a draft survey. Pass just a title for a one-page starter, or a complete survey JSON (schemaVersion 1) to create it in one call. Returns the id, problems and an outline.",
      input: z.object({
        title: LocalizedText.optional(),
        id: Id.optional().describe("Optional slug; generated from the title when missing."),
        defaultLanguage: LanguageCode.optional(),
        survey: z.record(z.string(), z.unknown()).optional().describe("Full survey JSON. Overrides title/id/defaultLanguage."),
      }),
      handler: ({ title, id, defaultLanguage, survey }) => {
        let doc: Survey;
        if (survey) {
          const shape = Survey.safeParse(survey);
          if (!shape.success) throw new ToolError("Survey JSON does not fit the format", shape.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
          doc = shape.data;
        } else {
          if (!title) throw new ToolError("Give a title or a full survey.");
          doc = ops.newSurvey(title, { ...(id ? { id } : {}), ...(defaultLanguage ? { defaultLanguage } : {}) });
        }
        const row = ctx.store.createSurvey(doc);
        ctx.store.audit("mcp", "create_survey", row.id);
        const check = validateSurvey(ctx.store.getDraft(row.id).survey);
        return { ...row, ok: check.ok, errors: check.errors, warnings: check.warnings, outline: ops.outline(ctx.store.getDraft(row.id).survey) };
      },
    }),
    tool({
      name: "replace_survey",
      title: "Replace whole survey",
      description: "Overwrite the draft with a complete survey JSON. Prefer the specific edit tools for small changes.",
      input: z.object({ surveyId, survey: z.record(z.string(), z.unknown()), expectedRevision }),
      destructive: true,
      handler: ({ surveyId, survey, expectedRevision }) => edit(ctx, surveyId, () => survey as Survey, expectedRevision),
    }),
    tool({
      name: "validate_survey",
      title: "Validate survey",
      description: "Check a stored draft (surveyId) or any survey JSON (survey) without saving. Returns errors and warnings with JSON paths.",
      input: z.object({ surveyId: surveyId.optional(), survey: z.record(z.string(), z.unknown()).optional() }),
      readOnly: true,
      handler: ({ surveyId, survey }) => {
        const doc = survey ?? (surveyId ? ctx.store.getDraft(surveyId).survey : undefined);
        if (!doc) throw new ToolError("Give surveyId or survey.");
        const r = validateSurvey(doc);
        return { ok: r.ok, errors: r.errors, warnings: r.warnings };
      },
    }),
    tool({
      name: "update_survey_settings",
      title: "Update survey settings",
      description:
        "Change survey-level fields: title, description, languages, settings (progress bar, back button, identification, response limit, close date, partial saves) and theme (colours, font, logo). Set a key to null to remove it.",
      input: z.object({
        surveyId,
        title: LocalizedText.optional(),
        description: LocalizedText.nullable().optional(),
        defaultLanguage: LanguageCode.optional(),
        languages: z.array(LanguageCode).nullable().optional(),
        settings: Settings.nullable().optional(),
        theme: Theme.nullable().optional(),
        expectedRevision,
      }),
      handler: ({ surveyId, expectedRevision, ...patch }) => edit(ctx, surveyId, (s) => ops.updateSurvey(s, patch), expectedRevision),
    }),
    tool({
      name: "set_welcome_page",
      title: "Set welcome page",
      description: "Add or replace the welcome page shown before the first page (title, message, button label, image, estimated minutes). welcome: null removes it.",
      input: z.object({ surveyId, welcome: Welcome.nullable(), expectedRevision }),
      handler: ({ surveyId, welcome, expectedRevision }) => edit(ctx, surveyId, (s) => ops.setWelcome(s, welcome), expectedRevision),
    }),
    tool({
      name: "add_page",
      title: "Add page",
      description: "Insert a page with its questions, after a given page or at an index (default: last). Logic can be added later with add_logic_rule.",
      input: z.object({ surveyId, page: Page, after: Id.optional(), index: z.number().int().min(0).optional(), expectedRevision }),
      handler: ({ surveyId, page, after, index, expectedRevision }) =>
        edit(ctx, surveyId, (s) => ops.addPage(s, page, { ...(after ? { after } : {}), ...(index !== undefined ? { index } : {}) }), expectedRevision),
    }),
    tool({
      name: "update_page",
      title: "Update page",
      description: "Change a page's title or description. Use set_display_condition for showIf and the question/logic tools for its contents.",
      input: z.object({ surveyId, pageId: Id, title: LocalizedText.nullable().optional(), description: LocalizedText.nullable().optional(), expectedRevision }),
      handler: ({ surveyId, pageId, expectedRevision, ...patch }) => edit(ctx, surveyId, (s) => ops.updatePage(s, pageId, patch), expectedRevision),
    }),
    tool({
      name: "remove_page",
      title: "Remove page",
      description: "Delete a page and its questions. Rules that point at it are reported as errors afterwards.",
      input: z.object({ surveyId, pageId: Id, expectedRevision }),
      destructive: true,
      handler: ({ surveyId, pageId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.removePage(s, pageId), expectedRevision),
    }),
    tool({
      name: "move_page",
      title: "Move page",
      description: "Move a page to a new 0-based position.",
      input: z.object({ surveyId, pageId: Id, index: z.number().int().min(0), expectedRevision }),
      handler: ({ surveyId, pageId, index, expectedRevision }) => edit(ctx, surveyId, (s) => ops.movePage(s, pageId, index), expectedRevision),
    }),
    tool({
      name: "add_question",
      title: "Add question",
      description: `Add a question to a page (default: at the end). Types: ${QUESTION_TYPES.join(", ")}. See get_survey_format part 'question' for every field.`,
      input: z.object({ surveyId, pageId: Id, question: Question, index: z.number().int().min(0).optional(), expectedRevision }),
      handler: ({ surveyId, pageId, question, index, expectedRevision }) => edit(ctx, surveyId, (s) => ops.addQuestion(s, pageId, question, index), expectedRevision),
    }),
    tool({
      name: "update_question",
      title: "Update question",
      description: "Patch a question's fields (title, options, required, validation...). Keys set to null are removed. The id cannot change here: use rename_id.",
      input: z.object({ surveyId, questionId: Id, patch: z.record(z.string(), z.unknown()), expectedRevision }),
      handler: ({ surveyId, questionId, patch, expectedRevision }) => edit(ctx, surveyId, (s) => ops.updateQuestion(s, questionId, patch), expectedRevision),
    }),
    tool({
      name: "remove_question",
      title: "Remove question",
      description: "Delete a question. Conditions that use it are reported as errors afterwards.",
      input: z.object({ surveyId, questionId: Id, expectedRevision }),
      destructive: true,
      handler: ({ surveyId, questionId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.removeQuestion(s, questionId), expectedRevision),
    }),
    tool({
      name: "move_question",
      title: "Move question",
      description: "Move a question to another page and/or position.",
      input: z.object({ surveyId, questionId: Id, toPageId: Id, index: z.number().int().min(0).optional(), expectedRevision }),
      handler: ({ surveyId, questionId, toPageId, index, expectedRevision }) => edit(ctx, surveyId, (s) => ops.moveQuestion(s, questionId, toPageId, index), expectedRevision),
    }),
    tool({
      name: "rename_id",
      title: "Rename id",
      description: "Rename a page, question, ending, variable, hidden field, quota or rule id, updating every condition, jump and piping token that uses it.",
      input: z.object({ surveyId, from: Id, to: Id, expectedRevision }),
      handler: ({ surveyId, from, to, expectedRevision }) => edit(ctx, surveyId, (s) => ops.renameId(s, from, to), expectedRevision),
    }),
    tool({
      name: "set_ending",
      title: "Add or update end page",
      description:
        "Add or replace an end page by id. kind: complete (thank-you), screenout (not eligible) or quota_full (their group is full). Optional redirectUrl.",
      input: z.object({ surveyId, ending: Ending, expectedRevision }),
      handler: ({ surveyId, ending, expectedRevision }) => edit(ctx, surveyId, (s) => ops.upsertEnding(s, ending), expectedRevision),
    }),
    tool({
      name: "remove_ending",
      title: "Remove end page",
      description: "Delete an end page.",
      input: z.object({ surveyId, endingId: Id, expectedRevision }),
      destructive: true,
      handler: ({ surveyId, endingId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.removeEnding(s, endingId), expectedRevision),
    }),
    tool({
      name: "set_variable",
      title: "Add or update variable",
      description: "Declare a survey variable (number or text) for scoring, counters or piping ({{var.id}}). Set it with setVariable actions in logic rules.",
      input: z.object({ surveyId, variable: Variable, remove: z.boolean().optional(), expectedRevision }),
      handler: ({ surveyId, variable, remove, expectedRevision }) =>
        edit(ctx, surveyId, (s) => (remove ? ops.removeVariable(s, variable.id) : ops.upsertVariable(s, variable)), expectedRevision),
    }),
    tool({
      name: "set_hidden_field",
      title: "Add or update hidden field",
      description: "Declare a hidden field filled from the link (?id=value) or the invitation's contact attributes, e.g. customer_id or segment. Usable in conditions, quotas and piping.",
      input: z.object({ surveyId, field: HiddenField, remove: z.boolean().optional(), expectedRevision }),
      handler: ({ surveyId, field, remove, expectedRevision }) =>
        edit(ctx, surveyId, (s) => (remove ? ops.removeHiddenField(s, field.id) : ops.upsertHiddenField(s, field)), expectedRevision),
    }),
  ];
}
