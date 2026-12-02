/**
 * Shared helpers for tools: load a draft, apply an edit, check it, save it.
 *
 * Draft policy: an edit is saved when the survey still has a valid shape,
 * even if cross-references are broken for now (an agent may add a jump to a
 * page it creates next). Every reply lists the open problems, and
 * publish_survey refuses while any remain.
 */
import { fileURLToPath } from "node:url";
import { dbConfigFromEnv, Secrets, Store, StoreError, type PersonalAccess } from "@wexmira/db";
import { externalCssUrls, ops, OpError, redactResponse, Survey, validateSurvey, type Issue, type RedactableResponse } from "@wexmira/schema";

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
  /**
   * How much personal data this caller sees. Web users: by their permission (role default). MCP tokens: the
   * token's setting. Unset (stdio MCP): the instance setting privacy.mcpPersonalData (default redacted).
   */
  personalData?: PersonalAccess;
  /** Per-survey access of the caller (survey_access lists and token scopes); unset = every survey. */
  surveyAccess?: (surveyId: string, write?: boolean) => boolean;
  /** The caller may do GDPR administration (admin or privacy officer). Unset: a local stdio MCP client (trusted). */
  privacyAdmin?: boolean;
}

/** The personal-data mode in force for this caller. */
export async function personalMode(ctx: Ctx): Promise<PersonalAccess> {
  return ctx.personalData ?? ((await ctx.store.setting<string>("privacy.mcpPersonalData")) as PersonalAccess) ?? "redacted";
}

/**
 * Responses as this caller may see them: unchanged with full access, else redacted (or with pseudonymous
 * contacts). aggregate: for results, charts and filters, hidden fields (segments) stay usable because only
 * counts come out; personal answers and free text are still redacted.
 */
export async function visibleResponses<R extends RedactableResponse>(ctx: Ctx, surveyId: string, survey: Survey, responses: R[], opts: { aggregate?: boolean } = {}): Promise<R[]> {
  const mode = await personalMode(ctx);
  if (mode === "full") return responses;
  await ctx.store.pepper();
  return responses.map((r) => redactResponse(survey, r, mode, (id) => ctx.store.pseudonym(surveyId, id), { keepHidden: !!opts.aggregate }));
}

/** An address shown without personal-data access: first letters only (a***@e***.test). */
export const maskAddress = (e: string) => e.replace(/^(.).*@(.).*(\.[^.]+)$/, "$1***@$2***$3");

/**
 * For tools that list people (links, queue, suppressions, audit entries): unchanged with full access, else masked
 * addresses, no names, and addresses inside other text masked too (SMTP errors and codes stay readable).
 */
export async function peopleView(ctx: Ctx) {
  const full = (await personalMode(ctx)) === "full";
  return {
    full,
    email: <T extends string | null | undefined>(e: T): T => (full || !e ? e : (maskAddress(e) as T)),
    name: <T extends string | null | undefined>(n: T): T => (full || !n ? n : ("[redacted]" as T)),
    text: <T extends string | null | undefined>(s: T): T => (full || !s ? s : (s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, maskAddress) as T)),
  };
}

/** Refuse a tool that needs full personal-data access. */
export async function needFullAccess(ctx: Ctx, what: string): Promise<void> {
  const mode = await personalMode(ctx);
  if (mode !== "full") throw new ToolError(`${what} shows personal data; this caller has '${mode}' access. ${ctx.actor?.startsWith("web:") ? "Ask an admin for personal-data access." : "An admin can change privacy.mcpPersonalData or give the MCP token full access (data sent to an AI agent goes to its model provider)."}`);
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
    /** HTTP status for the web's /api/tools (default 400): 403 for a refusal by role or survey access. */
    public status?: number,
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
  // Respondent pages load nothing from other servers unless an admin allows it (privacy.allowExternalAssets).
  const css = shape.data.theme?.customCss;
  if (css && css !== survey.theme?.customCss && !(await ctx.store.setting<boolean>("privacy.allowExternalAssets"))) {
    const ext = externalCssUrls(css);
    if (ext.length) throw new ToolError("The CSS was not saved.", ext.map((u) => `url(${u.slice(0, 60)}) loads from another server, which is not allowed while privacy.allowExternalAssets is off (it would send respondents' IP addresses to that server): upload the picture with upload_image and use /media/<id>.`));
  }
  const saved = await ctx.store.saveDraft(surveyId, shape.data, expectedRevision ?? row.revision);
  const check = validateSurvey(shape.data);
  const warnings = [...check.warnings, ...(await missingMediaWarnings(ctx.store, shape.data))];
  return { surveyId, revision: saved.revision, ok: check.ok, errors: check.errors, warnings, outline: ops.outline(shape.data) };
}
