/**
 * Survey JSON format, version 1.
 *
 * This file is the single source of truth for what a survey is. The API, the
 * builder UI, the respondent renderer and the MCP server all use these types,
 * and packages/schema/survey.schema.json is generated from them
 * (npm run schema:json). Keep it flat and explicit: coding agents write this
 * JSON by hand, so every field name should be guessable.
 */
import { z } from "zod";

export const SCHEMA_VERSION = 1 as const;

/** Ids for pages, questions, options, endings, variables. Stable, human readable. */
export const Id = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, "Use letters, digits, _ or -, start with a letter, max 64 chars")
  .describe("Stable identifier, e.g. 'nps' or 'q_reason'. Never reuse an id for a different meaning.");

/** BCP 47 language tag, e.g. en, si, ta, en-GB. */
export const LanguageCode = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "BCP 47 tag such as en, si, ta");

/**
 * Text shown to respondents. Either a plain string (default language) or a map
 * of language code to text. May contain piping tokens:
 * {{q.<questionId>}}, {{var.<variableId>}}, {{hidden.<fieldId>}}.
 */
export const LocalizedText = z
  .union([z.string(), z.record(z.string(), z.string())])
  .describe("Plain string, or { \"en\": \"...\", \"si\": \"...\" }. Supports {{q.id}}, {{var.id}}, {{hidden.id}} piping.");

export const HexColor = z.string().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Hex colour like #1F6FEB");

/** Reserved option id used when a choice question has allowOther. */
export const OTHER_OPTION_ID = "other";

// ---------------------------------------------------------------------------
// Conditions (display logic, branching, quotas)
// ---------------------------------------------------------------------------

export const ConditionOp = z.enum([
  "equals",
  "notEquals",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "contains",
  "notContains",
  "includesAny",
  "includesAll",
  "includesNone",
  "answered",
  "notAnswered",
]);
export type ConditionOp = z.infer<typeof ConditionOp>;

const Scalar = z.union([z.string(), z.number(), z.boolean()]);
const ConditionValue = z.union([Scalar, z.array(Scalar)]).describe(
  "Compared value. Option ids for choice questions, numbers for rating/NPS/CSAT/CES, [min,max] for between. Omit for answered/notAnswered.",
);

const QuestionLeaf = z
  .object({ question: Id, op: ConditionOp, value: ConditionValue.optional(), row: Id.optional() })
  .strict()
  .describe("Compare an answer. For matrix questions set row to compare one row's column id.");
const VariableLeaf = z.object({ variable: Id, op: ConditionOp, value: ConditionValue.optional() }).strict();
const HiddenLeaf = z.object({ hidden: Id, op: ConditionOp, value: ConditionValue.optional() }).strict();
const ExprLeaf = z
  .object({ expr: z.string().min(1) })
  .strict()
  .describe("True when the expression is truthy, e.g. \"{q.age} >= 18 and {hidden.segment} == 'smb'\". Use when JSON conditions are not enough.");

export type Condition =
  | z.infer<typeof QuestionLeaf>
  | z.infer<typeof VariableLeaf>
  | z.infer<typeof HiddenLeaf>
  | z.infer<typeof ExprLeaf>
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export const Condition: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    QuestionLeaf,
    VariableLeaf,
    HiddenLeaf,
    ExprLeaf,
    z.object({ all: z.array(Condition).min(1) }).strict(),
    z.object({ any: z.array(Condition).min(1) }).strict(),
    z.object({ not: Condition }).strict(),
  ]),
);

export const Action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("jumpTo"), page: Id }).strict().describe("Go to a later page."),
  z.object({ type: z.literal("end"), ending: Id.optional() }).strict().describe("Finish now, showing this ending."),
  z
    .object({
      type: z.literal("setVariable"),
      variable: Id,
      value: Scalar.optional(),
      add: z.number().optional(),
      expr: z.string().min(1).optional().describe("Set to the result of an expression, e.g. \"{var.score} * 2\"."),
    })
    .strict()
    .describe("Set a variable to value, add a number to it (scoring), or set it to an expression's result."),
  z
    .object({
      type: z.literal("setAnswer"),
      question: Id.describe("A question on a later page."),
      value: Scalar.optional(),
      expr: z.string().min(1).optional().describe("e.g. \"{q.home_city}\" to copy an earlier answer."),
    })
    .strict()
    .describe("Pre-fill a later question (copy or compute an answer). The respondent can still change it; it is used when they leave it as it is."),
]);
export type Action = z.infer<typeof Action>;

