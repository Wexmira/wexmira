// npm run screenshots:themes: the main pages in light and dark mode (desktop) and on a phone, saved to
// docs/screenshots/ui-<page>-<mode>.png. Uses a throwaway server with the cx-nps example and sample responses.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { root, skip, startUi } from "./harness.mjs";

if (skip) {
  console.log(`skipped: ${skip}`);
  process.exit(0);
}
const out = process.argv[2] ?? join(root, "docs/screenshots");
mkdirSync(out, { recursive: true });
const ui = await startUi();
const { page, base, inPage } = ui;
const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));

try {
  await page.emulateMedia({ colorScheme: "light" });
  await ui.signInAdmin();
  const id = "cx-nps-2027q1";
  await inPage("POST", "/api/tools/create_survey", { survey: example });
  for (const [title, sid] of [["Employee pulse – December", "pulse-dec"], ["Website feedback", "web-feedback"], ["Onboarding check-in", "onboarding"]]) await inPage("POST", "/api/tools/create_survey", { title, id: sid });
  await inPage("POST", "/api/tools/add_page", { surveyId: "web-feedback", page: { id: "p2", questions: [{ id: "found", type: "boolean", title: "Did you find what you needed?" }] } });
  await inPage("POST", "/api/tools/publish_survey", { surveyId: "web-feedback" });
  await inPage("POST", "/api/tools/set_survey_status", { surveyId: "web-feedback", status: "closed" });
  await inPage("POST", "/api/tools/set_survey_status", { surveyId: "onboarding", status: "archived" });
  await inPage("POST", "/api/tools/publish_survey", { surveyId: id });
  await inPage("POST", "/api/tools/set_survey_status", { surveyId: id, status: "open" });
  let rnd = 7;
  const next = (n) => ((rnd = (rnd * 48271) % 2147483647), rnd % n);
  const why = ["Fast and simple", "Great support team", "Exports to SPSS", "Works in Sinhala", "Good value"];
  for (let i = 0; i < 40; i++) {
    const role = ["buyer", "user", "user", "neither"][next(4)];
    const nps = [10, 9, 9, 8, 7, 10, 6, 3, 9, 8][next(10)];
    const answers = { role, nps, attributes: { ease: `c${2 + next(4)}`, speed: `c${1 + next(5)}`, support: `c${3 + next(3)}` }, contact_ok: next(2) === 0 };
    if (nps <= 6) answers.detractor_why = [["price", "support", "quality"][next(3)]];
    else if (nps >= 9) answers.promoter_why = why[next(5)];
    else answers.passive_why = "More integrations";
    const finished = i % 9 !== 4;
    await fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", body: JSON.stringify(finished ? { answers, hidden: { segment: i % 3 ? "smb" : "enterprise" } } : { answers: { role }, finished: false }) });
  }

  const pages = [
    ["home", "/"],
    ["surveys", "/surveys"],
    ["design", `/surveys/${id}/design`],
    ["logic", `/surveys/${id}/logic`],
    ["theme", `/surveys/${id}/theme`],
    ["preview", `/surveys/${id}/preview`],
    ["versions", `/surveys/${id}/versions`],
    ["responses", `/surveys/${id}/responses`],
    ["results", `/surveys/${id}/results`],
    ["dashboard", `/surveys/${id}/dashboard`],
    ["export", `/surveys/${id}/export`],
    ["email", "/email"],
    ["media", "/media"],
    ["users", "/users"],
    ["admin-overview", "/admin/overview"],
    ["admin-general", "/admin/general"],
    ["admin-database", "/admin/database"],
  ];
  const settle = async () => {
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(450);
  };
  for (const mode of ["light", "dark"]) {
    await page.evaluate((m) => localStorage.setItem("wexmira.theme", m), mode);
    for (const [name, path] of pages) {
      await page.goto(base + path);
      await settle();
      await page.screenshot({ path: join(out, `ui-${name}-${mode}.png`) });
    }
  }
  // The respondent page keeps the survey's own look (light by default) whatever the app's mode.
  const r = await ui.browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await r.goto(`${base}/s/${id}`);
  await r.getByRole("button", { name: "Start" }).waitFor();
  await r.waitForTimeout(500);
  await r.screenshot({ path: join(out, "ui-respond-welcome-phone.png") });
  await r.getByRole("button", { name: "Start" }).click();
  await r.getByRole("radio").first().check().catch(() => r.locator(".choice").first().click());
  await r.waitForTimeout(400);
  await r.screenshot({ path: join(out, "ui-respond-page-phone.png") });
  const rd = await ui.browser.newPage({ viewport: { width: 1280, height: 820 }, colorScheme: "dark" });
  await inPage("POST", "/api/tools/update_survey_theme", { surveyId: id, theme: { mode: "auto" } });
  await inPage("POST", "/api/tools/publish_survey", { surveyId: id });
  await rd.goto(`${base}/s/${id}`);
  await rd.getByRole("button", { name: "Start" }).waitFor();
  await rd.waitForTimeout(500);
  await rd.screenshot({ path: join(out, "ui-respond-welcome-dark.png") });

  // Phone: the app shell with the drawer menu open, and the survey list.
  await page.evaluate(() => localStorage.setItem("wexmira.theme", "light"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base);
  await settle();
  await page.screenshot({ path: join(out, "ui-home-phone.png") });
  await page.goto(`${base}/surveys`);
  await settle();
  await page.screenshot({ path: join(out, "ui-surveys-phone.png") });
  await page.getByRole("button", { name: "Menu" }).click();
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(out, "ui-menu-phone.png") });
  await page.setViewportSize({ width: 1360, height: 860 });
  // Sign-in page, both modes.
  await page.getByRole("button", { name: "Sign out" }).click().catch(() => {});
  for (const mode of ["light", "dark"]) {
    await page.evaluate((m) => localStorage.setItem("wexmira.theme", m), mode);
    await page.goto(base);
    await page.getByRole("heading", { name: "Sign in" }).waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, `ui-sign-in-${mode}.png`) });
  }
  console.log(`screenshots in ${out}`);
} finally {
  await ui.stop();
}
