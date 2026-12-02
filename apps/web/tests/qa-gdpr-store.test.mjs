/**
 * QA (3 Dec 2026): GDPR store paths that the product tests cover on SQLite only.
 *  1. The same erasure / finder / restriction / retention / ledger scenario on every engine named in WEXMIRA_TEST_DB_URLS
 *     ("name=url" pairs, e.g. from npm run test:engines; needs Docker, skipped here) and always on SQLite, including the
 *     respondent self-service path (a person without a contact: empty id lists).
 *  2. A static check of the empty-list sentinel ("\u0000none") the privacy code binds as a SQL parameter: PostgreSQL rejects
 *     NUL characters in text parameters (error 22021), so erasing / finding a person without contacts would fail there.
 *  3. The daily job (retention once a day, scheduled backup, rotation, ledger replay) with an injected clock.
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-gdpr-store.test.mjs (after npm run build)
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Secrets, Store, createSubjectRequest, dailyPrivacyJob, eraseSubject, findSubjectData, listBackups, replayErasureLedger, restrictSubject, runRetention, withdrawConsent, writeBackupFile } from "@wexmira/db";
import { Survey } from "@wexmira/schema";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "wx-qa-store-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const secrets = new Secrets("qa-secret-0123456789");
const DAY = 86_400_000;

const survey = (id) =>
  Survey.parse({
    schemaVersion: 1,
    id,
    title: "Clinic",
    settings: { identification: "optional" },
    pages: [{ id: "p1", questions: [{ id: "mail", type: "open_text", inputType: "email", title: "Email" }, { id: "nps", type: "nps", required: true, title: "Recommend?" }] }],
    endings: [{ id: "e", title: "Thanks" }],
    privacy: {
      notice: { short: "We use your answers to improve care.", policyVersion: "1" },
      controllers: [{ name: "Acme" }],
      purposes: [{ id: "care", text: "Care", lawfulBasis: "consent" }],
      consent: { items: [{ id: "c1", label: "OK", purposeId: "care", required: true }] },
      collection: { ip: "full", userAgent: true },
      retention: { responsesDays: 30, partialsDays: 7 },
    },
  });

const engines = [["sqlite", null], ...(process.env.WEXMIRA_TEST_DB_URLS ?? "").split(/\s+/).filter(Boolean).map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)])];
if (engines.length === 1) test("server engines (set WEXMIRA_TEST_DB_URLS to run the privacy scenario on PostgreSQL/MySQL/SQL Server)", { skip: "no server engines configured (Docker is not used by QA)" }, () => {});

for (const [name, url] of engines) {
  test(`${name}: finder, restriction, withdrawal, erasure (with and without a contact), retention, ledger replay`, async () => {
    let store;
    if (url) {
      const t = await import(pathToDist("packages/db/dist/testing.js"));
      await t.ensureDatabase(url);
      await t.dropAll(url);
      store = await t.freshServerStore(url);
    } else store = await Store.open(join(tmp, `${name}.db`), secrets);
    store.env = {};
    try {
      await store.createSurvey(survey("s1"));
      await store.publish("s1");
      const email = "kim.unique-91b2@example.org";
      const contact = await store.upsertContact({ email, name: "Kim", consentSource: "signup" });
      const list = await store.createList("panel");
      await store.addToList(list, [contact]);
      await store.createLinks("s1", list);
      await store.enqueueEmail({ toEmail: email, contactId: contact, subject: "Hi Kim", bodyHtml: "<p>Kim</p>", sendAt: "2020-01-01T00:00:00.000Z" });
      const withContact = await store.submitResponse("s1", { answers: { mail: email, nps: 9 }, consents: { c1: true } }, { contactId: contact, ip: "203.0.113.5", userAgent: "UA" });
      // a respondent with no contact and no email: only the response id is known (empty contact / email lists in every query)
      const loner = await store.submitResponse("s1", { answers: { nps: 4 }, consents: { c1: true } });
      const loner2 = await store.submitResponse("s1", { answers: { nps: 5 }, consents: { c1: true } });
      const req = await createSubjectRequest(store, { type: "erasure", email });
      assert.ok(req.id);
      const f = await findSubjectData(store, { email });
      assert.equal(f.contacts.length, 1);
      assert.equal(f.responses.length, 1);
      const fr = await findSubjectData(store, { responseId: loner.response.id });
      assert.equal(fr.responses.length, 1, "finder by response id alone (no contact, no email)");
      assert.equal((await restrictSubject(store, { responseId: loner.response.id }, true)).responses, 1);
      assert.equal((await restrictSubject(store, { responseId: loner.response.id }, false)).responses, 1);
      const w = await withdrawConsent(store, { responseId: loner2.response.id, narrow: true }, { channel: "receipt", actor: "respondent" });
      assert.ok(w);
      // respondent self-service delete: narrow erasure of a person who has no contact
      const out = await eraseSubject(store, { responseId: loner.response.id, narrow: true }, { actor: "respondent" });
      assert.equal(out.responses, 1);
      assert.equal(await store.getResponse(loner.response.id), null);
      // erase the person with contact, email queue and links
      const out2 = await eraseSubject(store, { email }, { actor: "qa" });
      assert.deepEqual([out2.responses, out2.contacts, out2.emails, out2.links], [1, 1, 1, 1]);
      const gone = await findSubjectData(store, { email });
      assert.deepEqual([gone.contacts.length, gone.responses.length, gone.emails.length, gone.personalLinks.length], [0, 0, 0, 0]);
      assert.ok(gone.suppressed.some((x) => x.hashed), "keyed hash of the erased address missing");
      // old data + retention
      const old = await store.submitResponse("s1", { answers: { nps: 2 }, consents: { c1: true } });
      await store.db.updateTable("responses").set({ started_at: new Date(Date.now() - 60 * DAY).toISOString(), updated_at: new Date(Date.now() - 60 * DAY).toISOString(), completed_at: new Date(Date.now() - 60 * DAY).toISOString(), ip: "203.0.113.9" }).where("id", "=", old.response.id).execute();
      const dry = await runRetention(store, { dryRun: true });
      assert.equal(dry.items.find((i) => i.key === "responses_deleted")?.count, 1);
      assert.ok(await store.getResponse(old.response.id));
      await runRetention(store, {});
      assert.equal(await store.getResponse(old.response.id), null);
      // ledger replay on an emptied-list database must not throw
      const r = await replayErasureLedger(store);
      assert.equal(typeof r.responses, "number");
    } finally {
      await store.close();
    }
  });
}
const pathToDist = (rel) => new URL(`file:///${join(root, rel).replace(/\\/g, "/")}`).href;

test("static: the privacy code binds a NUL character as the 'empty list' sentinel, which PostgreSQL rejects (invalid byte sequence 0x00)", () => {
  const files = ["packages/db/src/privacy.ts", "packages/db/src/retention.ts"].map((f) => [f, readFileSync(join(root, f), "utf8")]);
  const hits = files.filter(([, t]) => /\\u0000none/.test(t)).map(([f]) => f);
  console.log("NUL sentinel found in:", hits.join(", ") || "(none)");
  if (hits.length) console.log("BUG G-PG-NUL: " + hits.join(", ") + " bind '\\u0000none' for empty IN (...) lists; PostgreSQL text cannot hold NUL, so erase/find/restrict/retention calls whose id list is empty fail there (unverified at runtime: no PostgreSQL server without Docker).");
  assert.deepEqual(hits, [], "NUL sentinel used as a SQL parameter");
});

test("daily job: retention at most once a day; scheduled backup once a day; rotation by retention days deletes older backups and the manifest follows; DSR reply date", async () => {
  const store = await Store.open(join(tmp, "daily.db"), secrets);
  store.env = {};
  const dir = join(tmp, "bk");
  try {
    await store.updateSettings({ "privacy.backupDir": dir, "privacy.backupAuto": true, "privacy.backupRetentionDays": 2 });
    await store.createSurvey(survey("d1"));
    await store.publish("d1");
    const r = await store.submitResponse("d1", { answers: { nps: 5 }, consents: { c1: true } });
    await store.db.updateTable("responses").set({ completed_at: new Date(Date.now() - 90 * DAY).toISOString(), started_at: new Date(Date.now() - 90 * DAY).toISOString() }).where("id", "=", r.response.id).execute();
    const t0 = new Date();
    const j1 = await dailyPrivacyJob(store, t0);
    assert.equal(j1.retention?.total, 1, "retention did not run the first time");
    assert.ok(j1.backup && j1.backup.endsWith(".json.enc"), "no encrypted scheduled backup: " + j1.backup);
    const j2 = await dailyPrivacyJob(store, new Date(t0.getTime() + 3_600_000));
    assert.equal(j2.retention, null, "retention ran twice within a day");
    assert.equal(j2.backup, null, "second backup within a day");
    // three days later: new backup, the first one is older than 2 days and must be rotated away
    const j3 = await dailyPrivacyJob(store, new Date(t0.getTime() + 3 * DAY));
    assert.ok(j3.retention !== null);
    assert.ok(j3.backup);
    const names = readdirSync(dir).filter((f) => f.endsWith(".enc"));
    assert.ok(!names.includes(j1.backup), "old backup not rotated away: " + names.join());
    assert.ok(names.includes(j3.backup));
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).backups.map((b) => b.name);
    assert.ok(!manifest.includes(j1.backup) && manifest.includes(j3.backup), "manifest out of sync: " + manifest.join());
    const lb = await listBackups(store);
    assert.ok(lb.erasedGoneFromBackupsBy);
    // backups are encrypted: the file has no readable survey id
    const raw = readFileSync(join(dir, j3.backup));
    assert.ok(!raw.includes(Buffer.from('"survey_id"')) && !raw.includes(Buffer.from("Clinic")));
    // a manually written plain backup when encryption is off
    await store.updateSettings({ "privacy.backupEncrypt": false });
    const plain = await writeBackupFile(store, { dir, at: new Date(t0.getTime() + 3 * DAY + 1000) });
    assert.ok(!plain.encrypted && plain.name.endsWith(".json"));
    // a file the manifest does not know is rotated by its modification time
    const stray = join(dir, "wexmira-backup-2020-01-01T00-00-00-000Z.json");
    writeFileSync(stray, "{}");
    utimesSync(stray, new Date(t0.getTime() - 30 * DAY), new Date(t0.getTime() - 30 * DAY));
    await writeBackupFile(store, { dir, at: new Date(t0.getTime() + 3 * DAY + 2000) });
    assert.ok(!existsSync(stray), "stray old backup file not rotated");
  } finally {
    await store.close();
  }
});
