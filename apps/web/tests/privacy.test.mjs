/**
 * UI test for GDPR: the survey Privacy tab (notice, consent, data classes, check), the respondent page (notice,
 * consent boxes, Privacy link, privacy receipt, no third-party requests), the privacy centre (checklist,
 * requests with find and erase, retention dry run, breaches, data flows, records) and two-factor sign-in.
 *
 * Run: npm run test:ui. Screenshots: WEXMIRA_SHOTS=docs/screenshots node --experimental-sqlite --test apps/web/tests/privacy.test.mjs
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const { totpCode } = await import(new URL("packages/db/dist/index.js", `file:///${root.replace(/\\/g, "/")}`).href);

const survey = {
  schemaVersion: 1,
  id: "harbour-visit",
  title: "Harbour Clinic visit",
  defaultLanguage: "en",
  settings: { identification: "optional" },
  welcome: { title: "Tell us about your visit", message: "Three short questions.", estimatedMinutes: 2 },
  pages: [
    {
      id: "visit",
      questions: [
        { id: "email", type: "open_text", inputType: "email", title: "Your email (if you want a reply)" },
        { id: "condition", type: "single_choice", title: "Was your visit about a long-term illness?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] },
        { id: "nps", type: "nps", title: "How likely are you to recommend Harbour Clinic?", required: true },
      ],
    },
  ],
  endings: [{ id: "thanks", title: "Thank you!" }],
};

let ui;
const thirdParty = [];
before(async () => {
  if (skip) return;
  // Backups go to a temporary folder (the default "backups" is relative to the repository).
  ui = await startUi({ WEXMIRA_SECRET: "ui-test-secret-0123456789", WEXMIRA_BACKUP_DIR: mkdtempSync(join(tmpdir(), "wx-ui-backups-")) });
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey })).status, 200);
  ui.page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["127.0.0.1", "localhost"].includes(u.hostname) && !u.protocol.startsWith("data") && !u.protocol.startsWith("blob")) thirdParty.push(r.url());
  });
});
after(async () => ui?.stop());

test("Privacy tab: the check blocks publishing, then notice, consent and data classes make it pass", { skip }, async () => {
  const { page, base, inPage } = ui;
  const blocked = await inPage("POST", "/api/tools/publish_survey", { surveyId: "harbour-visit" });
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /privacy settings/);
  await page.goto(`${base}/surveys/harbour-visit/privacy`);
  await page.getByRole("heading", { name: "Privacy check" }).waitFor();
  await page.getByText(/has no privacy notice/).waitFor();
  await page.getByText(/condition/).first().waitFor();
  await page.getByLabel("Organisation (controller)").fill("Harbour Clinic");
  await page.getByLabel("Privacy contact").fill("privacy@harbour.example");
  await page.getByLabel("Short notice (welcome page)").fill("Harbour Clinic uses your answers to improve care. We keep them for 12 months. You can see, correct or delete them at any time.");
  await page.getByRole("button", { name: "Add purpose" }).click();
  await page.getByLabel("Purpose 1", { exact: true }).fill("Improve our care");
  await page.getByLabel("Lawful basis of purpose 1").selectOption("consent");
  await page.getByRole("button", { name: "Save notice" }).click();
  await page.getByText("Privacy notice saved").waitFor();
  await page.getByRole("button", { name: "Add checkbox" }).click();
  await page.getByLabel("Consent 1 text").fill("I agree that my answers are used to improve care");
  await page.getByLabel("Consent 1 purpose").selectOption("purpose1");
  await page.locator(".purpose-row").filter({ has: page.getByLabel("Consent 1 text") }).getByRole("checkbox").check();
  await page.getByRole("button", { name: "Save checkboxes" }).click();
  await page.getByText("Consent checkboxes saved").waitFor();
  // The keyword detector suggests "special" for the illness question; the designer says it is not health data.
  await page.getByText(/special: health/).waitFor();
  await page.getByLabel("Data class of condition").selectOption("none");
  await page.getByText("condition: none").waitFor();
  await page.waitForFunction(() => ![...document.querySelectorAll(".issue")].some((e) => /condition/.test(e.textContent ?? "")));
  await page.getByLabel("Keep responses (days)").fill("365");
  await page.getByRole("button", { name: "Save retention" }).click();
  await page.getByText("Retention rule saved").waitFor();
  await page.waitForFunction(() => !document.querySelector(".issue-error"));
  const saved = await inPage("POST", "/api/tools/get_privacy_settings", { surveyId: "harbour-visit" });
  assert.equal(saved.body.privacy.retention.responsesDays, 365);
  assert.equal(await page.getByLabel("Keep responses (days)").inputValue(), "365");
  await page.getByRole("heading", { name: "Privacy check" }).scrollIntoViewIfNeeded();
  await page.evaluate(() => document.querySelectorAll("main, .app-main, .content, html").forEach((e) => (e.scrollTop = 0)));
  await ui.shot("privacy-tab");
  const ok = await inPage("POST", "/api/tools/publish_survey", { surveyId: "harbour-visit" });
  assert.equal(ok.status, 200);
});

let receiptUrl = "";
test("respondent page: notice and consent before starting, Privacy link, privacy receipt; nothing loads from other servers", { skip }, async () => {
  const { page, base } = ui;
  const ctx = await ui.browser.newContext({ viewport: { width: 1100, height: 900 } });
  const r = await ctx.newPage();
  const errors = [];
  r.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await r.goto(`${base}/s/harbour-visit`);
  await r.getByRole("heading", { name: "Tell us about your visit" }).waitFor();
  await r.locator(".wx-notice").getByText(/Harbour Clinic uses your answers/).waitFor();
  const start = r.getByRole("button", { name: "Start" });
  assert.equal(await start.isDisabled(), true, "required consent not ticked yet");
  await r.getByText("Tick the required boxes to start.").waitFor();
  if (process.env.WEXMIRA_SHOTS) {
    await r.waitForTimeout(200);
    await r.screenshot({ path: `${process.env.WEXMIRA_SHOTS}/web-privacy-respondent-consent.png` });
  }
  await r.getByRole("checkbox", { name: /I agree that my answers/ }).check();
  await start.click();
  await r.getByText("Privacy", { exact: true }).click();
  await r.getByText(/Controller: Harbour Clinic/).waitFor();
  await r.getByLabel("Your email (if you want a reply)").fill("noor@example.org");
  await r.getByRole("radio", { name: "9", exact: true }).click();
  await r.getByRole("button", { name: "Submit" }).click();
  const link = r.getByRole("link", { name: /Your privacy receipt/ });
  await link.waitFor();
  receiptUrl = await link.getAttribute("href");
  assert.match(receiptUrl, /^\/p\/wxr_/);
  // Nothing about the answers stays on the device after finishing.
  const stored = await r.evaluate(() => Object.values(localStorage).join(" "));
  assert.doesNotMatch(stored, /noor@example\.org/);
  await r.goto(`${base}${receiptUrl}`);
  await r.getByRole("heading", { name: "Your privacy receipt" }).waitFor();
  await r.getByText("noor@example.org").waitFor();
  if (process.env.WEXMIRA_SHOTS) await r.screenshot({ path: `${process.env.WEXMIRA_SHOTS}/web-privacy-receipt.png`, fullPage: true });
  assert.deepEqual((await r.context().cookies()).filter((c) => !c.name.startsWith("wx_session")), [], "respondent pages set no cookies");
  assert.deepEqual(errors.filter((e) => /Content Security Policy/i.test(e)), []);
  await ctx.close();
  assert.deepEqual(thirdParty, []);
  void page;
});

test("privacy centre: checklist, a request found and erased, retention dry run, breach, data flows, records", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/privacy`);
  await page.getByRole("heading", { name: "GDPR checklist" }).waitFor();
  await page.locator('[data-check="controller"]').waitFor();
  await ui.shot("privacy-checklist");

  await page.getByRole("link", { name: "Requests" }).click();
  await page.getByLabel("Request type").selectOption("erasure");
  await page.getByLabel("Person's email").fill("noor@example.org");
  await page.getByLabel("Identity check").fill("replied from the address on file");
  await page.getByRole("button", { name: "Record request" }).click();
  await page.getByText(/Request recorded; due/).waitFor();
  await page.getByRole("button", { name: "Find their data" }).click();
  await page.getByRole("heading", { name: "Data found" }).waitFor();
  await ui.shot("privacy-requests");
  await page.evaluate(() => {
    window.prompt = () => "ERASE";
  });
  await page.getByRole("button", { name: "Erase their data" }).click();
  await page.getByText(/^Erased: .*1 responses/).waitFor();
  // The request closes itself (erasure done) and stays on screen with its new status.
  await page.waitForFunction(() => document.querySelector('[aria-label="Request status"]')?.value === "done");

  await page.getByRole("link", { name: "Consent records" }).click();
  await page.getByRole("heading", { name: "Consent records" }).waitFor();
  await page.getByText("unlinked").first().waitFor();

  await page.getByRole("link", { name: "Retention & backups" }).click();
  await page.getByRole("button", { name: "Dry run" }).click();
  await page.getByText(/Dry run .*items/).waitFor();
  await page.getByRole("button", { name: "Back up now" }).click();
  await page.getByText(/Backup wexmira-backup-.* written/).waitFor();
  await ui.shot("privacy-retention");

  await page.getByRole("link", { name: "Breaches" }).click();
  await page.getByLabel("Breach title").fill("Laptop with an export left on a train");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await page.getByText(/h left/).waitFor();
  await ui.shot("privacy-breaches");

  await page.getByRole("link", { name: "Data flows" }).click();
  await page.getByLabel("Country of Wexmira server").fill("Germany");
  await page.locator("tr", { has: page.getByLabel("Country of Wexmira server") }).getByRole("button", { name: "Save" }).click();
  await page.getByText("Saved").waitFor();
  await ui.shot("privacy-flows");

  await page.getByRole("link", { name: "Records & DPIA" }).click();
  await page.getByRole("heading", { name: "Record of processing activities (Art. 30)" }).waitFor();
  await page.getByRole("link", { name: "Harbour Clinic visit" }).waitFor();
  await page.getByRole("button", { name: "Verify hash chain" }).click();
  await page.getByText(/Intact: \d+ entries verified/).waitFor();
  await ui.shot("privacy-records");
});

test("two-factor sign-in from the account page, then asked at the next sign-in", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/account`);
  await page.getByRole("button", { name: "Set up two-factor sign-in" }).click();
  const secret = (await page.locator(".totp-secret").innerText()).replace(/\s/g, "");
  await page.getByLabel("Authenticator code").fill(totpCode(secret));
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.locator(".recovery-codes").waitFor();
  await page.getByRole("button", { name: "I have saved them" }).click();
  await page.getByText(/On: sign-in asks for a code/).waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email", { exact: true }).fill("dinuka@example.com");
  await page.getByLabel("Password", { exact: true }).fill("wexmira-admin-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Two-factor sign-in" }).waitFor();
  await ui.shot("privacy-2fa-signin");
  await page.getByLabel("Authenticator code").fill(totpCode(secret));
  await page.getByRole("button", { name: "Verify" }).click();
  await page.getByRole("heading", { name: "Your account" }).waitFor();
  await page.getByText(/On: sign-in asks for a code/).waitFor();
});
