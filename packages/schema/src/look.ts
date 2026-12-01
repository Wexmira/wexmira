/**
 * A survey's look as CSS: the theme's colours (light, dark or following the
 * device), fonts, sizes, buttons, progress bar, backgrounds (colour,
 * gradient, picture with position/fit/blur/opacity, overlay) and the
 * sandboxed custom CSS. The respondent page, the Preview and Theme tabs and
 * the screenshot renderer (preview_survey_screenshot) all use this, so they
 * look the same.
 *
 * Markup it styles: <div class="respond wx-survey"> (the page, gets the
 * background) > .wx-header, .respond-card (.wx-card), .wx-footer.
 */
import type { Background, Theme } from "./survey.js";
import { scopeCss } from "./css.js";

type Colors = Partial<Pick<Theme, "primaryColor" | "backgroundColor" | "textColor" | "surfaceColor" | "mutedColor" | "borderColor" | "fieldColor" | "buttonTextColor" | "errorColor">>;

/** Wexmira's own colours, per mode. */
export const BASE_COLORS: Record<"light" | "dark", Required<Colors>> = {
  light: { primaryColor: "#4c4fd9", backgroundColor: "#f4f5f9", textColor: "#171a24", surfaceColor: "#ffffff", mutedColor: "#5e6677", borderColor: "#e2e5ec", fieldColor: "#ffffff", buttonTextColor: "#ffffff", errorColor: "#c4322b" },
  dark: { primaryColor: "#a3a6ff", backgroundColor: "#0e1016", textColor: "#e8eaf1", surfaceColor: "#161922", mutedColor: "#9ba2b4", borderColor: "#2a2f3d", fieldColor: "#12151d", buttonTextColor: "#0e0f1d", errorColor: "#ff8f87" },
};

const VAR: Record<keyof Colors, string> = {
  primaryColor: "--brand",
  backgroundColor: "--bg",
  textColor: "--text",
  surfaceColor: "--card",
  mutedColor: "--muted",
  borderColor: "--line",
  fieldColor: "--field",
  buttonTextColor: "--on-brand",
  errorColor: "--error",
};

const COLOR_KEYS = Object.keys(VAR) as (keyof Colors)[];

/** The mode a theme starts in: its mode, else dark for the dark preset. */
export function themeMode(theme: Theme | undefined): "light" | "dark" | "auto" {
  return theme?.mode ?? (theme?.preset === "dark" ? "dark" : "light");
}