export const LogicRule = z
  .object({
    id: Id.optional().describe("Lets tools update or remove this rule. The MCP server assigns one when missing."),
    if: Condition,
    then: z.array(Action).min(1),
  })
  .strict()
  .describe("Checked in order after the page is answered. setVariable and setAnswer actions always run; the first jumpTo/end wins.");
export type LogicRule = z.infer<typeof LogicRule>;

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

/**
 * One answer. Shapes per question type:
 * single_choice / dropdown: option id ("other" with otherText for allowOther)
 * multiple_choice: option ids; ranking: option ids in rank order
 * rating / nps / csat / ces: number; open_text: string (number for inputType number)
 * date: "YYYY-MM-DD"; file_upload: file ids; matrix: { rowId: columnId | columnId[] }
 * tagbox: option ids; image_picker: option id, or ids when multiple
 * multiple_text: { itemId: text | number }; slider: number, or [low, high] when range
 * signature: PNG data URL or uploaded file id; expression: computed by the engine
 * matrix_dropdown: { rowId: { columnId: cell } }; matrix_dynamic: [{ columnId: cell }, ...]
 * dynamic_panel: [{ questionId: answer }, ...]
 */
export type AnswerValue = string | number | boolean | null | AnswerValue[] | { [key: string]: AnswerValue };
export const AnswerValue: z.ZodType<AnswerValue> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(AnswerValue), z.record(z.string(), AnswerValue)]),
);

export const Option = z
  .object({
    id: Id,
    label: LocalizedText,
    value: z.union([z.string(), z.number()]).optional().describe("Export/code value, defaults to the id."),
    exclusive: z.boolean().optional().describe("Multiple choice: selecting this clears the others (e.g. 'None of these')."),
    showIf: Condition.optional().describe("Offer this option only when true (hidden options can't be chosen)."),
    fixed: z.boolean().optional().describe("Keep this option in place when options are randomised (e.g. 'None of these' last)."),
    enableIf: Condition.optional().describe("Shown but not selectable unless true."),
  })
  .strict();
export type Option = z.infer<typeof Option>;

export const ExprValidator = z
  .object({
    expr: z.string().min(1).describe("Must be truthy for a non-empty answer, e.g. \"{q.end} >= {q.start}\"."),
    message: LocalizedText.describe("Shown when the check fails."),
  })
  .strict();

const base = {
  id: Id,
  title: LocalizedText,
  description: LocalizedText.optional(),
  required: z.boolean().optional().describe("Default false."),
  showIf: Condition.optional().describe("Show the question only when this is true."),
  validators: z.array(ExprValidator).optional().describe("Extra checks written as expressions, run when the question is answered."),
  requiredIf: Condition.optional().describe("Required only when this is true (in addition to required)."),
  enableIf: Condition.optional().describe("Read-only unless this is true. A disabled question keeps its defaultValue and is never required."),
  defaultValue: AnswerValue.optional().describe("Pre-filled answer, same shape as the answer."),
  allowComment: z.boolean().optional().describe("Show a free-text comment box under the question (exported as <id>_comment)."),
  commentLabel: LocalizedText.optional(),
  correctAnswer: AnswerValue.optional().describe("Quiz: the right answer (same shape as the answer). Lists match in any order, except ranking."),
  points: z.number().min(0).optional().describe("Quiz: points for a correct answer. Default 1."),
};

export const OptionsFrom = z
  .object({
    question: Id.describe("A choice question on an earlier page."),
    mode: z.enum(["selected", "unselected", "all"]).optional().describe("Default selected."),
  })
  .strict()
  .describe("Carry forward options from another question. They come before this question's own options (e.g. 'None of these').");

const ScaleLabels = {
  minLabel: LocalizedText.optional(),
  maxLabel: LocalizedText.optional(),
};

