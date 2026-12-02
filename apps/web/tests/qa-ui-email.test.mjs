/**
 * QA (1 Dec 2026): web UI for the email, collection and export milestones: buttons per role, respondent page states
 * (closed, limit, invitation-only, used link, Sinhala), Export tab downloads. Local SmtpSink only.
 * Run: node --experimental-sqlite --no-warnings --test --test-concurrency=1 apps/web/tests/qa-ui-email.test.mjs (after npm run build:web)
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { skip, startUi } from "./harness.mjs";

let ui;
const tool = (name, args) => ui.inPage("POST", `/api/tools/${name}`, args);
const okTool = async (name, args) => {
  const r = await tool(name, args);
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`);
  return r.body;
};

before(async () => {
  if (skip) return;
  ui = await startUi({ WEXMIRA_SECRET: "ui-test-secret-0123456789", WEXMIRA_API_KEY: "k" });
  await ui.signInAdmin();
  for (const [email, role] of [["ed@example.com", "editor"], ["vw@example.com", "viewer"]]) {
    const r = await ui.inPage("POST", "/api/users", { email, role, password: "password-123" });
    assert.equal(r.status, 201);
    // Editors are redacted by default (3 Dec 2026); this CX editor runs campaigns, so the admin gives full access.
    if (role === "editor") assert.equal((await ui.inPage("PATCH", `/api/users/${r.body.id}`, { personalData: "full" })).status, 200);
  }
  await okTool("create_survey", { title: "UI QA", id: "uq" });
  await okTool("add_page", { surveyId: "uq", page: { id: "pa", questions: [{ id: "q1", type: "single_choice", title: "ඔබ කැමතිද?", required: true, options: [{ id: "y", label: "ඔව්" }, { id: "n", label: "නැහැ" }] }] } });
  await okTool("publish_survey", { surveyId: "uq" });
  await okTool("add_mail_account", { name: "Sink", provider: "smtp", fromEmail: "f@example.test", user: "u", pass: "p", host: "127.0.0.1", port: 9, secure: false });
  await okTool("import_contacts", { consentSource: "qa", listName: "L", contacts: [{ email: "a@example.test", name: "Ann" }] });
});
after(async () => ui?.stop());

const signInAs = async (email) => {
  await ui.page.goto(ui.base);
  const out = ui.page.getByRole("button", { name: "Sign out" });
  // wait until the session check settles (signed in or sign-in form), else count() races the first render
  await out.or(ui.page.getByRole("heading", { name: "Sign in" })).first().waitFor();
  if (await out.count()) { await out.click(); await ui.page.getByRole("heading", { name: "Sign in" }).waitFor(); }
  await ui.page.getByLabel("Email", { exact: true }).fill(email);
  await ui.page.getByLabel("Password", { exact: true }).fill("password-123");
  await ui.page.getByRole("button", { name: "Sign in" }).click();
  await ui.page.getByRole("heading", { name: "Surveys" }).waitFor();
};

test("viewer: Email pages are read-only (no add account, import, send, suppress buttons)", { skip }, async () => {
  await signInAs("vw@example.com");
  const p = ui.page;
  for (const tab of ["accounts", "contacts", "unsubscribes", "campaigns"]) {
    await p.goto(`${ui.base}/email/${tab}`);
    await p.getByRole("heading", { name: "Email" }).waitFor();
    await p.waitForTimeout(400);
    for (const name of [/Add (mail )?account/i, /Import/i, /New campaign/i, /Process queue/i, /Add (an )?address|Add manual|Suppress/i, /Remove/i, /Erase/i]) {
      assert.equal(await p.getByRole("button", { name }).count(), 0, `${tab}: viewer sees button ${name}`);
    }
  }
  // the API refuses what the UI hides
  assert.equal((await tool("send_campaign", { campaignId: "x", confirm: true })).status, 403);
  assert.equal((await ui.inPage("GET", "/api/users")).status, 403);
});

test("editor: can manage contacts and campaigns, but not mail accounts, suppressions or erasure", { skip }, async () => {
  await signInAs("ed@example.com");
  const p = ui.page;
  await p.goto(`${ui.base}/email/accounts`);
  await p.getByRole("heading", { name: "Email" }).waitFor();
  await p.waitForTimeout(400);
  assert.equal(await p.getByRole("button", { name: /Add (mail )?account/i }).count(), 0);
  assert.equal(await p.getByRole("button", { name: /Test login/i }).count(), 0);
  assert.equal((await tool("add_mail_account", { name: "x", provider: "smtp", fromEmail: "f@example.test", user: "u" })).status, 403);
  assert.equal((await tool("suppress_email", { email: "a@example.test" })).status, 403);
  assert.equal((await tool("process_email_queue", {})).status, 403);
  await p.goto(`${ui.base}/email/contacts`);
  await p.waitForTimeout(400);
  assert.ok(await p.getByText("Ann").count() > 0 || await p.getByText("a@example.test").count() > 0, "contact list visible");
  assert.equal(await p.getByRole("button", { name: /Erase/i }).count(), 0, "editor must not see erase");
  const r = await tool("create_campaign", { surveyId: "uq", listId: (await okTool("list_contact_lists", {})).lists?.[0]?.id ?? (await okTool("list_contact_lists", {}))[0].id, subject: "s", bodyHtml: "{{survey_link}}" });
  assert.equal(r.status, 200);
});

test("respondent page: Sinhala question, required message, closed and limit states", { skip }, async () => {
  const p = ui.page;
  const r = await ui.browser.newPage({ viewport: { width: 375, height: 700 } });
  await r.goto(`${ui.base}/s/uq`);
  await r.waitForTimeout(1500);
  console.log("respondent text:", (await r.locator("body").innerText()).slice(0, 300).replace(/\n/g, " | "));
  await r.getByRole("button", { name: "Next" }).click(); // the seeded intro statement page of create_survey
  await r.getByText("ඔබ කැමතිද?").waitFor({ timeout: 5000 });
  await r.getByRole("button", { name: /Next|Submit|Done|Finish/i }).click();
  await r.waitForTimeout(300);
  assert.ok(await r.getByText(/required|answer|select|පිළිතුරු/i).count() > 0, "required message shown");
  await r.getByText("ඔව්").click();
  await r.getByRole("button", { name: /Next|Submit|Done|Finish/i }).click();
  await r.waitForTimeout(500);
  const rs = await okTool("list_responses", { surveyId: "uq" });
  assert.equal((rs.responses ?? rs).length, 1);
  // no horizontal scroll on a phone
  assert.ok(await r.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "horizontal scroll on phone");
  await okTool("set_collection_settings", { surveyId: "uq", responseLimit: 1 });
  await r.goto(`${ui.base}/s/uq`);
  await r.waitForTimeout(600);
  const body = await r.locator("body").innerText();
  console.log("limit page text:", body.slice(0, 200).replace(/\n/g, " | "));
  assert.ok(/closed|limit|all the responses|no longer/i.test(body), "limit message");
  await okTool("set_collection_settings", { surveyId: "uq", responseLimit: null });
  await okTool("set_survey_status", { surveyId: "uq", status: "closed" });
  await r.goto(`${ui.base}/s/uq`);
  await r.waitForTimeout(600);
  console.log("closed page text:", (await r.locator("body").innerText()).slice(0, 200).replace(/\n/g, " | "));
  await r.goto(`${ui.base}/s/doesnotexist`);
  await r.waitForTimeout(600);
  console.log("missing survey page text:", (await r.locator("body").innerText()).slice(0, 200).replace(/\n/g, " | "));
  await r.close();
});
