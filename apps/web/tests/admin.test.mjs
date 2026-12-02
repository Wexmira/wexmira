/**
 * UI test for the admin dashboard: overview numbers, general settings
 * (name and brand colour applied at once), security rules, write-only
 * secrets, the database page (connection test, copy to another database,
 * backup download, restore), the email queue (pause all sending), API keys
 * and MCP tokens, the audit log, system health, and that editors can't get in.
 *
 * Run: npm run test:ui (builds first). Screenshots with npm run screenshots.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "wx-admin-ui-"));
let ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ WEXMIRA_SECRET: "ui-admin-secret-0123456", WEXMIRA_BACKUP_DIR: join(work, "backups") });
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: "cx-nps-2027q1" })).status, 200);
  for (const nps of [10, 9, 3]) await ui.inPage("POST", "/api/public/surveys/cx-nps-2027q1/responses", { answers: { role: "buyer", nps, ...(nps >= 9 ? { promoter_why: "fast" } : { detractor_why: ["price"] }) } });
  assert.equal((await ui.inPage("POST", "/api/users", { email: "ed@example.com", password: "editor-pass-1", role: "editor" })).status, 201);
});
after(async () => {
  await ui?.stop();
  rmSync(work, { recursive: true, force: true });
});

test("overview: key numbers, completes per day, top surveys, activity, system", { skip }, async () => {
  const { page } = ui;
  await page.getByRole("link", { name: "Admin", exact: true }).click();
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  const kpis = page.getByRole("region", { name: "Key numbers" }).or(page.getByLabel("Key numbers"));
  await kpis.getByText("Completed responses").waitFor();
  assert.match(await page.locator(".kpi", { hasText: "Completed responses" }).locator(".kpi-value").innerText(), /^3$/);
  await page.getByRole("img", { name: /^Completes per day: .*3$/ }).waitFor();
  await page.getByRole("region", { name: "Top surveys" }).getByRole("link", { name: "How are we doing?" }).waitFor();
  await page.getByRole("region", { name: "Recent activity" }).getByText(/publish survey/).waitFor();
  await page.getByRole("region", { name: "System" }).getByText("✓ up to date").waitFor();
  await ui.shot("admin-overview");
});

test("general settings apply at once; env-set values are read-only; secrets are write-only", { skip }, async () => {
  const { page } = ui;
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "General" }).click();
  await page.getByLabel("Instance name", { exact: true }).fill("CX Lab");
  await page.getByLabel("Brand colour", { exact: true }).fill("#0b7a75");
  await page.getByLabel("Time zone", { exact: true }).selectOption("Asia/Colombo");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved.", { exact: true }).waitFor();
  await page.locator(".sidebar .brand", { hasText: "CX Lab" }).waitFor();
  const brand = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--brand").trim());
  assert.equal(brand, "#0b7a75");
  await page.getByText("set by WEXMIRA_BASE_URL").waitFor();
  assert.equal(await page.getByLabel("Base URL", { exact: true }).isDisabled(), true);
  await page.getByRole("button", { name: "reset to default" }).first().waitFor();
  await ui.shot("admin-general");

  // Secrets: write-only, never shown.
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Email" }).click();
  const bounce = page.getByRole("form", { name: "Bounces and unsubscribes" });
  await bounce.getByLabel("Bounce webhook secret", { exact: true }).fill("very-secret-hook");
  await bounce.getByRole("button", { name: "Save", exact: true }).click();
  await bounce.getByText("Saved.").waitFor();
  assert.equal(await bounce.getByLabel("Bounce webhook secret", { exact: true }).inputValue(), "");
  assert.match(await bounce.getByLabel("Bounce webhook secret", { exact: true }).getAttribute("placeholder"), /set; type to replace/);
  const all = await ui.inPage("GET", "/api/admin/settings");
  assert.ok(!JSON.stringify(all.body).includes("very-secret-hook"));
});

test("security: password rules from the settings", { skip }, async () => {
  const { page } = ui;
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Security" }).click();
  await page.getByLabel("Minimum password length", { exact: true }).fill("12");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved.", { exact: true }).waitFor();
  const r = await ui.inPage("POST", "/api/users", { email: "short@example.com", password: "elevenchars", role: "viewer" });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /at least 12/);
  // The browser refuses values outside min/max before anything is sent (the server checks again).
  await page.getByLabel("Minimum password length", { exact: true }).fill("7");
  assert.equal(await page.getByLabel("Minimum password length", { exact: true }).evaluate((e) => e.validity.rangeUnderflow), true);
  await page.getByRole("button", { name: "reset to default" }).click();
  await page.getByText("Minimum password length: back to the default.").waitFor();
});

test("email: queue with filters, pause all sending", { skip }, async () => {
  const { page } = ui;
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Email" }).click();
  const queue = page.getByRole("region", { name: "Email queue" });
  await queue.getByRole("button", { name: "Pause all sending" }).click();
  await queue.getByText("All sending paused; emails wait in the queue.").waitFor();
  await queue.getByText("sending paused", { exact: true }).waitFor();
  await queue.getByText("all", { exact: true }).click();
  await queue.getByText("The queue is empty.").waitFor();
  await ui.shot("admin-email");
  await queue.getByRole("button", { name: "Resume sending" }).click();
  await queue.getByText("Sending resumed.").waitFor();
});

test("API keys and MCP tokens: create (shown once with the MCP config), revoke", { skip }, async () => {
  const { page } = ui;
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "API keys & MCP" }).click();
  await page.getByLabel("Token name").fill("Claude Code on Dinuka's laptop");
  await page.getByLabel("Token role").selectOption("editor");
  await page.getByRole("button", { name: "Create" }).click();
  const created = page.getByRole("region", { name: "New token" });
  const token = await created.getByLabel("New token value").inputValue();
  assert.match(token, /^wxm_/);
  await created.getByText(/claude mcp add --transport http wexmira/).waitFor();
  await ui.shot("admin-tokens");
  // The token works for MCP over HTTP.
  const r = await page.evaluate(async (t) => {
    const res = await fetch("/mcp", { method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ui-test", version: "1" } } }) });
    return { status: res.status, body: await res.json() };
  }, token);
  assert.equal(r.status, 200);
  assert.equal(r.body.result.serverInfo.name, "wexmira");
  await created.getByRole("button", { name: "Done" }).click();
  const row = page.getByRole("table", { name: "Tokens" }).getByRole("row", { name: /Claude Code on Dinuka's laptop/ });
  await row.getByRole("button", { name: "Revoke" }).click();
  await page.getByText("Revoked “Claude Code on Dinuka's laptop”.").waitFor();
  assert.equal(await page.getByRole("table", { name: "Tokens" }).getByRole("row", { name: /Claude Code/ }).count(), 0);
});

test("audit log filters, system health", { skip }, async () => {
  const { page } = ui;
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Audit log" }).click();
  await page.getByLabel("Action").selectOption("update_settings");
  await page.getByRole("table", { name: "Audit log" }).getByRole("row").nth(1).waitFor();
  const actions = await page.getByRole("table", { name: "Audit log" }).locator("tbody tr td:nth-child(3)").allInnerTexts();
  assert.ok(actions.length >= 3 && actions.every((a) => a === "update settings"), actions.join());
  await page.getByRole("button", { name: "Details" }).first().click();
  assert.match(await page.getByRole("table", { name: "Audit log" }).locator("pre").innerText(), /security\.passwordMinLength|general\.name|email\./);
  await ui.shot("admin-audit");

  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "System health" }).click();
  await page.getByRole("region", { name: "Database" }).getByText("all 8 applied").waitFor();
  await page.getByRole("region", { name: "Application" }).getByText(/set \(mail accounts on\)/).waitFor();
  await ui.shot("admin-health");
});

test("database: test a connection, copy all data into it, backup and restore", { skip }, async () => {
  const { page } = ui;
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Database" }).click();
  const current = page.getByRole("region", { name: "Current database" });
  await current.getByText("✓ up to date").waitFor();
  await current.getByRole("cell", { name: /Settings, version history/ }).waitFor();

  const form = page.getByRole("form", { name: "Connection settings" });
  await form.getByLabel("Engine").selectOption("sqlite");
  await form.getByLabel("File path").fill(join(work, "moved.db"));
  await form.getByRole("button", { name: "Test connection" }).click();
  await form.getByRole("status", { name: "Connection result" }).getByText(/empty: ready for a copy/).waitFor();
  await form.getByRole("button", { name: "Copy all data to this database" }).click();
  const result = page.getByRole("region", { name: "Copy result" });
  await result.getByText(/responses 3/).waitFor();
  await result.getByText(/WEXMIRA_DB_URL=sqlite:/).waitFor();
  await ui.shot("admin-database");

  // A failing server connection: the error, never the password.
  await form.getByLabel("Engine").selectOption("postgres");
  await form.getByLabel("Host").fill("127.0.0.1");
  await form.getByLabel("Port").fill("1");
  await form.getByLabel("User").fill("wx");
  await form.getByLabel("Password").fill("pw-never-shown");
  await form.getByRole("button", { name: "Test connection" }).click();
  const fail = form.getByRole("status", { name: "Connection result" });
  await fail.getByText(/✗/).waitFor();
  assert.ok(!(await fail.innerText()).includes("pw-never-shown"));

  // Backup download, then a restore from it (a survey made afterwards disappears, everyone signs in again).
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download backup" }).click()]);
  const file = join(work, "backup.json");
  await download.saveAs(file);
  const backup = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(backup.format, "wexmira-backup");
  assert.equal(backup.tables.responses.length, 3);
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { title: "Made after the backup" })).status, 200);
  writeFileSync(file, JSON.stringify(backup));
  page.removeAllListeners("dialog");
  page.on("dialog", (d) => void d.accept(d.type() === "prompt" ? "RESTORE" : undefined));
  await page.getByLabel("Backup file to restore").setInputFiles(file);
  await page.getByRole("heading", { name: "Sign in" }).waitFor({ timeout: 20_000 });
  page.removeAllListeners("dialog");
  page.on("dialog", (d) => void d.accept());
  await page.getByLabel("Email", { exact: true }).fill("dinuka@example.com");
  await page.getByLabel("Password", { exact: true }).fill("wexmira-admin-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Overview" }).or(page.getByRole("heading", { name: "Database" })).first().waitFor();
  const list = (await ui.inPage("GET", "/api/surveys")).body;
  assert.deepEqual(list.map((s) => s.title), ["How are we doing?"]);
});

test("editors have no Admin link and can't open admin pages", { skip }, async () => {
  const { page, base } = ui;
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email", { exact: true }).fill("ed@example.com");
  await page.getByLabel("Password", { exact: true }).fill("editor-pass-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Admin", exact: true }).count(), 0);
  await page.goto(`${base}/admin/database`);
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  assert.equal((await ui.inPage("GET", "/api/admin/settings")).status, 403);
});

test("no CSP console errors on page loads (QA: zod's eval probe logged one on every navigation)", { skip }, async () => {
  const { page, base } = ui;
  const errors = [];
  const onConsole = (m) => m.type() === "error" && errors.push(m.text());
  page.on("console", onConsole);
  try {
    for (const path of ["/", "/surveys/cx-nps-2027q1", "/s/cx-nps-2027q1"]) {
      await page.goto(base + path);
      await page.waitForLoadState("networkidle");
    }
  } finally {
    page.off("console", onConsole);
  }
  assert.deepEqual(errors.filter((t) => /script-src|Content Security Policy|unsafe-eval/i.test(t)), []);
});
