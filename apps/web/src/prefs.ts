/**
 * The web app's light/dark mode: "light" (the default), "dark" or "system"
 * (follow the device), kept in localStorage and applied as <html data-theme>. Only the
 * signed-in app and the sign-in page use it; respondent pages (/s/:id) and
 * the screenshot renderer keep each survey's own theme.
 */
import { useEffect, useState } from "react";

export type ThemePref = "light" | "dark" | "system";
const KEY = "wexmira.theme";
const media = () => (typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null);

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "dark" || v === "system" ? v : "light";
  } catch {
    return "light";
  }
}

const resolve = (p: ThemePref): "light" | "dark" => (p === "system" ? (media()?.matches ? "dark" : "light") : p);

/** Set <html data-theme> from the saved preference (called before the first render). */
export function applyThemePref(p: ThemePref = themePref()) {
  document.documentElement.dataset.theme = resolve(p);
}

/** Respondent pages and the screenshot renderer: no app theme on <html>. */
export function clearThemePref() {
  delete document.documentElement.dataset.theme;
}

const listeners = new Set<(p: ThemePref) => void>();

export function setThemePref(p: ThemePref) {
  try {
    if (p === "light") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, p);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  applyThemePref(p);
  for (const l of listeners) l(p);
}

/** The preference, updated when it changes here or the device switches mode. */
export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(themePref);
  useEffect(() => {
    listeners.add(setPref);
    const m = media();
    const onDevice = () => themePref() === "system" && applyThemePref("system");
    m?.addEventListener("change", onDevice);
    return () => {
      listeners.delete(setPref);
      m?.removeEventListener("change", onDevice);
    };
  }, []);
  return [pref, setThemePref];
}
