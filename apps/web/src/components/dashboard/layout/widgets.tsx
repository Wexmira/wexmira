/**
 * What each dashboard widget draws, from the numbers dashboard_data computed
 * (one result for the whole layout): charts, the NPS gauge, KPI cards,
 * tables, cross-tabs, NPS by segment, text and pictures. Charts come from the
 * shared chart components (charts.tsx), so the app's design applies here too.
 */
import type { Condition, LayoutWidget } from "@wexmira/schema";
import { Bars, Columns, Gauge, Pie, Stacked, WordCloud, type Datum } from "../charts";

export type ChartType = NonNullable<LayoutWidget["chart"]>;

export interface QA {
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

export interface Crosstab {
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

type Nps = NonNullable<QA["nps"]>;
export interface Segments {
  question: { id: string; title: string };
  segment: { id: string; title: string };
  total: Nps;
  segments: ({ id: string; label: string } & Nps)[];
}
export interface Kpi {
  value: number | null;
  unit: string;
  label: string;
  ci?: [number, number] | null;
  n: number;
  detail?: string;
}

/** dashboard_data's result. */
export interface DashboardData {
  base: number;
  total: number;
  counts: Record<string, number>;
  questions: Record<string, QA>;
  crosstabs: Record<string, Crosstab>;
  segments: Record<string, Segments>;
  kpis: Record<string, Kpi>;
  errors: Record<string, string>;
}

const MULTI = new Set(["multiple_choice", "tagbox"]);

/** Chart types that fit a question, the first being the default. */
export function chartsFor(q: QA): ChartType[] {
  if (q.kind === "choice") return q.type === "boolean" ? ["pie", "doughnut", "bar"] : MULTI.has(q.type) || q.type === "ranking" ? ["bar", "column"] : ["bar", "pie", "doughnut", "column"];
  if (q.kind === "scale") {
    if (q.type === "nps" || q.type === "csat") return ["gauge", "column", "bar"];
    if (q.histogram) return ["histogram", "table"];
    return ["column", "bar"];
  }
  if (q.kind === "matrix") return ["stacked", "table"];
  if (q.kind === "text") return q.words?.length ? ["wordcloud", "table"] : ["table"];
  return ["table"];
}

/** The filter a click on a chart part adds (cross-filtering). */
export function filterFor(q: QA, id: string, row?: string): Condition {
  if (q.kind === "matrix" && row) return { question: q.id, row, op: "equals", value: id };
  if (q.kind === "text") return { question: q.id, op: "contains", value: id };
  if (q.type === "boolean") return { question: q.id, op: "equals", value: id === "true" };
  if (q.kind === "scale") return { question: q.id, op: "equals", value: Number(id) };
  if (MULTI.has(q.type)) return { question: q.id, op: "includesAny", value: [id] };
  return { question: q.id, op: "equals", value: id };
}

const GOOD_BANDS = { nps: [{ to: 0, color: "#f2a39c" }, { to: 30, color: "#f0d27a" }, { to: 100, color: "#8fd6b0" }], csat: [{ to: 60, color: "#f2a39c" }, { to: 80, color: "#f0d27a" }, { to: 100, color: "#8fd6b0" }] };

export interface Pick {
  onPick?: ((q: QA, id: string, row?: string) => void) | undefined;
  isOn?: ((q: QA, id: string) => boolean) | undefined;
}

export function QuestionChart({ q, type, onPick, isOn }: { q: QA; type: ChartType } & Pick) {
  const pick = onPick ? (id: string, row?: string) => onPick(q, id, row) : undefined;
  const datums: Datum[] = (q.counts ?? []).map((c) => ({ id: c.id, label: c.label, value: c.percent, ci: c.ci, text: `${c.percent}% (${c.count})` }));
  const active = (q.counts ?? []).filter((c) => isOn?.(q, c.id)).map((c) => c.id);
  if (q.answered === 0 && q.kind !== "text") return <p className="muted small">No answers in this base.</p>;
  switch (type) {
    case "gauge":
      if (q.nps) return <NpsGauge nps={q.nps} />;
      if (q.csat) return <Gauge value={q.csat.value} min={0} max={100} ci={q.csat.ci} label="CSAT % (top two boxes)" bands={GOOD_BANDS.csat} />;
      return <Columns data={datums} unit="%" {...(pick ? { onPick: pick } : {})} active={active} />;
    case "pie":
    case "doughnut":
      return <Pie data={(q.counts ?? []).map((c) => ({ id: c.id, label: c.label, value: c.count }))} doughnut={type === "doughnut"} {...(pick ? { onPick: pick } : {})} active={active} />;
    case "column":
      return <Columns data={datums} unit="%" {...(pick ? { onPick: pick } : {})} active={active} />;
    case "histogram":
      return <Columns data={(q.histogram ?? []).map((h, i) => ({ id: String(i), label: `${h.from}`, value: h.count }))} />;
    case "stacked":
      return q.matrix ? <Stacked rows={q.matrix.rows} columns={q.matrix.columns} {...(pick ? { onPick: (row: string, col: string) => pick(col, row) } : {})} /> : null;
    case "wordcloud":
      return <WordCloud words={q.words ?? []} {...(pick ? { onPick: pick } : {})} />;
    case "table":
      return <QuestionTable q={q} limit={20} />;
    default:
      return <Bars data={datums} {...(pick ? { onPick: pick } : {})} active={active} />;
  }
}

export function NpsGauge({ nps }: { nps: Nps }) {
  return (
    <div className="row wrap gauge-row">
      <Gauge value={nps.value} min={-100} max={100} ci={nps.ci} label="NPS" bands={GOOD_BANDS.nps} />
      <div className="small">
        <div>Promoters {nps.promoters}%</div>
        <div>Passives {nps.passives}%</div>
        <div>Detractors {nps.detractors}%</div>
      </div>
    </div>
  );
}

/** Counts, a matrix, text answers or a numeric summary as a table. */
export function QuestionTable({ q, limit }: { q: QA; limit: number }) {
  if (q.kind === "text")
    return (
      <table className="table compact">
        <tbody>
          {(q.texts ?? []).slice(0, limit).map((t) => (
            <tr key={t.responseId}>
              <td>{t.text}</td>
              <td className="small muted nowrap">{t.at?.slice(0, 10)}</td>
            </tr>
          ))}
          {!q.texts?.length && (
            <tr>
              <td className="muted small">No answers in this base.</td>
            </tr>
          )}
        </tbody>
      </table>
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
  if (q.counts?.length)
    return (
      <table className="table compact">
        <thead>
          <tr>
            <th>Answer</th>
            <th className="num">Count</th>
            <th className="num">%</th>
          </tr>
        </thead>
        <tbody>
          {q.counts.map((c) => (
            <tr key={c.id}>
              <td>{c.label}</td>
              <td className="num">{c.count}</td>
              <td className="num">{c.percent}%</td>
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
}

export function NpsBar({ value, ci }: { value: number | null; ci: [number, number] | null }) {
  const x = (v: number) => `${(v + 100) / 2}%`;
  return (
    <span className="nps-track" role="img" aria-label={`NPS ${value ?? "–"}${ci ? `, 95% interval ${ci[0]} to ${ci[1]}` : ""}`}>
      <span className="nps-zero" />
      {ci && <span className="nps-ci" style={{ left: x(ci[0]), width: `${(ci[1] - ci[0]) / 2}%` }} />}
      {value !== null && <span className="nps-dot" style={{ left: x(value), background: value >= 0 ? "var(--green)" : "var(--red)" }} />}
    </span>
  );
}

export function NpsSegments({ seg }: { seg: Segments }) {
  return (
    <div className="nps-seg">
      {[{ id: "_total", label: "Total", ...seg.total }, ...seg.segments.filter((x) => x.n)].map((x) => (
        <div key={x.id} className="nps-seg-row">
          <span className="hbar-label">
            {x.label} <span className="muted small">n={x.n}</span>
          </span>
          <NpsBar value={x.value} ci={x.ci} />
          <b className={x.value !== null && x.value >= 0 ? "ok" : "bad"}>{x.value ?? "–"}</b>
        </div>
      ))}
    </div>
  );
}

export function CrossTable({ x }: { x: Crosstab }) {
  return (
    <div className="table-scroll">
      <table className="table compact crosstab" aria-label={`${x.row.title} by ${x.column.title}`}>
        <thead>
          <tr>
            <th>
              {x.row.id} \ {x.column.id}
            </th>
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
        Column %. Letters: significantly higher than that column (95%). Base {x.total}.
        {x.chiSquare ? ` Chi-square ${x.chiSquare.value}, df ${x.chiSquare.df}, p = ${x.chiSquare.p < 0.0001 ? "< 0.0001" : x.chiSquare.p}${x.chiSquare.p < 0.05 ? " (significant)" : " (not significant)"}.` : ""}
      </p>
    </div>
  );
}

export function KpiCard({ k }: { k: Kpi }) {
  const v = k.value === null ? "–" : `${k.value}${k.unit === "%" ? "%" : ""}`;
  return (
    <div className="lw-kpi" role="group" aria-label={`${k.label}: ${v}`}>
      <div className="kpi-value">{v}</div>
      {k.detail && <div className="small lw-kpi-detail">{k.detail}</div>}
      <div className="small muted">
        n = {k.n}
        {k.ci ? ` · 95% CI ${k.ci[0]}–${k.ci[1]}` : ""}
      </div>
    </div>
  );
}

/** Text widgets: '# ' / '## ' headings, '- ' bullets, **bold**; everything else is a paragraph. React escapes the text. */
export function TextBlock({ text, align }: { text: string; align?: string | undefined }) {
  const inline = (s: string, key: number) => (
    <span key={key}>
      {s.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b> : part))}
    </span>
  );
  const out: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length) out.push(<ul key={`u${out.length}`}>{bullets.map((b, i) => <li key={i}>{inline(b, i)}</li>)}</ul>);
    bullets = [];
  };
  for (const line of text.split(/\r?\n/)) {
    if (/^- /.test(line)) {
      bullets.push(line.slice(2));
      continue;
    }
    flush();
    if (/^## /.test(line)) out.push(<h4 key={out.length}>{inline(line.slice(3), 0)}</h4>);
    else if (/^# /.test(line)) out.push(<h3 key={out.length}>{inline(line.slice(2), 0)}</h3>);
    else if (line.trim()) out.push(<p key={out.length}>{inline(line, 0)}</p>);
  }
  flush();
  return <div className="lw-text" style={align ? { textAlign: align as "left" } : undefined}>{out}</div>;
}

/** A widget's title when it has none of its own. */
export function widgetTitle(w: LayoutWidget, data: DashboardData | null): string {
  if (w.title) return w.title;
  const q = w.question ? data?.questions[w.question] : undefined;
  switch (w.type) {
    case "kpi":
      return data?.kpis[w.id]?.label ?? (w.metric ?? "Responses").replace("_", " ");
    case "crosstab":
      return `${w.row ?? "?"} by ${w.column ?? "?"}`;
    case "nps_segment":
      return `NPS by ${w.segment ?? "segment"}`;
    case "text":
    case "image":
      return "";
    default:
      return q?.title || w.question || w.type;
  }
}

/** The body of one widget. */
export function WidgetBody({ w, data, onPick, isOn }: { w: LayoutWidget; data: DashboardData | null } & Pick) {
  if (!data) return <p className="muted small">Loading…</p>;
  const error = data.errors[w.id];
  if (error) return <p className="muted small lw-error">{error}</p>;
  const q = w.question ? data.questions[w.question] : undefined;
  switch (w.type) {
    case "chart": {
      if (!q) return <p className="muted small">Choose a question.</p>;
      const types = chartsFor(q);
      return <QuestionChart q={q} type={w.chart && types.includes(w.chart) ? w.chart : types[0]!} onPick={onPick} isOn={isOn} />;
    }
    case "nps":
      return q?.nps ? <NpsGauge nps={q.nps} /> : <p className="muted small">Choose an NPS question.</p>;
    case "kpi":
      return data.kpis[w.id] ? <KpiCard k={data.kpis[w.id]!} /> : <p className="muted small">No value.</p>;
    case "table":
      return q ? <QuestionTable q={q} limit={w.limit ?? 20} /> : <p className="muted small">Choose a question.</p>;
    case "crosstab":
      return data.crosstabs[w.id] ? <CrossTable x={data.crosstabs[w.id]!} /> : <p className="muted small">Choose a row and a column question.</p>;
    case "nps_segment":
      return data.segments[w.id] ? <NpsSegments seg={data.segments[w.id]!} /> : <p className="muted small">Choose an NPS question and a segment.</p>;
    case "text":
      return <TextBlock text={w.text ?? ""} align={w.align} />;
    case "image":
      return w.image ? <img className="lw-image" src={w.image} alt={w.alt ?? ""} style={{ objectFit: w.fit ?? "contain" }} /> : <p className="muted small">Choose a picture.</p>;
  }
}