export const SingleChoiceQuestion = z
  .object({
    ...base,
    type: z.literal("single_choice"),
    options: z.array(Option).describe("At least 2, counting carried-forward options."),
    optionsFrom: OptionsFrom.optional(),
    allowOther: z.boolean().optional(),
    otherLabel: LocalizedText.optional(),
    randomize: z.boolean().optional(),
    layout: z.enum(["list", "buttons"]).optional(),
  })
  .strict();

export const MultipleChoiceQuestion = z
  .object({
    ...base,
    type: z.literal("multiple_choice"),
    options: z.array(Option).describe("At least 2, counting carried-forward options."),
    optionsFrom: OptionsFrom.optional(),
    selectAll: z.boolean().optional().describe("Show a 'Select all' shortcut (not stored as an answer)."),
    selectAllLabel: LocalizedText.optional(),
    allowOther: z.boolean().optional(),
    otherLabel: LocalizedText.optional(),
    randomize: z.boolean().optional(),
    minSelect: z.number().int().min(0).optional(),
    maxSelect: z.number().int().min(1).optional(),
  })
  .strict();

export const DropdownQuestion = z
  .object({
    ...base,
    type: z.literal("dropdown"),
    options: z.array(Option).describe("At least 1, counting carried-forward options."),
    optionsFrom: OptionsFrom.optional(),
    placeholder: LocalizedText.optional(),
    searchable: z.boolean().optional(),
  })
  .strict();

export const RatingQuestion = z
  .object({
    ...base,
    type: z.literal("rating"),
    min: z.number().int().min(0).max(1).optional().describe("Default 1."),
    max: z.number().int().min(2).max(10).optional().describe("Default 5."),
    style: z.enum(["stars", "numbers", "smileys", "hearts"]).optional(),
    ...ScaleLabels,
  })
  .strict();

export const NpsQuestion = z
  .object({ ...base, type: z.literal("nps"), ...ScaleLabels })
  .strict()
  .describe("Net Promoter Score, fixed 0-10. Promoters 9-10, passives 7-8, detractors 0-6.");

export const CsatQuestion = z
  .object({
    ...base,
    type: z.literal("csat"),
    scale: z.union([z.literal(3), z.literal(5)]).optional().describe("Default 5."),
    style: z.enum(["smileys", "stars", "numbers"]).optional(),
    ...ScaleLabels,
  })
  .strict()
  .describe("Customer satisfaction. CSAT % = share of top two boxes (4-5 on a 5 scale, 3 on a 3 scale).");

export const CesQuestion = z
  .object({
    ...base,
    type: z.literal("ces"),
    scale: z.union([z.literal(5), z.literal(7)]).optional().describe("Default 7."),
    ...ScaleLabels,
  })
  .strict()
  .describe("Customer effort score: 1 = very difficult ... 7 = very easy. Reported as the mean.");

export const MatrixQuestion = z
  .object({
    ...base,
    type: z.literal("matrix"),
    rows: z.array(z.object({ id: Id, label: LocalizedText }).strict()).min(1),
    columns: z.array(z.object({ id: Id, label: LocalizedText, value: z.number().optional() }).strict()).min(2),
    multiple: z.boolean().optional().describe("Allow several columns per row. Default false."),
    randomizeRows: z.boolean().optional(),
    requireAllRows: z.boolean().optional().describe("When required, every row must be answered. Default true."),
  })
  .strict();

export const RankingQuestion = z
  .object({
    ...base,
    type: z.literal("ranking"),
    options: z.array(Option).describe("At least 2, counting carried-forward options."),
    optionsFrom: OptionsFrom.optional(),
    randomize: z.boolean().optional(),
    rankTop: z.number().int().min(1).optional().describe("Only rank the top N. Default: all."),
  })
  .strict();

export const OpenTextQuestion = z
  .object({
    ...base,
    type: z.literal("open_text"),
    multiline: z.boolean().optional(),
    inputType: z.enum(["text", "email", "number", "phone", "url"]).optional(),
    placeholder: LocalizedText.optional(),
    validation: z
      .object({
        minLength: z.number().int().min(0).optional(),
        maxLength: z.number().int().min(1).optional(),
        pattern: z.string().optional().describe("JavaScript regular expression, without slashes."),
        patternMessage: LocalizedText.optional(),
        min: z.number().optional().describe("inputType number only."),
        max: z.number().optional().describe("inputType number only."),
      })
      .strict()
      .optional(),
  })
  .strict();

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");

