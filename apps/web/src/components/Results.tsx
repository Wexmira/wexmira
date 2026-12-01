/** Results summary: response counts, completion rate, quotas and one chart per question (response_stats). */
import { useEffect, useState } from "react";
import { errorText, tool } from "../api";
import { defaultLanguage, rankingResultSummary } from "@wexmira/schema";
import { useSurvey } from "../pages/SurveyDetail";

interface Stats {
  version: number;
  responses: number;
  questions: {
    id: string;
    type: string;
    title: string;
    answered: number;
    kind: "choice" | "scale" | "matrix" | "text" | "other";
    counts?: { id: string; label: string; count: number }[];
    mean?: number | null;
    score?: { name: string; value: number | null; detail?: Record<string, number> };
    matrix?: { columns: { id: string; label: string }[]; rows: { id: string; label: string; counts: Record<string, number> }[] };
    samples?: string[];
    ranking?: Ranking;
  }[];
}
interface Ranking {
  mode: "all" | "top";
  positions: number;
  items: { id: string; label: string; ranked: number; meanRank: number | null; byPosition: number[]; score: number }[];
}
interface Summary {
  counts: Record<string, number>;
  started: number;
  completionRate: number | null;
  quotas: Record<string, number>;
}

const COLORS = ["#4c4fd9", "#e0795c", "#1f9e7a", "#9a5bd6", "#d9a12b", "#2b8fc7", "#d35a8a", "#6c9a3c"];

