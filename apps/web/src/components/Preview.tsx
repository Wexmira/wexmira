/**
 * Test-run the draft in the browser with the shared engine (runnerState):
 * the same routing, display conditions, required checks, quotas and
 * endings as the server. Nothing is stored.
 */
import { useEffect, useState } from "react";
import { tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { RunnerScreen, useRunner } from "./Runner";
import { RedirectNotice, ScreenContent, SurveyFrame, screenBackground } from "./SurveyLook";

export function Preview() {
  const { detail } = useSurvey();
  const survey = detail.survey;
  const [hidden, setHidden] = useState<Record<string, string>>({});
  const [useQuotas, setUseQuotas] = useState(true);
  const [quotaCounts, setQuotaCounts] = useState<Record<string, number>>({});
  const r = useRunner(survey, {}, { hidden, ...(useQuotas ? { quotaCounts } : {}) });
  const { state } = r;

  useEffect(() => {
    if (!survey.quotas?.length) return;
    tool<{ quotas: Record<string, number> }>("response_summary", { surveyId: detail.id })
      .then((x) => setQuotaCounts(x.quotas))
      .catch(() => setQuotaCounts({}));
  }, [detail.id, survey.quotas?.length]);

  const next = () => {
    if (!r.check()) return;
    r.setSubmitted(r.submitted + 1);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="preview-layout">
      <div className="phone-wrap">
        <SurveyFrame
          survey={survey}
          T={r.T}
          embedded
          label="Survey preview"
          background={!r.started && survey.welcome ? screenBackground(survey, { kind: "welcome" }) : r.page ? screenBackground(survey, { kind: "page", pageId: r.page.id }) : r.ending?.background}
        >
          <RunnerScreen
            r={r}
            onNext={next}
            endScreen={
              <ScreenContent kind="ending" design={r.ending} T={r.T} defaultTitle="Thank you!">
                {r.ending?.redirectUrl && <RedirectNotice ending={r.ending} ui={r.ui} live={false} />}
                <button onClick={r.restart}>Start again</button>
              </ScreenContent>
            }
          />
        </SurveyFrame>
      </div>

      <aside className="card engine" aria-label="Engine state">
        <h3>Test run</h3>
        <p className="muted small">Runs the draft with the shared engine. Nothing is saved.</p>
        <div className="row wrap">
          <button onClick={r.restart}>Restart</button>
          {(survey.languages?.length ?? 0) > 1 && (
            <select value={r.language} onChange={(e) => r.setLanguage(e.target.value)} aria-label="Language">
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
}