export const DateQuestion = z
  .object({
    ...base,
    type: z.literal("date"),
    minDate: IsoDate.optional(),
    maxDate: IsoDate.optional(),
  })
  .strict();

export const FileUploadQuestion = z
  .object({
    ...base,
    type: z.literal("file_upload"),
    maxFiles: z.number().int().min(1).max(10).optional().describe("Default 1."),
    maxSizeMb: z.number().min(0.1).max(100).optional().describe("Per file. Default 10."),
    accept: z.array(z.string()).optional().describe("MIME types or extensions, e.g. ['image/*', '.pdf']."),
  })
  .strict();

export const BooleanQuestion = z
  .object({
    ...base,
    type: z.literal("boolean"),
    trueLabel: LocalizedText.optional().describe("Default 'Yes'."),
    falseLabel: LocalizedText.optional().describe("Default 'No'."),
  })
  .strict()
  .describe("Yes/no. Answer is true or false; compare with equals true/false.");

export const StatementBlock = z
  .object({
    id: Id,
    type: z.literal("statement"),
    title: LocalizedText,
    description: LocalizedText.optional(),
    showIf: Condition.optional(),
  })
  .strict()
  .describe("Text only, no answer (intro, consent notice, section header).");

export const TagboxQuestion = z
  .object({
    ...base,
    type: z.literal("tagbox"),
    options: z.array(Option).describe("At least 2, counting carried-forward options."),
    optionsFrom: OptionsFrom.optional(),
    allowOther: z.boolean().optional(),
    otherLabel: LocalizedText.optional(),
    randomize: z.boolean().optional(),
    minSelect: z.number().int().min(0).optional(),
    maxSelect: z.number().int().min(1).optional(),
    placeholder: LocalizedText.optional(),
  })
  .strict()
  .describe("Multi-select dropdown with search (tags). Answer: option ids, coded like multiple_choice.");

export const ImageOption = Option.extend({ imageUrl: z.string().url() }).strict();

export const ImagePickerQuestion = z
  .object({
    ...base,
    type: z.literal("image_picker"),
    options: z.array(ImageOption).describe("At least 2. label is the alt text and the export label."),
    optionsFrom: OptionsFrom.optional(),
    multiple: z.boolean().optional().describe("Allow several pictures. Default false."),
    minSelect: z.number().int().min(0).optional(),
    maxSelect: z.number().int().min(1).optional(),
    showLabels: z.boolean().optional(),
    randomize: z.boolean().optional(),
  })
  .strict()
  .describe("Choose one (or several) pictures.");

export const ImageBlock = z
  .object({
    id: Id,
    type: z.literal("image"),
    imageUrl: z.string().url(),
    alt: LocalizedText.describe("Alternative text for screen readers."),
    title: LocalizedText.optional(),
    description: LocalizedText.optional(),
    width: z.number().int().min(16).max(2000).optional().describe("Display width in px."),
    showIf: Condition.optional(),
  })
  .strict()
  .describe("A picture, no answer.");

export const TextItem = z
  .object({
    id: Id,
    label: LocalizedText,
    inputType: z.enum(["text", "email", "number", "phone", "url"]).optional(),
    placeholder: LocalizedText.optional(),
    required: z.boolean().optional(),
  })
  .strict();

export const MultipleTextQuestion = z
  .object({
    ...base,
    type: z.literal("multiple_text"),
    items: z.array(TextItem).min(1),
    columns: z.number().int().min(1).max(4).optional().describe("Layout columns. Default 1."),
  })
  .strict()
  .describe("Several labelled text boxes in one question (e.g. name, email, phone). Answer: { itemId: value }.");

export const SliderQuestion = z
  .object({
    ...base,
    type: z.literal("slider"),
    min: z.number().optional().describe("Default 0."),
    max: z.number().optional().describe("Default 100."),
    step: z.number().positive().optional().describe("Default 1."),
    range: z.boolean().optional().describe("Two handles: answer is [low, high]."),
    ...ScaleLabels,
  })
  .strict();

export const SignatureQuestion = z
  .object({
    ...base,
    type: z.literal("signature"),
    width: z.number().int().min(100).max(2000).optional(),
    height: z.number().int().min(50).max(1000).optional(),
    penColor: HexColor.optional(),
  })
  .strict()
  .describe("Signature pad. Answer: PNG data URL or uploaded file id. Exported as signed 1/0.");