export function Results() {
  const { detail } = useSurvey();
  const [stats, setStats] = useState<Stats | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    tool<Summary>("response_summary", { surveyId: detail.id }).then(setSummary, (e) => setError(errorText(e)));
    if (detail.publishedVersion !== null) tool<Stats>("response_stats", { surveyId: detail.id }).then(setStats, (e) => setError(errorText(e)));
  }, [detail.id, detail.publishedVersion]);

  if (detail.publishedVersion === null) return <p className="muted">Publish the survey to collect responses; results appear here.</p>;
  const c = summary?.counts ?? {};
  const quotas = detail.survey.quotas ?? [];

  return (
    <div className="results">
      {error && <p className="error">{error}</p>}
      <div className="kpis">
        <Kpi label="Started" value={summary?.started ?? 0} tone="blue" />
        <Kpi label="Complete" value={c.complete ?? 0} tone="green" />
        <Kpi label="Partial" value={c.partial ?? 0} tone="amber" />
        <Kpi label="Screened out" value={c.screenout ?? 0} tone="grey" />
        <Kpi label="Quota full" value={c.quota_full ?? 0} tone="violet" />
        <Kpi label="Completion rate" value={summary?.completionRate === null || !summary ? "–" : `${Math.round(summary.completionRate * 100)}%`} tone="teal" />
      </div>
      {quotas.length > 0 && (
        <section className="card">
          <h3>Quotas</h3>
          {quotas.map((q) => {
            const n = summary?.quotas[q.id] ?? 0;
            return (
              <div key={q.id} className="hbar-row">
                <span className="hbar-label">{q.name ?? q.id}</span>
                <div className="bar">
                  <div style={{ width: `${Math.min(100, (n / q.limit) * 100)}%` }} />
                </div>
                <span className="hbar-num">
                  {n} / {q.limit}
                </span>
              </div>
            );
          })}
        </section>
      )}
      <p className="muted small">Complete responses, laid out by published version {stats?.version}.</p>
      <div className="grid-2">
        {stats?.questions.map((q) => (
          <section key={q.id} className="card chart-card" aria-label={`Results for ${q.id}`}>
            <div className="card-head">
              <b>{q.title || q.id}</b>
              <span className="spacer" />
              <span className="muted small">
                {q.answered} answered{q.mean !== undefined && q.mean !== null ? ` · mean ${q.mean}` : ""}
              </span>
            </div>
            {q.score && (
              <div className="score">
                <span className="score-value">{q.score.value === null ? "–" : q.score.name === "CSAT" ? `${q.score.value}%` : q.score.value}</span> {q.score.name}
                {q.score.detail && (
                  <span className="muted small">
                    {" "}
                    · promoters {q.score.detail.promoters}% · passives {q.score.detail.passives}% · detractors {q.score.detail.detractors}%
                  </span>
                )}
              </div>
            )}
            {q.ranking ? <RankingTable r={q.ranking} answered={q.answered} lang={defaultLanguage(detail.survey)} /> : q.counts && <Bars rows={q.counts} total={Math.max(1, q.answered)} vertical={q.kind === "scale"} />}
            {q.matrix && (
              <table className="table compact heat">
                <thead>
                  <tr>
                    <th />
                    {q.matrix.columns.map((col) => (
                      <th key={col.id}>{col.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {q.matrix.rows.map((r) => {
                    const sum = Math.max(1, Object.values(r.counts).reduce((a, b) => a + b, 0));
                    return (
                      <tr key={r.id}>
                        <th>{r.label}</th>
                        {q.matrix!.columns.map((col) => (
                          <td key={col.id} style={{ background: `rgba(59,91,219,${((r.counts[col.id] ?? 0) / sum) * 0.75})` }}>
                            {r.counts[col.id] ?? 0}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {q.samples && (q.samples.length ? <ul className="samples">{q.samples.map((t, i) => <li key={i}>“{t}”</li>)}</ul> : <p className="muted small">No text answers yet.</p>)}
            {q.kind === "other" && <p className="muted small">No chart for this question type yet (see the export).</p>}
          </section>
        ))}
      </div>
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: number | string; tone: string }) {
  return (
    <div className={`kpi kpi-${tone}`}>
      <div className="kpi-value">{value}</div>
      <div className="kpi-label">{label}</div>
    </div>
  );
}

function Bars({ rows, total, vertical }: { rows: { id: string; label: string; count: number }[]; total: number; vertical: boolean }) {
  if (vertical) {
    const max = Math.max(1, ...rows.map((r) => r.count));
    return (
      <div className="vbars" role="img" aria-label={rows.map((r) => `${r.label}: ${r.count}`).join(", ")}>
        {rows.map((r, i) => (
          <div key={r.id} className="vbar">
            <span className="vbar-num">{r.count || ""}</span>
            <div className="vbar-col" style={{ height: `${(r.count / max) * 100}%`, background: COLORS[i % COLORS.length] }} />
            <span className="vbar-label">{r.label}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div>
      {rows.map((r, i) => (
        <div key={r.id} className="hbar-row">
          <span className="hbar-label" title={r.label}>
            {r.label}
          </span>
          <div className="bar">
            <div style={{ width: `${(r.count / total) * 100}%`, background: COLORS[i % COLORS.length] }} />
          </div>
          <span className="hbar-num">
            {r.count} <span className="muted">({Math.round((r.count / total) * 100)}%)</span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** Ranking results: items by score (rank 1 = most points), mean rank and how many put each item at each position. */
function RankingTable({ r, answered, lang }: { r: Ranking; answered: number; lang: string }) {
  const cols = Math.min(r.positions, 10);
  const max = Math.max(0.01, ...r.items.map((i) => i.score));
  const items = [...r.items].sort((a, b) => b.score - a.score);
  return (
    <div className="ranking-results">
      <p className="muted small">{rankingResultSummary(lang, r.mode, r.positions)}</p>
      {items.map((it, i) => (
        <div key={it.id} className="hbar-row">
          <span className="hbar-label" title={it.label}>
            {it.label}
          </span>
          <div className="bar">
            <div style={{ width: `${(it.score / max) * 100}%`, background: COLORS[i % COLORS.length] }} />
          </div>
          <span className="hbar-num">{it.score}</span>
        </div>
      ))}
      <div className="table-scroll">
        <table className="table compact" aria-label="Rank positions">
          <thead>
            <tr>
              <th>Item</th>
              <th>Mean rank</th>
              <th>Ranked by</th>
              {Array.from({ length: cols }, (_, i) => (
                <th key={i}>#{i + 1}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id}>
                <th>{it.label}</th>
                <td>{it.meanRank ?? "–"}</td>
                <td>
                  {it.ranked} <span className="muted">({answered ? Math.round((it.ranked / answered) * 100) : 0}%)</span>
                </td>
                {it.byPosition.slice(0, cols).map((n, i) => (
                  <td key={i}>{n}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
