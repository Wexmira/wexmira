/**
 * Draft and version routes (the same store methods as the MCP tools):
 *
 *   GET  /api/surveys/:id/versions               versions, live version, draft state, history
 *   GET  /api/surveys/:id/versions/:v            one version's JSON (:v = number or "live")
 *   GET  /api/surveys/:id/compare?from=&to=      what changed (numbers, "live" or "draft"; default live -> draft)
 *   POST /api/surveys/:id/draft                  "Save draft": { survey?, note?, expectedRevision? }   editor
 *   POST /api/surveys/:id/publish                { note? } -> new version, live                         editor
 *   POST /api/surveys/:id/versions/:v/restore    { target: "live" | "draft", note?, expectedRevision? } editor
 *   POST /api/surveys/:id/unpublish              { note? }                                              editor
 */
import { Survey } from "@wexmira/schema";
import { HttpError, readJson, send, type Route } from "./app.js";
import type { Store } from "@wexmira/db";

const which = (v: string | null, d: "live" | "draft"): number | "live" | "draft" => {
  if (v === null || v === "") return d;
  if (v === "live" || v === "draft") return v;
  // Plain digits only: Number() would also take "01", "1e0" or " 1 ".
  const n = /^[1-9][0-9]{0,8}$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(n)) throw new HttpError(400, "A version is a number, live or draft");
  return n;
};

export function versionRoutes(route: Route, store: Store) {
  const body = async (req: Parameters<Parameters<Route>[2]>[0]) => {
    const b = await readJson(req, 5_000_000);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Send a JSON object");
    return b as Record<string, unknown>;
  };
  const note = (b: Record<string, unknown>) => {
    if (b.note === undefined || b.note === null) return undefined;
    if (typeof b.note !== "string" || b.note.length > 2000) throw new HttpError(400, "note must be text (up to 2000 characters)");
    return b.note.trim() || undefined;
  };
  const revision = (b: Record<string, unknown>) => {
    if (b.expectedRevision === undefined) return undefined;
    if (!Number.isInteger(b.expectedRevision)) throw new HttpError(400, "expectedRevision must be a whole number");
    return b.expectedRevision as number;
  };

  route(
    "GET",
    "/api/surveys/:id/versions",
    async (_q, res, [id]) => {
      const row = await store.getSurveyRow(id!);
      const changes = await store.draftChanges(id!);
      send(res, 200, {
        surveyId: id,
        status: row.status,
        liveVersion: row.status === "draft" ? null : row.publishedVersion,
        draft: { revision: row.revision, savedAt: row.draftSavedAt, savedRevision: row.draftSavedRevision, note: row.draftNote, unpublishedChanges: changes ? !changes.same : null, changeSummary: changes?.summary ?? null },
        versions: await store.listVersions(id!),
        history: await store.surveyEvents(id!),
      });
    },
    "viewer",
  );

  route(
    "GET",
    "/api/surveys/:id/versions/:v",
    async (_q, res, [id, v]) => {
      const w = which(v!, "live");
      if (w === "draft") throw new HttpError(400, "Use GET /api/surveys/:id for the draft");
      const p = await store.getPublished(id!, w === "live" ? undefined : w);
      send(res, 200, { ...(await store.listVersions(id!)).find((x) => x.version === p.version), version: p.version, survey: p.survey });
    },
    "viewer",
  );

  route(
    "GET",
    "/api/surveys/:id/compare",
    async (_q, res, [id], url) => send(res, 200, await store.compareVersions(id!, which(url.searchParams.get("from"), "live"), which(url.searchParams.get("to"), "draft"))),
    "viewer",
  );

  route(
    "POST",
    "/api/surveys/:id/draft",
    async (req, res, [id], _u, caller) => {
      const b = await body(req);
      let survey: Survey | undefined;
      if (b.survey !== undefined) {
        const shape = Survey.safeParse(b.survey);
        if (!shape.success) throw new HttpError(400, "The survey JSON does not fit the format", shape.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
        survey = shape.data;
      }
      const n = note(b);
      const r = revision(b);
      send(res, 200, await store.saveDraftCheckpoint(id!, { ...(survey ? { survey } : {}), ...(n ? { note: n } : {}), ...(r !== undefined ? { expectedRevision: r } : {}), actor: caller!.actor }));
    },
    "editor",
  );

  route(
    "POST",
    "/api/surveys/:id/publish",
    async (req, res, [id], _u, caller) => {
      const r = await store.publish(id!, note(await body(req)), caller!.actor);
      await store.audit(caller!.actor, "publish_survey", id!, r);
      send(res, 200, r);
    },
    "editor",
  );

  route(
    "POST",
    "/api/surveys/:id/versions/:v/restore",
    async (req, res, [id, v], _u, caller) => {
      const version = which(v!, "live");
      if (typeof version !== "number") throw new HttpError(400, "Restore a numbered version");
      const b = await body(req);
      if (b.target !== "live" && b.target !== "draft") throw new HttpError(400, "target must be live or draft");
      const row = b.target === "live" ? await store.setLiveVersion(id!, version, caller!.actor, note(b)) : await store.restoreToDraft(id!, version, caller!.actor, revision(b));
      await store.audit(caller!.actor, b.target === "live" ? "switch_live_version" : "restore_version_to_draft", id!, { version });
      send(res, 200, row);
    },
    "editor",
  );

  route(
    "POST",
    "/api/surveys/:id/unpublish",
    async (req, res, [id], _u, caller) => {
      const row = await store.unpublish(id!, caller!.actor, note(await body(req)));
      await store.audit(caller!.actor, "unpublish_survey", id!);
      send(res, 200, row);
    },
    "editor",
  );
}