export const ExpressionBlock = z
  .object({
    id: Id,
    type: z.literal("expression"),
    title: LocalizedText,
    description: LocalizedText.optional(),
    showIf: Condition.optional(),
    expression: z.string().min(1).describe("Uses answers above it, e.g. \"{q.price} * {q.qty}\"."),
    format: z.enum(["number", "currency", "percent", "text"]).optional().describe("Default number."),
    currency: z.string().regex(/^[A-Z]{3}$/).optional().describe("ISO 4217, e.g. LKR, USD."),
    decimals: z.number().int().min(0).max(10).optional(),
  })
  .strict()
  .describe("Shows a calculated value (total, score). The engine computes and stores it; respondents can't edit it.");

export const CellOption = z.object({ id: Id, label: LocalizedText, value: z.union([z.string(), z.number()]).optional() }).strict();

export const MatrixCellColumn = z
  .object({
    id: Id,
    label: LocalizedText,
    cellType: z
      .enum(["dropdown", "single_choice", "multiple_choice", "text", "number", "boolean", "rating"])
      .describe("dropdown/single_choice: option id; multiple_choice: option ids; text; number; boolean; rating (1..max)."),
    options: z.array(CellOption).optional().describe("Choice cells. Default: the question's cellOptions."),
    max: z.number().optional().describe("rating cells: top of the 1..max scale, a whole number 2-10 (default 5); number cells: maximum."),
    min: z.number().optional().describe("number cells: minimum."),
    required: z.boolean().optional().describe("Every row must fill this column."),
  })
  .strict()
  .superRefine((c, ctx) => {
    // The 2-10 cap is the rating scale's; a number cell's max is any value (age 0-120).
    if (c.cellType === "rating" && c.max !== undefined && !(Number.isInteger(c.max) && c.max >= 2 && c.max <= 10))
      ctx.addIssue({ code: "custom", path: ["max"], message: "A rating cell's max must be a whole number from 2 to 10." });
    if (c.min !== undefined && c.max !== undefined && c.cellType === "number" && c.min > c.max)
      ctx.addIssue({ code: "custom", path: ["min"], message: "min is above max." });
  });

const matrixCells = {
  columns: z.array(MatrixCellColumn).min(1),
  cellOptions: z.array(CellOption).optional().describe("Shared options for choice columns without their own."),
};

export const MatrixDropdownQuestion = z
  .object({
    ...base,
    type: z.literal("matrix_dropdown"),
    rows: z.array(z.object({ id: Id, label: LocalizedText }).strict()).min(1),
    ...matrixCells,
  })
  .strict()
  .describe("Matrix where each column has its own input (dropdown, text, number, checkbox...). Answer: { rowId: { columnId: cell } }.");

export const MatrixDynamicQuestion = z
  .object({
    ...base,
    type: z.literal("matrix_dynamic"),
    ...matrixCells,
    minRows: z.number().int().min(0).optional(),
    maxRows: z.number().int().min(1).max(100).optional().describe("Default 10 (also the number of row slots in exports)."),
    addRowLabel: LocalizedText.optional(),
  })
  .strict()
  .describe("Table where respondents add rows (e.g. one row per household member). Answer: [{ columnId: cell }, ...].");

/** Every question type that can sit inside a panel or a dynamic panel (all but the panels themselves). */
export const LeafQuestion = z.discriminatedUnion("type", [
  SingleChoiceQuestion,
  MultipleChoiceQuestion,
  DropdownQuestion,
  RatingQuestion,
  NpsQuestion,
  CsatQuestion,
  CesQuestion,
  MatrixQuestion,
  RankingQuestion,
  OpenTextQuestion,
  DateQuestion,
  FileUploadQuestion,
  BooleanQuestion,
  StatementBlock,
  TagboxQuestion,
  ImagePickerQuestion,
  ImageBlock,
  MultipleTextQuestion,
  SliderQuestion,
  SignatureQuestion,
  ExpressionBlock,
  MatrixDropdownQuestion,
  MatrixDynamicQuestion,
]);
export type LeafQuestion = z.infer<typeof LeafQuestion>;

