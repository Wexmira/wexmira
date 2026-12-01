import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCustomCss, scopeCss } from "./css.js";
import { backgroundRules, contrast, lowButtonContrast, themeColors, themeCss, themeVars } from "./look.js";
import * as ops from "./ops.js";
import { Survey, Theme } from "./survey.js";
import { validateSurvey } from "./validate.js";
import { importSurveyJs } from "./import-surveyjs.js";

const base: Survey = {
  schemaVersion: 1,
  title: "Look test",
  pages: [{ id: "p1", questions: [{ id: "q1", type: "single_choice", title: "Pick", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }, { id: "pic", type: "image_picker", title: "Which?", options: [{ id: "x", label: "X", imageUrl: "https://example.com/x.png" }, { id: "y", label: "Y", imageUrl: "/media/m1" }] }] }],
  endings: [{ id: "thanks", kind: "complete", title: "Thanks" }],
};

test("custom CSS: harmless rules are scoped, dangerous ones refused", () => {
  assert.deepEqual(checkCustomCss(".q-label { color: red } @media (max-width: 600px) { .wx-card { padding: 4px } }"), []);
  const scoped = scopeCss("body { margin: 0 } .q-label, .wx-option:hover { color: red } @media (max-width: 600px) { .wx-card { padding: 4px } } @keyframes pop { from { opacity: 0 } to { opacity: 1 } }", "[data-wx=\"s1\"]");
  assert.match(scoped, /^\[data-wx="s1"\]\{margin: 0\}/);
  assert.match(scoped, /\[data-wx="s1"\] \.q-label, \[data-wx="s1"\] \.wx-option:hover\{color: red\}/);
  assert.match(scoped, /@media \(max-width: 600px\)\{\[data-wx="s1"\] \.wx-card\{padding: 4px\}/);
  assert.match(scoped, /@keyframes pop\{ from \{ opacity: 0 \} to \{ opacity: 1 \} \}/);

  const bad: [string, RegExp][] = [
    ["@import url(https://evil.example/x.css);", /@import/],
    [".a { background: url(http://evil.example/t.png) }", /url\(/],
    [".a { background: url(javascript:alert(1)) }", /javascript/],
    [".a { width: expression(alert(1)) }", /expression/],
    [".a { behavior: url(x.htc) }", /behavior/],
    [".a { position: fixed; inset: 0 }", /position: fixed/],
    [".a { color: r\\65 d }", /escapes/],
    [".a { color: red } </style><script>alert(1)</script>", /'<\/'/],
    ["@font-feature-values Font { }", /@font-feature-values/],
    [".a { color: red", /Braces/],
    // QA21-1: + and ~ after the root would reach the survey's siblings
    ["body + div { color: red }", /next to the survey/],
    ["html ~ div { color: red }", /next to the survey/],
    [":root + * { color: red }", /next to the survey/],
    ["body:has(+ div) { color: red }", /next to the survey/],
    ["html body+div { color: red }", /next to the survey/],
    ["body:not(.x) ~ p { color: red }", /next to the survey/],
    ["@media (min-width: 1px) { .a { color: red } body ~ div { color: red } }", /next to the survey/],
  ];
  for (const [css, why] of bad) {
    const problems = checkCustomCss(css);
    assert.ok(problems.some((p) => why.test(p)), `${css} -> ${problems.join(" | ")}`);
    assert.equal(scopeCss(css, ".s"), "", "refused CSS never runs");
  }
  // Siblings inside the survey are fine.
  assert.deepEqual(checkCustomCss("body .a + .b { color: red } html > .x ~ .y { color: red } .a:has(+ .b) { color: red } body:nth-child(2n+1) .q { color: red }"), []);
  // https pictures, media library pictures and data:image URLs are fine.
  assert.deepEqual(checkCustomCss(".a { background: url(https://cdn.example/x.png) } .b { background: url('/media/abc') } .c { background: url(data:image/png;base64,AAAA) }"), []);
});

test("theme schema: customCss, fonts and picture URLs are checked", () => {
  assert.equal(Theme.safeParse({ customCss: ".a { position: fixed }" }).success, false);
  assert.equal(Theme.safeParse({ fontFamily: "Inter; } body { display:none" }).success, false);
  assert.equal(Theme.safeParse({ fontUrl: "https://evil.example/font.css" }).success, false);
  assert.equal(Theme.safeParse({ fontUrl: "https://fonts.googleapis.com/css2?family=Inter&display=swap", fontFamily: "Inter, sans-serif" }).success, true);
  assert.equal(Theme.safeParse({ logoUrl: "javascript:alert(1)" }).success, false);
  assert.equal(Theme.safeParse({ logoUrl: "/media/abc123" }).success, true);
  assert.equal(Theme.safeParse({ logoUrl: "/media/../etc/passwd" }).success, false);
  const full = Theme.safeParse({
    preset: "light",
    mode: "auto",
    primaryColor: "#0c8599",
    dark: { primaryColor: "#66d9e8", surfaceColor: "#10171a" },
    radius: 14,
    spacing: "relaxed",
    cardWidth: 760,
    button: { style: "outline", radius: 40, uppercase: true },
    progressBar: { style: "steps", position: "bottom", color: "#0c8599" },
    background: { color: "#f1f3f5", gradient: { angle: 135, stops: [{ color: "#e3fafc" }, { color: "#fff9db", at: 100 }] }, image: { url: "/media/bg1", fit: "cover", position: "top", blur: 6, opacity: 0.6 }, overlay: { color: "#000000", opacity: 0.25 } },
    header: { title: "Brightcart", imageUrl: "/media/banner", background: { color: "#0b7285" }, textColor: "#ffffff" },
    footer: { text: "Privacy matters", links: [{ label: "Privacy", url: "https://example.com/privacy" }] },
    customCss: ".q-label { letter-spacing: .01em }",
  });
  assert.equal(full.success, true, JSON.stringify(full.error?.issues));
});

test("theme CSS: colours per mode, auto follows the device, backgrounds layer", () => {
  const t: Theme = { primaryColor: "#0c8599", mode: "auto", dark: { surfaceColor: "#10171a" }, background: { color: "#eeeeee", image: { url: "/media/bg1", blur: 4 }, overlay: { color: "#000000", opacity: 0.5 } } };
  assert.equal(themeColors(t, "light").primaryColor, "#0c8599");
  assert.equal(themeColors(t, "dark").surfaceColor, "#10171a");
  assert.equal(themeColors({ preset: "dark" }, "dark").backgroundColor, "#0e1016");
  assert.equal(themeVars({ spacing: "compact" }, "light")["--gap"], "12px");
  // Button text follows the button colour unless the theme sets it (AA contrast on light and dark primaries).
  assert.equal(themeColors({ primaryColor: "#ffd43b" }, "light").buttonTextColor, "#0e0f1d");
  assert.equal(themeColors({ primaryColor: "#1f6feb", mode: "auto" }, "dark").buttonTextColor, "#ffffff");
  assert.equal(themeColors({}, "dark").buttonTextColor, "#0e0f1d");
  assert.equal(themeColors({ primaryColor: "#ffd43b", buttonTextColor: "#ffffff" }, "light").buttonTextColor, "#ffffff");
  const css = themeCss(t, ".wx-survey");
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{ \.wx-survey \{ [^}]*--card: #10171a/);
  assert.match(css, /\.wx-survey::before \{ [^}]*background-image: url\("\/media\/bg1"\); [^}]*filter: blur\(4px\)/);
  assert.match(css, /\.wx-survey::after \{ [^}]*rgba\(0, 0, 0, 0\.5\)/);
  // The current screen's own background replaces the theme's.
  const pageCss = themeCss(t, ".wx-survey", { screenBackground: { gradient: { stops: [{ color: "#111111" }, { color: "#222222" }] } } });
  assert.match(pageCss, /linear-gradient\(180deg, #111111, #222222\)/);
  assert.doesNotMatch(pageCss, /\/media\/bg1/);
  // Quotes and angle brackets in picture URLs can't break out of url("...").
  assert.match(backgroundRules({ image: { url: "https://x.example/a\"b<c>.png" } }, ".s"), /url\("https:\/\/x\.example\/a%22b%3Cc%3E\.png"\)/);
  assert.match(themeCss({ customCss: ".q { color: red }" }, ".wx"), /\.wx \.q\{color: red\}/);
});

test("button text keeps AA contrast on any primary colour unless the theme sets its own (QA21-8)", () => {
  for (const primaryColor of ["#ffd43b", "#74c0fc", "#3b5bdb", "#c92a2a", "#ffffff", "#000000", "#808080", "#2f9e44", "#7a7a7a"]) {
    for (const mode of ["light", "dark"] as const) {
      const c = themeColors({ primaryColor, mode: "auto" }, mode);
      assert.ok(contrast(c.primaryColor, c.buttonTextColor) >= 4.5, `${primaryColor} ${mode}: ${c.buttonTextColor}`);
    }
  }
  assert.equal(themeColors({ primaryColor: "#ffd43b" }, "light").buttonTextColor, "#0e0f1d");
  assert.equal(themeColors({ primaryColor: "#777777" }, "light").buttonTextColor, "#000000", "mid-tone: black reaches AA");
  assert.equal(themeColors({ primaryColor: "#3b5bdb", mode: "dark" }, "dark").buttonTextColor, "#ffffff");
  assert.match(themeCss({ primaryColor: "#3b5bdb", mode: "auto" }, ".s"), /@media \(prefers-color-scheme: dark\) \{ \.s \{ [^}]*--on-brand: #ffffff/);
  // The theme's own choice wins, and validation warns when it is too faint.
  const own: Theme = { primaryColor: "#ffd43b", buttonTextColor: "#ffffff" };
  assert.equal(themeColors(own, "light").buttonTextColor, "#ffffff");
  assert.deepEqual(lowButtonContrast(own).map((x) => x.mode), ["light"]);
  assert.deepEqual(lowButtonContrast({ primaryColor: "#ffd43b" }), []);
  const v = validateSurvey({ schemaVersion: 1, id: "c", title: "C", theme: own, pages: [{ id: "p", questions: [{ id: "q", type: "open_text", title: "Q" }] }] });
  assert.ok(v.warnings.some((w) => w.path === "$.theme.buttonTextColor" && /4\.5:1/.test(w.message)), JSON.stringify(v.warnings));
});

test("end page redirectUrl is http(s) only (QA21-6)", () => {
  const withRedirect = (redirectUrl: string) => validateSurvey({ schemaVersion: 1, id: "r", title: "R", pages: [{ id: "p", questions: [{ id: "q", type: "open_text", title: "Q" }] }], endings: [{ id: "e", title: "Bye", redirectUrl }] });
  for (const u of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<script>alert(1)</script>", "file:///C:/x", "//evil.example/x", "mailto:a@b.c"]) assert.equal(withRedirect(u).ok, false, u);
  for (const u of ["https://example.com/done?id=1", "http://example.com"]) assert.equal(withRedirect(u).ok, true, u);
  const imported = importSurveyJs({ navigateToUrl: "javascript:alert(1)", pages: [{ elements: [{ type: "text", name: "q" }] }] });
  assert.equal(imported.survey.endings?.[0]?.redirectUrl, undefined);
  assert.ok(imported.warnings.some((w) => /navigateToUrl/.test(w)));
});

test("design ops: theme patch, backgrounds, screens, pictures, templates", () => {
  let s = ops.updateTheme(base, { primaryColor: "#7048e8", button: { style: "soft" } });
  s = ops.updateTheme(s, { button: { uppercase: true }, primaryColor: null });
  assert.deepEqual(s.theme, { button: { style: "soft", uppercase: true } });

  s = ops.setBackground(s, "survey", { color: "#fafafa" });
  s = ops.setBackground(s, "page", { image: { url: "/media/bg2" } }, "p1");
  assert.equal(s.pages[0]!.background?.image?.url, "/media/bg2");
  assert.throws(() => ops.setBackground(s, "welcome", { color: "#000000" }), /no welcome page/);
  assert.throws(() => ops.setBackground(s, "ending", { color: "#000000" }, "nope"), /No end page 'nope'/);
  s = ops.setBackground(s, "header", { color: "#123456" });
  assert.equal(s.theme?.header?.background?.color, "#123456");

  s = ops.designWelcome(s, { title: "Hello", layout: "split", image: { url: "/media/hero", alt: "Shoppers", position: "top" }, blocks: [{ type: "heading", text: "Why", level: 2 }, { type: "text", text: "Two minutes." }] });
  s = ops.designWelcome(s, { buttonLabel: "Let's go", layout: null });
  assert.equal(s.welcome?.title, "Hello");
  assert.equal(s.welcome?.layout, undefined);
  assert.equal(s.welcome?.blocks?.length, 2);

  s = ops.designEnding(s, "thanks", { blocks: [{ type: "button", label: "Visit shop", url: "https://example.com" }], redirectUrl: "https://example.com/done", redirectDelaySeconds: 5, showCountdown: true });
  s = ops.designEnding(s, "full", { kind: "quota_full", title: "We have enough answers from your group" });
  assert.equal(s.endings?.length, 2);
  assert.throws(() => ops.designEnding(s, "nope", { message: "x" }), /give a title/);
  s = ops.designClosedPage(s, { title: "Closed", blocks: [{ type: "countdown", until: "2027-01-04T09:00:00+05:30", label: "Next wave opens in" }] });

  s = ops.setQuestionImage(s, "q1", { url: "/media/prod", alt: "The product", position: "left", width: 160 });
  s = ops.setOptionImage(s, "pic", "y", "/media/m2");
  s = ops.setOptionImage(s, "pic", "z", "/media/m3", "Zed");
  assert.throws(() => ops.setOptionImage(s, "q1", "a", "/media/m2"), /convert_question/);

  const parsed = Survey.safeParse(s);
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
  assert.deepEqual(ops.mediaIds(s).sort(), ["bg2", "hero", "m2", "m3", "prod"]);

  // Translations reach the new texts.
  const keys = ops.textKeys(s).map((k) => k.key);
  for (const k of ["welcome.blocks.0.text", "welcome.image.alt", "thanks.blocks.0.label", "closedPage.title", "closedPage.blocks.0.label", "q1.image.alt"]) assert.ok(keys.includes(k), k);
  const si = ops.setTranslations(s, "si", { "thanks.blocks.0.label": "සාප්පුවට යන්න" });
  assert.deepEqual((si.endings![0]!.blocks![0] as { label: unknown }).label, { en: "Visit shop", si: "සාප්පුවට යන්න" });

  // A template carries the look to another survey; end pages merge by id.
  const design = ops.designOf(s);
  const other = ops.applyDesign({ ...base, endings: [{ id: "out", kind: "screenout", title: "Sorry" }] }, design);
  assert.deepEqual(other.endings?.map((e) => e.id), ["out", "thanks", "full"]);
  assert.equal(other.welcome?.title, "Hello");
  const themeOnly = ops.applyDesign(base, design, ["theme"]);
  assert.equal(themeOnly.welcome, undefined);
});

test("validation warns about pictures without alt text and plain http", () => {
  const s = ops.designWelcome(base, { title: "Hi", blocks: [{ type: "image", url: "http://example.com/a.png", alt: "A" }] });
  const w = validateSurvey(ops.updateTheme(s, { logoUrl: "/media/logo" })).warnings.map((x) => x.message);
  assert.ok(w.some((m) => /Plain http picture/.test(m)));
  assert.ok(w.some((m) => /without alt text/.test(m)));
});
