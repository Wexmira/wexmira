/**
 * UI test for the survey look: the media library (upload, alt text, usage),
 * the Theme designer (built-in themes, picture fields with the library
 * picker, sandboxed custom CSS, live preview), the Screens designer (welcome,
 * end, quota-full and closed pages with content blocks), and the respondent
 * page showing all of it, including the designed closed page.
 *
 * Run: npm run test:ui (builds first). Screenshots with npm run screenshots.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
const id = "cx-nps-2027q1";
const files = mkdtempSync(join(tmpdir(), "wx-look-ui-"));
const logoFile = join(files, "brightcart-logo.svg");
writeFileSync(logoFile, '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="56" viewBox="0 0 220 56"><rect width="56" height="56" rx="14" fill="#0c8599"/><text x="68" y="37" font-family="Arial" font-size="26" font-weight="700" fill="#0b4f5c">Brightcart</text></svg>');
let ui;

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
});
after(async () => ui?.stop());

const draft = async () => (await ui.inPage("POST", "/api/tools/get_survey", { surveyId: id })).body.survey;
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

test("media library: upload a picture, add alt text, see where it is used", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/media`);
  await page.getByText("No pictures yet").waitFor();
  await page.getByLabel("Picture files").setInputFiles(logoFile);
  await page.getByText("Uploaded brightcart-logo.svg").waitFor();
  const details = page.getByRole("complementary", { name: "Picture details" });
  await details.getByText("220 × 56 px").waitFor();
  await details.getByLabel("Alt text").fill("Brightcart logo");
  await details.getByLabel("Alt text").press("Enter");
  assert.ok(await until(async () => (await ui.inPage("GET", "/api/media")).body.items[0]?.alt === "Brightcart logo"));
  await details.getByText("No survey yet").waitFor();
  await ui.shot("media-library");
});

test("theme designer: built-in theme, logo from the library, custom CSS sandbox, live preview", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/${id}/theme`);
  await page.getByRole("group", { name: "Theme presets" }).getByRole("button", { name: "Lagoon" }).click();
  assert.ok(await until(async () => (await draft()).theme?.primaryColor === "#0c8599"));
  assert.equal((await draft()).theme.background.gradient.stops.length, 2);

  // Logo: the picture field opens the media library; double-click... or select and "Use this picture".
  await page.getByText("Logo, header and footer").click();
  await page.getByRole("button", { name: "Choose logo url from the media library" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose a picture" });
  await dialog.getByRole("button", { name: /brightcart-logo\.svg/ }).click();
  await dialog.getByRole("button", { name: "Use this picture" }).click();
  assert.ok(await until(async () => /^\/media\/m[0-9a-f]{16}\//.test((await draft()).theme?.logoUrl ?? "")));
  const preview = page.getByLabel("Theme preview");
  await preview.locator("img.respond-logo").waitFor();
  assert.ok(await preview.locator("img.respond-logo").evaluate((img) => img.complete && img.naturalWidth > 0), "the logo loads from /media/");
  assert.equal(await preview.evaluate((el) => getComputedStyle(el).getPropertyValue("--brand").trim()), "#0c8599");

  // Custom CSS: refused rules are listed and can't be saved; good rules save and apply, scoped to the survey.
  await page.getByText("Custom CSS").first().click();
  const css = page.getByLabel("Custom CSS");
  await css.fill(".q-label { position: fixed } @import url(https://evil.example/x.css);");
  await page.getByText("position: fixed is not allowed").waitFor();
  assert.equal(await page.getByRole("button", { name: "Save CSS" }).isDisabled(), true);
  await css.fill(".q-label { letter-spacing: 0.08em; }");
  await page.getByRole("button", { name: "Save CSS" }).click();
  assert.ok(await until(async () => (await draft()).theme?.customCss === ".q-label { letter-spacing: 0.08em; }"));
  await page.getByLabel("Screen to preview").selectOption("page");
  await preview.locator(".q-label").first().waitFor();
  assert.equal(await preview.locator(".q-label").first().evaluate((el) => getComputedStyle(el).letterSpacing), "1.28px");
  assert.notEqual(await page.locator("h1").first().evaluate((el) => getComputedStyle(el).letterSpacing), "1.28px", "the admin app is not touched");
  await ui.shot("theme-designer");
});

test("screens designer: welcome page with blocks, quota-full end page, closed page", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/${id}/screens`);
  const design = page.getByRole("region", { name: "Screen design" });
  if (await design.getByRole("button", { name: "Add a welcome page" }).isVisible()) await design.getByRole("button", { name: "Add a welcome page" }).click();
  await design.getByLabel("Title", { exact: true }).waitFor();
  await design.getByLabel("Title", { exact: true }).fill("Two minutes about Brightcart");
  await design.getByLabel("Title", { exact: true }).press("Enter");
  assert.ok(await until(async () => (await draft()).welcome?.title === "Two minutes about Brightcart"));
  // The page has reloaded the new revision (the live preview shows the title) before the next edit.
  await page.getByRole("heading", { name: "Two minutes about Brightcart" }).first().waitFor();
  await design.getByLabel("Block type to add").selectOption("text");
  await design.getByRole("button", { name: "+ Add block" }).click();
  assert.ok(await until(async () => (await draft()).welcome?.blocks?.[0]?.type === "text"));
  const block = design.getByRole("group", { name: "text block 1" });
  await block.getByLabel("Text", { exact: true }).fill("Your answers are anonymous.");
  await block.getByLabel("Text", { exact: true }).press("Enter");
  assert.ok(await until(async () => (await draft()).welcome?.blocks?.[0]?.text === "Your answers are anonymous."));
  const preview = page.getByLabel("Screen preview");
  await preview.getByText("Your answers are anonymous.").waitFor();

  // A quota-full end page, then the closed page.
  await page.getByLabel("New end page id").fill("full");
  await page.getByLabel("New end page kind").selectOption("quota_full");
  await page.getByRole("button", { name: "Add end page" }).click();
  assert.ok(await until(async () => (await draft()).endings?.some((e) => e.id === "full" && e.kind === "quota_full")));
  await preview.getByText("We have enough answers from people like you").waitFor();
  await page.getByRole("tab", { name: /Closed page/ }).click();
  await design.getByLabel("Title", { exact: true }).fill("This survey has closed");
  await design.getByLabel("Title", { exact: true }).press("Enter");
  assert.ok(await until(async () => (await draft()).closedPage?.title === "This survey has closed"));
  await preview.getByRole("heading", { name: "This survey has closed" }).waitFor();
  await ui.shot("screens-designer");
});

test("respondents see the look: welcome blocks, logo, and the designed closed page", { skip }, async () => {
  const { page, base, browser } = ui;
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: id, note: "Brightcart look" })).status, 200);
  const respondent = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await respondent.goto(`${base}/s/${id}`);
  await respondent.getByRole("heading", { name: "Two minutes about Brightcart" }).waitFor();
  await respondent.getByText("Your answers are anonymous.").waitFor();
  assert.ok(await respondent.locator("img.respond-logo").evaluate((img) => img.complete && img.naturalWidth > 0));
  assert.equal(await respondent.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, "fits a phone");
  await ui.shot("respondent-look", respondent);

  assert.equal((await ui.inPage("POST", "/api/tools/set_survey_status", { surveyId: id, status: "closed" })).status, 200);
  await respondent.reload();
  await respondent.getByRole("heading", { name: "This survey has closed" }).waitFor();
  assert.match(await respondent.locator(".respond").getAttribute("class"), /wx-survey/);
  await respondent.close();
  await page.goto(`${base}/media`);
  await page.getByRole("button", { name: /brightcart-logo\.svg/ }).click();
  await page.getByRole("complementary", { name: "Picture details" }).getByText(/v1/).waitFor();
});