export const PanelBlock = z
  .object({
    id: Id,
    type: z.literal("panel"),
    title: LocalizedText.optional(),
    description: LocalizedText.optional(),
    showIf: Condition.optional().describe("Hides every question in the panel."),
    enableIf: Condition.optional().describe("Makes every question in the panel read-only unless true."),
    questions: z.array(LeafQuestion).min(1).describe("Ordinary questions: same ids, answers, logic and exports as questions on the page."),
    collapsed: z.boolean().optional().describe("Start collapsed (the respondent can open it)."),
  })
  .strict()
  .describe("A group of questions on a page (section box). Panels can't contain panels.");

export const DynamicPanelQuestion = z
  .object({
    ...base,
    type: z.literal("dynamic_panel"),
    template: z
      .array(LeafQuestion)
      .min(1)
      .describe("Questions asked once per entry. Their conditions may use earlier questions and the template questions above them."),
    minPanels: z.number().int().min(0).optional(),
    maxPanels: z.number().int().min(1).max(50).optional().describe("Default 10 (also the number of entry slots in exports)."),
    panelTitle: LocalizedText.optional().describe("Title of each entry; {{panel.index}} is the entry number."),
    addLabel: LocalizedText.optional(),
    removeLabel: LocalizedText.optional(),
  })
  .strict()
  .describe("Repeating group: the respondent adds one entry per item (e.g. per child, per car). Answer: [{ questionId: answer }, ...].");

export const Question = z.discriminatedUnion("type", [...LeafQuestion.options, PanelBlock, DynamicPanelQuestion]);
export type Question = z.infer<typeof Question>;
export type QuestionType = Question["type"];
export const QUESTION_TYPES = Question.options.map((o) => o.shape.type.value) as QuestionType[];

// ---------------------------------------------------------------------------
// Survey
// ---------------------------------------------------------------------------

export const Page = z
  .object({
    id: Id,
    title: LocalizedText.optional(),
    description: LocalizedText.optional(),
    showIf: Condition.optional(),
    questions: z.array(Question).min(1),
    logic: z.array(LogicRule).optional(),
    randomizeQuestions: z.boolean().optional().describe("Show this page's questions in random order (per respondent)."),
    randomGroup: Id.optional().describe(
      "Neighbouring pages with the same randomGroup are shown in random order (per respondent). Rules on them can't jump; a jump into the group goes to its first page.",
    ),
    timeLimitSeconds: z.number().int().min(5).optional().describe("Time allowed on this page; when it runs out the page is submitted as it is."),
  })
  .strict();
export type Page = z.infer<typeof Page>;

export const Ending = z
  .object({
    id: Id,
    kind: z
      .enum(["complete", "screenout", "quota_full"])
      .optional()
      .describe("screenout = disqualified, quota_full = the respondent's quota cell is full. Default complete."),
    title: LocalizedText,
    message: LocalizedText.optional(),
    redirectUrl: z.string().url().optional(),
  })
  .strict();
export type Ending = z.infer<typeof Ending>;

export const Welcome = z
  .object({
    enabled: z.boolean().optional().describe("Default true when the block exists."),
    title: LocalizedText,
    message: LocalizedText.optional(),
    buttonLabel: LocalizedText.optional().describe("Default 'Start'."),
    imageUrl: z.string().url().optional(),
    estimatedMinutes: z.number().int().min(1).optional().describe("Shown as 'About N minutes'."),
  })
  .strict()
  .describe("Welcome page shown before the first page. Not a page: it has no questions or logic.");
export type Welcome = z.infer<typeof Welcome>;

export const Variable = z
  .object({
    id: Id,
    type: z.enum(["number", "text"]),
    initial: z.union([z.number(), z.string()]).optional(),
    expression: z
      .string()
      .min(1)
      .optional()
      .describe("Calculated value: recomputed from answers whenever they change, e.g. \"{q.price} * {q.qty}\". Can't also be set by logic rules."),
  })
  .strict();

export const HiddenField = z
  .object({
    id: Id,
    description: z.string().optional(),
  })
  .strict()
  .describe("Value taken from the share link (?id=value) or the invitation, stored with the response.");

