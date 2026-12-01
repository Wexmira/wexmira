/**
 * QA (1 Dec 2026), browser: admin dashboard + versions beyond the shipped tests: direct URLs by editor/viewer,
 * every admin page without console errors or sideways scrolling at phone width, Sinhala/Tamil in versions
 * (notes, compare, preview, history), email queue retry/cancel against a fake SMTP sink.
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-admin-versions-ui.test.mjs  (after npm run build:web)
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SmtpSink } from "@wexmira/mail";
import { skip, startUi } from "./harness.mjs";

const sink = new SmtpSink({ users: { "cx@example.com": "pw-1" }, rcptReply: (a) => (a.startsWith("gone@") ? { code: 550 } : a.startsWith("later@") ? { code: 451 } : undefined) });
let ui;
const errors = [];
const survey = (title, extraQ) => ({
  schemaVersion: 1,
  id: "si-ta",
  title,
  defaultLanguage: "si",
  languages: ["si", "ta"],
  pages: [{ id: "p1", questions: [{ id: "q1", type: "single_choice", title: "ඔබේ අත්දැකීම? / உங்கள் அனுபவம்?", required: true, options: [{ id: "g", label: "හොඳයි / நன்று" }, { id: "b", label: "නරකයි / மோசம்" }] }, ...(extraQ ? [{ id: "q2", type: "open_text", title: "අමතර / கூடுதல்" }] : [])] }],
});

before(async () => {
  if (skip) return;
  const port = await sink.listen();
  ui = await startUi({ WEXMIRA_SECRET: "ui-qa-secret-0123456789" });
  ui.page.on("console", (m) => m.type() === "error" && !m.text().includes("'script-src' was not explicitly set") && errors.push(m.text() + " @ " + m.location().url + " [" + ui.page.url() + "]"));
  ui.page.on("pageerror", (e) => errors.push(String(e)));
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: survey("පළමු / முதல்") })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/surveys/si-ta/publish", { note: "පළමු සටහන / முதல் குறிப்பு" })).status, 200);
  for (const [e, r, pw] of [["ed@x.com", "editor", "editor-pass-1"], ["vw@x.com", "viewer", "viewer-pass-1"]]) assert.equal((await ui.inPage("POST", "/api/users", { email: e, role: r, password: pw })).status, 201);
  const acc = (await ui.inPage("POST", "/api/tools/add_mail_account", { name: "sink", provider: "smtp", fromEmail: "cx@example.com", host: "127.0.0.1", port, secure: false, user: "cx@example.com", pass: "pw-1", isDefault: true })).body;
  const list = (await ui.inPage("POST", "/api/tools/import_contacts", { consentSource: "qa", listName: "L", contacts: [{ email: "gone@example.com" }, { email: "later@example.com" }, { email: "ok@example.com" }, { email: "cancel@example.com" }] })).body;
  const camp = (await ui.inPage("POST", "/api/tools/create_campaign", { surveyId: "si-ta", listId: list.listId, accountId: acc.id, subject: "ආයාචනය", bodyHtml: "<p>{{survey_link}}</p>" })).body;
  await ui.inPage("PATCH", "/api/admin/settings", { "email.queuePaused": true });
  assert.equal((await ui.inPage("POST", "/api/tools/send_campaign", { campaignId: camp.id ?? camp.campaignId, confirm: true })).status, 200);
});
after(async () => {
  await ui?.stop();
  await sink.close();
});

const signIn = async (page, base, email, pw) => {
  await page.goto(base);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(pw);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
};

test("email admin: cancel a queued email, send when resumed, 550 fails, 451 waits, retry all failed", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/admin/email`);
  const q = page.getByRole("region", { name: "Email queue" });
  await q.getByText("sending paused", { exact: true }).waitFor();
  await q.getByText("all", { exact: true }).click();
  const table = q.getByRole("table", { name: "Queued emails" });
  await table.getByRole("row", { name: /cancel@example.com/ }).getByRole("button", { name: "Cancel" }).click();
  await page.getByText("Cancelled the email to cancel@example.com.").waitFor();
  await q.getByRole("button", { name: "Resume sending" }).click();
  await q.getByText("Sending resumed.").waitFor();
  await q.getByRole("button", { name: "Send due now" }).click();
  await page.getByText(/Worker pass: [0-9]+ sent, [0-9]+ failed, [0-9]+ deferred/).waitFor();
  assert.equal(sink.messages.filter((m) => m.to.includes("ok@example.com")).length, 1);
  assert.equal(sink.messages.filter((m) => m.to.includes("cancel@example.com")).length, 0, "cancelled mail never sent");
  const retryAll = q.getByRole("button", { name: "Retry all failed" });
  assert.equal(await retryAll.isEnabled(), true);
  await retryAll.click();
  await page.getByText(/failed emails queued again/).waitFor();
  assert.ok(errors.length === 0, errors.join("\n"));
});

test("versions UI: Sinhala/Tamil notes, compare, preview and history render intact", { skip }, async () => {
  const { page, base } = ui;
  await ui.inPage("POST", "/api/tools/replace_survey", { surveyId: "si-ta", survey: survey("දෙවන / இரண்டாவது", true) });
  await page.goto(`${base}/surveys/si-ta/versions`);
  const versions = page.getByRole("table", { name: "Versions" });
  await versions.getByRole("cell", { name: "පළමු සටහන / முதல் குறிப்பு" }).waitFor();
  await ui.inPage("POST", "/api/surveys/si-ta/publish", { note: "දෙවන සටහන / இரண்டாவது குறிப்பு" });
  await page.reload();
  await versions.getByRole("cell", { name: "දෙවන සටහන / இரண்டாவது குறிப்பு" }).waitFor();
  await versions.getByRole("button", { name: "Compare v1 and v2" }).click();
  const cmp = page.getByRole("region", { name: "Compare versions" });
  await cmp.getByText("v1 → v2: 1 added, 0 removed, 1 changed, 0 moved.").waitFor();
  await cmp.getByText("දෙවන / இரண்டாவது").first().waitFor();
  await versions.getByRole("button", { name: "Preview v1" }).click();
  const prev = page.getByRole("region", { name: "Preview of v1" });
  await prev.getByText("ඔබේ අත්දැකීම? / உங்கள் அனுபவம்?").waitFor();
  assert.equal(await prev.getByText("අමතර / கூடுதல்").count(), 0, "v1 has no second question");
  await prev.getByRole("button", { name: "Close" }).click();
  await page.getByRole("region", { name: "History" }).getByText(/published v2/).waitFor();
});

test("every admin page loads for the admin without console errors, and fits a phone width", { skip }, async () => {
  const { page, base } = ui;
  await page.setViewportSize({ width: 375, height: 800 });
  const nav = page.getByRole("navigation", { name: "Admin sections" });
  await page.goto(`${base}/admin`);
  const links = await nav.getByRole("link").allInnerTexts();
  assert.ok(links.length >= 12, links.join());
  const wide = [];
  for (const name of links) {
    await nav.getByRole("link", { name, exact: true }).click();
    await page.waitForLoadState("networkidle");
    await page.locator("main h1, main h2").first().waitFor();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) wide.push(`${name}: +${over}px`);
  }
  for (const p of ["/surveys/si-ta/versions", "/surveys/si-ta/responses", "/surveys/si-ta/design"]) {
    await page.goto(base + p);
    await page.waitForLoadState("networkidle");
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) wide.push(`${p}: +${over}px`);
  }
  await page.setViewportSize({ width: 1360, height: 860 });
  assert.deepEqual(wide, [], "pages that scroll sideways at 375px");
  assert.deepEqual(errors, [], "console errors");
});

test("editor and viewer: direct URLs to admin and users go back to Surveys; API refuses too", { skip }, async () => {
  const { page, base } = ui;
  await page.getByRole("button", { name: "Sign out" }).click();
  for (const [email, pw] of [["ed@x.com", "editor-pass-1"], ["vw@x.com", "viewer-pass-1"]]) {
    await signIn(page, base, email, pw);
    for (const p of ["/admin", "/admin/database", "/admin/tokens", "/admin/audit", "/admin/settings/security", "/users"]) {
      await page.goto(base + p);
      await page.getByRole("heading", { name: "Surveys" }).waitFor();
      assert.match(new URL(page.url()).pathname, /^\/surveys/, `${email} at ${p} -> ${page.url()}`);
      assert.equal(await page.getByRole("link", { name: "Admin", exact: true }).count(), 0);
      assert.equal(await page.getByRole("link", { name: "Users", exact: true }).count(), 0);
    }
    for (const p of ["/api/admin/settings", "/api/admin/database/backup", "/api/admin/tokens", "/api/users"]) assert.equal((await ui.inPage("GET", p)).status, 403, `${email} ${p}`);
    await page.getByRole("button", { name: "Sign out" }).click();
  }
  // viewer can't change anything on the versions page through the API either
  await signIn(page, base, "vw@x.com", "viewer-pass-1");
  assert.equal((await ui.inPage("POST", "/api/surveys/si-ta/publish", {})).status, 403);
  assert.equal((await ui.inPage("POST", "/api/surveys/si-ta/versions/1/restore", { target: "live" })).status, 403);
  assert.equal((await ui.inPage("POST", "/api/tools/set_survey_status", { surveyId: "si-ta", status: "closed" })).status, 403);
  // the editor can publish and switch versions but the draft save is not hidden behind admin
  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(page, base, "ed@x.com", "editor-pass-1");
  assert.equal((await ui.inPage("POST", "/api/surveys/si-ta/draft", { note: "editor checkpoint" })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/surveys/si-ta/versions/1/restore", { target: "live", note: "editor rollback" })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/surveys/si-ta/versions/2/restore", { target: "live" })).status, 200);
});
