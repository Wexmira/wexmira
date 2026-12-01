/**
 * The respondent page at /s/:id (no sign-in). Reads the published survey,
 * fills hidden fields from the invitation token (?t=) and from the link
 * (?<hidden field id>=value), offers the survey's languages (?lang=), saves
 * unfinished answers page by page and resumes them on this device, and
 * submits to the server, which replays the answers through the same engine.
 */
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { runnerState, uiText, type Survey } from "@wexmira/schema";
import { RunnerScreen, useRunner, type RunnerInit } from "../components/Runner";
import { newId } from "../util";
import { themeClass, themeStyle } from "../components/theme";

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
  const [fail, setFail] = useState<{ status: number; message: string } | null>(null);
  const key = `wx-r:${id}:${token}`;

  useEffect(() => {
    fetch(`/api/public/surveys/${encodeURIComponent(id)}${token ? `?t=${encodeURIComponent(token)}` : ""}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) setFail({ status: r.status, message: body.error ?? `HTTP ${r.status}` });
        else setData(body as Loaded);
      })
      .catch(() => setFail({ status: 0, message: "Could not reach the server. Check your connection and reload." }));
  }, [id, token]);

  // Before the survey loads, the page speaks the ?lang= language or the browser's (en, si, ta; else English).
  const lang = params.get("lang") ?? navigator.language.split("-")[0] ?? "en";
  if (fail) return <Shell title="Survey">{failText(fail, lang)}</Shell>;
  if (!data) return <Shell title="Survey"><p className="muted">{uiText(lang, "loading")}</p></Shell>;
  return <Run data={data} id={id} token={token} storageKey={key} params={params} />;
}

function failText(f: { status: number; message: string }, lang: string) {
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
  const [done, setDone] = useState<{ ending: string | null } | null>(null);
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
    if (done || already) return;
    const s: Saved = { answers: r.answers, otherText: r.otherText, submitted: r.submitted, started: r.started, seed: r.seed, language: r.language, responseId };
    localStorage.setItem(storageKey, JSON.stringify(s));
  }, [r.answers, r.otherText, r.submitted, r.started, r.language, responseId, done]);

  const post = async (finished: boolean) => {
    const res = await fetch(`/api/public/surveys/${encodeURIComponent(id)}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ responseId, ...(token ? { token } : {}), answers: r.answers, otherText: r.otherText, hidden, language: r.language, seed: r.seed, finished }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 422) {
      r.setIssues(body.details ?? []);
      throw new Error(r.ui("needsAttention"));
    }
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body as { responseId: string; status: string; ending: string | null };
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
          localStorage.setItem(storageKey, JSON.stringify({ done: true }));
          setDone({ ending: saved.ending });
          const end = survey.endings?.find((e) => e.id === saved.ending);
          if (end?.redirectUrl) setTimeout(() => location.assign(end.redirectUrl!), 1500);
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
  const theme = survey.theme ?? {};
  const style = themeStyle(theme);

  return (
    <Shell title={r.T(survey.title)} style={style} className={themeClass(theme)} logo={theme.logoUrl ? { url: theme.logoUrl, alt: theme.logoAlt ?? "" } : undefined} branding={!theme.hideBranding}>
      {langs.length > 1 && !done && !already && (
        <select className="lang" value={r.language} onChange={(e) => r.setLanguage(e.target.value)} aria-label={r.ui("language")}>
          {langs.map((l) => (
            <option key={l} value={l}>
              {LANG_NAMES[l] ?? l}
            </option>
          ))}
        </select>
      )}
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
            <div className="screen end-screen" role="status">
              <h2>{end ? r.T(end.title) : r.ui("thankYou")}</h2>
              {end?.message && <p>{r.T(end.message)}</p>}
              {end?.redirectUrl && <p className="muted small">{r.ui("redirecting")}</p>}
            </div>
          }
        />
      )}
    </Shell>
  );
}

/** The page ends the survey: answering it finishes, or it is the last page and only needs fixing first. */
function isLastStep(survey: Survey, r: ReturnType<typeof useRunner>): boolean {
  const after = runnerState(survey, r.input, r.submitted + 1);
  return after.pageId === null || (after.issues.length > 0 && r.page?.id === survey.pages[survey.pages.length - 1]?.id);
}

const LANG_NAMES: Record<string, string> = { en: "English", si: "සිංහල", ta: "தமிழ்", hi: "हिन्दी", fr: "Français", de: "Deutsch", es: "Español", ar: "العربية", zh: "中文", ja: "日本語" };

function Shell({ title, children, style, className, logo, branding = true }: { title: string; children: ReactNode; style?: CSSProperties; className?: string; logo?: { url: string; alt: string } | undefined; branding?: boolean }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className={`respond ${className ?? ""}`} style={style}>
      <main className="respond-card" aria-label="Survey">
        {logo && <img className="respond-logo" src={logo.url} alt={logo.alt} />}
        {children}
      </main>
      {branding && (
        <p className="made-with">
          Made with <a href="https://github.com/Wexmira/wexmira">Wexmira</a>, the free survey builder
        </p>
      )}
    </div>
  );
}

