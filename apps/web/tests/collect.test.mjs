/**
 * UI test for distribution, collection and exports: mail accounts against a
 * local SMTP server (SmtpSink, nothing leaves the machine), contact import,
 * a campaign from draft to sent with a temporary failure, unsubscribes, the
 * respondent page, the Collect tab, and the Export tab's downloads (the .sav
 * is read back with pyreadstat when Python has it).
 *
 * Run: npm run test:ui (builds first). Screenshots: npm run screenshots.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

/** A respondent's browser: no session cookie, phone-sized. */
async function respondent() {
  const ctx = await ui.browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.WEXMIRA_SHOTS ? 2 : 1 });
  return { ctx, page: await ctx.newPage() };
}

/** Answer the example survey as a user who would recommend it (path screener → loyalty → promoter → drivers). */
async function answerAsPromoter(p) {
  await p.getByRole("button", { name: "Start" }).click();
  await p.getByLabel("I use it day to day").check();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("radio", { name: "9", exact: true }).click();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("textbox").fill("Fast, friendly support – ඉක්මන් සේවාව");
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByRole("button", { name: "Submit" }).click();
  await p.getByRole("heading", { name: "Thank you!" }).waitFor();
}

test("respondent page: the emailed link fills hidden fields, saves each page, resumes after a reload, and counts as answered", { skip }, async () => {
  const ann = sink.messages.find((m) => m.to[0] === "ann@example.com");
  const token = /\/u\/([\w-]+)>/.exec(ann.headers["list-unsubscribe"])[1];
  const { ctx, page: p } = await respondent();
  try {
    await p.goto(`${ui.base}/s/cx-nps-2027q1?t=${token}`);
    await p.getByRole("heading", { name: "Tell us about your experience" }).waitFor();
    await ui.shot("respond-welcome", p);
    await p.getByRole("button", { name: "Start" }).click();
    await p.getByRole("button", { name: "Next" }).click();
    await p.getByRole("alert").waitFor();
    await p.getByLabel("I use it day to day").check();
    await p.getByRole("button", { name: "Next" }).click();
    await p.getByRole("radio", { name: "9", exact: true }).waitFor();
    // The first page was saved on the server as a partial response; a reload continues on the same page.
    const partial = await ui.inPage("POST", "/api/tools/list_responses", { surveyId: "cx-nps-2027q1", status: ["partial"] });
    assert.equal(partial.body.length, 1);
    assert.deepEqual(partial.body[0].hidden, { customer_id: "C-101", segment: "smb" });
    await p.reload();
    await p.getByRole("radio", { name: "9", exact: true }).click();
    await ui.shot("respond-page", p);
    await p.getByRole("button", { name: "Next" }).click();
    await p.getByRole("textbox").fill("Fast, friendly support – ඉක්මන් සේවාව");
    await p.getByRole("button", { name: "Next" }).click();
    await p.getByRole("button", { name: "Submit" }).click();
    await p.getByRole("heading", { name: "Thank you!" }).waitFor();
    await ui.shot("respond-thanks", p);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, "fits a phone");
  } finally {
    await ctx.close();
  }
  const done = await ui.inPage("POST", "/api/tools/list_responses", { surveyId: "cx-nps-2027q1" });
  assert.equal(done.body.length, 1, "the partial became the complete response");
  assert.equal(done.body[0].answers.promoter_why, "Fast, friendly support – ඉක්මන් සේවාව");
  const camp = (await ui.inPage("POST", "/api/tools/list_campaigns", {})).body[0];
  assert.equal(camp.stats.responded, 1);
});

