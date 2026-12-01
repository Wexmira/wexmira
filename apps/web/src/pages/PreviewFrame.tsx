/**
 * /__preview: one survey screen exactly as respondents see it, for the
 * screenshot renderer (preview_survey_screenshot, GET /api/surveys/:id/preview.png).
 * The renderer hands the survey over in window.__WX_PREVIEW__; nothing is
 * fetched or stored. When everything (pictures included) has loaded, the
 * page marks <body data-preview-ready>; problems go to data-preview-error.
 */
import { useEffect } from "react";
import { plainT } from "../components/SurveyLook";
import { LookPreview, type LookScreen } from "../components/LookPreview";
import type { Survey } from "@wexmira/schema";

interface PreviewData {
  survey: Survey;
  screen: "welcome" | "page" | "ending" | "closed";
  pageId: string | null;
  endingId: string | null;
  language: string | null;
}

export function PreviewFrame() {
  const d = (window as unknown as { __WX_PREVIEW__?: PreviewData }).__WX_PREVIEW__;
  const language = d?.language ?? d?.survey?.defaultLanguage ?? "en";

  useEffect(() => {
    if (!d?.survey) {
      document.body.dataset.previewError = "No survey was handed to the preview.";
      document.body.dataset.previewReady = "1";
      return;
    }
    document.documentElement.lang = language;
    document.title = plainT(d.survey, language)(d.survey.title);
    // Ready once every picture has loaded or failed (the renderer reports failures).
    const pending = [...document.images].filter((i) => !i.complete).map((i) => new Promise((ok) => ((i.onload = ok), (i.onerror = ok))));
    const timer = setTimeout(() => (document.body.dataset.previewReady = "1"), 8000);
    void Promise.all(pending).then(() => {
      clearTimeout(timer);
      requestAnimationFrame(() => (document.body.dataset.previewReady = "1"));
    });
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!d?.survey) return <p>No survey to preview.</p>;
  const screen: LookScreen =
    d.screen === "page" ? { kind: "page", ...(d.pageId ? { pageId: d.pageId } : {}) } : d.screen === "ending" ? { kind: "ending", ...(d.endingId ? { endingId: d.endingId } : {}) } : { kind: d.screen };
  return <LookPreview survey={d.survey} screen={screen} language={language} />;
}
