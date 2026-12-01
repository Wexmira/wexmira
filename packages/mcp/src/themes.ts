/**
 * Built-in themes: ready-made looks every instance has (ids start with
 * "builtin:"). They can be applied, copied into a saved theme and changed,
 * but not edited or deleted themselves.
 */
import type { Theme } from "@wexmira/schema";

export interface BuiltinTheme {
  id: string;
  name: string;
  description: string;
  theme: Theme;
}

export const BUILTIN_THEMES: BuiltinTheme[] = [
  { id: "builtin:wexmira", name: "Wexmira blue", description: "Clean light look, blue accents.", theme: { preset: "light", primaryColor: "#3b5bdb" } },
  {
    id: "builtin:lagoon",
    name: "Lagoon",
    description: "Teal on a soft teal-to-sand gradient, rounded pill buttons, relaxed spacing.",
    theme: { preset: "light", primaryColor: "#0c8599", radius: 16, spacing: "relaxed", button: { radius: 40 }, background: { color: "#e3fafc", gradient: { angle: 160, stops: [{ color: "#e3fafc" }, { color: "#fff9db", at: 100 }] } } },
  },
  {
    id: "builtin:terracotta",
    name: "Terracotta",
    description: "Warm cream background, terracotta buttons, serif headings.",
    theme: { preset: "light", primaryColor: "#c2410c", backgroundColor: "#fdf8f3", headingFontFamily: "Georgia, 'Times New Roman', serif", radius: 8 },
  },
  { id: "builtin:violet", name: "Violet", description: "Light look with violet accents and soft buttons.", theme: { preset: "light", primaryColor: "#7048e8", button: { style: "soft" }, radius: 12 } },
  {
    id: "builtin:night",
    name: "Night",
    description: "Dark look with a deep blue gradient and light blue accents.",
    theme: { preset: "dark", mode: "dark", primaryColor: "#74c0fc", background: { color: "#0b1020", gradient: { type: "radial", stops: [{ color: "#1c2541" }, { color: "#0b1020", at: 100 }] } }, cardShadow: "strong" },
  },
  { id: "builtin:minimal", name: "Minimal", description: "White, flat, square corners, black buttons.", theme: { preset: "minimal", primaryColor: "#212529", radius: 4, cardShadow: "none" } },
  {
    id: "builtin:auto",
    name: "Follow the device",
    description: "Light or dark, whichever the respondent's phone or computer uses.",
    theme: { mode: "auto", primaryColor: "#3b5bdb", dark: { primaryColor: "#91a7ff" } },
  },
];
