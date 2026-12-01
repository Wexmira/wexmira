/**
 * One question as a respondent sees it. Answers use the survey format's
 * answer shapes (option ids, numbers, { row: column }...), so the shared
 * engine can check them.
 */
import type { AnswerValue, Option, Question, RunContext, Survey } from "@wexmira/schema";
import { choiceInstruction, choiceOptions, optionOrder, render, uiText, type ChoiceQuestion, type UiKey } from "@wexmira/schema";
import { DynamicPanelInput, MatrixDropdownInput, MatrixDynamicInput, SignatureInput } from "./MoreInputs";
import { RankingInput } from "./RankingInput";

interface Props {
  survey: Survey;
  q: Question;
  ctx: RunContext;
  seed: string;
  value: AnswerValue | undefined;
  other: string;
  disabled: boolean;
  onChange: (v: AnswerValue | undefined) => void;
  onOther: (t: string) => void;
}

const arr = (v: AnswerValue | undefined): string[] => (Array.isArray(v) ? v.map(String) : []);

export function QuestionInput({ survey, q, ctx, seed, value, other, disabled, onChange, onOther }: Props) {
  const T = (v: Parameters<typeof render>[1]) => render(survey, v, ctx);
  const ui = (key: UiKey, vars?: Record<string, string | number>) => uiText(ctx.language, key, vars);
  const name = `q-${q.id}`;

  const scale = (from: number, to: number, minLabel?: string, maxLabel?: string) => (
    <div className="scale-wrap">
      <div className="scale" role="radiogroup" aria-label={T("title" in q ? q.title : "")}>
        {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => (
          <button type="button" key={n} role="radio" aria-checked={value === n} disabled={disabled} className={value === n ? "on" : ""} onClick={() => onChange(value === n ? undefined : n)}>
            {n}
          </button>
        ))}
      </div>
      {(minLabel || maxLabel) && (
        <div className="scale-labels small muted">
          <span>{minLabel}</span>
          <span>{maxLabel}</span>
        </div>
      )}
    </div>
  );

  const choice = (multiple: boolean) => {
    const cq = q as ChoiceQuestion;
    const opts = optionOrder(cq, choiceOptions(survey, cq, ctx), seed) as Option[];
    const picked = multiple ? arr(value) : value === undefined ? [] : [String(value)];
    const toggle = (o: Option) => {
      if (!multiple) return onChange(picked.includes(o.id) ? undefined : o.id);
      let next = picked.includes(o.id) ? picked.filter((x) => x !== o.id) : [...picked, o.id];
      if (!picked.includes(o.id)) {
        // An exclusive option ("None of these") clears the others, and the others clear it.
        next = o.exclusive ? [o.id] : next.filter((id) => !opts.find((x) => x.id === id)?.exclusive);
      }
      onChange(next.length ? next : undefined);
    };
    const withOther = "allowOther" in cq && cq.allowOther;
    // Multi-select limits come from the question (minSelect/maxSelect), never a fixed number.
    const limits: { min?: number | undefined; max?: number | undefined } = multiple && (cq.type === "multiple_choice" || cq.type === "tagbox" || cq.type === "image_picker") ? { min: cq.minSelect, max: cq.maxSelect } : {};
    const of = opts.length + (withOther ? 1 : 0);
    const hint = multiple ? choiceInstruction(ctx.language, limits.min, limits.max, of) : null;
    const atMax = limits.max !== undefined && picked.length >= limits.max;
    const blocked = (id: string) => atMax && !picked.includes(id);
    const hintId = `${name}-limit`;
    return (
      <>
      {hint && (
        <p className="choice-limit small muted" id={hintId} data-limit-min={limits.min} data-limit-max={limits.max}>
          {hint}
        </p>
      )}
      <div className={q.type === "image_picker" ? "choices pic-grid" : "choices"} role={multiple ? "group" : "radiogroup"} aria-describedby={hint ? hintId : undefined}>
        {opts.map((o) => (
          <label key={o.id} className={`choice wx-option${picked.includes(o.id) ? " on" : ""}${q.type === "image_picker" ? " pic-card" : ""}${blocked(o.id) && !o.exclusive ? " at-limit" : ""}`}>
            <input type={multiple ? "checkbox" : "radio"} name={name} disabled={disabled || (blocked(o.id) && !o.exclusive)} checked={picked.includes(o.id)} onChange={() => toggle(o)} />
            {/* The label next to the picture names it, so the picture itself is decorative unless labels are hidden. */}
            {"imageUrl" in o && typeof o.imageUrl === "string" && <img src={o.imageUrl} alt={q.type === "image_picker" && q.showLabels === false ? T(o.label) : ""} className={q.type === "image_picker" ? "pic" : "choice-img"} loading="lazy" />}
            {(q.type !== "image_picker" || q.showLabels !== false) && <span className="choice-text">{T(o.label)}</span>}
          </label>
        ))}
        {withOther && (
          <label className={picked.includes("other") ? "choice on" : "choice"}>
            <input type={multiple ? "checkbox" : "radio"} name={name} disabled={disabled || blocked("other")} checked={picked.includes("other")} onChange={() => toggle({ id: "other", label: ui("other") })} />
            {T("otherLabel" in cq ? (cq.otherLabel as string | undefined) : undefined) || ui("other")}
            {picked.includes("other") && <input className="other" aria-label={`Other answer for ${q.id}`} value={other} onChange={(e) => onOther(e.target.value)} />}
          </label>
        )}
      </div>
      </>
    );
  };

  switch (q.type) {
    case "single_choice":
    case "dropdown":
      return choice(false);
    case "image_picker":
      return choice(!!q.multiple);
    case "multiple_choice":
    case "tagbox":
      return choice(true);
    case "rating":
      return scale(q.min ?? 1, q.max ?? 5, T(q.minLabel), T(q.maxLabel));
    case "nps":
      return scale(0, 10, T(q.minLabel) || ui("npsMin"), T(q.maxLabel) || ui("npsMax"));
    case "csat":
      return scale(1, q.scale ?? 5, T(q.minLabel), T(q.maxLabel));
    case "ces":
      return scale(1, q.scale ?? 7, T(q.minLabel), T(q.maxLabel));
    case "boolean":
      return (
        <div className="choices row" role="radiogroup">
          {[true, false].map((b) => (
            <label key={String(b)} className={value === b ? "choice on" : "choice"}>
              <input type="radio" name={name} disabled={disabled} checked={value === b} onChange={() => onChange(b)} />
              {b ? T(q.trueLabel) || ui("yes") : T(q.falseLabel) || ui("no")}
            </label>
          ))}
        </div>
      );
    case "open_text": {
      const num = q.inputType === "number";
      const set = (t: string) => onChange(t === "" ? undefined : num ? Number(t) : t);
      const common = { "aria-label": T(q.title), disabled, placeholder: T(q.placeholder), value: value === undefined ? "" : String(value), onChange: (e: { target: { value: string } }) => set(e.target.value) };
      return q.multiline ? <textarea rows={3} {...common} /> : <input type={num ? "number" : q.inputType === "email" ? "email" : q.inputType === "url" ? "url" : "text"} {...common} />;
    }
    case "date":
      return <input type="date" aria-label={T(q.title)} disabled={disabled} min={q.minDate} max={q.maxDate} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || undefined)} />;
    case "slider": {
      const min = q.min ?? 0;
      const max = q.max ?? 100;
      if (q.range) {
        const [lo, hi] = Array.isArray(value) ? (value as number[]) : [min, max];
        return (
          <div className="row">
            <input type="number" aria-label="Low" min={min} max={max} step={q.step ?? 1} value={lo} disabled={disabled} onChange={(e) => onChange([Number(e.target.value), hi ?? max])} />
            <span>to</span>
            <input type="number" aria-label="High" min={min} max={max} step={q.step ?? 1} value={hi} disabled={disabled} onChange={(e) => onChange([lo ?? min, Number(e.target.value)])} />
          </div>
        );
      }
      return (
        <div className="row">
          <input type="range" aria-label={T(q.title)} min={min} max={max} step={q.step ?? 1} disabled={disabled} value={typeof value === "number" ? value : min} onChange={(e) => onChange(Number(e.target.value))} />
          <b>{value === undefined ? "–" : String(value)}</b>
        </div>
      );
    }
    case "matrix": {
      const cur = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, AnswerValue>;
      const rows = optionOrder({ id: q.id, randomize: q.randomizeRows }, q.rows as { id: string; label: string | Record<string, string>; fixed?: boolean }[], seed);
      const set = (row: string, col: string) => {
        const next = { ...cur };
        if (q.multiple) {
          const list = arr(cur[row]);
          next[row] = list.includes(col) ? list.filter((c) => c !== col) : [...list, col];
          if (!(next[row] as string[]).length) delete next[row];
        } else next[row] = col;
        onChange(Object.keys(next).length ? next : undefined);
      };
      return (
        <table className="matrix">
          <thead>
            <tr>
              <th />
              {q.columns.map((c) => (
                <th key={c.id}>{T(c.label)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <th>{T(r.label)}</th>
                {q.columns.map((c) => (
                  <td key={c.id}>
                    <input
                      type={q.multiple ? "checkbox" : "radio"}
                      name={`${name}-${r.id}`}
                      aria-label={`${T(r.label)}: ${T(c.label)}`}
                      disabled={disabled}
                      checked={q.multiple ? arr(cur[r.id]).includes(c.id) : cur[r.id] === c.id}
                      onChange={() => set(r.id, c.id)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    case "ranking":
      return <RankingInput q={q} options={optionOrder(q, choiceOptions(survey, q, ctx), seed)} label={(o) => T(o.label)} lang={ctx.language} value={value} disabled={disabled} onChange={onChange} />;
    case "multiple_text": {
      const cur = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, AnswerValue>;
      return (
        <div className="stack">
          {q.items.map((it) => (
            <label key={it.id}>
              {T(it.label)}
              <input
                type={it.inputType === "number" ? "number" : "text"}
                disabled={disabled}
                value={cur[it.id] === undefined ? "" : String(cur[it.id])}
                onChange={(e) => {
                  const next = { ...cur, [it.id]: it.inputType === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value };
                  if (e.target.value === "") delete next[it.id];
                  onChange(Object.keys(next).length ? next : undefined);
                }}
              />
            </label>
          ))}
        </div>
      );
    }
    case "matrix_dropdown":
      return <MatrixDropdownInput q={q} value={value} onChange={onChange} disabled={disabled} T={T} />;
    case "matrix_dynamic":
      return <MatrixDynamicInput q={q} value={value} onChange={onChange} disabled={disabled} T={T} lang={ctx.language} />;
    case "signature":
      return <SignatureInput q={q} value={value} onChange={onChange} disabled={disabled} lang={ctx.language} />;
    case "dynamic_panel":
      return (
        <DynamicPanelInput
          q={q}
          value={value}
          onChange={onChange}
          disabled={disabled}
          survey={survey}
          ctx={ctx}
          renderQuestion={(t, ectx, v, set, key) => (
            <div key={key} className="q">
              {"title" in t && t.title && (
                <div className="q-label">
                  {render(survey, t.title, ectx)}
                  {"required" in t && t.required && <span className="req"> *</span>}
                </div>
              )}
              <QuestionInput survey={survey} q={t} ctx={ectx} seed={seed} value={v} other="" disabled={disabled} onChange={set} onOther={() => {}} />
            </div>
          )}
        />
      );
    case "expression":
      return <output className="expr-value">{ctx.answers[q.id] === undefined ? "–" : String(ctx.answers[q.id])}</output>;
    case "image":
      return <img src={q.imageUrl} alt={T(q.alt)} style={{ maxWidth: q.width ?? 480 }} />;
    case "statement":
    case "panel":
      return null;
    default:
      // file_upload needs the upload endpoint (M2 upload_file).
      return <p className="muted small">File uploads arrive with the upload endpoint (M2). Leave this question empty for now.</p>;
  }
}
