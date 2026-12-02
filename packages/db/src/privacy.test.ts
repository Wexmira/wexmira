/**
 * GDPR features on the Store: consent records, strict anonymous mode, IP truncation, the publish check,
 * finding / exporting / erasing a person (with the ledger surviving a restore and the SQLite file scrubbed),
 * restriction, rectification, consent withdrawal, retention with a mocked clock, encrypted rotated backups,
 * the audit hash chain, deadlines, TOTP, campaign rules and encryption of answers at rest.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Survey } from "@wexmira/schema";
import { Secrets } from "./secrets.js";
import { Store } from "./store.js";
import { backupDatabase, restoreDatabase } from "./transfer.js";
import { addMonths, createSubjectRequest, eraseSubject, exportSubjectData, findSubjectData, listConsentRecords, rectifyContact, rectifyResponse, restrictSubject, subjectRequestStats, updateSubjectRequest, withdrawConsent } from "./privacy.js";
import { listBackups, readBackup, recordExportFile, runRetention, writeBackupFile } from "./retention.js";
import { breachNotice, complianceChecklist, dataFlows, generateRopa, listBreaches, logBreach, setSurveyAccess, surveyAccessChecker } from "./compliance.js";
import { base32Encode, checkSecondFactor, confirmTotp, beginTotp, totpCode, verifyTotp } from "./totp.js";

const dir = mkdtempSync(join(tmpdir(), "wx-gdpr-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const secrets = new Secrets("test-secret-0123456789");

const survey = (over: Record<string, unknown> = {}) =>
  Survey.parse({
    schemaVersion: 1,
    id: "gdpr",
    title: "Clinic feedback",
    settings: { identification: "optional" },
    hiddenFields: [{ id: "email" }],
    pages: [
      {
        id: "p1",
        questions: [
          { id: "mail", type: "open_text", inputType: "email", title: "Your email" },
          { id: "health", type: "boolean", title: "Any long-term illness?", dataClass: "special" },
          { id: "nps", type: "nps", title: "Recommend us?" },
          { id: "comments", type: "open_text", title: "Anything else?" },
        ],
      },
    ],
    privacy: {
      notice: { short: "Acme collects your answers to improve care. Kept 12 months.", policyVersion: "2026-12" },
      controllers: [{ name: "Acme Clinic", contact: "privacy@acme.example" }],
      purposes: [{ id: "care", text: "Improve care", lawfulBasis: "consent" }],
      consent: { items: [{ id: "c_care", label: "I agree my answers are used to improve care", purposeId: "care", required: true }, { id: "c_follow", label: "You may contact me" }] },
      specialCategoryCondition: { article9: "a", text: "Explicit consent" },
      collection: { ip: "truncated", userAgent: true },
      retention: { responsesDays: 365 },
    },
    ...over,
  });

async function open(name = ":memory:", withSecrets = true) {
  const store = await Store.open(name === ":memory:" ? name : join(dir, name), withSecrets ? secrets : undefined);
  store.env = {};
  return store;
}

test("consent: required items refused, decisions stored with notice hash and version; strict anonymous mode keeps no identifiers", async () => {
  const store = await open();
  await store.createSurvey(survey());
  await store.publish("gdpr");
  await assert.rejects(store.submitResponse("gdpr", { answers: { nps: 9 } }), /Consent is needed to take part: c_care/);
  const r = await store.submitResponse("gdpr", { answers: { mail: "Ana@Example.com", health: true, nps: 9 }, consents: { c_care: true, c_follow: false }, language: "en" }, { ip: "203.0.113.77", userAgent: "Mozilla/5.0 test", contactId: "c-1" });
  assert.ok(r.receipt?.startsWith("wxr_"));
  assert.equal(r.response!.ip, "203.0.113.0");
  assert.equal(r.response!.userAgent, "Mozilla/5.0 test");
  const recs = await listConsentRecords(store, { responseId: r.response!.id });
  assert.deepEqual(recs.records.map((x) => [x.itemId, x.granted, x.policyVersion, x.purposeId]).sort(), [["c_care", true, "2026-12", "care"], ["c_follow", false, "2026-12", null]]);
  assert.match(recs.records[0]!.noticeSha256!, /^[0-9a-f]{64}$/);
  assert.equal((await listConsentRecords(store, { email: "ana@example.com" })).total, 2);

  // Anonymous: same survey, identification anonymous: no contact, invite, IP or user agent stored.
  const { survey: draft } = await store.getDraft("gdpr");
  await store.saveDraft("gdpr", { ...draft, settings: { identification: "anonymous" } });
  await store.publish("gdpr");
  const anon = await store.submitResponse("gdpr", { answers: { nps: 7 }, consents: { c_care: true } }, { ip: "203.0.113.9", userAgent: "UA", contactId: "c-2", inviteId: "tok-2" });
  const row = await store.db.selectFrom("responses").selectAll().where("id", "=", anon.response!.id).executeTakeFirstOrThrow();
  assert.deepEqual([row.ip, row.user_agent, row.contact_id, row.invite_id, row.subject_hash], [null, null, null, null, null]);
  await store.close();
});

test("publish check: personal data without a notice is refused unless the instance setting says warn; day-level timestamps", async () => {
  const store = await open();
  const s = survey();
  const { privacy: _p, ...noPrivacy } = s;
  await store.createSurvey({ ...noPrivacy, id: "bare" } as Survey);
  await assert.rejects(store.publish("bare"), (e: Error & { details?: { path: string }[] }) => /privacy settings/.test(e.message) && !!e.details?.some((d) => d.path === "$.privacy.notice"));
  await store.updateSettings({ "privacy.publishCheck": "warn" });
  const p = await store.publish("bare");
  assert.ok(p.warnings.some((w) => w.path === "$.privacy.notice"));
  await store.updateSettings({ "privacy.publishCheck": null });
  await store.createSurvey(survey({ id: "days", privacy: { ...s.privacy, collection: { timestamps: "day" } } }));
  await store.publish("days");
  const r = await store.submitResponse("days", { answers: { nps: 5 }, consents: { c_care: true } });
  assert.match(r.response!.completedAt!, /T00:00:00\.000Z$/);
  await store.close();
});

test("find, export, rectify, restrict, withdraw and erase one person everywhere; the erasure survives restoring an older backup and the SQLite file no longer holds the email", async () => {
  const store = await open("erase.db");
  await store.createSurvey(survey());
  await store.publish("gdpr");
  const email = "zeynep.unique-7f3a@example.org";
  const contact = await store.upsertContact({ email, name: "Zeynep", consentSource: "signup" });
  const list = await store.createList("panel");
  await store.addToList(list, [contact]);
  await store.createLinks("gdpr", list);
  await store.enqueueEmail({ toEmail: email, contactId: contact, subject: "Invitation for Zeynep", bodyHtml: "<p>Hi Zeynep</p>", sendAt: "2020-01-01T00:00:00.000Z" });
  const r = await store.submitResponse("gdpr", { answers: { mail: email, nps: 10, comments: "Zeynep here" }, consents: { c_care: true } }, { contactId: contact });
  const other = await store.submitResponse("gdpr", { answers: { nps: 3 }, consents: { c_care: true } });
  await store.audit("web:admin@x", "note", email, { about: email });
  const exportFile = join(dir, "gdpr-export.csv");
  writeFileSync(exportFile, `${email},10\n`);
  await recordExportFile(store, { path: exportFile, surveyId: "gdpr", kind: "csv", personal: true });

  const req = await createSubjectRequest(store, { type: "access", email, receivedAt: "2027-01-31T10:00:00.000Z", verification: "replied from the address" }, "web:officer@x");
  assert.equal(req.dueAt, "2027-02-28T10:00:00.000Z");
  const found = await findSubjectData(store, { email: email.toUpperCase() });
  const at = Object.fromEntries(found.locations.map((l) => [l.place, l.count]));
  assert.deepEqual([at.contacts, at.responses, at["email queue"], at["personal links"], at["consent records"], at["contact lists"], at["privacy requests"], at["export files"]], [1, 1, 1, 1, 2, 1, 1, 1]);
  assert.ok(at["audit log entries"]! >= 1);
  // The response is also found by its id alone (and from it, the contact).
  assert.equal((await findSubjectData(store, { responseId: r.response!.id })).contacts[0]!.email, email);

  const copy = await exportSubjectData(store, { email });
  assert.equal(copy.data.format, "wexmira-subject-data");
  assert.equal(copy.data.responses[0]!.answers.find((a) => a.questionId === "nps")!.answer, 10);
  assert.match(copy.csv, /answer,[^,]+,gdpr,nps,Recommend us\?,10/);
  assert.match(copy.html, /Recommend us\?/);
  assert.equal(copy.data.information.surveys[0]!.purposes[0]!.lawfulBasis, "Consent (Art. 6(1)(a))");

  const fixed = await rectifyResponse(store, r.response!.id, { nps: 9 }, "Person said 9, not 10", "web:officer@x");
  assert.equal(fixed.answers.nps, 9);
  const log = await store.listAudit({ action: "rectify_response" });
  assert.deepEqual((log.entries[0]!.detail as { before: unknown }).before, { nps: 10 });
  await assert.rejects(rectifyResponse(store, r.response!.id, { nps: 9 }, ""), /reason/);
  await rectifyContact(store, contact, { name: "Zeynep K." }, "typo");

  assert.deepEqual(await restrictSubject(store, { email }, true), { responses: 1, contacts: 1 });
  assert.equal((await store.listResponses("gdpr", { status: ["complete"] })).length, 1, "restricted responses are left out");
  await restrictSubject(store, { email }, false);

  const before = await backupDatabase(store);
  const w = await withdrawConsent(store, { email }, { channel: "email" });
  assert.equal(w.withdrawn, 1);
  assert.ok(w.erasureRequest, "consent was the basis: an erasure request is opened");
  assert.equal((await store.getResponse(r.response!.id))!.restrictedAt !== null, true);

  const erased = await eraseSubject(store, { email }, { actor: "web:officer@x", requestId: w.erasureRequest! });
  assert.deepEqual([erased.responses, erased.contacts, erased.emails, erased.links, erased.suppressionsHashed, erased.exportFiles], [1, 1, 1, 1, 1, 1]);
  assert.ok(erased.auditRedacted >= 1);
  assert.equal(existsSync(exportFile), false, "the cached export is deleted");
  assert.equal((await findSubjectData(store, { email })).found, true, "only the keyed suppression remains");
  assert.deepEqual((await findSubjectData(store, { email })).suppressed.map((s) => [s.reason, s.hashed]), [["erasure", true]]);
  assert.equal(await store.isSuppressed(email), true, "never emailed again");
  assert.ok(await store.getResponse(other.response!.id), "other people's answers stay");

  // Restore the backup from before the erasure: the ledger removes the person again.
  const restored = await restoreDatabase(store, before);
  assert.equal(restored.erasuresReplayed.responses, 1);
  assert.equal(restored.erasuresReplayed.contacts, 1);
  assert.equal((await findSubjectData(store, { email })).responses.length, 0);
  assert.equal((await store.findContactByEmail(email)), null);
  await store.close();

  // Nothing readable is left in the database file (SQLite secure_delete + WAL checkpoint + VACUUM).
  const bytes = Buffer.concat(readdirSync(dir).filter((f) => f.startsWith("erase.db")).map((f) => readFileSync(join(dir, f))));
  assert.equal(bytes.includes(Buffer.from(email)), false);
  assert.equal(bytes.includes(Buffer.from("Zeynep")), false);
});

test("retention with a mocked clock: dry run, legal hold, partials, IP, mail bodies and export files", async () => {
  const store = await open();
  await store.createSurvey(survey());
  await store.createSurvey(survey({ id: "held", privacy: { ...survey().privacy, retention: { responsesDays: 1, legalHold: true } } }));
  await store.publish("gdpr");
  await store.publish("held");
  const done = await store.submitResponse("gdpr", { answers: { nps: 9 }, consents: { c_care: true } }, { ip: "198.51.100.4", contactId: "c-9" });
  const partial = await store.submitResponse("gdpr", { answers: { nps: 3 }, consents: { c_care: true }, finished: false });
  await store.submitResponse("held", { answers: { nps: 9 }, consents: { c_care: true } });
  await store.enqueueEmail({ toEmail: "x@example.com", subject: "s", bodyHtml: "<p>body</p>" });
  await store.db.updateTable("email_queue").set({ status: "sent" }).execute();
  const file = join(dir, "old-export.csv");
  writeFileSync(file, "x");
  await recordExportFile(store, { path: file, surveyId: "gdpr", kind: "csv" });

  const in40 = new Date(Date.now() + 40 * 86_400_000);
  const dry = await runRetention(store, { dryRun: true, at: in40 });
  const keys = Object.fromEntries(dry.items.map((i) => [`${i.key}${i.surveyId ? `:${i.surveyId}` : ""}`, i.count]));
  assert.deepEqual(keys, { "partials_deleted:gdpr": 1, ip_cleared: 1, mail_bodies_stripped: 1, export_files_deleted: 1 });
  assert.deepEqual(dry.heldSurveys, ["held"]);
  assert.ok(await store.getResponse(partial.response!.id), "a dry run changes nothing");

  await runRetention(store, { at: in40 });
  assert.equal(await store.getResponse(partial.response!.id), null);
  assert.equal((await store.getResponse(done.response!.id))!.ip, null);
  assert.equal(existsSync(file), false);
  assert.equal((await store.listQueue())[0]!.bodyHtml, "");
  // A year later the complete response goes too (the survey's own 365-day rule); the held survey keeps its answer.
  await runRetention(store, { at: new Date(Date.now() + 400 * 86_400_000) });
  assert.equal(await store.getResponse(done.response!.id), null);
  assert.equal((await store.listResponses("held")).length, 1);
  const runs = await store.db.selectFrom("retention_runs").selectAll().execute();
  assert.ok(runs.every((x) => !String(x.counts_json).includes("@")), "the purge log holds counts only");
  await store.close();
});

test("backups: encrypted, listed in the manifest, rotated, and readable only with the secret", async () => {
  const store = await open();
  const bdir = join(dir, "backups");
  await store.updateSettings({ "privacy.backupRetentionDays": 7 });
  const old = await writeBackupFile(store, { dir: bdir, at: new Date(Date.now() - 10 * 86_400_000) });
  const fresh = await writeBackupFile(store, { dir: bdir });
  assert.ok(fresh.encrypted && fresh.name.endsWith(".json.enc"));
  assert.deepEqual(fresh.rotated, [old.name]);
  const listing = await listBackups(store, { dir: bdir });
  assert.deepEqual(listing.files.map((f) => f.name), [fresh.name]);
  const raw = readFileSync(join(bdir, fresh.name), "utf8");
  assert.equal(raw.includes("survey_versions"), false, "no plain table data in the file");
  assert.equal(readBackup(raw, secrets).format, "wexmira-backup");
  assert.throws(() => readBackup(raw), /encrypted/);
  assert.throws(() => readBackup(raw, new Secrets("another-secret-0123456")), /WEXMIRA_SECRET differs/);
  await store.close();
});

test("audit log hash chain detects changed and deleted entries", async () => {
  const store = await open();
  for (let i = 0; i < 5; i++) await store.audit("web:a@x", "act", `t${i}`, { i });
  assert.deepEqual((await store.verifyAuditChain()).ok, true);
  const rows = await store.db.selectFrom("audit_log").select("id").orderBy("id").execute();
  await store.db.updateTable("audit_log").set({ target: "forged" }).where("id", "=", rows[1]!.id).execute();
  await store.db.deleteFrom("audit_log").where("id", "=", rows[3]!.id).execute();
  const v = await store.verifyAuditChain();
  assert.equal(v.ok, false);
  assert.deepEqual(v.altered, [Number(rows[1]!.id)]);
  assert.deepEqual(v.brokenLinks, [Number(rows[4]!.id)]);
  const types = await store.db.selectFrom("audit_log").select("actor_type").execute();
  assert.ok(types.every((t) => t.actor_type === "user"));
  await store.close();
});

test("requests: one calendar month, extension, refusal needs a reason, statistics", async () => {
  assert.equal(addMonths("2027-01-31T09:00:00.000Z", 1), "2027-02-28T09:00:00.000Z");
  assert.equal(addMonths("2027-03-15T09:00:00.000Z", 1), "2027-04-15T09:00:00.000Z");
  const store = await open();
  const r = await createSubjectRequest(store, { type: "erasure", email: "p@example.com", receivedAt: new Date(Date.now() - 40 * 86_400_000).toISOString() });
  assert.equal(r.overdue, true);
  await assert.rejects(updateSubjectRequest(store, r.id, { extendMonths: 2 }), /reason/);
  const ext = await updateSubjectRequest(store, r.id, { extendMonths: 2, extensionReason: "many systems" });
  assert.equal(ext.overdue, false);
  await assert.rejects(updateSubjectRequest(store, r.id, { status: "refused" }), /reason/);
  const c = await createSubjectRequest(store, { type: "complaint", email: "p@example.com" });
  assert.ok(Math.abs(Date.parse(c.dueAt) - Date.now() - 30 * 86_400_000) < 60_000);
  const stats = await subjectRequestStats(store);
  assert.deepEqual([stats.total, stats.open, stats.byType.erasure, stats.byType.complaint], [2, 2, 1, 1]);
  await store.close();
});

test("two-factor sign-in: RFC 6238 codes, enrolment, recovery codes used once", async () => {
  // RFC 6238 test vector (SHA-1, T = 59 s): 94287082 -> last 6 digits.
  const rfc = base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(totpCode(rfc, 59_000), "287082");
  assert.equal(verifyTotp(rfc, "287082", 59_000 + 30_000), true, "one step of drift is fine");
  assert.equal(verifyTotp(rfc, "287082", 59_000 + 120_000), false);
  const store = await open();
  const u = await store.createUser({ email: "a@example.com", role: "admin", password: "long-password-1" });
  const { secret, uri } = await beginTotp(store, u);
  assert.match(uri, /^otpauth:\/\/totp\/Wexmira:a%40example\.com\?secret=/);
  const stored = await store.db.selectFrom("users").select("totp_secret_enc").executeTakeFirstOrThrow();
  assert.ok(String(stored.totp_secret_enc).startsWith("enc:"), "kept encrypted");
  await assert.rejects(confirmTotp(store, u.id, "000000"), /not right/);
  const { recoveryCodes } = await confirmTotp(store, u.id, totpCode(secret));
  assert.equal(recoveryCodes.length, 10);
  assert.equal((await store.getUser(u.id)).totpEnabled, true);
  assert.equal(await checkSecondFactor(store, u.id, totpCode(secret)), true);
  assert.equal(await checkSecondFactor(store, u.id, recoveryCodes[0]!), true);
  assert.equal(await checkSecondFactor(store, u.id, recoveryCodes[0]!), false, "a recovery code works once");
  await store.close();
});

test("email rules: marketing needs consent or a soft opt-in, restricted contacts and erased people are skipped, reminders are capped", async () => {
  const store = await open();
  await store.createSurvey(survey());
  const list = await store.createList("all");
  const ids = [await store.upsertContact({ email: "yes@example.com", lawfulBasis: "consent" }), await store.upsertContact({ email: "li@example.com", lawfulBasis: "legitimate_interests" }), await store.upsertContact({ email: "gone@example.com" })];
  await store.addToList(list, ids);
  await eraseSubject(store, { email: "gone@example.com" });
  const again = await store.upsertContact({ email: "gone@example.com" }); // re-imported later
  await store.addToList(list, [again]);
  const acct = await store.addMailAccount({ name: "m", provider: "smtp", fromEmail: "s@example.com", config: { host: "localhost", user: "u", pass: "p" } });
  const mk = await store.createCampaign({ surveyId: "gdpr", listId: list, accountId: acct, subject: "Offer", bodyHtml: "{{survey_link}}", kind: "marketing" });
  const r = await store.enqueueCampaign(mk);
  assert.deepEqual([r.queued, r.skippedNoBasis, r.skippedSuppressed], [1, 1, 1]);
  const research = await store.createCampaign({ surveyId: "gdpr", listId: list, accountId: acct, subject: "Survey", bodyHtml: "{{survey_link}}" });
  assert.equal((await store.enqueueCampaign(research)).queued, 2, "research invitations reach both, never the erased address");
  await store.db.updateTable("email_queue").set({ status: "sent", sent_at: "2020-01-01T00:00:00.000Z" }).where("campaign_id", "=", research).execute();
  await store.updateSettings({ "email.maxReminders": 1 });
  assert.equal(await store.enqueueReminders(research, 1), 2);
  await store.db.updateTable("email_queue").set({ created_at: "2020-01-02T00:00:00.000Z" }).where("kind", "=", "reminder").execute();
  assert.equal(await store.enqueueReminders(research, 1), 0, "capped at one reminder each");
  await store.close();
});

test("encryption at rest: special answers sealed with the secret, unreadable without it; per-survey access lists", async () => {
  const path = "sealed.db";
  const store = await open(path);
  await store.updateSettings({ "privacy.encryptAnswers": "special" });
  await store.createSurvey(survey());
  await store.publish("gdpr");
  const r = await store.submitResponse("gdpr", { answers: { health: true, nps: 8 }, consents: { c_care: true } });
  const row = await store.db.selectFrom("responses").select(["answers_json", "sealed_json"]).executeTakeFirstOrThrow();
  assert.equal(String(row.answers_json).includes("health"), false);
  assert.match(String(row.sealed_json), /^v1\./);
  assert.equal((await store.getResponse(r.response!.id))!.answers.health, true);

  const viewer = await store.createUser({ email: "v@example.com", role: "viewer", password: "long-password-1" });
  const other = await store.createUser({ email: "o@example.com", role: "viewer", password: "long-password-1" });
  await setSurveyAccess(store, "gdpr", viewer.id, "view");
  const can = await surveyAccessChecker(store, { user: viewer });
  const cannot = await surveyAccessChecker(store, { user: other });
  assert.deepEqual([can("gdpr"), can("gdpr", true), cannot("gdpr"), cannot("anything-else")], [true, false, false, true]);
  assert.equal((await surveyAccessChecker(store, { user: null, surveyIds: ["x"] }))("gdpr"), false);
  await store.close();
  const blind = await Store.open(join(dir, path));
  assert.equal((await blind.getResponse(r.response!.id))!.answers.__encrypted, "[encrypted]");
  await blind.close();
});

test("records: Art. 30 record, data flows, breach register with a 72-hour deadline and notices, checklist", async () => {
  const store = await open();
  await store.updateSettings({ "privacy.controllerName": "Acme Clinic", "privacy.authorityName": "DPA Sri Lanka" });
  await store.createSurvey(survey());
  const ropa = await generateRopa(store);
  assert.equal(ropa.entries.length, 1);
  assert.match(ropa.markdown, /Controller: Acme Clinic/);
  assert.match(ropa.markdown, /Special categories:.*health.*Art\. 9\(2\)\(a\)/);
  assert.match(ropa.csv.split("\r\n")[1]!, /^gdpr,Clinic feedback/);
  const flows = await dataFlows(store);
  assert.ok(["hosting", "database", "backups", "mcp:local"].every((id) => flows.some((f) => f.id === id)));
  const b = await logBreach(store, { title: "Laptop stolen", awareAt: new Date(Date.now() - 80 * 3_600_000).toISOString(), dataCategories: ["survey answers"] });
  assert.equal(b.overdue, true);
  assert.equal((await listBreaches(store)).length, 1);
  assert.match(await breachNotice(store, b.id, "authority"), /To: DPA Sri Lanka[\s\S]*later than 72 hours/);
  assert.match(await breachNotice(store, b.id, "individuals"), /Acme Clinic/);
  const list = await complianceChecklist(store, {});
  const byId = Object.fromEntries(list.items.map((i) => [i.id, i.status]));
  assert.deepEqual([byId.controller, byId.authority, byId["2fa"], byId.breaches, byId.audit], ["ok", "ok", "missing", "missing", "ok"]);
  await store.close();
});
