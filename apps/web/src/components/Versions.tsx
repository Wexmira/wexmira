/**
 * Version history: the draft (unpublished changes), every published version
 * (who, when, note, responses, which one is live), compare any two, preview
 * any version, make an older version live again, copy one into the draft,
 * and the log of publishes, switches, restores and unpublishes.
 */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Survey } from "@wexmira/schema";
import { errorText, tool, type SurveyDiff, type VersionsInfo } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { fmtDate } from "../util";
import { RunnerScreen, useRunner } from "./Runner";
import { themeClass, themeStyle } from "./theme";
import { SkeletonLines } from "./ui";

type Which = number | "draft" | "live";
const label = (w: Which | string) => (w === "draft" ? "Draft" : w === "live" ? "Live" : `v${w}`);

const ACTION_TEXT: Record<string, string> = {
  publish: "published",
  switch: "made live",
  restore: "copied into the draft",
  unpublish: "unpublished",
  save_draft: "saved the draft",
};

export function Versions() {
  const { detail, canEdit, reload } = useSurvey();
  const [params, setParams] = useSearchParams();
  const [info, setInfo] = useState<VersionsInfo | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<{ version: number; survey: Survey } | null>(null);
  const from = parseWhich(params.get("from"));
  const to = parseWhich(params.get("to"));

  const load = async () => setInfo(await tool<VersionsInfo>("list_versions", { surveyId: detail.id, events: 100 }));
  useEffect(() => {
    load().catch((e) => setError(errorText(e)));
  }, [detail.id, detail.revision, detail.publishedVersion, detail.status]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setError("");
    setNotice("");
    try {
      await fn();
      await Promise.all([load(), reload()]);
      setNotice(done);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const compare = (a: Which, b: Which) => setParams({ from: String(a), to: String(b) });
  const showVersion = async (v: number) => {
    setError("");
    try {
      const r = await tool<{ version: number; survey: Survey }>("get_version", { surveyId: detail.id, version: v });
      setPreview({ version: r.version, survey: r.survey });
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (!info) return error ? <p className="error">{error}</p> : <SkeletonLines lines={5} />;
  const versions = [...info.versions].reverse();
  const s = info.draft.changeSummary;

  return (
    <div className="versions">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}

      <section className="card draft-card" aria-label="Draft">
        <div className="card-head">
          <h2>Draft</h2>
          <span className="pill pill-draft">revision {info.draft.revision}</span>
          {info.draft.unpublishedChanges === true && <span className="pill pill-changes">unpublished changes</span>}
          {info.draft.unpublishedChanges === false && <span className="pill pill-open">same as live</span>}
          {info.draft.unpublishedChanges === null && <span className="muted small">never published</span>}
          <span className="spacer" />
          {info.liveVersion !== null && info.draft.unpublishedChanges && (
            <button onClick={() => compare("live", "draft")}>Compare with live</button>
          )}
        </div>
        <p className="muted small">
          Every edit is saved to the draft automatically. Respondents keep getting {info.liveVersion !== null ? `version ${info.liveVersion}` : "nothing (not published)"} until you publish.
          {info.draft.savedAt && (
            <>
              {" "}
              Last “Save draft”: {fmtDate(info.draft.savedAt)} (revision {info.draft.savedRevision}){info.draft.note ? ` — ${info.draft.note}` : ""}.
            </>
          )}
        </p>
        {s && info.draft.unpublishedChanges && (
          <p className="small">
            Changes since the live version: {s.added} added, {s.removed} removed, {s.changed} changed, {s.moved} moved.
          </p>
        )}
      </section>

      <section aria-label="Published versions">
        <h2>Published versions</h2>
        {!versions.length && <p className="muted">No versions yet. Publish the draft to create version 1.</p>}
        {versions.length > 0 && (
          <div className="table-scroll">
            <table className="table" aria-label="Versions">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Published</th>
                  <th>By</th>
                  <th>Note</th>
                  <th>Responses</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.version} className={v.live ? "live-row" : ""}>
                    <td>
                      <b>v{v.version}</b> {v.live && <span className="pill pill-open">live</span>}
                      {v.source && v.source !== "draft" && <span className="muted small"> from {v.source}</span>}
                    </td>
                    <td>{fmtDate(v.publishedAt)}</td>
                    <td className="small">{v.publishedBy ?? "–"}</td>
                    <td className="small">{v.note ?? <span className="muted">–</span>}</td>
                    <td>
                      {v.responses > 0 ? (
                        <Link to={`/surveys/${encodeURIComponent(detail.id)}/responses?version=${v.version}`} title="Responses to this version">
                          {v.responses}
                        </Link>
                      ) : (
                        <span className="muted">0</span>
                      )}
                    </td>
                    <td className="actions">
                      <button className="ghost" onClick={() => void showVersion(v.version)} aria-label={`Preview v${v.version}`}>
                        Preview
                      </button>
                      {v.version > 1 && (
                        <button className="ghost" onClick={() => compare(v.version - 1, v.version)} aria-label={`Compare v${v.version - 1} and v${v.version}`}>
                          Changes
                        </button>
                      )}
                      <button className="ghost" onClick={() => compare(v.version, "draft")} aria-label={`Compare v${v.version} with the draft`}>
                        vs draft
                      </button>
                      {canEdit && !v.live && (
                        <button
                          className="ghost"
                          aria-label={`Make v${v.version} live`}
                          onClick={() => {
                            const note = prompt(`Make version ${v.version} live? New respondents get it; earlier responses keep their version.\n\nReason (optional):`);
                            if (note === null) return;
                            void act(() => tool("restore_version", { surveyId: detail.id, version: v.version, target: "live", ...(note.trim() ? { note: note.trim() } : {}) }), `Version ${v.version} is live.`);
                          }}
                        >
                          Make live
                        </button>
                      )}
                      {canEdit && (
                        <button
                          className="ghost"
                          aria-label={`Restore v${v.version} to the draft`}
                          onClick={() =>
                            confirm(`Replace the draft with version ${v.version}? The live version does not change until you publish.`) &&
                            void act(() => tool("restore_version", { surveyId: detail.id, version: v.version, target: "draft", expectedRevision: detail.revision }), `The draft now holds version ${v.version}. Publish to make it a new version.`)
                          }
                        >
                          Restore to draft
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canEdit && info.liveVersion !== null && (
          <p className="small">
            <button
              className="linkish danger"
              onClick={() => confirm("Unpublish? The respondent link stops working and no responses are accepted. Versions and responses stay; make a version live again to bring it back.") && void act(() => tool("unpublish_survey", { surveyId: detail.id }), "Unpublished. The respondent link no longer works.")}
            >
              Unpublish this survey
            </button>
          </p>
        )}
      </section>

      {(from !== null || to !== null) && <Compare surveyId={detail.id} from={from ?? "live"} to={to ?? "draft"} versions={info.versions.map((v) => v.version)} onChange={compare} onClose={() => setParams({})} />}

      {preview && (
        <section className="card" aria-label={`Preview of v${preview.version}`}>
          <div className="card-head">
            <h2>Preview of v{preview.version}</h2>
            <span className="muted small">Exactly what respondents of this version saw. Nothing is saved.</span>
            <span className="spacer" />
            <button className="ghost" onClick={() => setPreview(null)}>
              Close
            </button>
          </div>
          <VersionPreview key={preview.version} survey={preview.survey} />
        </section>
      )}

      <section aria-label="History">
        <h2>History</h2>
        <ul className="history">
          {info.history.map((h, i) => (
            <li key={i}>
              <span className="muted small">{fmtDate(h.at)}</span> <b>{h.actor}</b> {ACTION_TEXT[h.action] ?? h.action}
              {h.version !== null && h.action !== "save_draft" && <> v{h.version}</>}
              {h.fromVersion !== null && <span className="muted"> (was v{h.fromVersion})</span>}
              {h.note && <span className="muted"> — {h.note}</span>}
            </li>
          ))}
          {!info.history.length && <li className="muted">Nothing yet.</li>}
        </ul>
      </section>
    </div>
  );
}

function parseWhich(v: string | null): Which | null {
  if (v === null) return null;
  if (v === "draft" || v === "live") return v;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function Compare({ surveyId, from, to, versions, onChange, onClose }: { surveyId: string; from: Which; to: Which; versions: number[]; onChange: (a: Which, b: Which) => void; onClose: () => void }) {
  const [diff, setDiff] = useState<(SurveyDiff & { from: number | "draft"; to: number | "draft" }) | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setDiff(null);
    setError("");
    tool<SurveyDiff & { from: number | "draft"; to: number | "draft" }>("compare_versions", { surveyId, from, to })
      .then(setDiff)
      .catch((e) => setError(errorText(e)));
  }, [surveyId, String(from), String(to)]);
  const options: Which[] = ["draft", "live", ...[...versions].reverse()];
  const pick = (v: string): Which => (v === "draft" || v === "live" ? v : Number(v));
  return (
    <section className="card" aria-label="Compare versions">
      <div className="card-head">
        <h2>Compare</h2>
        <select aria-label="Compare from" value={String(from)} onChange={(e) => onChange(pick(e.target.value), to)}>
          {options.map((o) => (
            <option key={String(o)} value={String(o)}>
              {label(o)}
            </option>
          ))}
        </select>
        →
        <select aria-label="Compare to" value={String(to)} onChange={(e) => onChange(from, pick(e.target.value))}>
          {options.map((o) => (
            <option key={String(o)} value={String(o)}>
              {label(o)}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button className="ghost" onClick={onClose}>
          Close
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {!diff && !error && <p className="muted">Comparing…</p>}
      {diff && diff.same && <p className="muted">No differences between {label(diff.from)} and {label(diff.to)}.</p>}
      {diff && !diff.same && (
        <>
          <p className="small">
            {label(diff.from)} → {label(diff.to)}: {diff.summary.added} added, {diff.summary.removed} removed, {diff.summary.changed} changed, {diff.summary.moved} moved.
          </p>
          <ul className="diff" aria-label="Changes">
            {diff.changes.map((c, i) => (
              <li key={i} className={`diff-${c.change}`}>
                <span className={`diff-tag diff-tag-${c.change}`}>{c.change}</span> <span className="muted small">{c.area}</span> {c.id && <span className="mono">{c.id}</span>} {c.label && <span>“{c.label}”</span>}
                {c.change === "moved" && (
                  <span className="muted small">
                    {" "}
                    {c.from} → {c.to}
                  </span>
                )}
                {c.change === "added" && c.to && <span className="muted small"> on {c.to}</span>}
                {c.fields && c.fields.length > 0 && (
                  <table className="table compact diff-fields">
                    <tbody>
                      {c.fields.map((f) => (
                        <tr key={f.path}>
                          <td className="mono small">{f.path}</td>
                          <td className="diff-before">{show(f.before)}</td>
                          <td className="diff-after">{show(f.after)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

const show = (v: unknown) => (v === undefined ? <span className="muted">–</span> : typeof v === "string" ? v : JSON.stringify(v));

function VersionPreview({ survey }: { survey: Survey }) {
  const r = useRunner(survey, {}, {});
  const next = () => {
    if (!r.check()) return;
    r.setSubmitted(r.submitted + 1);
  };
  return (
    <div className={`phone ${themeClass(survey.theme)}`} style={themeStyle(survey.theme)}>
      <RunnerScreen
        r={r}
        onNext={next}
        endScreen={
          <div className="screen end-screen">
            <h2>{r.ending ? r.T(r.ending.title) : "Thank you!"}</h2>
            <button onClick={r.restart}>Start again</button>
          </div>
        }
      />
    </div>
  );
}
