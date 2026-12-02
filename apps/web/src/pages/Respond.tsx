/**
 * The respondent page at /s/:id (no sign-in). Reads the published survey,
 * fills hidden fields from the invitation token (?t=) and from the link
 * (?<hidden field id>=value), offers the survey's languages (?lang=), saves
 * unfinished answers page by page and resumes them on this device, and
 * submits to the server, which replays the answers through the same engine.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { runnerState, text, uiText, type ClosedPage, type Survey } from "@wexmira/schema";
import { RunnerScreen, useRunner, type RunnerInit } from "../components/Runner";
import { newId } from "../util";
import { ClosedScreen, RedirectNotice, ScreenContent, SurveyFrame, plainT, screenBackground } from "../components/SurveyLook";

interface Loaded {
  version: number;
  survey: Survey;
  hidden: Record<string, string>;
  invited: boolean;
  savePartial: boolean;
  oneResponsePerPerson: boolean;
}

interface Saved extends RunnerInit {
  responseId?: string;
  done?: boolean;
}

export function Respond() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const token = params.get("t") ?? "";
  const [data, setData] = useState<Loaded | null>(null);
  const [fail, setFail] = useState<Fail | null>(null);
  const key = `wx-r:${id}:${token}`;

  useEffect(() => {
    fetch(`/api/public/surveys/${encodeURIComponent(id)}${token ? `?t=${encodeURIComponent(token)}` : ""}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) setFail({ status: r.status, message: body.error ?? `HTTP ${r.status}`, ...(body.details && !Array.isArray(body.details) ? { closed: body.details as ClosedDesign } : {}) });
        else setData(body as Loaded);
      })
      .catch(() => setFail({ status: 0, message: "Could not reach the server. Check your connection and reload." }));
  }, [id, token]);

  // Before the survey loads, the page speaks the ?lang= language or the browser's (en, si, ta; else English).
  const lang = params.get("lang") ?? navigator.language.split("-")[0] ?? "en";
  // A closed survey shows its own closed page, in its own look.
  if (fail?.status === 410 && fail.closed) return <Closed d={fail.closed} lang={params.get("lang") ?? lang} />;
  if (fail) return <Shell title="Survey">{failText(fail, lang)}</Shell>;
  if (!data) return <Shell title="Survey"><p className="muted">{uiText(lang, "loading")}</p></Shell>;
  return <Run data={data} id={id} token={token} storageKey={key} params={params} />;
}

interface ClosedDesign {
  closedPage: ClosedPage | null;
  theme: Survey["theme"] | null;
  title: Survey["title"];
  defaultLanguage: string;
  languages: string[] | null;
}
interface Fail {
  status: number;
  message: string;
  closed?: ClosedDesign;
}

function Closed({ d, lang }: { d: ClosedDesign; lang: string }) {
  const language = (d.languages ?? [d.defaultLanguage]).includes(lang) ? lang : d.defaultLanguage;
  const survey = { title: d.title, ...(d.theme ? { theme: d.theme } : {}), defaultLanguage: d.defaultLanguage } as Survey;
  const T = plainT(survey, language);
  useEffect(() => {
    document.title = T(d.title);
  }, [d.title]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <SurveyFrame survey={survey} T={T} background={d.closedPage?.background}>
      <ClosedScreen page={d.closedPage} T={T} defaultTitle={uiText(language, "surveyClosed")} defaultText={uiText(language, "surveyClosedText")} />
    </SurveyFrame>
  );
}

function failText(f: Fail, lang: string) {
  if (f.status === 404) return <h2>{uiText(lang, "notFound")}</h2>;
  if (f.status === 409) return <h2>{f.message}</h2>;
  if (f.status === 403)
    return (
      <>
        <h2>{uiText(lang, "byInvitation")}</h2>
        <p>{uiText(lang, "byInvitationText")}</p>
      </>
    );
  if (f.status === 410)
    return (
      <>
        <h2>{uiText(lang, "surveyClosed")}</h2>
        <p className="muted">{uiText(lang, "surveyClosedText")}</p>
      </>
    );
  return <p className="error">{f.message}</p>;
}

function load(key: string): Saved {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Saved;
  } catch {
    return {};
  }
}

function Run({ data, id, token, storageKey, params }: { data: Loaded; id: string; token: string; storageKey: string; params: URLSearchParams }) {
  const { survey } = data;
  const saved = useMemo(() => load(storageKey), [storageKey]);
  const langs = survey.languages ?? [survey.defaultLanguage ?? "en"];
  const wanted = params.get("lang") ?? navigator.language.slice(0, 2);
  const hidden = useMemo(() => {
    const h: Record<string, string> = {};
    for (const f of survey.hiddenFields ?? []) {
      const v = params.get(f.id);
      if (v !== null) h[f.id] = v.slice(0, 1000);
    }
    return { ...h, ...data.hidden }; // the invitation wins over the link
  }, [survey, params, data.hidden]);
  const fresh = !saved.responseId || saved.done;
  const r = useRunner(survey, fresh ? { ...(langs.includes(wanted) ? { language: wanted } : {}) } : saved, { hidden });
  // The browser picks the response id up front, so a double-clicked Submit (two identical POSTs) saves one response, not two.
  const [responseId, setResponseId] = useState<string>(() => (fresh ? newId() : saved.responseId!));
  const [done, setDone] = useState<{ ending: string | null; receiptUrl?: string } | null>(null);
  // privacy.collection.deviceStorage false: nothing is kept on the respondent's device (no resume after a reload).
  const keepOnDevice = survey.privacy?.collection?.deviceStorage !== false;
  // Answered before on this device, and the survey allows one response per person.
  const already = !!saved.done && data.oneResponsePerPerson;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // <html lang> follows the respondent's language, so screen readers read Sinhala or Tamil with the right voice (WCAG 3.1.1).
  useEffect(() => {
    const html = document.documentElement;
    const before = html.lang;
    html.lang = r.language;
    return () => { html.lang = before; };
  }, [r.language]);

  // Keep unfinished answers on this device, so a reload or a later visit continues where the person left off.
  useEffect(() => {
    if (done || already || !keepOnDevice) return;
    const s: Saved = { answers: r.answers, otherText: r.otherText, submitted: r.submitted, started: r.started, seed: r.seed, language: r.language, responseId };
    localStorage.setItem(storageKey, JSON.stringify(s));
  }, [r.answers, r.otherText, r.submitted, r.started, r.language, responseId, done]);

  const post = async (finished: boolean) => {
    const res = await fetch(`/api/public/surveys/${encodeURIComponent(id)}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ responseId, ...(token ? { token } : {}), answers: r.answers, otherText: r.otherText, hidden, language: r.language, seed: r.seed, finished, ...(Object.keys(r.consents).length ? { consents: r.consents } : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 422) {
      r.setIssues(body.details ?? []);
      throw new Error(r.ui("needsAttention"));
    }
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body as { responseId: string; status: string; ending: string | null; receiptUrl?: string };
  };

  const next = async () => {
    if (!r.check()) return;
    const finished = runnerState(survey, r.input, r.submitted + 1).pageId === null;
    setError("");
    setBusy(true);
    try {
      if (finished || data.savePartial) {
        const saved = await post(finished);
        setResponseId(saved.responseId);
        if (finished) {
          if (keepOnDevice) localStorage.setItem(storageKey, JSON.stringify({ done: true }));
          else localStorage.removeItem(storageKey);
          setDone({ ending: saved.ending, ...(saved.receiptUrl ? { receiptUrl: saved.receiptUrl } : {}) });
        }
      }
      r.setSubmitted(r.submitted + 1);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const end = survey.endings?.find((e) => e.id === (done?.ending ?? r.state.ending));
  const bg = !r.started && survey.welcome ? screenBackground(survey, { kind: "welcome" }) : r.page ? screenBackground(survey, { kind: "page", pageId: r.page.id }) : end?.background;

  return (
    <SurveyFrame
      survey={survey}
      T={r.T}
      background={bg}
      topRight={
        langs.length > 1 && !done && !already ? (
          <select className="lang" value={r.language} onChange={(e) => r.setLanguage(e.target.value)} aria-label={r.ui("language")}>
            {langs.map((l) => (
              <option key={l} value={l}>
                {LANG_NAMES[l] ?? l}
              </option>
            ))}
          </select>
        ) : null
      }
    >
      <DocTitle title={r.T(survey.title)} />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {already ? (
        <div className="screen end-screen">
          <h2>{r.ui("alreadyAnswered")}</h2>
          <p>{r.ui("thankYou")}</p>
        </div>
      ) : (
        <RunnerScreen
          r={r}
          busy={busy}
          onNext={() => void next()}
          nextLabel={isLastStep(survey, r) ? r.ui("submit") : r.ui("next")}
          endScreen={
            <ScreenContent kind="ending" design={end} T={r.T} defaultTitle={r.ui("thankYou")} role="status">
              {end?.redirectUrl && <RedirectNotice ending={end} ui={r.ui} live={!!done} />}
              {done?.receiptUrl && (
                <p className="wx-receipt small">
                  <a href={done.receiptUrl} target="_blank" rel="noreferrer">
                    {r.ui("privacyReceipt")}
                  </a>
                </p>
              )}
            </ScreenContent>
          }
        />
      )}
    </SurveyFrame>
  );
}

function DocTitle({ title }: { title: string }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return null;
}

/** The page ends the survey: answering it finishes, or it is the last page and only needs fixing first. */
function isLastStep(survey: Survey, r: ReturnType<typeof useRunner>): boolean {
  const after = runnerState(survey, r.input, r.submitted + 1);
  return after.pageId === null || (after.issues.length > 0 && r.page?.id === survey.pages[survey.pages.length - 1]?.id);
}

const LANG_NAMES: Record<string, string> = { en: "English", si: "සිංහල", ta: "தமிழ்", hi: "हिन्दी", fr: "Français", de: "Deutsch", es: "Español", ar: "العربية", zh: "中文", ja: "日本語" };

/** Before a survey has loaded (or when it can't): Wexmira's plain look. */
function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <SurveyFrame survey={{ title }} T={(v) => text(v, "en")}>
      <DocTitle title={title} />
      <div className="screen">{children}</div>
    </SurveyFrame>
  );
}
