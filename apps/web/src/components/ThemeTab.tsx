/**
 * Theme editor (presets, colours, font, corner radius, logo, branding) with a
 * live preview of the respondent view, and the survey's behaviour settings
 * (progress bar, back button, question numbers, timers, quiz, time zone).
 * Both save through update_survey_settings, like an agent would.
 */
import { Settings as SettingsSchema, Theme as ThemeSchema, surveyJsonSchema } from "@wexmira/schema";
import { useSurvey } from "../pages/SurveyDetail";
import { FieldGrid, type JsonSchema } from "./creator/FieldGrid";
import { RunnerScreen, useRunner } from "./Runner";
import { themeClass, themeStyle } from "./theme";

const themeSchema = surveyJsonSchema(ThemeSchema) as JsonSchema;
const settingsSchema = surveyJsonSchema(SettingsSchema) as JsonSchema;

const SWATCHES: { name: string; theme: Record<string, unknown> }[] = [
  { name: "Wexmira blue", theme: { preset: "light", primaryColor: "#3b5bdb" } },
  { name: "Teal", theme: { preset: "light", primaryColor: "#0c8599" } },
  { name: "Terracotta", theme: { preset: "light", primaryColor: "#c2410c", backgroundColor: "#fdf8f3" } },
  { name: "Violet", theme: { preset: "light", primaryColor: "#7048e8" } },
  { name: "Night", theme: { preset: "dark", primaryColor: "#74c0fc" } },
  { name: "Minimal", theme: { preset: "minimal", primaryColor: "#212529", radius: 4 } },
];

export function ThemeTab() {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const theme = (s.theme ?? {}) as Record<string, unknown>;
  const ctx = { survey: s, lang, defaultLang: s.defaultLanguage ?? "en", disabled: !canEdit };
  const r = useRunner(s, { started: true });
  const save = (next: Record<string, unknown>) => edit("update_survey_settings", { theme: Object.keys(next).length ? next : null });

  return (
    <div className="theme-layout">
      <div>
        <section className="card" aria-label="Theme">
          <h3>Theme</h3>
          {canEdit && (
            <div className="swatches" role="group" aria-label="Theme presets">
              {SWATCHES.map((w) => (
                <button key={w.name} type="button" className="swatch" onClick={() => save({ ...pick(theme, ["logoUrl", "logoAlt", "hideBranding", "fontFamily"]), ...w.theme })} style={themeStyle(w.theme as never)}>
                  <span className="dot" style={{ background: String(w.theme.primaryColor) }} />
                  {w.name}
                </button>
              ))}
            </div>
          )}
          <FieldGrid
            schema={themeSchema}
            value={theme}
            ctx={ctx}
            order={["preset", "primaryColor", "backgroundColor", "textColor", "fontFamily", "radius", "logoUrl", "logoAlt", "hideBranding"]}
            onPatch={(k, v) => {
              const next = { ...theme };
              if (v === null) delete next[k];
              else next[k] = v;
              return save(next);
            }}
          />
        </section>
        <section className="card" aria-label="Survey settings">
          <h3>Behaviour</h3>
          <p className="small muted">Who may answer and until when is on the Collect tab; these are the same settings.</p>
          <FieldGrid
            schema={settingsSchema}
            value={(s.settings ?? {}) as Record<string, unknown>}
            ctx={ctx}
            order={["progressBar", "allowBack", "showQuestionNumbers", "timeLimitSeconds", "showTimer", "timeZone", "quiz"]}
            onPatch={(k, v) => {
              const next = { ...((s.settings ?? {}) as Record<string, unknown>) };
              if (v === null) delete next[k];
              else next[k] = v;
              return edit("update_survey_settings", { settings: Object.keys(next).length ? next : null });
            }}
          />
        </section>
      </div>
      <div className={`theme-preview respond ${themeClass(s.theme)}`} style={themeStyle(s.theme)} aria-label="Theme preview">
        <div className="respond-card">
          {s.theme?.logoUrl && <img className="respond-logo" src={s.theme.logoUrl} alt={s.theme.logoAlt ?? ""} />}
          <RunnerScreen r={r} onNext={() => r.check() && r.setSubmitted(r.submitted + 1)} endScreen={<div className="screen"><h2>{r.ui("thankYou")}</h2></div>} />
        </div>
        {!s.theme?.hideBranding && <p className="made-with">Made with Wexmira</p>}
      </div>
    </div>
  );
}

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
