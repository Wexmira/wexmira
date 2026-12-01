/**
 * One survey screen as respondents see it, standing still: the welcome page,
 * a page as it first appears, an end page or the closed page. Used by the
 * Theme and Screens designers and the screenshot page (/__preview).
 */
import { uiText, type Survey } from "@wexmira/schema";
import { RunnerScreen, useRunner } from "./Runner";
import { ClosedScreen, RedirectNotice, ScreenContent, SurveyFrame, plainT, screenBackground } from "./SurveyLook";

export type LookScreen = { kind: "welcome" } | { kind: "page"; pageId?: string } | { kind: "ending"; endingId?: string } | { kind: "closed" };

export function LookPreview({ survey, screen, language, embedded, forceMode, label, rootLabel }: { survey: Survey; screen: LookScreen; language?: string; embedded?: boolean; forceMode?: "light" | "dark"; label?: string; rootLabel?: string }) {
  const lang = language ?? survey.defaultLanguage ?? "en";
  // A new runner per screen, so "welcome" starts unstarted and the others started.
  return <Inner key={`${screen.kind}:${lang}`} survey={survey} screen={screen} lang={lang} {...(embedded ? { embedded } : {})} {...(forceMode ? { forceMode } : {})} {...(label ? { label } : {})} {...(rootLabel ? { rootLabel } : {})} />;
}

function Inner({ survey, screen, lang, embedded, forceMode, label, rootLabel }: { survey: Survey; screen: LookScreen; lang: string; embedded?: boolean; forceMode?: "light" | "dark"; label?: string; rootLabel?: string }) {
  const r = useRunner(survey, { started: screen.kind !== "welcome" || !survey.welcome, language: lang, seed: "preview" });
  const pageId = screen.kind === "page" ? (screen.pageId ?? survey.pages[0]!.id) : survey.pages[0]!.id;
  const ending = screen.kind === "ending" ? (survey.endings?.find((e) => e.id === screen.endingId) ?? survey.endings?.[0]) : undefined;
  const bg = screen.kind === "welcome" ? screenBackground(survey, { kind: "welcome" }) : screen.kind === "page" ? screenBackground(survey, { kind: "page", pageId }) : screen.kind === "ending" ? ending?.background : survey.closedPage?.background;
  return (
    <SurveyFrame survey={survey} T={r.T} background={bg} {...(embedded ? { embedded } : {})} {...(forceMode ? { forceMode } : {})} {...(label ? { label } : {})} {...(rootLabel ? { rootLabel } : {})}>
      {screen.kind === "closed" ? (
        <ClosedScreen page={survey.closedPage} T={plainT(survey, lang)} defaultTitle={uiText(lang, "surveyClosed")} defaultText={uiText(lang, "surveyClosedText")} />
      ) : screen.kind === "ending" ? (
        <ScreenContent kind="ending" design={ending} T={r.T} defaultTitle={r.ui("thankYou")} role="status">
          {ending?.redirectUrl && <RedirectNotice ending={ending} ui={r.ui} live={false} />}
        </ScreenContent>
      ) : (
        <RunnerScreen r={r} onNext={() => undefined} endScreen={null} {...(screen.kind === "page" ? { forcePage: pageId } : {})} />
      )}
    </SurveyFrame>
  );
}
