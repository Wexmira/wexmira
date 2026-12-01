/**
 * The respondent's view of a survey, shared by the Preview tab and the public
 * respondent page (/s/:id): welcome page, pages with their visible questions,
 * required checks, back/next and the progress bar, all decided by the shared
 * engine (runnerState), the same one the server replays every response with.
 */
import { useMemo, useState, type ReactNode } from "react";
import { isVisible, newSeed, questionOrder, render, runnerState, type AnswerValue, type Question, type Survey } from "@wexmira/schema";
import { QuestionInput } from "./QuestionInput";

export interface RunnerInit {
  answers?: Record<string, AnswerValue>;
  otherText?: Record<string, string>;
  submitted?: number;
  started?: boolean;
  seed?: string;
  language?: string;
}

export type Runner = ReturnType<typeof useRunner>;

export function useRunner(survey: Survey, init: RunnerInit = {}, extra: { hidden?: Record<string, string>; quotaCounts?: Record<string, number> } = {}) {
  const [started, setStarted] = useState(init.started ?? !survey.welcome);
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>(init.answers ?? {});
  const [otherText, setOtherText] = useState<Record<string, string>>(init.otherText ?? {});
  const [submitted, setSubmitted] = useState(init.submitted ?? 0);
  const [issues, setIssues] = useState<{ questionId: string; message: string }[]>([]);
  const [language, setLanguage] = useState(init.language ?? survey.defaultLanguage ?? "en");
  const [seed, setSeed] = useState(init.seed ?? newSeed());
  const hidden = extra.hidden ?? {};

  const input = { answers, otherText, hidden, language, seed, ...(extra.quotaCounts ? { quotaCounts: extra.quotaCounts } : {}) };
  const state = useMemo(() => runnerState(survey, input, submitted), [survey, answers, otherText, JSON.stringify(hidden), language, seed, extra.quotaCounts, submitted]);
  const page = state.pageId ? survey.pages.find((p) => p.id === state.pageId)! : null;

  return {
    survey,
    started,
    setStarted,
    answers,
    otherText,
    setOtherText,
    submitted,
    setSubmitted,
    issues,
    setIssues,
    language,
    setLanguage,
    seed,
    input,
    state,
    page,
    ending: !page ? survey.endings?.find((e) => e.id === state.ending) : undefined,
    T: (v: Parameters<typeof render>[1]) => render(survey, v, state.ctx),
    /** Check the current page; returns false (and shows the problems) when something needs attention. */
    check(): boolean {
      const after = runnerState(survey, input, submitted + 1);
      setIssues(after.issues);
      return after.issues.length === 0;
    },
    set(id: string, v: AnswerValue | undefined) {
      setAnswers((a) => {
        const n = { ...a };
        if (v === undefined) delete n[id];
        else n[id] = v;
        return n;
      });
      setIssues((list) => list.filter((i) => i.questionId !== id));
    },
    restart() {
      setAnswers({});
      setOtherText({});
      setSubmitted(0);
      setIssues([]);
      setStarted(!survey.welcome);
      setSeed(newSeed());
    },
  };
}

/** Progress bar, welcome page, the current page or the end screen. */
export function RunnerScreen({ r, onNext, busy, endScreen, nextLabel }: { r: Runner; onNext: () => void; busy?: boolean; endScreen: ReactNode; nextLabel?: string }) {
  const { survey, state, page, T, started, submitted } = r;
  const visible = (q: Question) => isVisible(q, state.ctx);
  const progress = Math.round((state.path.length / Math.max(1, survey.pages.length)) * 100);

  return (
    <>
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
          <button className="primary" onClick={() => r.setStarted(true)}>
            {T(survey.welcome.buttonLabel) || "Start"}
          </button>
        </div>
      ) : page ? (
        <div className="screen">
          {page.title && <h2>{T(page.title)}</h2>}
          {page.description && <p className="muted">{T(page.description)}</p>}
          {questionOrder(page, r.seed).map((q) => {
            if (!visible(q)) return null;
            const children = q.type === "panel" ? q.questions.filter((c) => visible(c as Question)) : [];
            return (
              <div key={q.id} className={q.type === "panel" ? "panel" : ""}>
                {block(r, q)}
                {children.map((c) => block(r, c as Question))}
              </div>
            );
          })}
          <div className="nav-buttons">
            {submitted > 0 && survey.settings?.allowBack !== false && (
              <button
                disabled={busy}
                onClick={() => {
                  r.setIssues([]);
                  r.setSubmitted(submitted - 1);
                }}
              >
                Back
              </button>
            )}
            <button className="primary" disabled={busy} onClick={onNext}>
              {nextLabel ?? "Next"}
            </button>
          </div>
        </div>
      ) : (
        endScreen
      )}
    </>
  );
}

// A plain function, not a component: a component defined inside a render would remount (and lose focus) on every keystroke.
function block(r: Runner, q: Question) {
  const issue = r.issues.find((i) => i.questionId === q.id);
  const required = "required" in q && q.required;
  return (
    <div key={q.id} className={`q ${issue ? "has-issue" : ""}`} data-question={q.id}>
      {"title" in q && q.title && (
        <div className="q-label">
          {r.T(q.title)}
          {required && <span className="req"> *</span>}
        </div>
      )}
      {"description" in q && q.description && <div className="muted small">{r.T(q.description)}</div>}
      <QuestionInput
        survey={r.survey}
        q={q}
        ctx={r.state.ctx}
        seed={r.seed}
        value={r.answers[q.id] ?? r.state.ctx.prefill?.[q.id]}
        other={r.otherText[q.id] ?? ""}
        disabled={false}
        onChange={(v) => r.set(q.id, v)}
        onOther={(t) => r.setOtherText({ ...r.otherText, [q.id]: t })}
      />
      {issue && (
        <p className="error small" role="alert">
          {issue.message}
        </p>
      )}
    </div>
  );
}
