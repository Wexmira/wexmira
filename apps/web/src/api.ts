/**
 * Talks to the Wexmira API. Survey work goes through tool(): the same MCP
 * tool handlers an agent calls, so the UI has no survey logic of its own
 * beyond the shared engine (@wexmira/schema) used for preview.
 */
import type { Issue, Survey, SurveyDiff } from "@wexmira/schema";

export type { SurveyDiff };

/** Public instance settings from /api/auth/state (name, branding, export defaults, languages, date format). */
export type Instance = Record<string, unknown>;

export type Role = "admin" | "editor" | "viewer";

export interface User {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  /** Explicit personal-data access (null = by role). */
  personalData?: "full" | "pseudonymised" | "redacted" | null;
  /** In force: admins and editors full, viewers redacted, unless set. */
  personalAccess?: "full" | "pseudonymised" | "redacted";
  privacyOfficer?: boolean;
  totpEnabled?: boolean;
}

export interface SurveyRow {
  id: string;
  title: string;
  status: "draft" | "open" | "closed" | "archived";
  revision: number;
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface EditResult {
  surveyId: string;
  revision: number;
  ok: boolean;
  errors: Issue[];
  warnings: Issue[];
  outline: string;
}

export interface SurveyDetail extends SurveyRow {
  survey: Survey;
  outline: string;
  errors: Issue[];
  warnings: Issue[];
  /** The version respondents get (null: never published or unpublished). */
  liveVersion: number | null;
  /** Whether the draft differs from the live version (null: never published). */
  unpublishedChanges: boolean | null;
  changeSummary: { added: number; removed: number; changed: number; moved: number } | null;
  draftSavedAt: string | null;
  draftSavedRevision: number | null;
  draftNote: string | null;
}

export interface VersionRow {
  version: number;
  publishedAt: string;
  note: string | null;
  publishedBy: string | null;
  source: string | null;
  live: boolean;
  responses: number;
}

export interface SurveyEvent {
  at: string;
  actor: string;
  action: "publish" | "switch" | "restore" | "unpublish" | "save_draft";
  version: number | null;
  fromVersion: number | null;
  note: string | null;
}

export interface VersionsInfo {
  surveyId: string;
  status: SurveyRow["status"];
  liveVersion: number | null;
  draft: { revision: number; savedAt: string | null; savedRevision: number | null; note: string | null; unpublishedChanges: boolean | null; changeSummary: SurveyDetail["changeSummary"] };
  versions: VersionRow[];
  history: SurveyEvent[];
}

export interface StoredResponse {
  id: string;
  version: number;
  status: "partial" | "complete" | "screenout" | "quota_full";
  answers: Record<string, unknown>;
  otherText: Record<string, string>;
  comments: Record<string, string>;
  hidden: Record<string, string>;
  variables: Record<string, unknown>;
  quotas: string[];
  ending: string | null;
  language: string | null;
  meta: { quiz?: { score: number; maxScore: number; percent: number } };
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

let onSignedOut: (() => void) | null = null;
/** Called when the server says the session is gone (expired, user disabled, password reset elsewhere). */
export function setSignedOutHandler(fn: (() => void) | null): void {
  onSignedOut = fn;
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (r.headers.get("content-type") ?? "").includes("json") ? await r.json() : null;
  // A 401 from sign-in itself means "wrong password"; anywhere else it means the session has ended.
  if (r.status === 401 && !path.startsWith("/api/auth/")) onSignedOut?.();
  if (!r.ok) throw new ApiError(r.status, data?.error ?? `HTTP ${r.status}`, data?.details);
  return data as T;
}

/** Run one Wexmira tool (the same handler the MCP server uses). */
export const tool = <T = unknown>(name: string, args: Record<string, unknown> = {}) => api<T>("POST", `/api/tools/${name}`, args);

/** A readable message for an error, with the first detail when there is one. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const d = Array.isArray(e.details) ? (e.details[0] as { path?: string; message?: string; questionId?: string } | undefined) : undefined;
    return d?.message ? `${e.message}: ${d.path ? `${d.path}: ` : ""}${d.message}` : e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
