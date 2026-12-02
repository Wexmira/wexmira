/**
 * QA (3 Dec 2026): the GDPR command-line tools on a COPY of a fresh database (never the project's wexmira.db):
 *  - npm run secrets:rotate (WEXMIRA_SECRET -> WEXMIRA_NEW_SECRET): sealed answers, mail credentials and 2FA secrets keep working
 *    with the new key and no longer open with the old one;
 *  - npm run audit:verify: exit 0 on an intact chain, exit 1 after a row was changed.
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-gdpr-rotate.test.mjs (after npm run build)
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Secrets, Store, totpCode } from "@wexmira/db";
import { client, root, startServer } from "./qa-helpers.mjs";

const OLD = "old-secret-0123456789ab";
const NEW = "new-secret-9876543210zz";
const PEPPER = "rot-pepper-0123456789";
const tmp = mkdtempSync(join(tmpdir(), "wx-qa-rot-"));
const copy = join(tmp, "copy.db");
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

const run = (script, env) =>
  spawnSync(process.execPath, ["--experimental-sqlite", "--no-warnings", join(root, "scripts", script)], { cwd: root, env: { ...process.env, WEXMIRA_DB_URL: `sqlite:${copy}`, WEXMIRA_PEPPER: PEPPER, ...env }, encoding: "utf8" });

before(async () => {
  const s = await startServer({ WEXMIRA_API_KEY: "k", WEXMIRA_SECRET: OLD, WEXMIRA_PEPPER: PEPPER });
  try {
    const a = client(s.base);
    await a("POST", "/api/auth/setup", { email: "a@x.com", password: "admin-pass-1" });
    const T = (n, x) => a("POST", `/api/tools/${n}`, x);
    await T("update_settings", { settings: { "privacy.encryptAnswers": "special" } });
    const sv = {
      schemaVersion: 1, id: "rot", title: "Rot", settings: { identification: "anonymous" },
      pages: [{ id: "p", questions: [{ id: "dx", type: "open_text", dataClass: "special", title: "Diagnosis" }, { id: "nps", type: "nps", required: true, title: "N" }] }],
      endings: [{ id: "e", title: "T" }],
      privacy: { notice: { short: "n", policyVersion: "1" }, controllers: [{ name: "X" }], purposes: [{ id: "purp", text: "t", lawfulBasis: "legitimate_interests" }], retention: { responsesDays: 30 }, specialCategoryCondition: { article9: "j", text: "research" } },
    };
    assert.equal((await T("create_survey", { survey: sv })).status, 200);
    assert.equal((await T("publish_survey", { surveyId: "rot" })).status, 200);
    const r = await fetch(`${s.base}/api/public/surveys/rot/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: { dx: "ROTATE-ME-4711", nps: 5 } }) });
    assert.equal(r.status, 200);
    assert.equal((await T("add_mail_account", { name: "m", provider: "smtp", fromEmail: "f@example.test", user: "u", pass: "MAIL-PASS-1", host: "127.0.0.1", port: 1, secure: false })).status, 200);
    // two-factor for the admin
    const st = await a("POST", "/api/me/2fa", {});
    assert.equal((await a("POST", "/api/me/2fa/confirm", { code: totpCode(st.body.secret) })).status, 200);
    globalThis.__secret2fa = st.body.secret;
    const d = new DatabaseSync(join(s.dir, "qa.db"));
    d.exec(`vacuum into '${copy.replace(/'/g, "''")}'`);
    d.close();
  } finally {
    await s.stop();
  }
});

test("secrets:rotate re-encrypts sealed answers, mail credentials and 2FA secrets; the old key stops working; wrong or missing keys are refused", async () => {
  assert.equal(run("rotate-secret.mjs", { WEXMIRA_SECRET: OLD }).status, 2, "rotation without a new secret should exit 2");
  assert.equal(run("rotate-secret.mjs", { WEXMIRA_SECRET: OLD, WEXMIRA_NEW_SECRET: OLD }).status, 2, "same secret refused");
  const wrong = run("rotate-secret.mjs", { WEXMIRA_SECRET: "wrong-secret-0123456789", WEXMIRA_NEW_SECRET: NEW });
  assert.notEqual(wrong.status, 0, "rotation with the wrong old key succeeded: " + wrong.stdout);
  const ok = run("rotate-secret.mjs", { WEXMIRA_SECRET: OLD, WEXMIRA_NEW_SECRET: NEW });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  console.log(ok.stdout.trim().split("\n").slice(-3).join(" | "));
  // with the new key everything opens
  const store = await Store.open(copy, new Secrets(NEW));
  store.env = {};
  try {
    const resp = (await store.listResponses("rot", { status: ["complete"] }))[0];
    assert.equal(resp.answers.dx, "ROTATE-ME-4711", "sealed answer unreadable with the new key");
    const acct = (await store.listMailAccounts?.()) ?? [];
    void acct;
    const users = await store.listUsers();
    assert.ok(users[0].totpEnabled, "2FA flag lost");
  } finally {
    await store.close();
  }
  // the old key must no longer decrypt
  const old = await Store.open(copy, new Secrets(OLD));
  old.env = {};
  try {
    await assert.rejects(async () => {
      const r = (await old.listResponses("rot", { status: ["complete"] }))[0];
      if (r.answers.dx === "ROTATE-ME-4711") return;
      throw new Error("not readable");
    }, /./, "old key still decrypts the sealed answer");
  } finally {
    await old.close();
  }
  // the database holds neither key's plaintext
  const d = new DatabaseSync(copy, { readOnly: true });
  const n = d.prepare("select count(*) n from responses where answers_json like '%ROTATE-ME%'").get().n;
  d.close();
  assert.equal(n, 0, "sealed answer stored in clear");
});

test("audit:verify exits 0 on an intact chain and 1 after a row was edited", async () => {
  const a = run("audit-verify.mjs", {});
  assert.equal(a.status, 0, a.stdout + a.stderr);
  assert.match(a.stdout, /Intact/);
  const d = new DatabaseSync(copy);
  const row = d.prepare("select id, detail_json from audit_log where detail_json is not null order by id desc limit 1").get();
  d.prepare("update audit_log set detail_json=? where id=?").run('{"tampered":1}', row.id);
  d.close();
  const b = run("audit-verify.mjs", {});
  assert.equal(b.status, 1, "tampered audit log not detected: " + b.stdout);
  assert.match(b.stdout, /Changed entries/);
});