test("Collect tab: status, link with hidden fields, personal links, invitation-only and one response per person", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/collect`);
  await page.getByText("Taking responses").waitFor();
  await page.getByText("1 complete").waitFor();
  assert.equal(await page.getByLabel("Survey link").inputValue(), `${base}/s/cx-nps-2027q1`);
  await page.getByText("Add hidden-field values or a language to the link").click();
  await page.getByLabel("Hidden field segment").fill("partner");
  await page.waitForFunction((b) => document.querySelector("input[aria-label='Survey link']").value === `${b}/s/cx-nps-2027q1?segment=partner`, base);
  assert.match(await page.getByLabel("Embed code").inputValue(), /<iframe src=".*\?segment=partner"/);

  await page.getByLabel("List for personal links").selectOption({ label: "Q1 customers (5)" });
  await page.getByRole("button", { name: "Create links for this list" }).click();
  await page.getByText("5 personal links created.").waitFor();
  await page.getByText("5 links, 0 answered").waitFor();

  await page.getByLabel("Identification").selectOption("required");
  await page.getByLabel("One response per invitation link").check();
  await page.getByRole("button", { name: "Save settings" }).click();
  await page.getByText("Collection settings saved. They apply at once.").waitFor();
  await ui.shot("collect");

  const chandi = (await ui.inPage("POST", "/api/tools/list_personal_links", { surveyId: "cx-nps-2027q1" })).body.links.find((l) => l.email === "chandi@example.com");
  const { ctx, page: p } = await respondent();
  try {
    await p.goto(`${base}/s/cx-nps-2027q1`);
    await p.getByRole("heading", { name: "This survey is by invitation" }).waitFor();
    await p.goto(chandi.link.replace(/^https?:\/\/[^/]+/, base));
    await answerAsPromoter(p);
    await p.goto(chandi.link.replace(/^https?:\/\/[^/]+/, base));
    await p.getByRole("heading", { name: "You have already answered this survey. Thank you!" }).waitFor();
  } finally {
    await ctx.close();
  }
  await page.reload();
  await page.getByText("5 links, 1 answered").waitFor();
  const r = (await ui.inPage("POST", "/api/tools/list_responses", { surveyId: "cx-nps-2027q1" })).body.at(-1);
  assert.equal(r.hidden.customer_id, "C-103", "the personal link filled the contact's hidden fields");

  // A response limit that is already reached closes the link with a clear message.
  await page.getByLabel("Identification").selectOption("anonymous");
  await page.getByLabel("Response limit").fill("2");
  await page.getByRole("button", { name: "Save settings" }).click();
  await page.getByText("Not taking responses").waitFor();
  await page.getByText(/response limit \(2\) is reached/).waitFor();
  const { ctx: c2, page: p2 } = await respondent();
  try {
    await p2.goto(`${base}/s/cx-nps-2027q1`);
    await p2.getByRole("heading", { name: "This survey is closed" }).waitFor();
  } finally {
    await c2.close();
  }
  await page.getByLabel("Response limit").fill("");
  await page.getByLabel("One response per invitation link").uncheck();
  await page.getByRole("button", { name: "Save settings" }).click();
  await page.getByText("Taking responses").waitFor();
});

test("Export tab: pick questions and options, preview and codebook, download CSV, Excel and SPSS files that read back correctly", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/export`);
  await page.getByText(/^2 responses · \d+ columns$/).waitFor();
  await page.getByRole("table", { name: "Export preview" }).waitFor();
  await page.getByLabel("All questions").uncheck();
  const picks = page.getByLabel("Questions to export").locator("input");
  for (let i = 0; i < (await picks.count()); i++) await picks.nth(i).uncheck();
  await page.getByLabel("Questions to export").getByText("nps", { exact: true }).click();
  await page.getByLabel("Questions to export").getByText("role", { exact: true }).click();
  await page.getByLabel(/Response ID, status/).uncheck();
  await page.getByLabel(/Answer labels instead of codes/).check();
  await page.getByLabel(/Question text as the header row/).check();
  await page.getByText("2 responses · 5 columns").waitFor(); // customer_id, segment, role, nps, var_detractor_score
  await page.getByText("Codebook").click();
  await page.getByRole("table", { name: "Codebook" }).getByText("var_detractor_score").waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await ui.shot("export");

  const download = async (name) => {
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name }).click()]);
    return readFileSync(await dl.path());
  };
  const csv = (await download("Download CSV")).toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
  assert.equal(csv.length, 3);
  assert.match(csv[0], /How likely/);
  assert.match(csv[1], /I use it day to day/, "labels instead of codes");

  await page.getByLabel("Excel").check();
  const xlsx = await download("Download Excel");
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsx);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["Responses", "Variables", "Value labels"]);
  assert.equal(wb.getWorksheet("Responses").rowCount, 3);

  await page.getByLabel("SPSS").check();
  const sav = await download("Download SPSS");
  assert.equal(sav.subarray(0, 4).toString(), "$FL2");
  const file = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "placeholders", ".export-check.sav");
  writeFileSync(file, sav);
  try {
    const py = spawnSync("python", ["-I", "-X", "utf8", "-c", "import json,sys,pyreadstat as p; d,m=p.read_sav(sys.argv[1], output_format='dict'); print(json.dumps({'cols': m.column_names, 'rows': m.number_rows, 'labels': m.variable_value_labels.get('role')}, ensure_ascii=False))", file], { encoding: "utf8" });
    if (py.status === 0) {
      const info = JSON.parse(py.stdout);
      assert.deepEqual(info.cols, ["customer_id", "segment", "role", "nps", "var_detractor_score"]);
      assert.equal(info.rows, 2);
      assert.ok(Object.values(info.labels).includes("I use it day to day"), "value labels in the .sav");
    } else console.log("[export test] pyreadstat not available, skipped reading the .sav back:", py.stderr?.slice(0, 200));
  } finally {
    rmSync(file, { force: true });
  }
});
