/**
 * Small SVG charts for the Dashboard (our own, no chart library): bars,
 * columns, pie and doughnut, histogram, gauge, stacked bars for matrices and a
 * word cloud. Clickable parts call onPick(id) so the Dashboard can cross-filter.
 * Every chart has a text alternative (aria-label / a visually hidden table).
 */
import type { ReactNode } from "react";

export const PALETTE = ["#4c4fd9", "#e0795c", "#1f9e7a", "#9a5bd6", "#d9a12b", "#2b8fc7", "#d35a8a", "#6c9a3c", "#7a6ff0", "#7c8496"];

export interface Datum {
  id: string;
  label: string;
  value: number;
  /** Shown next to the bar, e.g. "42% (21)". */
  text?: string;
  /** 95% interval in the same unit as value. */
  ci?: [number, number] | null;
}

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

function Hidden({ data, unit }: { data: Datum[]; unit: string }) {
  return (
    <table className="sr-only">
      <tbody>
        {data.map((d) => (
          <tr key={d.id}>
            <th>{d.label}</th>
            <td>
              {fmt(d.value)}
              {unit}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Bars({ data, max = 100, unit = "%", onPick, active }: { data: Datum[]; max?: number; unit?: string; onPick?: (id: string) => void; active?: string[] }) {
  const top = Math.max(max, ...data.map((d) => d.ci?.[1] ?? d.value)) || 1;
  return (
    <div className="hbars" role="list">
      {data.map((d, i) => (
        <button
          type="button"
          role="listitem"
          key={d.id}
          className={`hbar ${active?.includes(d.id) ? "on" : ""}`}
          onClick={() => onPick?.(d.id)}
          disabled={!onPick}
          title={onPick ? `Filter: ${d.label}` : d.label}
          aria-label={`${d.label}: ${d.text ?? fmt(d.value) + unit}`}
        >
          <span className="hbar-label">{d.label}</span>
          <span className="hbar-track">
            <span className="hbar-fill" style={{ width: `${(d.value / top) * 100}%`, background: PALETTE[i % PALETTE.length] }} />
            {d.ci && <span className="hbar-ci" style={{ left: `${(d.ci[0] / top) * 100}%`, width: `${((d.ci[1] - d.ci[0]) / top) * 100}%` }} />}
          </span>
          <span className="hbar-value">{d.text ?? `${fmt(d.value)}${unit}`}</span>
        </button>
      ))}
    </div>
  );
}

export function Columns({ data, unit = "", onPick, active, height = 160 }: { data: Datum[]; unit?: string; onPick?: (id: string) => void; active?: string[]; height?: number }) {
  const top = Math.max(1, ...data.map((d) => d.value));
  const w = Math.max(16, Math.min(48, 520 / Math.max(1, data.length)));
  const W = data.length * (w + 6) + 6;
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${height + 34}`} width="100%" style={{ maxWidth: W * 1.6 }} role="img" aria-label={data.map((d) => `${d.label}: ${fmt(d.value)}${unit}`).join(", ")}>
        {data.map((d, i) => {
          const h = (d.value / top) * height;
          const x = 6 + i * (w + 6);
          return (
            <g key={d.id} className={`col ${active?.includes(d.id) ? "on" : ""} ${onPick ? "pick" : ""}`} onClick={() => onPick?.(d.id)}>
              <title>{`${d.label}: ${d.text ?? fmt(d.value) + unit}`}</title>
              <rect x={x} y={height - h + 14} width={w} height={Math.max(h, 0.5)} rx={3} fill={PALETTE[i % PALETTE.length]} />
              <text x={x + w / 2} y={height - h + 10} textAnchor="middle" className="chart-num">
                {d.value ? fmt(d.value) : ""}
              </text>
              <text x={x + w / 2} y={height + 28} textAnchor="middle" className="chart-label">
                {d.label.length > 8 ? `${d.label.slice(0, 7)}…` : d.label}
              </text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

function arc(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const p = (a: number) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  return `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1} ${y1} Z`;
}

export function Pie({ data, doughnut, onPick, active }: { data: Datum[]; doughnut?: boolean; onPick?: (id: string) => void; active?: string[] }) {
  const total = data.reduce((a, d) => a + d.value, 0) || 1;
  let a = -Math.PI / 2;
  return (
    <figure className="chart pie-wrap">
      <svg viewBox="0 0 200 200" width="180" height="180" role="img" aria-label={data.map((d) => `${d.label}: ${fmt((d.value / total) * 100)}%`).join(", ")}>
        {data.map((d, i) => {
          const a0 = a;
          a += (d.value / total) * Math.PI * 2;
          if (!d.value) return null;
          const full = d.value === total;
          return (
            <g key={d.id} className={`slice ${active?.includes(d.id) ? "on" : ""} ${onPick ? "pick" : ""}`} onClick={() => onPick?.(d.id)}>
              <title>{`${d.label}: ${fmt((d.value / total) * 100)}%`}</title>
              {full ? <circle cx={100} cy={100} r={90} fill={PALETTE[i % PALETTE.length]} /> : <path d={arc(100, 100, 90, a0, a)} fill={PALETTE[i % PALETTE.length]} stroke="var(--card, #fff)" strokeWidth={2} />}
            </g>
          );
        })}
        {doughnut && <circle cx={100} cy={100} r={52} fill="var(--card, #fff)" />}
      </svg>
      <ul className="legend">
        {data.map((d, i) => (
          <li key={d.id}>
            <span className="dot" style={{ background: PALETTE[i % PALETTE.length] }} />
            {d.label} <b>{fmt((d.value / total) * 100)}%</b>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** Semi-circle gauge from min to max (NPS -100..100, CSAT 0..100). */
export function Gauge({ value, min, max, label, ci, bands }: { value: number | null; min: number; max: number; label: string; ci?: [number, number] | null; bands?: { to: number; color: string }[] }) {
  const ang = (v: number) => Math.PI + ((Math.min(max, Math.max(min, v)) - min) / (max - min)) * Math.PI;
  const pt = (v: number, r: number) => [100 + r * Math.cos(ang(v)), 100 + r * Math.sin(ang(v))];
  const seg = (from: number, to: number, color: string, key: string) => {
    const [x0, y0] = pt(from, 80);
    const [x1, y1] = pt(to, 80);
    return <path key={key} d={`M ${x0} ${y0} A 80 80 0 0 1 ${x1} ${y1}`} stroke={color} strokeWidth={18} fill="none" />;
  };
  let from = min;
  const [nx, ny] = value === null ? [100, 100] : pt(value, 70);
  return (
    <figure className="chart gauge">
      <svg viewBox="0 0 200 120" width="220" role="img" aria-label={`${label}: ${value ?? "no data"}${ci ? `, 95% interval ${ci[0]} to ${ci[1]}` : ""}`}>
        {(bands ?? [{ to: max, color: "#4c4fd9" }]).map((b, i) => {
          const s = seg(from, b.to, b.color, String(i));
          from = b.to;
          return s;
        })}
        {ci && seg(ci[0], ci[1], "rgba(0,0,0,0.25)", "ci")}
        {value !== null && <line x1={100} y1={100} x2={nx} y2={ny} stroke="var(--text, #171a24)" strokeWidth={3} strokeLinecap="round" />}
        <circle cx={100} cy={100} r={5} fill="var(--text, #171a24)" />
        <text x={100} y={92} textAnchor="middle" className="gauge-value">
          {value ?? "–"}
        </text>
        <text x={20} y={116} textAnchor="middle" className="chart-label">
          {min}
        </text>
        <text x={180} y={116} textAnchor="middle" className="chart-label">
          {max}
        </text>
      </svg>
      <figcaption>
        {label}
        {ci && (
          <span className="muted small">
            {" "}
            (95% CI {ci[0]} to {ci[1]})
          </span>
        )}
      </figcaption>
    </figure>
  );
}

export function Stacked({ rows, columns, onPick }: { rows: { id: string; label: string; counts: Record<string, number> }[]; columns: { id: string; label: string }[]; onPick?: (row: string, col: string) => void }) {
  return (
    <div className="stacked">
      {rows.map((r) => {
        const total = columns.reduce((a, c) => a + (r.counts[c.id] ?? 0), 0) || 1;
        return (
          <div key={r.id} className="stacked-row">
            <span className="hbar-label">{r.label}</span>
            <span className="stacked-track" role="img" aria-label={`${r.label}: ${columns.map((c) => `${c.label} ${fmt(((r.counts[c.id] ?? 0) / total) * 100)}%`).join(", ")}`}>
              {columns.map((c, i) => {
                const pct = ((r.counts[c.id] ?? 0) / total) * 100;
                return pct ? (
                  <span key={c.id} className={onPick ? "pick" : ""} title={`${c.label}: ${fmt(pct)}%`} style={{ width: `${pct}%`, background: PALETTE[i % PALETTE.length] }} onClick={() => onPick?.(r.id, c.id)}>
                    {pct >= 9 ? `${Math.round(pct)}%` : ""}
                  </span>
                ) : null;
              })}
            </span>
          </div>
        );
      })}
      <ul className="legend row wrap">
        {columns.map((c, i) => (
          <li key={c.id}>
            <span className="dot" style={{ background: PALETTE[i % PALETTE.length] }} />
            {c.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function WordCloud({ words, onPick }: { words: { word: string; count: number }[]; onPick?: (w: string) => void }) {
  if (!words.length) return <p className="muted small">No words yet.</p>;
  const top = words[0]!.count;
  return (
    <div className="wordcloud" role="list" aria-label="Most frequent words">
      {words.slice(0, 50).map((w, i) => (
        <button type="button" role="listitem" key={w.word} className="word" disabled={!onPick} onClick={() => onPick?.(w.word)} title={`${w.word}: ${w.count}`} style={{ fontSize: `${12 + (w.count / top) * 22}px`, color: PALETTE[i % PALETTE.length] }}>
          {w.word}
        </button>
      ))}
    </div>
  );
}

export function ChartCard({ title, children, actions, subtitle }: { title: string; children: ReactNode; actions?: ReactNode; subtitle?: ReactNode }) {
  return (
    <section className="card chart-card" aria-label={`Chart ${title}`}>
      <div className="card-head">
        <h3>{title}</h3>
        <span className="spacer" />
        {actions}
      </div>
      {subtitle && <p className="small muted">{subtitle}</p>}
      {children}
    </section>
  );
}

export { Hidden as ChartTable };
