/**
 * The respondent's view of a survey, shared by the Preview tab and the public
 * respondent page (/s/:id): welcome page, pages with their visible questions,
 * required checks, back/next and the progress bar, all decided by the shared
 * engine (runnerState), the same one the server replays every response with.
 */
import { useMemo, useState, type ReactNode } from "react";
import { isVisible, localizeMessage, newSeed, noticeText, questionOrder, render, runnerState, text, uiText, type AnswerValue, type Question, type Survey, type UiKey } from "@wexmira/schema";
import { QuestionInput } from "./QuestionInput";
import { QuestionPicture, ScreenContent } from "./SurveyLook";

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
  // Consent checkboxes need a start screen even when the survey has no welcome page.
  const [started, setStarted] = useState(init.started ?? !(survey.welcome || survey.privacy?.consent));
  const [consents, setConsents] = useState<Record<string, boolean>>({});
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
    consents,
    setConsent: (id: string, v: boolean) => setConsents((c) => ({ ...c, [id]: v })),
    /** Every required consent box is ticked (or there are none). */
    consentOk: (survey.privacy?.consent?.items ?? []).every((c) => !c.required || consents[c.id] === true),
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
    /** A respondent UI string (buttons, messages) in the current language: en, si or ta, else English. */
    ui: (key: UiKey, vars?: Record<string, string | number>) => uiText(language, key, vars),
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
      setConsents({});
      setStarted(!(survey.welcome || survey.privacy?.consent));
      setSeed(newSeed());
    },
  };
}

/** Progress bar, welcome page, the current page or the end screen. forcePage shows one page as it first appears (previews, screenshots). */
export function RunnerScreen({ r, onNext, busy, endScreen, nextLabel, forcePage }: { r: Runner; onNext: () => void; busy?: boolean; endScreen: ReactNode; nextLabel?: string; forcePage?: string }) {
  const { survey, state, T, started, submitted } = r;
  const page = forcePage ? (survey.pages.find((p) => p.id === forcePage) ?? null) : r.page;
  const visible = (q: Question) => isVisible(q, state.ctx);
  const total = Math.max(1, survey.pages.length);
  const step = forcePage ? survey.pages.findIndex((p) => p.id === forcePage) + 1 : state.path.length;
  const progress = Math.round((step / total) * 100);
  const look = survey.theme?.progressBar;
  const bar = survey.settings?.progressBar !== false && started && (
    <div
      className={`progress progress-${look?.style ?? "bar"} progress-${look?.position ?? "top"}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={page ? progress : 100}
      aria-label={r.ui("pageOf", { n: step, total: survey.pages.length })}
    >
      {look?.style === "steps" ? (
        survey.pages.map((p, i) => <span key={p.id} className={i < (page ? step : total) ? "done" : ""} />)
      ) : look?.style === "text" ? (
        <span>{r.ui("pageOf", { n: page ? step : total, total: survey.pages.length })}</span>
      ) : (
        <div style={{ width: `${page ? progress : 100}%` }} />
      )}
    </div>
  );
  const bottom = look?.position === "bottom";

  return (
    <>
      {!bottom && bar}
      {!started && survey.welcome ? (
        <ScreenContent kind="welcome" design={survey.welcome} T={T}>
          {survey.welcome.estimatedMinutes && <p className="muted small">{r.ui("aboutMinutes", { n: survey.welcome.estimatedMinutes })}</p>}
          <PrivacyStart r={r} />
          <div className="wx-start">
            <button className="primary" disabled={!r.consentOk} onClick={() => r.setStarted(true)}>
              {T(survey.welcome.buttonLabel) || r.ui("start")}
            </button>
          </div>
        </ScreenContent>
      ) : !started && survey.privacy?.consent ? (
        <div className="screen wx-welcome">
          <h2>{T(survey.title)}</h2>
          <PrivacyStart r={r} />
          <div className="wx-start">
            <button className="primary" disabled={!r.consentOk} onClick={() => r.setStarted(true)}>
              {r.ui("start")}
            </button>
          </div>
        </div>
      ) : page ? (
        <div className="screen wx-page" data-page={page.id}>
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
                {r.ui("back")}
              </button>
            )}
            <button className="primary" disabled={busy} onClick={onNext}>
              {nextLabel ?? r.ui("next")}
            </button>
          </div>
        </div>
      ) : (
        endScreen
      )}
      {bottom && bar}
      <PrivacyLink r={r} />
    </>
  );
}

/** The short privacy notice and the consent checkboxes (never pre-ticked) before the survey starts. */
function PrivacyStart({ r }: { r: Runner }) {
  const p = r.survey.privacy;
  if (!p?.notice && !p?.consent) return null;
  const lang = r.language;
  const T = (v: Parameters<typeof text>[0]) => text(v, lang, r.survey.defaultLanguage ?? "en");
  const missing = (p.consent?.items ?? []).some((c) => c.required && !r.consents[c.id]);
  return (
    <div className="wx-privacy-start">
      {p.notice && (
        <div className="wx-notice" aria-label="Privacy notice">
          {T(p.notice.short)
            .split(/\n{2,}/)
            .map((t, i) => (
              <p key={i} className="small">
                {t}
              </p>
            ))}
        </div>
      )}
      {p.consent && (
        <fieldset className="wx-consent">
          <legend className="sr-only">Consent</legend>
          {p.consent.items.map((c) => (
            <label key={c.id} className="wx-consent-item">
              <input type="checkbox" checked={!!r.consents[c.id]} onChange={(e) => r.setConsent(c.id, e.target.checked)} data-consent={c.id} />
              <span>
                {T(c.label)}
                {c.required && <span className="req"> *</span>}
              </span>
            </label>
          ))}
          {missing && <p className="muted small">{p.consent.declineMessage ? T(p.consent.declineMessage) : r.ui("consentNeeded")}</p>}
        </fieldset>
      )}
    </div>
  );
}

/** A "Privacy" link under every screen: the full notice in place (no new page, no third-party request). */
function PrivacyLink({ r }: { r: Runner }) {
  if (!r.survey.privacy?.notice) return null;
  const body = noticeText(r.survey, r.language);
  return (
    <details className="wx-privacy-link">
      <summary>{r.ui("privacy")}</summary>
      <div className="wx-notice-full">
        {body.split("\n").map((line, i) => (
          <p key={i} className="small">
            {line}
          </p>
        ))}
      </div>
    </details>
  );
}

// A plain function, not a component: a component defined inside a render would remount (and lose focus) on every keystroke.
function block(r: Runner, q: Question) {
  const issue = r.issues.find((i) => i.questionId === q.id);
  const required = "required" in q && q.required;
  return (
    <div key={q.id} className={`q ${issue ? "has-issue" : ""}${"image" in q && q.image ? ` has-image image-${q.image.position ?? "above"}` : ""}`} data-question={q.id}>
      {"image" in q && q.image && (q.image.position ?? "above") !== "below" && <QuestionPicture image={q.image} T={r.T} />}
      <div className="q-head">
        {"title" in q && q.title && (
          <div className="q-label">
            {r.T(q.title)}
            {required && <span className="req"> *</span>}
          </div>
        )}
        {"description" in q && q.description && <div className="muted small">{r.T(q.description)}</div>}
      </div>
      {"image" in q && q.image && q.image.position === "below" && <QuestionPicture image={q.image} T={r.T} />}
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
          {localizeMessage(issue.message, r.language)}
        </p>
      )}
    </div>
  );
}
