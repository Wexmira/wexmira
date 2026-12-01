/** The survey theme as CSS variables, shared by the respondent page, the Preview tab and the Theme editor. */
import type { CSSProperties } from "react";
import type { Survey } from "@wexmira/schema";

type Theme = NonNullable<Survey["theme"]>;

const PRESETS: Record<NonNullable<Theme["preset"]>, Record<string, string>> = {
  light: {},
  dark: { "--bg": "#14161c", "--card": "#1e2129", "--text": "#e8eaf0", "--line": "#2f3440", "--muted": "#9aa3b2", "--brand-soft": "#26304d", "--field": "#262a34" },
  minimal: { "--bg": "#ffffff", "--card": "#ffffff", "--line": "#e9ecef", "--shadow": "none" },
};

export function themeClass(theme: Theme | undefined): string {
  return `themed theme-${theme?.preset ?? "light"}`;
}

export function themeStyle(theme: Theme | undefined): CSSProperties {
  const t = theme ?? {};
  return {
    ...PRESETS[t.preset ?? "light"],
    ...(t.primaryColor ? { "--brand": t.primaryColor } : {}),
    ...(t.backgroundColor ? { "--bg": t.backgroundColor } : {}),
    ...(t.textColor ? { "--text": t.textColor } : {}),
    ...(t.fontFamily ? { fontFamily: t.fontFamily } : {}),
    ...(t.radius !== undefined ? { "--radius": `${t.radius}px` } : {}),
  } as CSSProperties;
}
