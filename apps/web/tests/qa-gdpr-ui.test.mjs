/**
 * QA (3 Dec 2026): GDPR in the browser (Chrome/Edge via playwright-core): Sinhala and Tamil respondent pages with consent,
 * cookie-free / third-party-free respondent pages, device storage, the privacy centre by role (direct URLs), the checklist
 * reacting to settings, and the privacy receipt page in Sinhala. Fresh server on a temp SQLite file.
 * Run: node --experimental-sqlite --no-warnings --test --test-concurrency=1 apps/web/tests/qa-gdpr-ui.test.mjs (after npm run build:web)
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { skip, startUi } from "./harness.mjs";

const L = (en, si, ta) => ({ en, si, ta });
const survey = (id, extra = {}) => ({
  schemaVersion: 1,
  id,
  title: L("Clinic visit", "සායන සමීක්ෂණය", "மருத்துவ ஆய்வு"),
  defaultLanguage: "en",
  languages: ["en", "si", "ta"],
  settings: { identification: "optional" },
  welcome: { title: L("Hello", "ආයුබෝවන්", "வணக்கம்"), message: L("Three questions.", "ප්‍රශ්න තුනයි.", "மூன்று கேள்விகள்.") },
  pages: [
    {
      id: "p1",
      questions: [
        { id: "name", type: "open_text", title: L("Your name", "ඔබේ නම", "உங்கள் பெயர்") },
        { id: "nps", type: "nps", required: true, title: L("Recommend?", "නිර්දේශ කරනවාද?", "பரிந்துரைப்பீர்களா?") },
      ],
    },
  ],
  endings: [{ id: "end", title: L("Thanks", "ස්තූතියි", "நன்றி") }],
  privacy: {
    notice: { short: L("We use your answers to improve the clinic.", "ඔබේ පිළිතුරු සායනය වැඩි දියුණු කිරීමට භාවිත කරමු.", "உங்கள் பதில்களை மருத்துவமனையை மேம்படுத்த பயன்படுத்துகிறோம்."), policyVersion: "2026-12" },
    controllers: [{ name: "Harbour Clinic", contact: "privacy@harbour.test" }],
    purposes: [{ id: "improve", text: L("Improve", "දියුණු කිරීම", "மேம்படுத்த"), lawfulBasis: "consent" }],
    consent: { items: [{ id: "c1", purposeId: "improve", required: true, label: L("I agree", "මම එකඟයි", "நான் ஒப்புக்கொள்கிறேன்") }, { id: "c2", purposeId: "improve", label: L("Contact me again", "නැවත අමතන්න", "மீண்டும் தொடர்பு கொள்ளுங்கள்") }] },
    retentionText: "12 months",
    ...extra,
  },
});

let ui;
const foreign = [];
before(async () => {
  if (skip) return;
  ui = await startUi({ WEXMIRA_SECRET: "ui-test-secret-0123456789", WEXMIRA_PEPPER: "ui-pepper-0123456789", WEXMIRA_BACKUP_DIR: mkdtempSync(join(tmpdir(), "wx-qa-ui-bk-")), WEXMIRA_API_KEY: "k" });
  await ui.signInAdmin();
  for (const s of [survey("clinic"), survey("nostore", { collection: { deviceStorage: false } })]) {
    assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: s })).status, 200);
    const pub = await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: s.id });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
  }
});
after(async () => ui?.stop());

const newCtx = async (viewport = { width: 1100, height: 900 }) => {
  const ctx = await ui.browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["127.0.0.1", "localhost"].includes(u.hostname) && !["data:", "blob:"].includes(u.protocol)) foreign.push(r.url());
  });
  return { ctx, page };
};

for (const [lang, expect] of [["si", { consent: "මම එකඟයි", notice: "සායනය", start: /අරඹන්න|Start/ }], ["ta", { consent: "நான் ஒப்புக்கொள்கிறேன்", notice: "மருத்துவமனையை", start: /தொடங்க|Start/ }]]) {
  test(`respondent page in ${lang}: notice and consent texts in the respondent's language, required box blocks Start, no cookies, nothing third-party, html lang`, { skip }, async () => {
    const { ctx, page } = await newCtx();
    await page.goto(`${ui.base}/s/clinic?lang=${lang}`);
    await page.getByText(expect.notice).first().waitFor();
    const box = page.getByRole("checkbox", { name: expect.consent });
    await box.waitFor();
    assert.equal(await box.isChecked(), false, "consent box pre-ticked");
    assert.equal(await page.getByRole("checkbox").count(), 2, "two granular consent boxes");
    assert.equal(await page.locator("html").getAttribute("lang"), lang);
    const startBtn = page.getByRole("button").filter({ hasText: expect.start }).first();
    assert.equal(await startBtn.isDisabled(), true, "Start enabled without the required consent");
    // the optional box alone does not enable Start
    await page.getByRole("checkbox", { name: lang === "si" ? "නැවත අමතන්න" : "மீண்டும் தொடர்பு கொள்ளுங்கள்" }).check();
    assert.equal(await startBtn.isDisabled(), true);
    await box.check();
    assert.equal(await startBtn.isDisabled(), false);
    // answers typed in the local script survive
    await startBtn.click();
    await page.getByLabel(lang === "si" ? "ඔබේ නම" : "உங்கள் பெயர்").fill(lang === "si" ? "කමල් පෙරේරා" : "கமல் பெரேரா");
    // unfinished answers may rest in localStorage (documented), never in cookies
    const during = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    assert.deepEqual(await ctx.cookies(), [], "respondent page set a cookie");
    await page.getByRole("radio", { name: "9", exact: true }).click();
    await page.getByRole("button", { name: /Submit|යවන්න|சமர்ப்பி/ }).click();
    const rec = page.getByRole("link", { name: /receipt|රිසිට්පත|ரசீது/i });
    await rec.waitFor({ timeout: 15_000 });
    const href = await rec.getAttribute("href");
    assert.match(href, /^\/p\/wxr_/);
    const after = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    assert.ok(!/කමල්|கமல்/.test(after), "answers left in localStorage after finishing: " + after + " (during: " + during.slice(0, 120) + ")");
    assert.deepEqual(await ctx.cookies(), [], "cookies after submit");
    // the receipt page in the same language shows the Sinhala/Tamil answer
    await page.goto(`${ui.base}${href}`);
    await page.getByText(lang === "si" ? "කමල් පෙරේරා" : "கமல் பெரேரா").waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), lang);
    assert.deepEqual(await ctx.cookies(), []);
    // downloads keep the script
    const json = await (await page.request.get(`${ui.base}${href}/data.json`)).text();
    assert.ok(json.includes(lang === "si" ? "කමල් පෙරේරා" : "கமல் பெரேரா"));
    const csv = await (await page.request.get(`${ui.base}${href}/data.csv`)).text();
    assert.ok(csv.startsWith("﻿") && csv.includes(lang === "si" ? "කමල්" : "கமல்"));
    await ctx.close();
  });
}

test("device storage can be switched off per survey: nothing is written to localStorage while answering", { skip }, async () => {
  const { ctx, page } = await newCtx();
  await page.goto(`${ui.base}/s/nostore`);
  await page.getByRole("checkbox", { name: "I agree" }).check();
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByLabel("Your name").fill("Leila Hassan");
  await page.getByRole("radio", { name: "4", exact: true }).click();
  await page.waitForTimeout(600);
  const kv = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie]));
  assert.ok(!kv.includes("Leila"), "answers stored on the device with deviceStorage=false: " + kv.slice(0, 200));
  assert.deepEqual(await ctx.cookies(), []);
  await ctx.close();
});

test("withdrawing consent on the receipt page (browser): one click, then answers are restricted; erasing it leaves a 404 page", { skip }, async () => {
  const { ctx, page } = await newCtx();
  await page.goto(`${ui.base}/s/clinic`);
  await page.getByRole("checkbox", { name: "I agree" }).check();
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByLabel("Your name").fill("Mira");
  await page.getByRole("radio", { name: "7", exact: true }).click();
  await page.getByRole("button", { name: "Submit" }).click();
  const rec = page.getByRole("link", { name: /Your privacy receipt/ });
  await rec.waitFor();
  const href = await rec.getAttribute("href");
  await page.goto(`${ui.base}${href}`);
  await page.getByRole("button", { name: "Withdraw my consent" }).click();
  await page.getByText(/consent is withdrawn/i).waitFor();
  await page.getByText(/restricted/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Withdraw my consent" }).count(), 0, "withdraw button still offered");
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete my answers" }).click();
  await page.getByRole("heading", { name: "Your answers are deleted" }).waitFor();
  await page.goto(`${ui.base}${href}`);
  await page.getByText(/not valid|already deleted/).waitFor();
  assert.deepEqual(await ctx.cookies(), []);
  await ctx.close();
});

test("privacy centre by role: viewer, editor and a signed-out visitor get no privacy data from /privacy (direct URL); privacy officer and admin do", { skip }, async () => {
  const mk = async (email, role, extra = {}) => {
    const r = await fetch(`${ui.base}/api/users`, { method: "POST", headers: { authorization: "Bearer k", "content-type": "application/json" }, body: JSON.stringify({ email, role, password: "password-123" }) });
    const u = await r.json();
    if (Object.keys(extra).length) await fetch(`${ui.base}/api/users/${u.id}`, { method: "PATCH", headers: { authorization: "Bearer k", "content-type": "application/json" }, body: JSON.stringify(extra) });
  };
  await mk("v@x.com", "viewer");
  await mk("e@x.com", "editor");
  await mk("o@x.com", "viewer", { privacyOfficer: true });
  const visit = async (email) => {
    const { ctx, page } = await newCtx({ width: 1360, height: 860 });
    if (email) {
      const r = await ctx.request.post(`${ui.base}/api/auth/login`, { data: { email, password: "password-123" } });
      assert.equal(r.status(), 200);
    }
    const apiCalls = [];
    page.on("response", (res) => /\/api\/privacy|\/api\/tools\/(find_|list_consent|list_subject|compliance_|security_alerts|list_breach|list_data_flows|generate_ropa|verify_audit)/.test(res.url()) && apiCalls.push(`${res.status()} ${new URL(res.url()).pathname}`));
    await page.goto(`${ui.base}/privacy/checklist`);
    await page.waitForTimeout(1500);
    const shows = (await page.getByRole("heading", { name: "GDPR checklist" }).count()) > 0 && (await page.locator("[data-check]").count()) > 0;
    const nav = await page.getByRole("link", { name: "Privacy", exact: true }).count();
    await ctx.close();
    return { shows, nav, apiCalls };
  };
  const v = await visit("v@x.com");
  const e = await visit("e@x.com");
  const o = await visit("o@x.com");
  const anon = await visit(null);
  console.log("privacy centre visibility:", JSON.stringify({ v, e, o, anon }));
  assert.equal(v.shows, false, "viewer sees the privacy centre");
  assert.equal(e.shows, false, "editor sees the privacy centre");
  assert.equal(anon.shows, false);
  assert.equal(o.shows, true, "privacy officer cannot see the privacy centre");
  assert.equal(v.nav + e.nav, 0, "Privacy link offered to viewer/editor");
  assert.ok(v.apiCalls.every((s) => /^40[13] /.test(s)), "viewer got data from privacy APIs: " + v.apiCalls);
  assert.ok(e.apiCalls.every((s) => /^40[13] /.test(s)), "editor got data from privacy APIs: " + e.apiCalls);
});

test("GDPR checklist reacts to settings: controller missing -> set in the privacy settings -> ok after reload; HTTPS/2FA items warn on a local http server", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/privacy/checklist`);
  await page.locator('[data-check="controller"]').waitFor();
  assert.match(await page.locator('[data-check="controller"]').getAttribute("class"), /check-missing/);
  assert.match(await page.locator('[data-check="https"]').getAttribute("class"), /check-(missing|warn)/);
  assert.match(await page.locator('[data-check="2fa"]').getAttribute("class"), /check-(missing|warn)/);
  assert.match(await page.locator('[data-check="secret"]').getAttribute("class"), /check-ok/);
  const s = await ui.inPage("PATCH", "/api/privacy/settings", { "privacy.controllerName": "Harbour Clinic", "privacy.controllerContact": "privacy@harbour.test", "privacy.authorityName": "ICO", "privacy.hostingRegion": "Germany" });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  await page.reload();
  await page.locator('[data-check="controller"]').waitFor();
  assert.match(await page.locator('[data-check="controller"]').getAttribute("class"), /check-ok/);
  assert.match(await page.locator('[data-check="region"]').getAttribute("class"), /check-ok/);
  // the settings page itself
  await page.goto(`${base}/privacy/settings`);
  await page.getByRole("heading", { name: "Privacy settings" }).waitFor();
  for (const label of ["Organisation (controller)", "Personal data shown to AI agents (MCP)", "Keep responses (days)", "Keep backups (days)", "Encrypt backups"]) await page.getByLabel(label).first().waitFor();
  assert.equal(await page.getByLabel("Personal data shown to AI agents (MCP)").inputValue(), "redacted");
  // admin dashboard links to it
  await page.goto(`${base}/admin`);
  await page.getByText(/GDPR & privacy/).first().waitFor();
  assert.deepEqual(foreign, [], "requests to other servers: " + foreign.join(", "));
});
