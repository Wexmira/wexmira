/**
 * Shared helpers for tools: load a draft, apply an edit, check it, save it.
 *
 * Draft policy: an edit is saved when the survey still has a valid shape,
 * even if cross-references are broken for now (an agent may add a jump to a
 * page it creates next). Every reply lists the open problems, and
 * publish_survey refuses while any remain.
 */
import { fileURLToPath } from "node:url";
import { dbConfigFromEnv, Secrets, Store, StoreError } from "@wexmira/db";
import { ops, OpError, Survey, validateSurvey, type Issue } from "@wexmira/schema";

export interface Ctx {
  store: Store;
  baseUrl: string;
  exportDir: string;
  /** Who is acting, for the audit log: "mcp" (default) or "web:<email>" for a signed-in web user. */
  actor?: string;
  /** The built web app (apps/web/dist), for preview_survey_screenshot. */
  webDir?: string;
  /** The caller is on another machine (HTTP /mcp, the web UI): no reading or writing files on this server by path. */
  remote?: boolean;
}

/** apps/web/dist next to this package in the repository, or WEXMIRA_WEB_DIR. */
export function defaultWebDir(env: Record<string, string | undefined> = process.env): string {
  return env.WEXMIRA_WEB_DIR || fileURLToPath(new URL("../../../apps/web/dist", import.meta.url));
}

/** Opens the database named by WEXMIRA_DB_URL (or the SQLite file WEXMIRA_DB) and runs migrations. */
export async function openContext(env = process.env): Promise<Ctx> {
  const secret = env.WEXMIRA_SECRET;
  const store = await Store.open(dbConfigFromEnv(env), secret ? new Secrets(secret) : undefined);
  store.env = env;
  // The environment wins; else Admin > Settings (general.baseUrl, exports.dir).
  return {
    store,
    baseUrl: (await store.setting<string>("general.baseUrl")) || "http://localhost:8787",
    exportDir: (await store.setting<string>("exports.dir")) || "exports",
    webDir: defaultWebDir(env),
  };
}

/** What Admin > Settings asks new surveys to start with (only settings an admin has set: defaults change nothing). */
export async function newSurveyDefaults(store: Store): Promise<Partial<Survey>> {
  const set = new Map((await store.listSettings()).filter((s) => s.source !== "default").map((s) => [s.key, s.value]));
  const theme = {
    ...(set.get("themes.defaultPreset") ? { preset: set.get("themes.defaultPreset") as "light" | "dark" | "minimal" } : {}),
    ...(set.get("themes.defaultPrimaryColor") ? { primaryColor: set.get("themes.defaultPrimaryColor") as string } : {}),
    ...(set.get("themes.hideBranding") ? { hideBranding: true } : {}),
  };
  return {
    ...(set.get("general.language") ? { defaultLanguage: set.get("general.language") as string } : {}),
    ...(set.get("general.timezone") ? { settings: { timeZone: set.get("general.timezone") as string } } : {}),
    ...(Object.keys(theme).length ? { theme } : {}),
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

/**
 * Warnings for /media/<id> pictures that are not in the media library (deleted or mistyped): respondents
 * would see a broken picture. The schema can't know this, so the tools add it to validateSurvey's warnings.
 */
export async function missingMediaWarnings(store: Store, doc: unknown): Promise<Issue[]> {
  const refs = ops.mediaRefs(doc);
  const missing = new Set<string>();
  for (const id of new Set(refs.map((r) => r.id))) {
    try {
      await store.getMedia(id);
    } catch (e) {
      if (e instanceof StoreError && e.code === "not_found") missing.add(id);
      else throw e;
    }
  }
  return refs
    .filter((r) => missing.has(r.id))
    .slice(0, 20)
    .map((r) => ({ path: r.path, message: `Picture /media/${r.id} is not in the media library (deleted or mistyped): respondents would see a broken picture. Upload it with upload_image and use the new url.` }));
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
  const warnings = [...check.warnings, ...(await missingMediaWarnings(ctx.store, shape.data))];
  return { surveyId, revision: saved.revision, ok: check.ok, errors: check.errors, warnings, outline: ops.outline(shape.data) };
}
