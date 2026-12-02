/**
 * Survey design tools: surveys, welcome page, pages, questions, endings
 * (end / screenout / quota-full pages), ids. One tool per edit operation.
 */
import { z } from "zod";
import {
  Background,
  ClosedPage,
  Condition,
  ContentBlock,
  Ending,
  FUNCTIONS,
  Quota,
  HiddenField,
  Id,
  LanguageCode,
  LocalizedText,
  Option,
  Page,
  QUESTION_TYPES,
  Question,
  Settings,
  Survey,
  Theme,
  Variable,
  Welcome,
  importSurveyJs,
  choiceOptions,
  findQuestion,
  ops,
  rankingInstruction,
  rankingLimits,
  surveyJsonSchema,
  validateSurvey,
  type QuestionType,
} from "@wexmira/schema";
import { edit, missingMediaWarnings, newSurveyDefaults, ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id (see list_surveys).");
const EXPRESSIONS = {
  syntax:
    "References: {q.id}, {var.id}, {hidden.id}, {quiz.score}; sub-values with dots ({q.matrix.row1}, {q.contact.email}, {q.kids.0.age}). Operators: + - * / %, == != < <= > >=, and or not. Strings in quotes, lists in [ ]. Empty answers are null: arithmetic with null gives null, sum() treats them as 0.",
  usedIn: [
    "condition leaf {\"expr\": \"...\"} (showIf, requiredIf, enableIf, logic rules, quotas)",
    "variables[].expression (calculated values)",
    "setVariable action expr",
    "question validators [{expr, message}]",
    "expression question type (computed, shown, exported)",
  ],
  functions: Object.fromEntries(Object.entries(FUNCTIONS).map(([name, f]) => [name, f.doc])),
  examples: ["{q.age} >= 18 and {hidden.segment} == 'smb'", "iif({q.nps} >= 9, 'promoter', iif({q.nps} >= 7, 'passive', 'detractor'))", "sum(pluck({q.kids}, 'age'))", "containsAny({q.features}, ['api', 'sso'])"],
};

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
      description: "All surveys (not archived unless includeArchived) with status, revision and published version.",
      input: z.object({ status: z.enum(["draft", "open", "closed", "archived"]).optional(), includeArchived: z.boolean().optional() }),
      readOnly: true,
      handler: async ({ status, includeArchived }) => (await ctx.store.listSurveys({ ...(status ? { status } : {}), ...(includeArchived ? { includeArchived } : {}) })).filter((s) => !ctx.surveyAccess || ctx.surveyAccess(s.id)),
    }),
    tool({
      name: "duplicate_survey",
      title: "Duplicate survey",
      description: "Copy a survey's draft into a new draft survey (no versions or responses). Default title '<title> (copy)'.",
      input: z.object({ surveyId, newId: Id.optional(), title: LocalizedText.optional() }),
      handler: async ({ surveyId, newId, title }) => {
        const row = await ctx.store.duplicateSurvey(surveyId, { ...(newId ? { newId } : {}), ...(title ? { title } : {}) });
        await ctx.store.audit(ctx.actor ?? "mcp", "duplicate_survey", row.id, { from: surveyId });
        return row;
      },
    }),
    tool({
      name: "get_survey",
      title: "Get survey",
      description:
        "The draft survey JSON, its revision, a one-line-per-element outline and open validation problems. Use format 'outline' for a cheap overview before editing.",
      input: z.object({ surveyId, format: z.enum(["full", "outline"]).optional().describe("Default full.") }),
      readOnly: true,
      handler: async ({ surveyId, format }) => {
        const { row, survey } = await ctx.store.getDraft(surveyId);
        const check = validateSurvey(survey);
        const changes = await ctx.store.draftChanges(surveyId);
        return {
          ...row,
          liveVersion: row.status === "draft" ? null : row.publishedVersion,
          unpublishedChanges: changes ? !changes.same : null,
          changeSummary: changes?.summary ?? null,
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
          .enum(["survey", "question", "page", "condition", "ending", "quota", "welcome", "theme", "settings", "expressions", "background", "block", "closedPage"])
          .optional()
          .describe("Default: question types only, plus the list of parts. 'expressions' = formula syntax and functions; background, block (welcome/end page content) and closedPage are the look's parts."),
      }),
      readOnly: true,
      handler: async ({ part }) => {
        if (!part) return { questionTypes: QUESTION_TYPES, parts: ["survey", "question", "page", "condition", "ending", "quota", "welcome", "theme", "settings", "expressions", "background", "block", "closedPage"] };
        if (part === "expressions") return EXPRESSIONS;
        const map = { survey: Survey, question: Question, page: Page, condition: Condition, ending: Ending, quota: Quota, welcome: Welcome, theme: Theme, settings: Settings, background: Background, block: ContentBlock, closedPage: ClosedPage };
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
      handler: async ({ title, id, defaultLanguage, survey }) => {
        let doc: Survey;
        if (survey) {
          const shape = Survey.safeParse(survey);
          if (!shape.success) throw new ToolError("Survey JSON does not fit the format", shape.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
          doc = shape.data;
        } else {
          if (!title) throw new ToolError("Give a title or a full survey.");
          const defaults = await newSurveyDefaults(ctx.store);
          doc = { ...ops.newSurvey(title, { ...(id ? { id } : {}), ...(defaultLanguage ?? defaults.defaultLanguage ? { defaultLanguage: defaultLanguage ?? defaults.defaultLanguage! } : {}) }), ...(defaults.settings ? { settings: defaults.settings } : {}), ...(defaults.theme ? { theme: defaults.theme } : {}) };
        }
        const row = await ctx.store.createSurvey(doc);
        await ctx.store.audit(ctx.actor ?? "mcp", "create_survey", row.id);
        const check = validateSurvey((await ctx.store.getDraft(row.id)).survey);
        return { ...row, ok: check.ok, errors: check.errors, warnings: check.warnings, outline: ops.outline((await ctx.store.getDraft(row.id)).survey) };
      },
    }),
    tool({
      name: "replace_survey",
      title: "Replace whole survey",
      description: "Overwrite the draft with a complete survey JSON. Prefer the specific edit tools for small changes.",
      input: z.object({ surveyId, survey: z.record(z.string(), z.unknown()), expectedRevision }),
      destructive: true,
      handler: async ({ surveyId, survey, expectedRevision }) => edit(ctx, surveyId, () => survey as Survey, expectedRevision),
    }),
    tool({
      name: "validate_survey",
      title: "Validate survey",
      description: "Check a stored draft (surveyId) or any survey JSON (survey) without saving. Returns errors and warnings with JSON paths.",
      input: z.object({ surveyId: surveyId.optional(), survey: z.record(z.string(), z.unknown()).optional() }),
      readOnly: true,
      handler: async ({ surveyId, survey }) => {
        const doc = survey ?? (surveyId ? (await ctx.store.getDraft(surveyId)).survey : undefined);
        if (!doc) throw new ToolError("Give surveyId or survey.");
        const r = validateSurvey(doc);
        return { ok: r.ok, errors: r.errors, warnings: [...r.warnings, ...(await missingMediaWarnings(ctx.store, doc))] };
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
      handler: async ({ surveyId, expectedRevision, ...patch }) => edit(ctx, surveyId, (s) => ops.updateSurvey(s, patch), expectedRevision),
    }),
    tool({
      name: "set_welcome_page",
      title: "Set welcome page",
      description: "Add or replace the welcome page shown before the first page (title, message, button label, image, estimated minutes). welcome: null removes it.",
      input: z.object({ surveyId, welcome: Welcome.nullable(), expectedRevision }),
      handler: async ({ surveyId, welcome, expectedRevision }) => edit(ctx, surveyId, (s) => ops.setWelcome(s, welcome), expectedRevision),
    }),
    tool({
      name: "add_page",
      title: "Add page",
      description: "Insert a page with its questions, after a given page or at an index (default: last). Logic can be added later with add_logic_rule.",
      input: z.object({ surveyId, page: Page, after: Id.optional(), index: z.number().int().min(0).optional(), expectedRevision }),
      handler: async ({ surveyId, page, after, index, expectedRevision }) =>
        edit(ctx, surveyId, (s) => ops.addPage(s, page, { ...(after ? { after } : {}), ...(index !== undefined ? { index } : {}) }), expectedRevision),
    }),
    tool({
      name: "update_page",
      title: "Update page",
      description:
        "Change a page's title, description, time limit or random order (randomizeQuestions; randomGroup = neighbouring pages with the same group are shown in random order). Use set_display_condition for showIf and the question/logic tools for its contents. null removes a field.",
      input: z.object({
        surveyId,
        pageId: Id,
        title: LocalizedText.nullable().optional(),
        description: LocalizedText.nullable().optional(),
        randomizeQuestions: z.boolean().nullable().optional(),
        randomGroup: Id.nullable().optional(),
        timeLimitSeconds: z.number().int().min(5).nullable().optional(),
        expectedRevision,
      }),
      handler: async ({ surveyId, pageId, expectedRevision, ...patch }) => edit(ctx, surveyId, (s) => ops.updatePage(s, pageId, patch), expectedRevision),
    }),
    tool({
      name: "remove_page",
      title: "Remove page",
      description: "Delete a page and its questions. Rules that point at it are reported as errors afterwards.",
      input: z.object({ surveyId, pageId: Id, expectedRevision }),
      destructive: true,
      handler: async ({ surveyId, pageId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.removePage(s, pageId), expectedRevision),
    }),
    tool({
      name: "move_page",
      title: "Move page",
      description: "Move a page to a new 0-based position.",
      input: z.object({ surveyId, pageId: Id, index: z.number().int().min(0), expectedRevision }),
      handler: async ({ surveyId, pageId, index, expectedRevision }) => edit(ctx, surveyId, (s) => ops.movePage(s, pageId, index), expectedRevision),
    }),
    tool({
      name: "add_question",
      title: "Add question",
      description: `Add a question to a page, a panel or a dynamic panel's template (pageId = the page, panel or dynamic panel id; default: at the end). Types: ${QUESTION_TYPES.join(", ")}. See get_survey_format part 'question' for every field.`,
      input: z.object({ surveyId, pageId: Id.describe("Page, panel or dynamic panel id."), question: Question, index: z.number().int().min(0).optional(), expectedRevision }),
      handler: async ({ surveyId, pageId, question, index, expectedRevision }) => edit(ctx, surveyId, (s) => ops.addQuestion(s, pageId, question, index), expectedRevision),
    }),
    tool({
      name: "update_question",
      title: "Update question",
      description: "Patch a question's fields (title, options, required, validation...). Keys set to null are removed. The id cannot change here: use rename_id.",
      input: z.object({ surveyId, questionId: Id, patch: z.record(z.string(), z.unknown()), expectedRevision }),
      handler: async ({ surveyId, questionId, patch, expectedRevision }) => edit(ctx, surveyId, (s) => ops.updateQuestion(s, questionId, patch), expectedRevision),
    }),
    tool({
      name: "convert_question",
      title: "Change question type",
      description:
        "Change a question's type (the Creator's type converter). Keeps the id, texts, conditions and validators; options carry over between choice types (image_picker gets placeholder pictures), rows between matrices, and a panel becomes a dynamic panel (its questions become the template) and back. Fields the new type doesn't have are dropped.",
      input: z.object({ surveyId, questionId: Id, type: z.enum(QUESTION_TYPES as [string, ...string[]]), expectedRevision }),
      handler: async ({ surveyId, questionId, type, expectedRevision }) => edit(ctx, surveyId, (s) => ops.convertQuestion(s, questionId, type as QuestionType), expectedRevision),
    }),
    tool({
      name: "remove_question",
      title: "Remove question",
      description: "Delete a question. Conditions that use it are reported as errors afterwards.",
      input: z.object({ surveyId, questionId: Id, expectedRevision }),
      destructive: true,
      handler: async ({ surveyId, questionId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.removeQuestion(s, questionId), expectedRevision),
    }),
    tool({
      name: "move_question",
      title: "Move question",
      description: "Move a question to another page, panel or dynamic panel template and/or position. Panels can't go inside panels.",
      input: z.object({ surveyId, questionId: Id, toPageId: Id.describe("Page, panel or dynamic panel id."), index: z.number().int().min(0).optional(), expectedRevision }),
      handler: async ({ surveyId, questionId, toPageId, index, expectedRevision }) => edit(ctx, surveyId, (s) => ops.moveQuestion(s, questionId, toPageId, index), expectedRevision),
    }),
    tool({
      name: "rename_id",
      title: "Rename id",
      description: "Rename a page, question, ending, variable, hidden field, quota or rule id, updating every condition, jump and piping token that uses it.",
      input: z.object({ surveyId, from: Id, to: Id, expectedRevision }),
      handler: async ({ surveyId, from, to, expectedRevision }) => edit(ctx, surveyId, (s) => ops.renameId(s, from, to), expectedRevision),
    }),
    tool({
      name: "set_ending",
      title: "Add or update end page",
      description:
        "Add or replace an end page by id. kind: complete (thank-you), screenout (not eligible) or quota_full (their group is full). Optional redirectUrl.",
      input: z.object({ surveyId, ending: Ending, expectedRevision }),
      handler: async ({ surveyId, ending, expectedRevision }) => edit(ctx, surveyId, (s) => ops.upsertEnding(s, ending), expectedRevision),
    }),
    tool({
      name: "remove_ending",
      title: "Remove end page",
      description: "Delete an end page.",
      input: z.object({ surveyId, endingId: Id, expectedRevision }),
      destructive: true,
      handler: async ({ surveyId, endingId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.removeEnding(s, endingId), expectedRevision),
    }),
    tool({
      name: "set_variable",
      title: "Add or update variable",
      description: "Declare a survey variable (number or text) for scoring, counters or piping ({{var.id}}). Set it with setVariable actions in logic rules.",
      input: z.object({ surveyId, variable: Variable, remove: z.boolean().optional(), expectedRevision }),
      handler: async ({ surveyId, variable, remove, expectedRevision }) =>
        edit(ctx, surveyId, (s) => (remove ? ops.removeVariable(s, variable.id) : ops.upsertVariable(s, variable)), expectedRevision),
    }),
    tool({
      name: "set_hidden_field",
      title: "Add or update hidden field",
      description: "Declare a hidden field filled from the link (?id=value) or the invitation's contact attributes, e.g. customer_id or segment. Usable in conditions, quotas and piping.",
      input: z.object({ surveyId, field: HiddenField, remove: z.boolean().optional(), expectedRevision }),
      handler: async ({ surveyId, field, remove, expectedRevision }) =>
        edit(ctx, surveyId, (s) => (remove ? ops.removeHiddenField(s, field.id) : ops.upsertHiddenField(s, field)), expectedRevision),
    }),
    tool({
      name: "import_surveyjs_json",
      title: "Import SurveyJS JSON",
      description:
        "Create a draft survey from a SurveyJS survey JSON (pages, panels, dynamic panels, question types, choices, visibleIf/enableIf/requiredIf, validators, calculated values, triggers, completed pages, languages). Returns the new survey id, what could not be mapped (warnings) and open problems.",
      input: z.object({
        json: z.union([z.string(), z.record(z.string(), z.unknown())]).describe("The SurveyJS JSON, as an object or a JSON string."),
        id: Id.optional().describe("Optional slug for the new survey."),
      }),
      handler: async ({ json, id }) => {
        let parsed: unknown = json;
        if (typeof json === "string") {
          try {
            parsed = JSON.parse(json);
          } catch {
            throw new ToolError("json is not valid JSON.");
          }
        }
        let imported: ReturnType<typeof importSurveyJs>;
        try {
          imported = importSurveyJs(parsed, id ? { id } : {});
        } catch (e) {
          throw new ToolError((e as Error).message);
        }
        const row = await ctx.store.createSurvey(imported.survey);
        await ctx.store.audit(ctx.actor ?? "mcp", "import_surveyjs_json", row.id, { warnings: imported.warnings.length });
        const check = validateSurvey((await ctx.store.getDraft(row.id)).survey);
        return { ...row, importWarnings: imported.warnings, ok: check.ok, errors: check.errors, warnings: check.warnings, outline: ops.outline((await ctx.store.getDraft(row.id)).survey) };
      },
    }),
    tool({
      name: "duplicate_page",
      title: "Duplicate page",
      description: "Copy a page (with its questions and rules) right after itself, or at index. Copies get fresh ids (<id>_copy); references inside the copy point to the copy.",
      input: z.object({ surveyId, pageId: Id, newId: Id.optional(), index: z.number().int().min(0).optional(), expectedRevision }),
      handler: async ({ surveyId, pageId, newId, index, expectedRevision }) =>
        edit(ctx, surveyId, (s) => ops.duplicatePage(s, pageId, { ...(newId ? { newId } : {}), ...(index !== undefined ? { index } : {}) }), expectedRevision),
    }),
    tool({
      name: "duplicate_question",
      title: "Duplicate question",
      description: "Copy a question (or a whole panel) right after itself with fresh ids (<id>_copy, or newId).",
      input: z.object({ surveyId, questionId: Id, newId: Id.optional(), expectedRevision }),
      handler: async ({ surveyId, questionId, newId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.duplicateQuestion(s, questionId, newId ? { newId } : {}), expectedRevision),
    }),
    tool({
      name: "set_randomization",
      title: "Set random order",
      description:
        "Random order per respondent. On a page: randomizeQuestions, and randomGroup (neighbouring pages with the same group are shuffled). On a choice/ranking question: randomize options, keeping fixedOptions in place (e.g. 'none', 'other'). On a matrix: randomize rows.",
      input: z.object({
        surveyId,
        targetId: Id.describe("Page or question id."),
        randomize: z.boolean().optional().describe("Questions: shuffle options (matrix: rows)."),
        fixedOptions: z.array(Id).optional().describe("Option ids that keep their position. Replaces the current fixed set."),
        randomizeQuestions: z.boolean().optional().describe("Pages: shuffle the page's questions."),
        randomGroup: Id.nullable().optional().describe("Pages: group id, null to remove."),
        expectedRevision,
      }),
      handler: async ({ surveyId, targetId, randomize, fixedOptions, randomizeQuestions, randomGroup, expectedRevision }) =>
        edit(
          ctx,
          surveyId,
          (s) => {
            if (s.pages.some((p) => p.id === targetId)) {
              if (randomize !== undefined || fixedOptions) throw new ToolError("For pages use randomizeQuestions and randomGroup.");
              return ops.updatePage(s, targetId, { ...(randomizeQuestions !== undefined ? { randomizeQuestions: randomizeQuestions || null } : {}), ...(randomGroup !== undefined ? { randomGroup } : {}) });
            }
            if (randomizeQuestions !== undefined || randomGroup !== undefined) throw new ToolError("randomizeQuestions and randomGroup are page settings.");
            const q = s.pages.flatMap((p) => p.questions.flatMap((x) => [x, ...(x.type === "panel" ? x.questions : x.type === "dynamic_panel" ? x.template : [])])).find((x) => x.id === targetId);
            if (!q) throw new ToolError(`No page or question '${targetId}'.`);
            const patch: Record<string, unknown> = {};
            if (randomize !== undefined) {
              if (q.type === "matrix") patch.randomizeRows = randomize || null;
              else if ("randomize" in q || ["single_choice", "multiple_choice", "ranking", "tagbox", "image_picker"].includes(q.type)) patch.randomize = randomize || null;
              else throw new ToolError(`'${targetId}' (${q.type}) has nothing to randomise.`);
            }
            if (fixedOptions) {
              if (!("options" in q)) throw new ToolError(`'${targetId}' has no options.`);
              const missing = fixedOptions.filter((id) => !q.options.some((o) => o.id === id));
              if (missing.length) throw new ToolError(`Not options of '${targetId}': ${missing.join(", ")}.`);
              patch.options = q.options.map(({ fixed: _f, ...o }) => (fixedOptions.includes(o.id) ? { ...o, fixed: true } : o));
            }
            return ops.updateQuestion(s, targetId, patch);
          },
          expectedRevision,
        ),
    }),
    tool({
      name: "set_ranking",
      title: "Set ranking (how many to rank)",
      description:
        "Configure a ranking question: mode 'all' (respondents put every item in order) or 'top' (they pick and order only their top N: top = the most, min = the fewest, default exactly N), its items (replaces the options) and random order. Respondents rank by drag and drop or move buttons; the instruction text and the answer check follow these settings. Returns the instruction respondents see.",
      input: z.object({
        surveyId,
        questionId: Id,
        mode: z.enum(["all", "top"]).optional().describe("all = rank every item (default); top = rank only the top N."),
        top: z.number().int().min(1).optional().describe("Top mode: the most items to rank (N). Default 3 when switching to top, capped at the number of items."),
        min: z.number().int().min(1).nullable().optional().describe("Top mode: the fewest items to rank (default top = exactly N). null resets."),
        items: z.array(Option).min(2).optional().describe("The items to rank (replaces the options)."),
        randomize: z.boolean().optional().describe("Show the items in random order per respondent."),
        expectedRevision,
      }),
      handler: async ({ surveyId, questionId, mode, top, min, items, randomize, expectedRevision }) => {
        let instruction = "";
        const result = await edit(
          ctx,
          surveyId,
          (s) => {
            const q = findQuestion(s, questionId);
            if (!q) throw new ToolError(`No question '${questionId}'.`);
            if (q.type !== "ranking") throw new ToolError(`'${questionId}' is a ${q.type} question; use convert_question to make it a ranking first.`);
            const count = items ? items.length + choiceOptions(s, { ...q, options: [] }).length : choiceOptions(s, q).length;
            const wantMode = mode ?? (top !== undefined || (min !== undefined && min !== null) ? "top" : (q.rankMode ?? (q.rankTop !== undefined ? "top" : "all")));
            const patch: Record<string, unknown> = {};
            if (items) patch.options = items;
            if (randomize !== undefined) patch.randomize = randomize || null;
            if (wantMode === "all") {
              if (top !== undefined || (min !== undefined && min !== null)) throw new ToolError("top and min only apply to mode 'top'.");
              Object.assign(patch, { rankMode: null, rankTop: null, rankMin: null });
            } else {
              const n = top ?? q.rankTop ?? Math.min(3, count);
              if (n > count) throw new ToolError(`top is ${n} but '${questionId}' has only ${count} items.`);
              const lo = min === null ? undefined : (min ?? (top === undefined ? q.rankMin : undefined));
              if (lo !== undefined && lo > n) throw new ToolError(`min (${lo}) is larger than top (${n}).`);
              Object.assign(patch, { rankMode: "top", rankTop: n, rankMin: lo === undefined || lo === n ? null : lo });
            }
            const next = ops.updateQuestion(s, questionId, patch);
            const nq = findQuestion(next, questionId) as Extract<Question, { type: "ranking" }>;
            instruction = rankingInstruction(s.defaultLanguage ?? "en", rankingLimits(nq, choiceOptions(next, nq).length));
            return next;
          },
          expectedRevision,
        );
        return { ...result, instruction };
      },
    }),
    tool({
      name: "get_translations",
      title: "Get translations",
      description: "Every translatable text by key (survey.title, <questionId>.title, <questionId>.options.<optionId>...) with the default-language source and the translation for a language (null when missing).",
      input: z.object({ surveyId, language: LanguageCode, missingOnly: z.boolean().optional() }),
      readOnly: true,
      handler: async ({ surveyId, language, missingOnly }) => {
        const texts = ops.getTranslations((await ctx.store.getDraft(surveyId)).survey, language);
        const shown = missingOnly ? texts.filter((t) => t.translation === null) : texts;
        return { language, total: texts.length, missing: texts.filter((t) => t.translation === null).length, texts: shown };
      },
    }),
    tool({
      name: "set_translation",
      title: "Set translations",
      description: "Set texts in a language by key (from get_translations), e.g. { \"nps.title\": \"...\" }. Adds the language to the survey's languages. Works for the default language too (replaces the source text).",
      input: z.object({ surveyId, language: LanguageCode, texts: z.record(z.string(), z.string().min(1)), expectedRevision }),
      handler: async ({ surveyId, language, texts, expectedRevision }) => edit(ctx, surveyId, (s) => ops.setTranslations(s, language, texts), expectedRevision),
    }),
  ];
}
