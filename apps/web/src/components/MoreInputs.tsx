/**
 * Respondent inputs for the bigger question types: matrix with a dropdown,
 * text, number, checkbox or rating per cell; a dynamic matrix where people add
 * rows; a dynamic panel (one block of questions per entry); and a signature
 * pad. Answers use the format's shapes so the shared engine checks them.
 */
import { useEffect, useRef } from "react";
import { entryContext, isVisible, render, text, uiText, type AnswerValue, type Question, type RunContext, type Survey } from "@wexmira/schema";

type Matrix = Extract<Question, { type: "matrix_dropdown" | "matrix_dynamic" }>;
type Column = Matrix["columns"][number];
type Cells = Record<string, AnswerValue>;

const isObj = (v: unknown): v is Record<string, AnswerValue> => !!v && typeof v === "object" && !Array.isArray(v);

/** One matrix cell; undefined clears it. */
function Cell({ col, q, value, onChange, disabled, label, T }: { col: Column; q: Matrix; value: AnswerValue | undefined; onChange: (v: AnswerValue | undefined) => void; disabled: boolean; label: string; T: (v: Parameters<typeof render>[1]) => string }) {
  const options = col.options ?? q.cellOptions ?? [];
  switch (col.cellType) {
    case "dropdown":
    case "single_choice":
      return (
        <select aria-label={label} disabled={disabled} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">–</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {T(o.label)}
            </option>
          ))}
        </select>
      );
    case "multiple_choice": {
      const picked = Array.isArray(value) ? value.map(String) : [];
      return (
        <span className="cell-checks" role="group" aria-label={label}>
          {options.map((o) => (
            <label key={o.id} className="check small">
              <input type="checkbox" disabled={disabled} checked={picked.includes(o.id)} onChange={() => {
                const next = picked.includes(o.id) ? picked.filter((x) => x !== o.id) : [...picked, o.id];
                onChange(next.length ? next : undefined);
              }} />
              {T(o.label)}
            </label>
          ))}
        </span>
      );
    }
    case "boolean":
      return <input type="checkbox" aria-label={label} disabled={disabled} checked={value === true} onChange={(e) => onChange(e.target.checked ? true : false)} />;
    case "rating":
      return (
        <select aria-label={label} disabled={disabled} value={typeof value === "number" ? String(value) : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}>
          <option value="">–</option>
          {Array.from({ length: col.max ?? 5 }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      );
    case "number":
      return <input type="number" aria-label={label} disabled={disabled} min={col.min} max={col.max} value={typeof value === "number" ? value : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />;
    default:
      return <input type="text" aria-label={label} disabled={disabled} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />;
  }
}

export function MatrixDropdownInput({ q, value, onChange, disabled, T }: { q: Extract<Question, { type: "matrix_dropdown" }>; value: AnswerValue | undefined; onChange: (v: AnswerValue | undefined) => void; disabled: boolean; T: (v: Parameters<typeof render>[1]) => string }) {
  const cur = isObj(value) ? value : {};
  const set = (row: string, col: string, v: AnswerValue | undefined) => {
    const r: Cells = { ...(isObj(cur[row]) ? cur[row] : {}) };
    if (v === undefined) delete r[col];
    else r[col] = v;
    const next: Cells = { ...cur, [row]: r };
    if (!Object.keys(r).length) delete next[row];
    onChange(Object.keys(next).length ? next : undefined);
  };
  return (
    <div className="matrix-scroll">
      <table className="matrix-table">
        <thead>
          <tr>
            <th />
            {q.columns.map((c) => (
              <th key={c.id}>{T(c.label)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {q.rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">{T(r.label)}</th>
              {q.columns.map((c) => (
                <td key={c.id}>
                  <Cell col={c} q={q} T={T} disabled={disabled} label={`${T(r.label)}, ${T(c.label)}`} value={isObj(cur[r.id]) ? (cur[r.id] as Cells)[c.id] : undefined} onChange={(v) => set(r.id, c.id, v)} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MatrixDynamicInput({ q, value, onChange, disabled, T, lang }: { q: Extract<Question, { type: "matrix_dynamic" }>; value: AnswerValue | undefined; onChange: (v: AnswerValue | undefined) => void; disabled: boolean; T: (v: Parameters<typeof render>[1]) => string; lang: string }) {
  const rows = Array.isArray(value) ? (value.filter(isObj) as Cells[]) : [];
  const min = q.minRows ?? 0;
  const max = q.maxRows ?? 10;
  // Start with the minimum number of empty rows (at least one) so people see where to type.
  const shown = rows.length ? rows : Array.from({ length: Math.max(1, min) }, () => ({}) as Cells);
  const commit = (next: Cells[]) => onChange(next.some((r) => Object.keys(r).length) || next.length > 1 ? next : undefined);
  const set = (i: number, col: string, v: AnswerValue | undefined) => {
    const next = shown.map((r, j) => {
      if (j !== i) return r;
      const n = { ...r };
      if (v === undefined) delete n[col];
      else n[col] = v;
      return n;
    });
    commit(next);
  };
  return (
    <div className="matrix-scroll">
      <table className="matrix-table">
        <thead>
          <tr>
            <th aria-label="Row" />
            {q.columns.map((c) => (
              <th key={c.id}>{T(c.label)}</th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {shown.map((row, i) => (
            <tr key={i}>
              <th scope="row">{i + 1}</th>
              {q.columns.map((c) => (
                <td key={c.id}>
                  <Cell col={c} q={q} T={T} disabled={disabled} label={`${T(c.label)} ${i + 1}`} value={row[c.id]} onChange={(v) => set(i, c.id, v)} />
                </td>
              ))}
              <td>
                {shown.length > Math.max(1, min) && (
                  <button type="button" className="ghost tiny danger" disabled={disabled} aria-label={`${uiText(lang, "remove")} ${i + 1}`} onClick={() => commit(shown.filter((_, j) => j !== i))}>
                    ×
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length < max && (
        <button type="button" className="small" disabled={disabled} onClick={() => onChange([...shown, {}])}>
          + {T(q.addRowLabel) || uiText(lang, "addRow")}
        </button>
      )}
    </div>
  );
}

export type Renderer = (q: Question, ctx: RunContext, value: AnswerValue | undefined, onChange: (v: AnswerValue | undefined) => void, key: string) => React.ReactNode;

export function DynamicPanelInput({ q, value, onChange, disabled, survey, ctx, renderQuestion }: { q: Extract<Question, { type: "dynamic_panel" }>; value: AnswerValue | undefined; onChange: (v: AnswerValue | undefined) => void; disabled: boolean; survey: Survey; ctx: RunContext; renderQuestion: Renderer }) {
  const entries = Array.isArray(value) ? (value.filter(isObj) as Cells[]) : [];
  const min = q.minPanels ?? 0;
  const max = q.maxPanels ?? 10;
  const shown = entries.length ? entries : Array.from({ length: Math.max(1, min) }, () => ({}) as Cells);
  const commit = (next: Cells[]) => onChange(next.some((r) => Object.keys(r).length) || next.length > 1 ? next : undefined);
  const lang = ctx.language;
  return (
    <div className="dyn-panels">
      {shown.map((entry, i) => {
        const ectx = entryContext(ctx, entry);
        const title = q.panelTitle ? render(survey, text(q.panelTitle, lang, survey.defaultLanguage ?? "en").replace(/\{\{\s*panel\.index\s*\}\}/g, String(i + 1)), ectx) : uiText(lang, "entry", { n: i + 1 });
        return (
          <fieldset key={i} className="dyn-panel">
            <legend>{title}</legend>
            {(q.template as Question[]).filter((t) => isVisible(t, ectx)).map((t) =>
              renderQuestion(
                t,
                ectx,
                entry[t.id],
                (v) => {
                  const n = { ...entry };
                  if (v === undefined) delete n[t.id];
                  else n[t.id] = v;
                  commit(shown.map((x, j) => (j === i ? n : x)));
                },
                `${i}-${t.id}`,
              ),
            )}
            {shown.length > Math.max(1, min) && (
              <button type="button" className="ghost small danger" disabled={disabled} onClick={() => commit(shown.filter((_, j) => j !== i))}>
                {render(survey, q.removeLabel, ctx) || uiText(lang, "remove")}
              </button>
            )}
          </fieldset>
        );
      })}
      {shown.length < max && (
        <button type="button" className="small" disabled={disabled} onClick={() => onChange([...shown, {}])}>
          + {render(survey, q.addLabel, ctx) || uiText(lang, "addEntry")}
        </button>
      )}
    </div>
  );
}

export function SignatureInput({ q, value, onChange, disabled, lang }: { q: Extract<Question, { type: "signature" }>; value: AnswerValue | undefined; onChange: (v: AnswerValue | undefined) => void; disabled: boolean; lang: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const w = Math.min(q.width ?? 480, 600);
  const h = q.height ?? 160;
  // Show a saved signature (resume, back button).
  useEffect(() => {
    const c = ref.current;
    if (!c || typeof value !== "string" || !value.startsWith("data:image/")) return;
    const img = new Image();
    img.onload = () => c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
    img.src = value;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * e.currentTarget.width, ((e.clientY - r.top) / r.height) * e.currentTarget.height] as const;
  };
  return (
    <div className="signature">
      <canvas
        ref={ref}
        width={w}
        height={h}
        role="img"
        aria-label={typeof value === "string" ? "Signature (signed)" : "Signature pad: draw with your mouse or finger"}
        className={disabled ? "disabled" : ""}
        onPointerDown={(e) => {
          if (disabled) return;
          drawing.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          const ctx2 = e.currentTarget.getContext("2d")!;
          ctx2.strokeStyle = q.penColor ?? "#1b1f24";
          ctx2.lineWidth = 2.2;
          ctx2.lineCap = "round";
          ctx2.beginPath();
          ctx2.moveTo(...point(e));
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const ctx2 = e.currentTarget.getContext("2d")!;
          ctx2.lineTo(...point(e));
          ctx2.stroke();
        }}
        onPointerUp={(e) => {
          if (!drawing.current) return;
          drawing.current = false;
          onChange(e.currentTarget.toDataURL("image/png"));
        }}
      />
      <button
        type="button"
        className="ghost small"
        disabled={disabled}
        onClick={() => {
          const c = ref.current!;
          c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
          onChange(undefined);
        }}
      >
        {uiText(lang, "clear")}
      </button>
    </div>
  );
}
