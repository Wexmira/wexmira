/**
 * Export tab: CSV, Excel and SPSS downloads with filters (status, dates,
 * questions), codes or labels, label language, a live preview and the
 * codebook. The download is /api/surveys/:id/export with the same options
 * the MCP tools export_responses / preview_export / get_codebook take.
 */
import { useMemo, useState } from "react";
import { isAnswerable, type Question } from "@wexmira/schema";
import { tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { lt } from "../util";
import { Messages, useLoad } from "./email/shared";

const FORMATS = [
  { id: "csv", name: "CSV", ext: ".csv", text: "UTF-8 text, opens in Excel, R, Python and Google Sheets." },
  { id: "xlsx", name: "Excel", ext: ".xlsx", text: "Responses sheet plus Variables and Value labels sheets." },
  { id: "sav", name: "SPSS", ext: ".sav", text: "Variable labels, value labels and measure levels, ready for SPSS or PSPP." },
] as const;
const STATUSES = ["complete", "partial", "screenout", "quota_full"] as const;

interface CodebookEntry {
  name: string;
  label: string;
  type: string;
  measure: string;
  valueLabels?: { value: number; label: string }[];
}

export function Export() {
  const { detail, lang } = useSurvey();
  const survey = detail.survey;
  const [format, setFormat] = useState<"csv" | "xlsx" | "sav">("csv");
  const [status, setStatus] = useState<string[]>(["complete"]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [language, setLanguage] = useState("");
  const [labels, setLabels] = useState(false);
  const [header, setHeader] = useState<"names" | "labels">("names");
  const [meta, setMeta] = useState(true);
  const [excludePersonal, setExcludePersonal] = useState(false);
  const [pseudonymise, setPseudonymise] = useState(false);
  const [picked, setPicked] = useState<string[] | null>(null);
  const top = useMemo(() => survey.pages.flatMap((p) => p.questions).filter((q) => q.type === "panel" || isAnswerable(q as Question)), [survey]);
  const published = detail.publishedVersion !== null;

  // Dates are local days: "to" includes the whole day.
  const filter = {
    surveyId: detail.id,
    status,
    ...(from ? { since: new Date(`${from}T00:00:00`).toISOString() } : {}),
    ...(to ? { until: new Date(new Date(`${to}T00:00:00`).getTime() + 86_400_000).toISOString() } : {}),
    ...(language ? { language } : {}),
    ...(picked ? { questions: picked } : {}),
    ...(meta ? {} : { meta: false }),
    ...(excludePersonal ? { excludePersonal: true } : {}),
    ...(pseudonymise ? { pseudonymiseIds: true } : {}),
  };
  const key = JSON.stringify(filter);
  const preview = useLoad(
    () => (published && status.length && picked?.length !== 0 ? tool<{ total: number; columns: string[]; rows: (string | number | null)[][] }>("preview_export", { ...filter, labels, rows: 5 }) : Promise.resolve(null)),
    [key, labels, published],
    null,
  );
  const book = useLoad(
    () => (published && picked?.length !== 0 ? tool<{ variables: CodebookEntry[] }>("get_codebook", { surveyId: detail.id, ...(language ? { language } : {}), ...(picked ? { questions: picked } : {}), ...(meta ? {} : { meta: false }) }) : Promise.resolve(null)),
    [key, published],
    null,
  );

  const url = (() => {
    const p = new URLSearchParams({ format, status: status.join(",") });
    if (filter.since) p.set("since", filter.since);
    if (filter.until) p.set("until", filter.until);
    if (language) p.set("language", language);
    if (picked) p.set("questions", picked.join(","));
    if (!meta) p.set("meta", "0");
    if (excludePersonal) p.set("excludePersonal", "1");
    if (pseudonymise) p.set("pseudonymise", "1");
    if (format !== "sav" && labels) p.set("labels", "1");
    if (format === "csv" && header === "labels") p.set("header", "labels");
    return `/api/surveys/${encodeURIComponent(detail.id)}/export?${p}`;
  })();

  if (!published) return <p className="notice">Publish the survey to export responses. Exports use the published version's questions and codes.</p>;
  const total = preview.data?.total ?? 0;
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));

  return (
    <div className="export">
      <Messages error={preview.error || book.error} />
      <div className="grid-3" role="radiogroup" aria-label="Format">
        {FORMATS.map((f) => (
          <label key={f.id} className={`card format ${format === f.id ? "on" : ""}`}>
            <span className="row">
              <input type="radio" name="format" checked={format === f.id} onChange={() => setFormat(f.id)} aria-label={f.name} />
              <b>
                {f.name} <span className="muted small">{f.ext}</span>
              </b>
            </span>
            <span className="small muted">{f.text}</span>
          </label>
        ))}
      </div>

      <div className="grid-2 export-cols">
        <section className="card stack" aria-label="Export options">
          <h3>Responses</h3>
          <div className="row wrap" role="group" aria-label="Statuses to export">
            {STATUSES.map((s) => (
              <label key={s} className={`chip ${status.includes(s) ? "on" : ""}`}>
                <input type="checkbox" checked={status.includes(s)} onChange={(e) => setStatus(toggle(status, s, e.target.checked))} />
                {s.replace("_", " ")}
              </label>
            ))}
          </div>
          <div className="grid-2">
            <label className="small">
              From (last change)
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
            </label>
            <label className="small">
              To (including)
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
            </label>
          </div>
          <h3>Columns</h3>
          <label className="check small">
            <input type="checkbox" checked={picked === null} onChange={(e) => setPicked(e.target.checked ? null : top.map((q) => q.id))} /> All questions
          </label>
          {picked !== null && (
            <div className="question-picks" aria-label="Questions to export">
              {top.map((q) => (
                <label key={q.id} className="check small">
                  <input type="checkbox" checked={picked.includes(q.id)} onChange={(e) => setPicked(toggle(picked, q.id, e.target.checked))} />
                  <span className="mono">{q.id}</span> {"title" in q ? lt(q.title, lang).slice(0, 70) : ""}
                </label>
              ))}
            </div>
          )}
          <label className="check small">
            <input type="checkbox" checked={meta} onChange={(e) => setMeta(e.target.checked)} /> Response ID, status, start and end times, language
          </label>
          <label className="check">
            <input type="checkbox" checked={excludePersonal} onChange={(e) => setExcludePersonal(e.target.checked)} /> Leave out personal questions (marked on the Privacy tab)
          </label>
          <label className="check">
            <input type="checkbox" checked={pseudonymise} onChange={(e) => setPseudonymise(e.target.checked)} /> Pseudonymise response IDs (still personal data)
          </label>
          {format !== "sav" && (
            <label className="check small">
              <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Answer labels instead of codes (e.g. "Mango" instead of 1)
            </label>
          )}
          {format === "csv" && (
            <label className="check small">
              <input type="checkbox" checked={header === "labels"} onChange={(e) => setHeader(e.target.checked ? "labels" : "names")} /> Question text as the header row (instead of variable names)
            </label>
          )}
          {(survey.languages?.length ?? 0) > 1 && (
            <label className="small">
              Label language
              <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Label language">
                <option value="">{survey.defaultLanguage ?? "en"} (default)</option>
                {survey.languages!.filter((l) => l !== (survey.defaultLanguage ?? "en")).map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            </label>
          )}
          <div className="row wrap">
            <a className={`button primary ${!status.length || picked?.length === 0 ? "disabled" : ""}`} href={url} download aria-disabled={!status.length || picked?.length === 0}>
              Download {FORMATS.find((f) => f.id === format)!.name}
            </a>
            <span className="small muted" role="status">
              {total} responses · {preview.data?.columns.length ?? 0} columns
            </span>
          </div>
        </section>

        <section className="card" aria-label="Preview">
          <h3>Preview</h3>
          {preview.data && preview.data.rows.length > 0 ? (
            <div className="table-scroll">
              <table className="table compact" aria-label="Export preview">
                <thead>
                  <tr>
                    {preview.data.columns.map((c) => (
                      <th key={c} className="mono">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.data.rows.map((r, i) => (
                    <tr key={i}>
                      {r.map((v, j) => (
                        <td key={j} className="cell">
                          {v ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">No responses match these options.</p>
          )}
          {total > 5 && <p className="muted small">First 5 of {total}.</p>}
        </section>
      </div>

      {book.data && (
        <details className="card" open={false}>
          <summary>
            <b>Codebook</b> <span className="muted small">({book.data.variables.length} variables; the same in all three formats)</span>
          </summary>
          <table className="table compact scroll-sm" aria-label="Codebook">
            <thead>
              <tr>
                <th>Variable</th>
                <th>Label</th>
                <th className="hide-sm">Type</th>
                <th className="hide-sm">Measure</th>
                <th>Values</th>
              </tr>
            </thead>
            <tbody>
              {book.data.variables.map((v) => (
                <tr key={v.name}>
                  <td className="mono">{v.name}</td>
                  <td>{v.label}</td>
                  <td className="hide-sm">{v.type}</td>
                  <td className="hide-sm">{v.measure}</td>
                  <td className="small">{v.valueLabels?.map((l) => `${l.value} = ${l.label}`).join("; ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

