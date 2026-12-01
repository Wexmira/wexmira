/**
 * Dashboard: a chart per question on the filtered base, cross-filtering (click
 * a bar, slice or word to filter every chart), NPS / CSAT / CES with 95%
 * intervals, a cross-tab builder with significance letters and a chi-square
 * test, NPS by segment, and saved dashboards. Data comes from the MCP analysis
 * tools (analyze_question, crosstab, nps_by_segment, *_dashboard).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { allQuestions, type Condition, type Dashboard as SavedDashboard } from "@wexmira/schema";
import { errorText, tool } from "../../api";
import { useCan } from "../../auth";
import { useSurvey } from "../../pages/SurveyDetail";
import { conditionText } from "../../util";
import { Bars, ChartCard, Columns, Gauge, Pie, Stacked, WordCloud, type Datum } from "./charts";
import { SavedDashboard as LayoutDashboard } from "./layout/SavedDashboard";

type ChartType = NonNullable<SavedDashboard["charts"]>[string];
type Status = "partial" | "complete" | "screenout" | "quota_full";

interface QA {
  id: string;
  type: string;
  title: string;
  kind: "choice" | "scale" | "matrix" | "text" | "other";
  answered: number;
  base: number;
  counts?: { id: string; label: string; count: number; percent: number; ci: [number, number] | null }[];
  numeric?: { n: number; mean: number | null; sd: number | null; median: number | null; ci: [number, number] | null };
  histogram?: { from: number; to: number; count: number }[];
  nps?: { value: number | null; ci: [number, number] | null; promoters: number; passives: number; detractors: number; n: number };
  csat?: { value: number | null; ci: [number, number] | null; n: number };
  matrix?: { columns: { id: string; label: string }[]; rows: { id: string; label: string; counts: Record<string, number> }[] };
  words?: { word: string; count: number }[];
  texts?: { responseId: string; text: string; at: string | null }[];
}

interface Crosstab {
  row: { id: string; title: string };
  column: { id: string; title: string };
  rows: { id: string; label: string }[];
  columns: { id: string; label: string; letter: string; base: number }[];
  counts: number[][];
  percents: number[][];
  higherThan: string[][][];
  total: number;
  chiSquare: { value: number; df: number; p: number } | null;
}

const MULTI = new Set(["multiple_choice", "tagbox"]);

/** Chart types that fit a question, the first being the default. */
function chartsFor(q: QA): ChartType[] {
  if (q.kind === "choice") return q.type === "boolean" ? ["pie", "doughnut", "bar"] : MULTI.has(q.type) || q.type === "ranking" ? ["bar", "column"] : ["bar", "pie", "doughnut", "column"];
  if (q.kind === "scale") {
    if (q.type === "nps") return ["gauge", "column", "bar"];
    if (q.type === "csat") return ["gauge", "column", "bar"];
    if (q.histogram) return ["histogram", "table"];
    return ["column", "bar"];
  }
  if (q.kind === "matrix") return ["stacked", "table"];
  if (q.kind === "text") return q.words?.length ? ["wordcloud", "table"] : ["table"];
  return ["table"];
}

/** The filter a click on a chart part adds. */
function filterFor(q: QA, id: string, row?: string): Condition {
  if (q.kind === "matrix" && row) return { question: q.id, row, op: "equals", value: id };
  if (q.kind === "text") return { question: q.id, op: "contains", value: id };
  if (q.type === "boolean") return { question: q.id, op: "equals", value: id === "true" };
  if (q.kind === "scale") return { question: q.id, op: "equals", value: Number(id) };
  if (MULTI.has(q.type)) return { question: q.id, op: "includesAny", value: [id] };
  return { question: q.id, op: "equals", value: id };
}

const same = (a: Condition, b: Condition) => JSON.stringify(a) === JSON.stringify(b);

