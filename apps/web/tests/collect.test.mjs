/**
 * UI test for distribution and collection: mail accounts against a local
 * SMTP server (SmtpSink, nothing leaves the machine), contact import,
 * a campaign from draft to sent with a temporary failure, unsubscribes.
 *
 * Run: npm run test:ui (builds first). Screenshots: npm run screenshots.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SmtpSink } from "@wexmira/mail";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
const sink = new SmtpSink({ users: { "cx@example.com": "app-pass-1" }, rcptReply: (a) => (a.startsWith("later@") ? { code: 451 } : undefined) });
let smtpPort = 0;
let ui;

before(async () => {
  if (skip) return;
  smtpPort = await sink.listen();
  ui = await startUi({ WEXMIRA_SECRET: "ui-test-secret-0123456789" });
  await ui.signInAdmin();
  const { inPage } = ui;
  assert.equal((await inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
  assert.equal((await inPage("POST", "/api/tools/publish_survey", { surveyId: "cx-nps-2027q1" })).status, 200);
});

after(async () => {
  await ui?.stop();
  await sink.close();
});

test("mail accounts: add an SMTP account, a wrong password fails the test, fixing it verifies", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/email/accounts`);
  await page.getByText("No mail account yet.").waitFor();
  await page.getByRole("button", { name: "Add mail account" }).click();
  const form = page.getByRole("form", { name: "Add mail account" });
  await form.getByLabel("Provider").selectOption("smtp");
  await form.getByLabel("Account name").fill("CX team (office SMTP)");
  await form.getByLabel("From address").fill("cx@example.com");
  await form.getByLabel("From name").fill("Customer Experience");
  await form.getByLabel("SMTP host").fill("127.0.0.1");
  await form.getByLabel("SMTP port").fill(String(smtpPort));
  await form.getByLabel("TLS from the start").uncheck();
  await form.getByLabel("SMTP user").fill("cx@example.com");
  await form.getByLabel("SMTP password").fill("wrong-pass");
  await form.getByLabel("Daily limit").fill("500");
  await form.getByRole("button", { name: "Add account" }).click();
  await page.getByText("Account added. Test it before sending.").waitFor();
  const row = page.getByRole("row", { name: /CX team/ });
  await row.getByText("not tested").waitFor();
  await row.getByRole("button", { name: "Test" }).click();
  await page.getByRole("alert").getByText(/Login failed/).waitFor();

  await row.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("form", { name: "Edit mail account" });
  await edit.getByLabel("SMTP password").fill("app-pass-1");
  await edit.getByRole("button", { name: "Save" }).click();
  await page.getByText("Saved.").waitFor();
  await page.getByLabel("Test email address").fill("dinuka@example.com");
  await row.getByRole("button", { name: "Test" }).click();
  await page.getByText("Login works; a test email went to dinuka@example.com.").waitFor();
  await row.getByText("verified").waitFor();
  assert.equal(sink.messages.at(-1).to[0], "dinuka@example.com");
  await ui.shot("email-accounts");
});

test("contacts: import a CSV with attributes into a new list, search, see unsubscribed contacts", { skip }, async () => {
  const { page, base, inPage } = ui;
  await inPage("POST", "/api/tools/suppress_email", { email: "old@example.com", reason: "unsubscribe" });
  await page.goto(`${base}/email/contacts`);
  await page.getByRole("button", { name: "Import contacts" }).click();
  const csv = [
    "email,name,segment,customer_id",
    "ann@example.com,Ann Perera,smb,C-101",
    '"bo@example.com","Silva, Bo",enterprise,C-102',
    "chandi@example.com,චන්දි ජයසිංහ,smb,C-103",
    "later@example.com,Late Larry,smb,C-104",
    "old@example.com,Old Contact,smb,C-105",
    "not-an-email,Broken,smb,C-106",
  ].join("\n");
  await page.getByLabel("Paste CSV").fill(csv);
  await page.getByText("6 contacts found.").waitFor();
  await page.getByLabel("New list name").fill("Q1 customers");
  await page.getByLabel("Consent source").fill("customer database, existing relationship");
  await page.getByRole("button", { name: "Import 6 contacts" }).click();
  await page.getByText(/Imported 5 contacts \(1 unsubscribed.*skipped 1 invalid: not-an-email/).waitFor();
  await page.getByRole("button", { name: /Q1 customers/ }).waitFor();
  const table = page.getByRole("table", { name: "Contacts" });
  await table.getByRole("cell", { name: "Silva, Bo" }).waitFor();
  await table.getByText("segment=enterprise, customer_id=C-102").waitFor();
  assert.equal(await table.locator("tbody tr").count(), 5);
  await table.getByRole("row", { name: /old@example.com/ }).getByText("unsubscribe").waitFor();
  await ui.shot("email-contacts");
  await page.getByLabel("Search contacts").fill("චන්");
  await page.waitForFunction(() => document.querySelectorAll("table[aria-label=Contacts] tbody tr").length === 1);
  await page.getByLabel("Search contacts").fill("");
});

test("campaign: draft, preview, send, process the queue, a 451 waits for a retry and can be cancelled", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/email/campaigns`);
  await page.getByText("No campaigns yet.").waitFor();
  await page.getByRole("button", { name: "New campaign" }).click();
  const form = page.getByRole("form", { name: "New campaign" });
  await form.getByLabel("Survey").selectOption("cx-nps-2027q1");
  await form.getByLabel("Contact list").selectOption({ label: "Q1 customers (5)" });
  await form.getByLabel("Subject").fill("{{first_name}}, two minutes for us?");
  await form.getByLabel("Reminder after days").fill("3");
  await form.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/\/email\/campaigns\/[\w-]+$/);
  await page.getByText("draft", { exact: true }).waitFor();
  const preview = page.frameLocator("iframe[title='Email preview']");
  await preview.getByText("Hi Sample,").waitFor();
  await preview.getByRole("link", { name: "Start the survey" }).waitFor();
  await page.getByText("Subject: Sample, two minutes for us?").waitFor();

  await page.getByRole("button", { name: "Send to 4" }).click();
  await page.getByText("4 invitations queued.").waitFor();
  await page.getByRole("button", { name: "Process queue now" }).click();
  await page.getByText(/Sent 3; 1 failed \(temporary errors are retried/).waitFor();
  const queue = page.getByRole("table", { name: "Email queue" });
  await queue.getByRole("row", { name: /later@example.com/ }).getByText(/451/).waitFor();
  const ann = sink.messages.find((m) => m.to[0] === "ann@example.com");
  assert.equal(ann.headers.subject, "Ann, two minutes for us?");
  assert.match(ann.headers.from, /Customer Experience/);
  assert.match(ann.headers["list-unsubscribe"], /\/u\/[\w-]+>$/);
  await ui.shot("email-campaign");

  await queue.getByRole("row", { name: /later@example.com/ }).getByRole("button", { name: "Cancel" }).click();
  await page.getByText("Cancelled the email to later@example.com.").waitFor();
  await page.getByText("done", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Campaigns" }).first().click();
  await page.getByRole("row", { name: /two minutes for us/ }).getByText("3 sent").waitFor();
});

test("one-click unsubscribe from the email lands on the Unsubscribes page; manual entries can be removed", { skip }, async () => {
  const { page, base } = ui;
  const bo = sink.messages.find((m) => m.to[0] === "bo@example.com");
  const link = /<([^>]+)>/.exec(bo.headers["list-unsubscribe"])[1];
  const r = await fetch(link, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
  assert.equal(r.status, 200);
  await page.goto(`${base}/email/unsubscribes`);
  await page.getByRole("row", { name: /bo@example.com/ }).getByText("unsubscribe").waitFor();
  await page.getByLabel("Address to suppress").fill("asked-by-phone@example.com");
  await page.getByRole("button", { name: "Suppress" }).click();
  await page.getByText("asked-by-phone@example.com will not be emailed again.").waitFor();
  await ui.shot("email-unsubscribes");
  assert.equal(await page.getByRole("row", { name: /bo@example.com/ }).getByRole("button", { name: "Remove" }).count(), 0, "unsubscribes can't be removed");
  await page.getByRole("row", { name: /asked-by-phone/ }).getByRole("button", { name: "Remove" }).click();
  await page.getByText("asked-by-phone@example.com can be emailed again.").waitFor();
});

test("phone width (375px): every Email page fits the screen", { skip }, async () => {
  const { page, base } = ui;
  await page.setViewportSize({ width: 375, height: 800 });
  try {
    for (const tab of ["campaigns", "contacts", "accounts", "unsubscribes"]) {
      await page.goto(`${base}/email/${tab}`);
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, tab);
    }
    await page.goto(`${base}/email/campaigns`);
    await page.getByRole("link", { name: /two minutes for us/ }).click();
    await page.getByRole("table", { name: "Email queue" }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, "campaign detail");
  } finally {
    await page.setViewportSize({ width: 1360, height: 860 });
  }
});