/** "#4c4fd9" + alpha -> rgba(...) (for soft brand backgrounds and overlays). */
export function rgba(hex: string, alpha: number): string {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const n = parseInt(h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.round(alpha * 1000) / 1000})`;
}

/** Relative luminance of a #rgb / #rrggbb colour (WCAG 2). */
function luminance(hex: string): number {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const n = parseInt(h.slice(0, 6), 16);
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** WCAG contrast ratio of two colours. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/**
 * White or near-black, whichever reads better on the button colour. Mid-tones (around #777) reach
 * only about 4.4:1 with either, so they get pure black, which always reaches AA (4.5:1).
 */
export function textOn(background: string): string {
  const best = contrast(background, "#ffffff") >= contrast(background, "#0e0f1d") ? "#ffffff" : "#0e0f1d";
  return contrast(background, best) >= 4.5 ? best : "#000000";
}

/** The colours a theme ends up with in one mode (theme colours over the preset over Wexmira's). */
export function themeColors(theme: Theme | undefined, mode: "light" | "dark"): Required<Colors> {
  const t = theme ?? {};
  const own: Colors = mode === "dark" && themeMode(t) !== "dark" ? { ...(t.primaryColor ? { primaryColor: t.primaryColor } : {}), ...(t.dark ?? {}) } : { ...pickColors(t), ...(mode === "dark" ? (t.dark ?? {}) : {}) };
  const minimal: Colors = t.preset === "minimal" && mode === "light" ? { backgroundColor: "#ffffff", borderColor: "#e9ecef" } : {};
  const colors = { ...BASE_COLORS[mode], ...minimal, ...own };
  // Button text the theme doesn't set follows the button colour, so it keeps AA contrast on any primary colour.
  if (!own.buttonTextColor && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(colors.primaryColor)) colors.buttonTextColor = textOn(colors.primaryColor);
  return colors;
}

/** Modes in which the theme's own button text colour is below AA on its primary colour (for validation warnings). */
export function lowButtonContrast(theme: Theme | undefined): { mode: "light" | "dark"; ratio: number }[] {
  const mode = themeMode(theme);
  const modes: ("light" | "dark")[] = mode === "auto" ? ["light", "dark"] : [mode];
  return modes
    .map((m) => {
      const c = themeColors(theme, m);
      return { mode: m, ratio: Math.round(contrast(c.primaryColor, c.buttonTextColor) * 100) / 100 };
    })
    .filter((x) => x.ratio < 4.5);
}

function pickColors(t: Theme): Colors {
  const out: Colors = {};
  for (const k of COLOR_KEYS) if (t[k]) out[k] = t[k];
  return out;
}

/** CSS custom properties for one mode. */
export function themeVars(theme: Theme | undefined, mode: "light" | "dark"): Record<string, string> {
  const t = theme ?? {};
  const c = themeColors(t, mode);
  const vars: Record<string, string> = {};
  for (const k of COLOR_KEYS) vars[VAR[k]] = c[k];
  vars["--brand-soft"] = rgba(c.primaryColor, mode === "dark" ? 0.18 : 0.1);
  // Message boxes keep AA contrast for the error text: a faint tint of the error colour on the card's own darkness.
  vars["--error-bg"] = mode === "dark" ? "#2c1618" : "#fff5f5";
  vars["--radius"] = `${t.radius ?? 10}px`;
  vars["--btn-radius"] = `${t.button?.radius ?? Math.round((t.radius ?? 10) * 0.6)}px`;
  vars["--gap"] = { compact: "12px", normal: "18px", relaxed: "26px" }[t.spacing ?? "normal"];
  vars["--pad"] = { compact: "18px", normal: "32px", relaxed: "44px" }[t.spacing ?? "normal"];
  vars["--card-width"] = `${t.cardWidth ?? 680}px`;
  vars["--font-size"] = `${t.fontSize ?? 16}px`;
  vars["--shadow"] = t.preset === "minimal" && !t.cardShadow ? "none" : { none: "none", soft: "0 1px 2px rgba(16, 24, 40, 0.04), 0 12px 32px -8px rgba(16, 24, 40, 0.14)", strong: "0 18px 50px rgba(15, 20, 50, 0.28)" }[t.cardShadow ?? "soft"];
  vars["--progress"] = t.progressBar?.color ?? c.primaryColor;
  vars["--progress-h"] = `${t.progressBar?.height ?? 6}px`;
  vars["--logo-h"] = `${t.logoHeight ?? 40}px`;
  // Headings use the theme's own font when it has one; otherwise the default look's display serif.
  const heading = t.headingFontFamily ?? t.fontFamily;
  if (heading) vars["--heading-font"] = heading;
  return vars;
}

/** A value for url(): quotes, backslashes, newlines and angle brackets percent-encoded. */
export function cssUrl(u: string): string {
  return `url("${u.replace(/["\\\n\r<>]/g, (c) => encodeURIComponent(c))}")`;
}

export function gradientCss(g: NonNullable<Background["gradient"]>): string {
  const stops = g.stops.map((s) => `${s.color}${s.at !== undefined ? ` ${s.at}%` : ""}`).join(", ");
  return g.type === "radial" ? `radial-gradient(circle, ${stops})` : `linear-gradient(${g.angle ?? 180}deg, ${stops})`;
}

/**
 * CSS rules that paint a background on `sel`: colour and gradient on the
 * element, the picture on ::before (so it can be blurred and faded) and the
 * overlay on ::after. `sel` must be position: relative (the respondent page is).
 */
