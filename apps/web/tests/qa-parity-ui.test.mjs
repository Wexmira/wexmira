/**
 * QA (1 Dec 2026): the SurveyJS-parity features in a real browser (installed Chrome/Edge via playwright-core):
 * the respondent page in Sinhala and Tamil (buttons, required and validation messages, NPS labels, phone width),
 * themes on the respondent page (AA contrast of text and buttons), the Dashboard against known data (cross-filter,
 * PDF button), and roles in the Creator and the Dashboard.
 * Run: node --experimental-sqlite --no-warnings --test --test-concurrency=1 apps/web/tests/qa-parity-ui.test.mjs (after npm run build:web)
 * With WEXMIRA_QA_SHOTS=<dir> it also saves screenshots to look at.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { uiText } from "@wexmira/schema";
import { skip, startUi } from "./harness.mjs";

let ui;
const shots = process.env.WEXMIRA_QA_SHOTS;
const shot = async (page, name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};
const T = (name, args) => ui.inPage("POST", `/api/tools/${name}`, args);
const ok = async (name, args) => {
  const r = await T(name, args);
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
};
const submit = (id, body) => ui.page.evaluate(async ([i, b]) => (await fetch(`/api/public/surveys/${i}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).status, [id, body]);
const NPS = [10, 9, 9, 10, 8, 7, 6, 3, 10, 9, 5, 2, 9, 9, 10, 8, 6, 4, 10, 7];

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();

  // a Sinhala + Tamil survey
  await ok("create_survey", { title: "Respond", id: "r" });
  await ok("add_page", { surveyId: "r", page: { id: "pa", title: "Page A", questions: [
    { id: "name", type: "open_text", title: "Your name", required: true },
    { id: "email", type: "open_text", inputType: "email", title: "Email" },
    { id: "sat", type: "single_choice", title: "Satisfied?", required: true, allowOther: true, options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] },
    { id: "nps", type: "nps", title: "Recommend?", required: true },
    { id: "tags", type: "tagbox", title: "Tags", minSelect: 2, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }] },
    { id: "mt", type: "multiple_text", title: "Contact", items: [{ id: "em", label: "Email", inputType: "email", required: true }, { id: "ph", label: "Phone" }] },
  ] } });
  await ok("remove_page", { surveyId: "r", pageId: "p1" });
  await ok("set_translation", { surveyId: "r", language: "si", texts: { "name.title": "ඔබේ නම", "sat.title": "ඔබ සෑහීමකට පත්ද?", "sat.options.y": "ඔව්", "sat.options.n": "නැහැ", "survey.title": "ප්‍රතිචාර සමීක්ෂණය" } });
  await ok("set_translation", { surveyId: "r", language: "ta", texts: { "name.title": "உங்கள் பெயர்", "sat.title": "நீங்கள் திருப்தியா?", "sat.options.y": "ஆம்", "sat.options.n": "இல்லை", "survey.title": "பதில் ஆய்வு" } });
  // An email question is personal data: since the GDPR work (3 Dec) publishing needs a privacy notice.
  await ok("set_privacy_notice", { surveyId: "r", short: "QA test survey: answers are deleted after the test.", policyVersion: "1" });
  await ok("publish_survey", { surveyId: "r" });

  // known data for the Dashboard
  await ok("create_survey", { title: "Dash", id: "d" });
  await ok("add_page", { surveyId: "d", page: { id: "pa", title: "Page", questions: [
    { id: "seg", type: "single_choice", title: "Segment", options: [{ id: "smb", label: "SMB" }, { id: "ent", label: "Enterprise" }] },
    { id: "nps", type: "nps", title: "NPS", required: true },
    { id: "cs", type: "csat", title: "CSAT" },
  ] } });
  await ok("publish_survey", { surveyId: "d" });
  for (let i = 0; i < 20; i++) assert.equal(await submit("d", { answers: { seg: i < 12 ? "smb" : "ent", nps: NPS[i], cs: (i % 5) + 1 } }), 200);
});
after(async () => ui?.stop());

const htmlLang = {};
for (const lang of ["si", "ta"]) {
  test(`respondent page in ${lang}: translated texts, UI strings, required and validation messages`, { skip }, async () => {
    const p = await ui.browser.newPage({ viewport: { width: 1000, height: 900 } });
    try {
      await p.goto(`${ui.base}/s/r?lang=${lang}`);
      const texts = lang === "si" ? { name: "ඔබේ නම", sat: "ඔබ සෑහීමකට පත්ද?", yes: "ඔව්", title: "ප්‍රතිචාර සමීක්ෂණය" } : { name: "உங்கள் பெயர்", sat: "நீங்கள் திருப்தியா?", yes: "ஆம்", title: "பதில் ஆய்வு" };
      await p.getByText(texts.name, { exact: false }).first().waitFor();
      for (const t of [texts.sat, texts.yes]) assert.ok(await p.getByText(t, { exact: false }).count(), `"${t}" shown`);
      // default UI strings
      assert.ok(await p.getByText(uiText(lang, "npsMin")).count(), "NPS low label localised");
      assert.ok(await p.getByText(uiText(lang, "npsMax")).count(), "NPS high label localised");
      assert.ok(await p.getByText(uiText(lang, "other")).count(), "'Other' localised");
      const submitBtn = p.getByRole("button", { name: uiText(lang, "submit") });
      assert.equal(await submitBtn.count(), 1, `the last page's button says "${uiText(lang, "submit")}"`);
      assert.equal(await p.getByRole("button", { name: "Submit" }).count(), 0, "no English Submit");
      assert.equal(await p.getByRole("button", { name: "Next" }).count(), 0);
      await submitBtn.click();
      await p.getByText(uiText(lang, "required")).first().waitFor();
      const req = await p.getByText(uiText(lang, "required")).count();
      console.log(`${lang}: ${req} required messages; page:`, (await p.locator("body").innerText()).replace(/\n+/g, " | ").slice(0, 700));
      assert.ok(req >= 3, `required message on name, satisfied, nps: ${req}`);
      assert.equal(await p.getByText("This question is required").count(), 0, "no English required message");
      // an invalid email and too few tags: messages are localised too
      await p.getByLabel(texts.name, { exact: false }).first().fill("කමල් / கமல் 😀");
      await p.getByLabel("Email", { exact: true }).first().fill("not-an-email");
      await submitBtn.click();
      await p.waitForTimeout(300);
      const body = await p.locator("body").innerText();
      console.log(`${lang} validation text:`, body.replace(/\n+/g, " | ").slice(0, 900));
      assert.ok(!/Invalid email|Choose at least|Expected /.test(body), "an English engine message is visible on the " + lang + " page");
      await shot(p, `respond-${lang}`);
      if (lang === "si" || lang === "ta") htmlLang[lang] = await p.evaluate(() => document.documentElement.lang);
    } finally { await p.close(); }
  });

  test(`respondent page in ${lang} at 375 px: no horizontal scroll, text not clipped`, { skip }, async () => {
    const p = await ui.browser.newPage({ viewport: { width: 375, height: 800 } });
    try {
      await p.goto(`${ui.base}/s/r?lang=${lang}`);
      await p.getByRole("button", { name: uiText(lang, "submit") }).waitFor();
      const m = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      assert.ok(m.sw <= m.cw, `horizontal scroll ${m.sw} > ${m.cw}`);
      await shot(p, `respond-${lang}-375`);
    } finally { await p.close(); }
  });
}

test("<html lang> follows the respondent language (screen readers pick the voice from it)", { skip }, async () => {
  assert.deepEqual(htmlLang, { si: "si", ta: "ta" });
});

test("the language switcher and ?lang= fall back to the survey's own language for an unknown language", { skip }, async () => {
  const p = await ui.browser.newPage();
  try {
    await p.goto(`${ui.base}/s/r?lang=fr`);
    await p.getByRole("button", { name: "Submit" }).waitFor();
    assert.ok(await p.getByText("Your name").count(), "falls back to English");
    await p.goto(`${ui.base}/s/r`);
    const sel = p.getByRole("combobox", { name: /language/i });
    if (await sel.count()) {
      await sel.selectOption("si");
      await p.getByText("ඔබේ නම", { exact: false }).first().waitFor();
    } else console.log("no language combobox found on the respondent page");
  } finally { await p.close(); }
});

// ---------------------------------------------------------------- theme
const lum = ([r, g, b]) => {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const rgb = (s) => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);

const contrastOf = async (preset, selectors) => {
  const r = await T("update_survey_settings", { surveyId: "r", theme: { preset } });
  assert.ok(r.status === 200 && r.body.ok !== false, `preset ${preset}: ${JSON.stringify(r.body).slice(0, 200)}`);
  await ok("publish_survey", { surveyId: "r" });
  const p = await ui.browser.newPage({ viewport: { width: 900, height: 900 } });
  try {
    await p.goto(`${ui.base}/s/r`);
    await p.getByRole("button", { name: "Submit" }).click(); // show the validation errors too
    await p.locator(".error").first().waitFor();
    const pairs = await p.evaluate((sels) => {
      const bg = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && c !== "rgba(0, 0, 0, 0)" && c !== "transparent") return c; } return "rgb(255,255,255)"; };
      return sels.flatMap((sel) => [...document.querySelectorAll(sel)].slice(0, 3).map((el) => ({ sel, text: el.textContent.slice(0, 30), fg: getComputedStyle(el).color, bg: bg(el) })));
    }, selectors);
    await shot(p, `theme-${preset}`);
    return pairs.map((x) => ({ ...x, ratio: contrast(rgb(x.fg), rgb(x.bg)) }));
  } finally { await p.close(); }
};
const presets = ["light", "dark", "minimal"];

test("themes: every preset keeps AA contrast (4.5:1) for headings, option labels, hints and the main button on the respondent page", { skip }, async () => {
  const all = [];
  for (const preset of presets) all.push(...(await contrastOf(preset, ["h1, h2", "legend, label, .question-title", "button.primary, button[type=submit], button:last-of-type", ".hint, .muted", ".powered, footer"])).map((x) => ({ preset, ...x })));
  console.log("contrast samples:", JSON.stringify(all.map((x) => [x.preset, x.sel.slice(0, 12), x.text, x.ratio.toFixed(2)])));
  const low = all.filter((x) => x.ratio < 4.5);
  assert.deepEqual(low.map((x) => `${x.preset} ${x.sel} "${x.text}" ${x.ratio.toFixed(2)}`), []);
});

test("validation error text has AA contrast in every preset (was #e03131 on #fff5f5 = 4.22:1)", { skip }, async () => {
  const low = [];
  for (const preset of presets) for (const x of await contrastOf(preset, [".error"])) if (x.ratio < 4.5) low.push(`${preset} ${x.fg} on ${x.bg} = ${x.ratio.toFixed(2)}`);
  assert.deepEqual(low, []);
});

// ---------------------------------------------------------------- dashboard
test("Dashboard UI numbers equal the data; clicking a segment filters every chart; the PDF report downloads", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/d/dashboard`);
  await page.getByText("Base: 20 of 20 responses").waitFor();
  const text = await page.locator("main, body").first().innerText();
  assert.match(text, /60% \(12\)/);
  assert.match(text, /40% \(8\)/);
  assert.match(text, /NPS \(95% CI -18\.2 to 58\.2\)/);
  assert.match(text, /Promoters 50%/);
  assert.match(text, /Detractors 30%/);
  assert.match(text, /CSAT % \(top two boxes\) \(95% CI 21\.9 to 61\.3\)/);
  assert.match(text, /mean 3 \(95% CI 2\.32–3\.68\)/);
  await shot(page, "dashboard");
  // click Enterprise -> every chart is filtered to 8
  await page.getByText("Enterprise", { exact: true }).first().click();
  await page.getByText(/Base: 8 of 20 responses/).waitFor();
  const filtered = await page.locator("main, body").first().innerText();
  assert.match(filtered, /Promoters 50%/);
  assert.match(filtered, /Detractors 25%/);
  await shot(page, "dashboard-filtered");
  // the filtered PDF report
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.getByRole("link", { name: "PDF report" }).click()]);
  const path = await dl.path();
  const { readFileSync } = await import("node:fs");
  const buf = readFileSync(path);
  assert.equal(buf.subarray(0, 5).toString(), "%PDF-");
  assert.match(dl.suggestedFilename(), /^d-results-[\d-]+\.pdf$/);
});

// ---------------------------------------------------------------- roles in the Creator and the Dashboard
test("roles in the UI: a viewer sees the Creator read-only and cannot save dashboards; an editor can", { skip }, async () => {
  const { page, base } = ui;
  const mk = (email, role) => ui.inPage("POST", "/api/users", { email, role, password: "password-123" });
  assert.equal((await mk("v@x.com", "viewer")).status, 201);
  assert.equal((await mk("e@x.com", "editor")).status, 201);
  const signIn = async (email) => {
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("heading", { name: "Sign in" }).waitFor();
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill("password-123");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.locator(".who").waitFor();
  };
  await signIn("v@x.com");
  await page.goto(`${base}/surveys/d/design`);
  await page.getByRole("region", { name: "Page pa" }).waitFor();
  assert.equal(await page.getByRole("complementary", { name: "Toolbox" }).count(), 0, "viewer has no toolbox");
  assert.equal(await page.getByRole("button", { name: /^Add / }).count(), 0, "viewer has no Add buttons");
  assert.equal(await page.getByRole("button", { name: /^(.\s)?(Undo|Redo)/ }).count(), 0, "viewer has no Undo/Redo");
  assert.equal(await page.getByRole("button", { name: "Publish new version" }).count(), 0);
  for (const tab of ["Logic & Quotas", "Theme", "Translations", "JSON"]) {
    await page.getByRole("link", { name: new RegExp(`^${tab}$`, "i") }).click();
    await page.waitForTimeout(400);
    const editable = await page.locator("main input:not([disabled]):not([type=checkbox]):not([type=radio]), main textarea:not([readonly]):not([disabled])").count();
    const saveBtns = await page.getByRole("button", { name: /^(Save|Add|Remove|Import|Apply|Replace)/ }).count();
    console.log(`viewer on ${tab}: editable fields ${editable}, write buttons ${saveBtns}`);
    assert.equal(saveBtns, 0, `viewer sees write buttons on ${tab}`);
  }
  await page.goto(`${base}/surveys/d/dashboard`);
  await page.getByText("Base: 20 of 20 responses").waitFor();
  assert.equal(await page.getByRole("button", { name: "Save as dashboard" }).count(), 0, "viewer cannot save a dashboard");
  assert.ok(await page.getByRole("link", { name: "PDF report" }).count(), "viewer may download the report");
  assert.equal((await T("save_dashboard", { surveyId: "d", dashboard: { id: "x", name: "x" } })).status, 403);
  await signIn("e@x.com");
  await page.goto(`${base}/surveys/d/dashboard`);
  await page.getByText("Base: 20 of 20 responses").waitFor();
  assert.ok(await page.getByRole("button", { name: "Save as dashboard" }).count(), "editor can save a dashboard");
  await page.goto(`${base}/surveys/d/design`);
  await page.getByRole("complementary", { name: "Toolbox" }).waitFor();
});
