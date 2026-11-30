/**
 * Shared helpers for tools: load a draft, apply an edit, check it, save it.
 *
 * Draft policy: an edit is saved when the survey still has a valid shape,
 * even if cross-references are broken for now (an agent may add a jump to a
 * page it creates next). Every reply lists the open problems, and
 * publish_survey refuses while any remain.
 */
import { dbConfigFromEnv, Secrets, Store } from "@wexmira/db";
import { ops, OpError, Survey, validateSurvey, type Issue } from "@wexmira/schema";

export interface Ctx {
  store: Store;
  baseUrl: string;
  exportDir: string;
  /** Who is acting, for the audit log: "mcp" (default) or "web:<email>" for a signed-in web user. */
  actor?: string;
}

/** Opens the database named by WEXMIRA_DB_URL (or the SQLite file WEXMIRA_DB) and runs migrations. */
export async function openContext(env = process.env): Promise<Ctx> {
  const secret = env.WEXMIRA_SECRET;
  const store = await Store.open(dbConfigFromEnv(env), secret ? new Secrets(secret) : undefined);
  return {
    store,
    baseUrl: env.WEXMIRA_BASE_URL ?? "http://localhost:8787",
    exportDir: env.WEXMIRA_EXPORT_DIR ?? "exports",
  };
}

export class ToolError extends Error {
  constructor(
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export interface EditResult {
  surveyId: string;
  revision: number;
  ok: boolean;
  errors: Issue[];
  warnings: Issue[];
  outline: string;
}

/** Apply one edit to a draft and save it. */
export async function edit(ctx: Ctx, surveyId: string, fn: (s: Survey) => Survey, expectedRevision?: number): Promise<EditResult> {
  const { survey, row } = await ctx.store.getDraft(surveyId);
  let next: Survey;
  try {
    next = fn(survey);
  } catch (e) {
    if (e instanceof OpError) throw new ToolError(e.message);
    throw e;
  }
  const shape = Survey.safeParse(next);
  if (!shape.success) {
    throw new ToolError(
      "That change does not fit the survey format; nothing was saved.",
      shape.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  const saved = await ctx.store.saveDraft(surveyId, shape.data, expectedRevision ?? row.revision);
  const check = validateSurvey(shape.data);
  return { surveyId, revision: saved.revision, ok: check.ok, errors: check.errors, warnings: check.warnings, outline: ops.outline(shape.data) };
}