export function backgroundRules(bg: Background | undefined, sel: string): string {
  if (!bg) return "";
  const rules: string[] = [];
  const own: string[] = ["isolation: isolate"];
  if (bg.color) own.push(`background-color: ${bg.color}`);
  own.push(bg.gradient ? `background-image: ${gradientCss(bg.gradient)}` : "background-image: none");
  rules.push(`${sel} { ${own.join("; ")}; }`);
  if (bg.image) {
    const i = bg.image;
    const fit = i.fit ?? "cover";
    const blur = i.blur ?? 0;
    const decl = [
      'content: ""',
      `position: ${i.fixed ? "fixed" : "absolute"}`,
      `inset: ${blur ? `-${blur * 2}px` : "0"}`,
      "z-index: -2",
      "pointer-events: none",
      `background-image: ${cssUrl(i.url)}`,
      `background-position: ${i.position ?? "center"}`,
      `background-size: ${fit === "repeat" ? "auto" : fit}`,
      `background-repeat: ${fit === "repeat" ? "repeat" : "no-repeat"}`,
      ...(i.opacity !== undefined ? [`opacity: ${i.opacity}`] : []),
      ...(blur ? [`filter: blur(${blur}px)`] : []),
    ];
    rules.push(`${sel}::before { ${decl.join("; ")}; }`);
    if (blur) rules.push(`${sel} { overflow: hidden; }`);
  }
  if (bg.overlay) rules.push(`${sel}::after { content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: none; background: ${rgba(bg.overlay.color, bg.overlay.opacity)}; }`);
  return rules.join("\n");
}

const decls = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(([k, v]) => `${k}: ${v};`)
    .join(" ");

/**
 * The whole stylesheet for one survey on the page, scoped to `scope` (a
 * selector for the survey's root element, e.g. `.wx-survey` or
 * `[data-wx="r1"]`). `screenBackground` is the current page's, welcome's or
 * end page's own background, which replaces the theme's while it shows.
 */
export function themeCss(theme: Theme | undefined, scope: string, opts: { screenBackground?: Background | undefined; forceMode?: "light" | "dark" } = {}): string {
  const t = theme ?? {};
  const mode = opts.forceMode ?? themeMode(t);
  const out: string[] = [];
  if (mode === "auto") {
    out.push(`${scope} { ${decls(themeVars(t, "light"))} color-scheme: light; }`);
    out.push(`@media (prefers-color-scheme: dark) { ${scope} { ${decls(themeVars(t, "dark"))} color-scheme: dark; } }`);
  } else out.push(`${scope} { ${decls(themeVars(t, mode))} color-scheme: ${mode}; }`);

  const font = t.fontFamily ? `font-family: ${t.fontFamily};` : "";
  out.push(`${scope} { ${font} font-size: var(--font-size); color: var(--text); background-color: var(--bg); }`);
  if (t.headingFontFamily) out.push(`${scope} h1, ${scope} h2, ${scope} h3, ${scope} .q-label { font-family: ${t.headingFontFamily}; }`);
  const b = t.button ?? {};
  if (b.style === "outline") out.push(`${scope} button.primary, ${scope} a.wx-btn.primary { background: transparent; color: var(--brand); border: 2px solid var(--brand); }`);
  if (b.style === "soft") out.push(`${scope} button.primary, ${scope} a.wx-btn.primary { background: var(--brand-soft); color: var(--brand); border-color: transparent; }`);
  if (b.uppercase) out.push(`${scope} button, ${scope} a.wx-btn { text-transform: uppercase; letter-spacing: 0.04em; }`);
  if (b.fullWidth) out.push(`${scope} .nav-buttons { flex-direction: column-reverse; } ${scope} .nav-buttons button { width: 100%; margin-left: 0; }`);
  if (t.logoPosition) out.push(`${scope} .respond-logo { margin-left: ${t.logoPosition === "left" ? "var(--pad)" : "auto"}; margin-right: ${t.logoPosition === "right" ? "var(--pad)" : "auto"}; }`);

  const bg = opts.screenBackground ?? t.background;
  if (bg) out.push(backgroundRules(bg, scope));
  if (t.header?.background) out.push(backgroundRules(t.header.background, `${scope} .wx-header`));
  if (t.header?.textColor) out.push(`${scope} .wx-header { color: ${t.header.textColor}; }`);
  if (t.header?.height) out.push(`${scope} .wx-header { min-height: ${t.header.height}px; }`);
  const custom = scopeCss(t.customCss, scope);
  if (custom) out.push(`/* custom CSS (scoped) */\n${custom}`);
  return out.join("\n");
}

/** A web-font stylesheet <link> href, when the theme has one. */
export function themeFontUrl(theme: Theme | undefined): string | null {
  return theme?.fontUrl ?? null;
}