export function Dashboard() {
  const { detail, reload } = useSurvey();
  const canEdit = useCan("editor");
  const s = detail.survey;
  const [saved, setSaved] = useState<SavedDashboard[]>([]);
  const [current, setCurrent] = useState<string>("");
  const [filters, setFilters] = useState<Condition[]>([]);
  const [status, setStatus] = useState<Status[]>(["complete"]);
  const [charts, setCharts] = useState<Record<string, ChartType>>({});
  const [hiddenQs, setHiddenQs] = useState<string[]>([]);
  const [data, setData] = useState<{ base: number; total: number; questions: QA[] } | null>(null);
  const [error, setError] = useState("");
  const [xt, setXt] = useState<{ row: string; column: string }>({ row: "", column: "" });
  const [cross, setCross] = useState<Crosstab | null>(null);
  const [segment, setSegment] = useState("");
  const [seg, setSeg] = useState<{ total: QA["nps"]; segments: ({ id: string; label: string } & NonNullable<QA["nps"]>)[] } | null>(null);

  const npsQ = useMemo(() => allQuestions(s).find((q) => q.type === "nps"), [s]);
  const catQs = useMemo(() => allQuestions(s).filter((q) => ["single_choice", "multiple_choice", "dropdown", "tagbox", "boolean", "rating", "nps", "csat", "ces", "image_picker", "ranking"].includes(q.type)), [s]);

  useEffect(() => {
    tool<SavedDashboard[]>("list_dashboards", { surveyId: detail.id }).then(setSaved, () => setSaved([]));
  }, [detail.id, detail.revision]);

  const load = useCallback(async () => {
    if (detail.publishedVersion === null) return;
    setError("");
    try {
      setData(await tool("analyze_question", { surveyId: detail.id, filters, status, texts: 30 }));
    } catch (e) {
      setError(errorText(e));
    }
  }, [detail.id, detail.publishedVersion, JSON.stringify(filters), status.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (!xt.row || !xt.column || detail.publishedVersion === null) return setCross(null);
    tool<Crosstab>("crosstab", { surveyId: detail.id, row: xt.row, column: xt.column, filters, status }).then(setCross, (e) => setError(errorText(e)));
  }, [xt.row, xt.column, JSON.stringify(filters), status.join(), detail.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!npsQ || !segment || detail.publishedVersion === null) return setSeg(null);
    tool<typeof seg>("nps_by_segment", { surveyId: detail.id, nps: npsQ.id, segment, filters, status }).then(setSeg, (e) => setError(errorText(e)));
  }, [npsQ, segment, JSON.stringify(filters), status.join(), detail.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (f: Condition) => setFilters((list) => (list.some((x) => same(x, f)) ? list.filter((x) => !same(x, f)) : [...list, f]));
  const isOn = (q: QA, id: string) => filters.some((f) => same(f, filterFor(q, id)));

  const open = (d: SavedDashboard | null) => {
    setCurrent(d?.id ?? "");
    setFilters(d?.filters ?? []);
    setStatus((d?.status as Status[]) ?? ["complete"]);
    setCharts((d?.charts as Record<string, ChartType>) ?? {});
    const all = (data?.questions ?? []).map((q) => q.id);
    setHiddenQs(d?.questions ? all.filter((id) => !d.questions!.includes(id)) : []);
    setXt(d?.crosstabs?.[0] ?? { row: "", column: "" });
    setSegment(d?.npsSegments?.[0]?.segment ?? "");
  };
  const saveAs = async () => {
    const name = prompt("Dashboard name", saved.find((d) => d.id === current)?.name ?? "My dashboard");
    if (!name) return;
    const id = current || slug(name, saved.map((d) => d.id));
    const dash: SavedDashboard = {
      id,
      name,
      ...(filters.length ? { filters } : {}),
      ...(status.join() !== "complete" ? { status } : {}),
      ...(hiddenQs.length && data ? { questions: data.questions.map((q) => q.id).filter((x) => !hiddenQs.includes(x)) } : {}),
      ...(Object.keys(charts).length ? { charts } : {}),
      ...(xt.row && xt.column ? { crosstabs: [xt] } : {}),
      ...(npsQ && segment ? { npsSegments: [{ nps: npsQ.id, segment }] } : {}),
    };
    try {
      await tool("save_dashboard", { surveyId: detail.id, dashboard: dash });
      setCurrent(id);
      await reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (detail.publishedVersion === null) return <p className="muted">Publish the survey to collect responses; the dashboard appears here.</p>;
  // A saved dashboard shows its own layout (and its layout editor).
  const currentDash = saved.find((x) => x.id === current);
  if (currentDash) return <LayoutDashboard surveyId={detail.id} survey={s} revision={detail.revision} dashboards={saved} current={currentDash} canEdit={canEdit} onOpen={open} reload={reload} />;
  const shown = (data?.questions ?? []).filter((q) => !hiddenQs.includes(q.id));

  return (
    <div className="dashboard">
      <div className="dash-bar card">
        <label className="row small">
          View
          <select aria-label="Saved dashboard" value={current} onChange={(e) => open(saved.find((d) => d.id === e.target.value) ?? null)}>
            <option value="">All questions</option>
            {saved.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        {canEdit && (
          <button type="button" className="small" onClick={saveAs}>
            {current ? "Save view" : "Save as dashboard"}
          </button>
        )}
        {canEdit && current && (
          <button
            type="button"
            className="ghost small danger"
            onClick={async () => {
              if (!confirm("Delete this dashboard?")) return;
              await tool("delete_dashboard", { surveyId: detail.id, dashboardId: current }).catch((e) => setError(errorText(e)));
              open(null);
              await reload();
            }}
          >
            Delete
          </button>
        )}
        <a className="button small" href={`/api/surveys/${encodeURIComponent(detail.id)}/pdf?kind=results&status=${status.join(",")}${filters.length ? `&filters=${encodeURIComponent(JSON.stringify(filters))}` : ""}`}>
          PDF report
        </a>
        <span className="spacer" />
        <span className="row small" role="group" aria-label="Statuses">
          {(["complete", "partial", "screenout", "quota_full"] as Status[]).map((st) => (
            <label key={st} className="check">
              <input type="checkbox" checked={status.includes(st)} onChange={(e) => setStatus(e.target.checked ? [...status, st] : status.filter((x) => x !== st).length ? status.filter((x) => x !== st) : status)} />
              {st.replace("_", " ")}
            </label>
          ))}
        </span>
      </div>

      <div className="filters" aria-label="Filters">
        <b className="small">Base: {data ? `${data.base} of ${data.total}` : "…"} responses</b>
        {filters.map((f, i) => (
          <span key={i} className="chip on">
            {conditionText(f)}
            <button type="button" className="ghost tiny" aria-label={`Remove filter ${conditionText(f)}`} onClick={() => toggle(f)}>
              ×
            </button>
          </span>
        ))}
        {filters.length > 0 ? (
          <button type="button" className="ghost small" onClick={() => setFilters([])}>
            Clear filters
          </button>
        ) : (
          <span className="small muted">Click a bar, slice or word to filter every chart.</span>
        )}
      </div>
      {error && <p className="error">{error}</p>}

      <div className="dash-grid">
        {shown.map((q) => {
          const types = chartsFor(q);
          const type = charts[q.id] && types.includes(charts[q.id]!) ? charts[q.id]! : types[0]!;
          return (
            <ChartCard
              key={q.id}
              title={q.title || q.id}
              subtitle={<>{q.id} · answered by {q.answered}{q.numeric?.mean != null && q.type !== "nps" ? ` · mean ${q.numeric.mean}${q.numeric.ci ? ` (95% CI ${q.numeric.ci[0]}–${q.numeric.ci[1]})` : ""}` : ""}</>}
              actions={
                <>
                  {types.length > 1 && (
                    <select aria-label={`Chart type for ${q.id}`} className="small" value={type} onChange={(e) => setCharts({ ...charts, [q.id]: e.target.value as ChartType })}>
                      {types.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  )}
                  <button type="button" className="ghost tiny" aria-label={`Hide ${q.id}`} title="Hide from this view" onClick={() => setHiddenQs([...hiddenQs, q.id])}>
                    ×
                  </button>
                </>
              }
            >
              <QuestionChart q={q} type={type} onPick={(id, row) => toggle(filterFor(q, id, row))} isOn={(id) => isOn(q, id)} />
            </ChartCard>
          );
        })}
      </div>
      {hiddenQs.length > 0 && (
        <p className="small">
          {hiddenQs.length} hidden:{" "}
          {hiddenQs.map((id) => (
            <button key={id} type="button" className="ghost tiny" onClick={() => setHiddenQs(hiddenQs.filter((x) => x !== id))}>
              + {id}
            </button>
          ))}
        </p>
      )}

      <h2 className="section-title">Cross-tab</h2>
      <section className="card" aria-label="Cross-tab">
        <div className="row wrap">
          <label className="row small">
            Rows
            <select aria-label="Cross-tab rows" value={xt.row} onChange={(e) => setXt({ ...xt, row: e.target.value })}>
              <option value="">(choose)</option>
              {catQs.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.id}
                </option>
              ))}
            </select>
          </label>
          <label className="row small">
            Columns
            <select aria-label="Cross-tab columns" value={xt.column} onChange={(e) => setXt({ ...xt, column: e.target.value })}>
              <option value="">(choose)</option>
              {catQs.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.id}
                </option>
              ))}
            </select>
          </label>
        </div>
        {cross && <CrossTable x={cross} />}
      </section>

      {npsQ && (
        <>
          <h2 className="section-title">NPS by segment</h2>
          <section className="card" aria-label="NPS by segment">
            <label className="row small">
              Segment
              <select aria-label="NPS segment" value={segment} onChange={(e) => setSegment(e.target.value)}>
                <option value="">(choose)</option>
                {catQs.filter((q) => q.id !== npsQ.id).map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.id}
                  </option>
                ))}
              </select>
            </label>
            {seg && (
              <div className="nps-seg">
                {[{ id: "_total", label: "Total", ...seg.total! }, ...seg.segments.filter((x) => x.n)].map((x) => (
                  <div key={x.id} className="nps-seg-row">
                    <span className="hbar-label">
                      {x.label} <span className="muted small">n={x.n}</span>
                    </span>
                    <NpsBar value={x.value} ci={x.ci} />
                    <b className={x.value !== null && x.value >= 0 ? "ok" : "bad"}>{x.value ?? "–"}</b>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function QuestionChart({ q, type, onPick, isOn }: { q: QA; type: ChartType; onPick: (id: string, row?: string) => void; isOn: (id: string) => boolean }) {
  const datums: Datum[] = (q.counts ?? []).map((c) => ({ id: c.id, label: c.label, value: c.percent, ci: c.ci, text: `${c.percent}% (${c.count})` }));
  const active = (q.counts ?? []).filter((c) => isOn(c.id)).map((c) => c.id);
  if (q.answered === 0 && q.kind !== "text") return <p className="muted small">No answers in this base.</p>;
  switch (type) {
    case "gauge":
      if (q.nps)
        return (
          <div className="row wrap gauge-row">
            <Gauge value={q.nps.value} min={-100} max={100} ci={q.nps.ci} label="NPS" bands={[{ to: 0, color: "#f2a39c" }, { to: 30, color: "#f0d27a" }, { to: 100, color: "#8fd6b0" }]} />
            <div className="small">
              <div>Promoters {q.nps.promoters}%</div>
              <div>Passives {q.nps.passives}%</div>
              <div>Detractors {q.nps.detractors}%</div>
            </div>
          </div>
        );
      if (q.csat) return <Gauge value={q.csat.value} min={0} max={100} ci={q.csat.ci} label="CSAT % (top two boxes)" bands={[{ to: 60, color: "#f2a39c" }, { to: 80, color: "#f0d27a" }, { to: 100, color: "#8fd6b0" }]} />;
      return <Columns data={datums} unit="%" onPick={onPick} active={active} />;
    case "pie":
    case "doughnut":
      return <Pie data={(q.counts ?? []).map((c) => ({ id: c.id, label: c.label, value: c.count }))} doughnut={type === "doughnut"} onPick={onPick} active={active} />;
    case "column":
      return <Columns data={datums} unit="%" onPick={onPick} active={active} />;
    case "histogram":
      return <Columns data={(q.histogram ?? []).map((h, i) => ({ id: String(i), label: `${h.from}`, value: h.count }))} />;
    case "stacked":
      return q.matrix ? <Stacked rows={q.matrix.rows} columns={q.matrix.columns} onPick={(row, col) => onPick(col, row)} /> : null;
    case "wordcloud":
      return <WordCloud words={q.words ?? []} onPick={onPick} />;
    case "table":
      if (q.kind === "text")
        return (
          <div className="text-table">
            <table className="table compact">
              <tbody>
                {(q.texts ?? []).map((t) => (
                  <tr key={t.responseId}>
                    <td>{t.text}</td>
                    <td className="small muted nowrap">{t.at?.slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      if (q.matrix)
        return (
          <table className="table compact">
            <thead>
              <tr>
                <th />
                {q.matrix.columns.map((c) => (
                  <th key={c.id}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {q.matrix.rows.map((r) => (
                <tr key={r.id}>
                  <th>{r.label}</th>
                  {q.matrix!.columns.map((c) => (
                    <td key={c.id}>{r.counts[c.id] ?? 0}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      return q.numeric ? (
        <p className="small">
          n {q.numeric.n} · mean {q.numeric.mean} · median {q.numeric.median} · sd {q.numeric.sd ?? "–"}
        </p>
      ) : null;
    default:
      return <Bars data={datums} onPick={onPick} active={active} />;
  }
}

function NpsBar({ value, ci }: { value: number | null; ci: [number, number] | null }) {
  const x = (v: number) => `${(v + 100) / 2}%`;
  return (
    <span className="nps-track" role="img" aria-label={`NPS ${value ?? "–"}${ci ? `, 95% interval ${ci[0]} to ${ci[1]}` : ""}`}>
      <span className="nps-zero" />
      {ci && <span className="nps-ci" style={{ left: x(ci[0]), width: `${(ci[1] - ci[0]) / 2}%` }} />}
      {value !== null && <span className="nps-dot" style={{ left: x(value), background: value >= 0 ? "var(--green)" : "var(--red)" }} />}
    </span>
  );
}

function CrossTable({ x }: { x: Crosstab }) {
  return (
    <div className="table-scroll">
      <table className="table compact crosstab" aria-label={`${x.row.title} by ${x.column.title}`}>
        <thead>
          <tr>
            <th>{x.row.id} \ {x.column.id}</th>
            {x.columns.map((c) => (
              <th key={c.id}>
                {c.label} <span className="letter">({c.letter})</span>
                <div className="small muted">n={c.base}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {x.rows.map((r, i) => (
            <tr key={r.id}>
              <th>{r.label}</th>
              {x.columns.map((c, j) => (
                <td key={c.id} title={`${x.counts[i]![j]} of ${c.base}`}>
                  {x.percents[i]![j]}% {x.higherThan[i]![j]!.length > 0 && <sup className="sig">{x.higherThan[i]![j]!.join("")}</sup>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        Column %. Letters: significantly higher than that column (95%, two-proportion z-test, columns with n ≥ 5). Base {x.total}.{" "}
        {x.chiSquare ? (
          <>
            Chi-square {x.chiSquare.value}, df {x.chiSquare.df}, <b className={x.chiSquare.p < 0.05 ? "ok" : ""}>p = {x.chiSquare.p < 0.0001 ? "< 0.0001" : x.chiSquare.p}</b>
            {x.chiSquare.p < 0.05 ? " (significant)" : " (not significant)"}.
          </>
        ) : (
          "No chi-square test for multiple-answer questions."
        )}
      </p>
    </div>
  );
}

function slug(name: string, taken: string[]): string {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  if (!/^[a-z]/.test(base)) base = `d_${base}`;
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}${i}`;
  return id;
}
