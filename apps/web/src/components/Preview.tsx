/**
 * Test-run the draft in the browser with the shared engine (runnerState):
 * the same routing, display conditions, required checks, quotas and
 * endings as the server. Nothing is stored.
 */
import { useEffect, useMemo, useState } from "react";
import { isVisible, newSeed, questionOrder, render, runnerState, type AnswerValue, type Question } from "@wexmira/schema";
import { tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { QuestionInput } from "./QuestionInput";

export function Preview() {
  const { detail } = useSurvey();
  const survey = detail.survey;
  const [started, setStarted] = useState(!survey.welcome);
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const [otherText, setOtherText] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(0);
  const [issues, setIssues] = useState<{ questionId: string; message: string }[]>([]);
  const [language, setLanguage] = useState(survey.defaultLanguage ?? "en");
  const [seed, setSeed] = useState(newSeed);
  const [useQuotas, setUseQuotas] = useState(true);
  const [quotaCounts, setQuotaCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!survey.quotas?.length) return;
    tool<{ quotas: Record<string, number> }>("response_summary", { surveyId: detail.id })
      .then((r) => setQuotaCounts(r.quotas))
      .catch(() => setQuotaCounts({}));
  }, [detail.id, survey.quotas?.length]);

  const input = { answers, otherText, hidden, language, seed, ...(useQuotas ? { quotaCounts } : {}) };
  const state = useMemo(() => runnerState(survey, input, submitted), [survey, answers, otherText, hidden, language, seed, useQuotas, quotaCounts, submitted]);
  const page = state.pageId ? survey.pages.find((p) => p.id === state.pageId)! : null;
  const T = (v: Parameters<typeof render>[1]) => render(survey, v, state.ctx);

  const restart = () => {
    setAnswers({});
    setOtherText({});
    setSubmitted(0);
    setIssues([]);
    setStarted(!survey.welcome);
    setSeed(newSeed());
  };

  const next = () => {
    const after = runnerState(survey, input, submitted + 1);
    if (after.issues.length) setIssues(after.issues);
    else {
      setIssues([]);
      setSubmitted(submitted + 1);
      window.scrollTo({ top: 0 });
    }
  };

  const set = (id: string, v: AnswerValue | undefined) => {
    setAnswers((a) => {
      const n = { ...a };
      if (v === undefined) delete n[id];
      else n[id] = v;
      return n;
    });
    setIssues((list) => list.filter((i) => i.questionId !== id));
  };

  const ending = !page ? survey.endings?.find((e) => e.id === state.ending) : undefined;
  const visible = (q: Question) => isVisible(q, state.ctx);
  const progress = Math.round((state.path.length / Math.max(1, survey.pages.length)) * 100);

  return (
    <div className="preview-layout">
      <div className="phone" aria-label="Survey preview">
        {survey.settings?.progressBar !== false && started && (
          <div className="progress" aria-hidden>
            <div style={{ width: `${page ? progress : 100}%` }} />
          </div>
        )}
        {!started && survey.welcome ? (
          <div className="screen">
            <h2>{T(survey.welcome.title)}</h2>
            {survey.welcome.message && <p>{T(survey.welcome.message)}</p>}
            {survey.welcome.estimatedMinutes && <p className="muted small">About {survey.welcome.estimatedMinutes} minutes</p>}
            <button className="primary" onClick={() => setStarted(true)}>
              {T(survey.welcome.buttonLabel) || "Start"}
            </button>
          </div>
        ) : page ? (
          <div className="screen">
            {page.title && <h2>{T(page.title)}</h2>}
            {page.description && <p className="muted">{T(page.description)}</p>}
            {questionOrder(page, seed).map((q) => {
              if (!visible(q)) return null;
              const children = q.type === "panel" ? q.questions.filter((c) => visible(c as Question)) : [];
              return (
                <div key={q.id} className={q.type === "panel" ? "panel" : ""}>
                  {block(q)}
                  {children.map((c) => block(c as Question))}
                </div>
              );
            })}
            <div className="nav-buttons">
              {submitted > 0 && survey.settings?.allowBack !== false && (
                <button
                  onClick={() => {
                    setIssues([]);
                    setSubmitted(submitted - 1);
                  }}
                >
                  Back
                </button>
              )}
              <button className="primary" onClick={next}>
                Next
              </button>
            </div>
          </div>
        ) : (
          <div className="screen end-screen">
            <h2>{ending ? T(ending.title) : "Thank you!"}</h2>
            {ending?.message && <p>{T(ending.message)}</p>}
            <button onClick={restart}>Start again</button>
          </div>
        )}
      </div>

      <aside className="card engine" aria-label="Engine state">
        <h3>Test run</h3>
        <p className="muted small">Runs the draft with the shared engine. Nothing is saved.</p>
        <div className="row wrap">
          <button onClick={restart}>Restart</button>
          {(survey.languages?.length ?? 0) > 1 && (
            <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Language">
              {survey.languages!.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          )}
        </div>
        {!!survey.quotas?.length && (
          <label className="check small">
            <input type="checkbox" checked={useQuotas} onChange={(e) => setUseQuotas(e.target.checked)} /> apply live quota counts
          </label>
        )}
        {!!survey.hiddenFields?.length && (
          <>
            <h4>Hidden fields</h4>
            {survey.hiddenFields.map((h) => (
              <label key={h.id} className="small">
                {h.id}
                <input value={hidden[h.id] ?? ""} onChange={(e) => setHidden({ ...hidden, [h.id]: e.target.value })} />
              </label>
            ))}
          </>
        )}
        <h4>Path</h4>
        <p className="mono small" data-testid="path">
          {[...state.path, ...(state.pageId ? [`${state.pageId} ←`] : [`end: ${state.ending ?? "–"}`])].join(" → ")}
        </p>
        {state.quotaFull && <p className="small warn">Quota full: {state.quotaFull}</p>}
        {Object.keys(state.ctx.variables).length > 0 && (
          <>
            <h4>Variables</h4>
            <pre className="small">{JSON.stringify(state.ctx.variables, null, 1)}</pre>
          </>
        )}
        {state.ctx.quiz && state.ctx.quiz.maxScore > 0 && (
          <p className="small">
            Quiz: {state.ctx.quiz.score} / {state.ctx.quiz.maxScore}
          </p>
        )}
        <h4>Answers kept</h4>
        <pre className="small">{JSON.stringify(state.ctx.answers, null, 1)}</pre>
      </aside>
    </div>
  );

  // A plain function, not a component: a component defined here would remount (and lose focus) on every keystroke.
  function block(q: Question) {
    const issue = issues.find((i) => i.questionId === q.id);
    const required = "required" in q && q.required;
    return (
      <div key={q.id} className={`q ${issue ? "has-issue" : ""}`} data-question={q.id}>
        {"title" in q && q.title && (
          <div className="q-label">
            {T(q.title)}
            {required && <span className="req"> *</span>}
          </div>
        )}
        {"description" in q && q.description && <div className="muted small">{T(q.description)}</div>}
        <QuestionInput
          survey={survey}
          q={q}
          ctx={state.ctx}
          seed={seed}
          value={answers[q.id] ?? state.ctx.prefill?.[q.id]}
          other={otherText[q.id] ?? ""}
          disabled={false}
          onChange={(v) => set(q.id, v)}
          onOther={(t) => setOtherText({ ...otherText, [q.id]: t })}
        />
        {issue && (
          <p className="error small" role="alert">
            {issue.message}
          </p>
        )}
      </div>
    );
  }
}
