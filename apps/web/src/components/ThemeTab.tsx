/**
 * Theme designer: built-in and saved themes (apply, save the current look as
 * a theme or a design template, apply a template), colours with dark mode,
 * fonts, layout, buttons and progress bar, background (colour, gradient,
 * picture with blur and overlay), logo, header band, footer, sandboxed custom
 * CSS, and the survey's behaviour settings, next to a live preview of any
 * screen in light or dark. Everything saves through the same tools an agent
 * uses (update_survey_settings, apply_theme, create_theme...), as draft edits.
 */
import { useEffect, useState } from "react";
import { Settings as SettingsSchema, Theme as ThemeSchema, checkCustomCss, surveyJsonSchema, themeMode } from "@wexmira/schema";
import { errorText, tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { FieldGrid, type JsonSchema } from "./creator/FieldGrid";
import { LookPreview, type LookScreen } from "./LookPreview";
import { useMediaPicker } from "./media/MediaLibrary";
import { themeStyle } from "./theme";

const themeSchema = surveyJsonSchema(ThemeSchema) as JsonSchema;
const settingsSchema = surveyJsonSchema(SettingsSchema) as JsonSchema;

const SECTIONS: { title: string; keys: string[]; open?: boolean }[] = [
  { title: "Colours", keys: ["preset", "mode", "primaryColor", "backgroundColor", "textColor", "surfaceColor", "mutedColor", "borderColor", "fieldColor", "buttonTextColor", "errorColor"], open: true },
  { title: "Fonts", keys: ["fontFamily", "headingFontFamily", "fontUrl", "fontSize"] },
  { title: "Layout, buttons and progress bar", keys: ["radius", "spacing", "cardWidth", "cardShadow", "button", "progressBar"] },
  { title: "Background", keys: ["background"] },
  { title: "Logo, header and footer", keys: ["logoUrl", "logoAlt", "logoPosition", "logoHeight", "header", "footer", "hideBranding"] },
];

interface ThemeItem {
  id: string;
  name: string;
  description: string | null;
  builtIn: boolean;
  theme: Record<string, unknown>;
}

export function ThemeTab() {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const theme = (s.theme ?? {}) as Record<string, unknown>;
  const picker = useMediaPicker(detail.id);
  const ctx = { survey: s, lang, defaultLang: s.defaultLanguage ?? "en", disabled: !canEdit, pickImage: picker.pick };
  const save = (next: Record<string, unknown>) => edit("update_survey_settings", { theme: Object.keys(next).length ? next : null });
  const patch = (k: string, v: unknown) => {
    const next = { ...theme };
    if (v === null) delete next[k];
    else next[k] = v;
    return save(next);
  };

  const [themes, setThemes] = useState<ThemeItem[]>([]);
  const [templates, setTemplates] = useState<{ id: string; name: string; parts: string[] }[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const loadLibrary = () => {
    void tool<{ themes: ThemeItem[] }>("list_themes").then((r) => setThemes(r.themes), () => undefined);
    void tool<{ templates: { id: string; name: string; parts: string[] }[] }>("list_themes", { kind: "template" }).then((r) => setTemplates(r.templates), () => undefined);
  };
  useEffect(loadLibrary, []);
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      setMessage({ ok: true, text: done });
      loadLibrary();
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) });
    }
  };

  const [screen, setScreen] = useState<string>(s.welcome ? "welcome" : "page");
  const [dark, setDark] = useState(false);
  const shown: LookScreen = screen === "welcome" && s.welcome ? { kind: "welcome" } : screen.startsWith("ending:") ? { kind: "ending", endingId: screen.slice(7) } : screen === "closed" ? { kind: "closed" } : { kind: "page", ...(screen.startsWith("page:") ? { pageId: screen.slice(5) } : {}) };

  return (
    <div className="theme-layout">
      <div>
        {picker.dialog}
        <section className="card" aria-label="Themes">
          <h3>Themes</h3>
          <p className="small muted">Applying a theme replaces the colours, fonts, layout and background; the logo stays. It's a draft change: publish to make it live.</p>
          {canEdit && (
            <div className="swatches" role="group" aria-label="Theme presets">
              {themes.map((t) => (
                <button key={t.id} type="button" className="swatch" title={t.description ?? ""} onClick={() => void act(() => edit("apply_theme", { themeId: t.id, keep: ["logo"] }), `Applied ${t.name}.`)} style={themeStyle(t.theme as never)}>
                  <span className="dot" style={{ background: String(t.theme.primaryColor ?? "#4c4fd9") }} />
                  {t.name}
                  {!t.builtIn && <span className="pill tiny">saved</span>}
                </button>
              ))}
            </div>
          )}
          {canEdit && (
            <div className="row wrap">
              <button
                type="button"
                onClick={() => {
                  const name = prompt("Name for this theme");
                  if (name) void act(() => tool("create_theme", { name, fromSurveyId: detail.id }), `Saved the theme '${name}'.`);
                }}
              >
                Save as theme…
              </button>
              <button
                type="button"
                onClick={() => {
                  const name = prompt("Name for this design template (theme, welcome, end and closed pages)");
                  if (name) void act(() => tool("save_design_template", { surveyId: detail.id, name }), `Saved the template '${name}'.`);
                }}
              >
                Save design template…
              </button>
              {templates.length > 0 && (
                <select aria-label="Apply a design template" value="" onChange={(e) => e.target.value && void act(() => edit("apply_design_template", { templateId: e.target.value }), "Applied the template.")}>
                  <option value="">Apply a design template…</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
              {themes.some((t) => !t.builtIn) && (
                <select
                  aria-label="Delete a saved theme"
                  value=""
                  onChange={(e) => {
                    const t = themes.find((x) => x.id === e.target.value);
                    if (t && confirm(`Delete the saved theme '${t.name}'? Surveys that use it keep their look.`)) void act(() => tool("delete_theme", { themeId: t.id }), `Deleted '${t.name}'.`);
                  }}
                >
                  <option value="">Delete a saved theme…</option>
                  {themes
                    .filter((t) => !t.builtIn)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              )}
            </div>
          )}
          {message && <p className={message.ok ? "success small" : "error small"}>{message.text}</p>}
        </section>

        {SECTIONS.map((sec) => (
          <details key={sec.title} className="card theme-section" open={sec.open}>
            <summary>
              <h3>{sec.title}</h3>
            </summary>
            <FieldGrid schema={{ properties: Object.fromEntries(sec.keys.map((k) => [k, themeSchema.properties![k]!])) }} value={theme} ctx={ctx} order={sec.keys} onPatch={patch} />
          </details>
        ))}

        <details className="card theme-section" open={!!theme.dark}>
          <summary>
            <h3>Dark mode colours</h3>
          </summary>
          <p className="small muted">Used when the mode is dark, or auto on a device set to dark. Empty ones fall back to Wexmira's dark colours.</p>
          <FieldGrid
            schema={themeSchema.properties!.dark!}
            value={(theme.dark ?? {}) as Record<string, unknown>}
            ctx={{ ...ctx, labelPrefix: "Dark " }}
            onPatch={(k, v) => {
              const next = { ...((theme.dark ?? {}) as Record<string, unknown>) };
              if (v === null) delete next[k];
              else next[k] = v;
              return patch("dark", Object.keys(next).length ? next : null);
            }}
          />
        </details>

        <CustomCss css={(theme.customCss as string | undefined) ?? ""} canEdit={canEdit} onSave={(css) => patch("customCss", css || null)} />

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
      <div className="theme-preview">
        <div className="row wrap preview-controls">
          <select aria-label="Screen to preview" value={screen} onChange={(e) => setScreen(e.target.value)}>
            {s.welcome && <option value="welcome">Welcome page</option>}
            {s.pages.map((p, i) => (
              <option key={p.id} value={i === 0 ? "page" : `page:${p.id}`}>
                Page {i + 1}: {p.id}
              </option>
            ))}
            {(s.endings ?? []).map((e) => (
              <option key={e.id} value={`ending:${e.id}`}>
                End: {e.id} ({e.kind ?? "complete"})
              </option>
            ))}
            <option value="closed">Closed page</option>
          </select>
          {themeMode(s.theme) === "auto" && (
            <label className="check small">
              <input type="checkbox" checked={dark} onChange={(e) => setDark(e.target.checked)} /> dark device
            </label>
          )}
        </div>
        <LookPreview survey={s} screen={shown} embedded rootLabel="Theme preview" {...(dark ? { forceMode: "dark" as const } : {})} />
      </div>
    </div>
  );
}

function CustomCss({ css, canEdit, onSave }: { css: string; canEdit: boolean; onSave: (css: string) => Promise<unknown> }) {
  const [draft, setDraft] = useState(css);
  useEffect(() => setDraft(css), [css]);
  const problems = draft.trim() ? checkCustomCss(draft) : [];
  return (
    <details className="card theme-section" open={!!css}>
      <summary>
        <h3>Custom CSS</h3>
      </summary>
      <p className="small muted">
        Sandboxed: rules only reach this survey. Not allowed: @import, outside url() (https pictures and /media/ are fine), expression(), javascript:, position: fixed. Classes: <code>.wx-card</code>, <code>.wx-header</code>, <code>.wx-footer</code>, <code>.wx-screen</code>, <code>.q</code>, <code>.q-label</code>, <code>.wx-option</code>, <code>button.primary</code>, <code>.progress</code>.
      </p>
      <textarea className="mono" rows={8} aria-label="Custom CSS" disabled={!canEdit} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder=".q-label { letter-spacing: 0.01em; }" />
      {problems.length > 0 && (
        <ul className="error small" role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="row">
          <button type="button" className="primary small" disabled={draft === css || problems.length > 0} onClick={() => void onSave(draft.trim())}>
            Save CSS
          </button>
          {draft !== css && (
            <button type="button" className="ghost small" onClick={() => setDraft(css)}>
              Cancel
            </button>
          )}
        </div>
      )}
    </details>
  );
}
