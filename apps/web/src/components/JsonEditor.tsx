/**
 * JSON editor for the whole draft: edit, check against the format
 * (validate_survey, errors with JSON paths) and save (replace_survey, with the
 * revision check so an agent's newer change is never overwritten).
 */
import { useEffect, useMemo, useState } from "react";
import { errorText, tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";

interface Problem {
  path: string;
  message: string;
}

export function JsonEditor() {
  const { detail, canEdit, edit } = useSurvey();
  const source = useMemo(() => JSON.stringify(detail.survey, null, 2), [detail.survey]);
  const [text, setText] = useState(source);
  const [problems, setProblems] = useState<{ errors: Problem[]; warnings: Problem[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => setText(source), [source]);

  const parsed = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(text) as Record<string, unknown> };
    } catch (e) {
      return { ok: false as const, message: (e as Error).message };
    }
  }, [text]);
  const dirty = text !== source;
  const lines = text.split("\n").length;

  const check = async () => {
    setError("");
    if (!parsed.ok) return;
    try {
      setProblems(await tool<{ errors: Problem[]; warnings: Problem[] }>("validate_survey", { survey: parsed.value }));
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="json-editor">
      <div className="row wrap">
        <span className={parsed.ok ? "ok small" : "bad small"}>{parsed.ok ? "✓ JSON parses" : `JSON error: ${parsed.message}`}</span>
        <span className="muted small">{lines} lines</span>
        <span className="spacer" />
        <button type="button" disabled={!parsed.ok} onClick={check}>
          Check
        </button>
        {canEdit && (
          <>
            <button type="button" disabled={!dirty} onClick={() => setText(source)}>
              Discard changes
            </button>
            <button type="button" className="primary" disabled={!dirty || !parsed.ok} onClick={async () => parsed.ok && (await edit("replace_survey", { survey: parsed.value })) && setProblems(null)}>
              Save JSON
            </button>
          </>
        )}
        <a className="button" download={`${detail.id}.json`} href={`data:application/json;charset=utf-8,${encodeURIComponent(source)}`}>
          Download
        </a>
      </div>
      {error && <p className="error">{error}</p>}
      {problems && (
        <ul className="problems">
          {problems.errors.length + problems.warnings.length === 0 && <li className="ok">No problems: this survey can be published.</li>}
          {[...problems.errors.map((p) => ({ ...p, level: "error" })), ...problems.warnings.map((p) => ({ ...p, level: "warning" }))].map((p, i) => (
            <li key={i} className={p.level}>
              <b>{p.level}</b> <span className="mono">{p.path}</span> {p.message}
            </li>
          ))}
        </ul>
      )}
      <div className="code-wrap">
        <pre className="gutter" aria-hidden>
          {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
        </pre>
        <textarea
          className="code"
          spellCheck={false}
          aria-label="Survey JSON editor"
          readOnly={!canEdit}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setProblems(null);
          }}
          onScroll={(e) => {
            const g = e.currentTarget.previousElementSibling as HTMLElement | null;
            if (g) g.scrollTop = e.currentTarget.scrollTop;
          }}
          onKeyDown={(e) => {
            if (e.key === "Tab") {
              e.preventDefault();
              const t = e.currentTarget;
              const at = t.selectionStart;
              setText(text.slice(0, at) + "  " + text.slice(t.selectionEnd));
              requestAnimationFrame(() => t.setSelectionRange(at + 2, at + 2));
            }
          }}
        />
      </div>
    </div>
  );
}