export const Quota = z
  .object({
    id: Id,
    name: z.string().optional(),
    limit: z.number().int().min(1),
    when: Condition.describe("A completed response that matches counts towards this quota."),
    ending: Id.optional().describe("Ending shown when the quota is full. Default: first quota_full ending, then first screenout ending."),
    checkAfterPage: Id.optional().describe(
      "Also check this quota right after this page (e.g. the screener page), so full cells exit early. It is always checked at the end.",
    ),
    active: z.boolean().optional().describe("Default true. false = count but never screen out."),
  })
  .strict();
export type Quota = z.infer<typeof Quota>;

export const Theme = z
  .object({
    preset: z.enum(["light", "dark", "minimal"]).optional(),
    primaryColor: HexColor.optional(),
    backgroundColor: HexColor.optional(),
    textColor: HexColor.optional(),
    fontFamily: z.string().optional(),
    radius: z.number().min(0).max(32).optional().describe("Corner radius in px."),
    logoUrl: z.string().url().optional(),
    logoAlt: z.string().optional(),
    hideBranding: z.boolean().optional().describe("Hide 'Made with Wexmira'. Always free."),
  })
  .strict();

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const Settings = z
  .object({
    progressBar: z.boolean().optional().describe("Default true."),
    allowBack: z.boolean().optional().describe("Default true."),
    showQuestionNumbers: z.boolean().optional(),
    identification: z
      .enum(["anonymous", "optional", "required"])
      .optional()
      .describe("anonymous: never store who answered. required: only invite/identified links. Default anonymous."),
    oneResponsePerPerson: z.boolean().optional(),
    responseLimit: z.number().int().min(1).optional(),
    closeAt: z.string().datetime({ offset: true }).optional(),
    savePartial: z.boolean().optional().describe("Store unfinished responses page by page. Default true."),
    timeLimitSeconds: z.number().int().min(10).optional().describe("Time allowed for the whole survey; when it runs out the survey completes."),
    showTimer: z.enum(["none", "page", "survey", "both"]).optional().describe("Default: shown when a time limit is set."),
    timeZone: z
      .string()
      .refine(validTimeZone, "Unknown time zone: use an IANA name such as Asia/Colombo")
      .optional()
      .describe("IANA time zone (e.g. Asia/Colombo) for today(), age() and other date expressions. Default: the server's time zone."),
    quiz: z
      .object({
        passPercent: z.number().min(0).max(100).optional().describe("Pass mark for {quiz.passed}."),
        showCorrectAnswers: z.boolean().optional().describe("Show the right answers at the end."),
      })
      .strict()
      .optional()
      .describe("Quiz options. A survey is a quiz when questions have correctAnswer."),
  })
  .strict();

export const Survey = z
  .object({
    $schema: z.string().optional(),
    schemaVersion: z.literal(SCHEMA_VERSION),
    id: Id.optional().describe("Slug. The server assigns one when missing."),
    title: LocalizedText,
    description: LocalizedText.optional(),
    defaultLanguage: LanguageCode.optional().describe("Default 'en'."),
    languages: z.array(LanguageCode).optional().describe("All languages offered, including the default."),
    settings: Settings.optional(),
    theme: Theme.optional(),
    variables: z.array(Variable).optional(),
    hiddenFields: z.array(HiddenField).optional(),
    welcome: Welcome.optional(),
    pages: z.array(Page).min(1),
    endings: z.array(Ending).optional(),
    quotas: z.array(Quota).optional(),
    metadata: z.record(z.string(), z.unknown()).optional().describe("Free-form, ignored by the engine."),
  })
  .strict();
export type Survey = z.infer<typeof Survey>;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------


export const ResponseInput = z
  .object({
    answers: z.record(z.string(), AnswerValue),
    otherText: z.record(z.string(), z.string()).optional(),
    comments: z.record(z.string(), z.string()).optional().describe("Comment box texts by question id (allowComment)."),
    hidden: z.record(z.string(), z.string()).optional(),
    language: LanguageCode.optional(),
    finished: z.boolean().optional().describe("Default true. false = partial save."),
    seed: z.string().max(64).optional().describe("Randomisation seed the runner used (page groups, question and option order)."),
    timings: z.record(z.string(), z.number().min(0)).optional().describe("Seconds spent per page id. Pages that ran out of time skip their required checks."),
  })
  .strict();
export type ResponseInput = z.infer<typeof ResponseInput>;
