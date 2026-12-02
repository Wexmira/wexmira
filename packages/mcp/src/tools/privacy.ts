/**
 * GDPR tools. Survey-level (editors): privacy notice, purposes, consent items, what is collected, data classes,
 * retention, audience (age gate, parental consent), the privacy check, the personal-data inventory and the
 * DPIA draft. Instance-level (admins and privacy officers, flagged `privacy`): requests from people (find,
 * export, rectify, restrict, object, withdraw consent, erase), consent records, retention purges, backups, the
 * breach register, data flows, the record of processing, the compliance checklist, alerts and the audit chain.
 *
 * Nothing here is legal advice; the tools make the duties cheaper to carry out and leave a record.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  addAgeGate,
  ConsentItem,
  dataInventory,
  DATA_CLASSES,
  findQuestion,
  Id,
  LAWFUL_BASES,
  LocalizedText,
  noticeText,
  Privacy,
  privacyProblems,
  type Survey,
} from "@wexmira/schema";
import {
  annotateFlow,
  breachNotice,
  breachScope,
  BREACH_RISKS,
  BREACH_STATUSES,
  complianceChecklist,
  createSubjectRequest,
  dataFlows,
  dpiaDraft,
  eraseSubject,
  exportSubjectData,
  findSubjectData,
  generateRopa,
  getSubjectRequest,
  listBackups,
  listBreaches,
  listConsentRecords,
  listRetentionRuns,
  listSubjectRequests,
  listSurveyAccess,
  logBreach,
  recordExportFile,
  recordObjection,
  rectifyContact,
  rectifyResponse,
  REQUEST_STATUSES,
  REQUEST_TYPES,
  restrictSubject,
  runRetention,
  securityAlerts,
  emailOfficerAlerts,
  setContactHold,
  setSurveyAccess,
  subjectRequestStats,
  subprocessorRegister,
  updateBreach,
  updateSubjectRequest,
  withdrawConsent,
  writeBackupFile,
} from "@wexmira/db";
import { createHash } from "node:crypto";
import { edit, ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id.");
const subject = {
  email: z.string().max(254).optional().describe("The person's email address."),
  responseId: z.string().max(100).optional().describe("A response id (e.g. from the person's privacy receipt or an export)."),
  contactId: z.string().max(100).optional(),
};
const ref = (a: { email?: string | undefined; responseId?: string | undefined; contactId?: string | undefined }) => {
  if (!a.email && !a.responseId && !a.contactId) throw new ToolError("Give the person's email, a response id or a contact id.");
  return { ...(a.email ? { email: a.email } : {}), ...(a.responseId ? { responseId: a.responseId } : {}), ...(a.contactId ? { contactId: a.contactId } : {}) };
};
const Controller = z.object({ name: z.string().min(1).max(200), contact: z.string().max(300).optional(), address: z.string().max(500).optional(), dpoContact: z.string().max(300).optional(), euRepresentative: z.string().max(300).optional() });
const Purpose = z.object({ id: Id, text: LocalizedText, lawfulBasis: z.enum(LAWFUL_BASES), legitimateInterest: z.string().max(2000).optional() });

/** Merge a patch into survey.privacy (undefined keeps, null removes). */
function setPrivacy(s: Survey, patch: Record<string, unknown>): Survey {
  const p: Record<string, unknown> = { ...(s.privacy ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete p[k];
    else p[k] = v;
  }
  return { ...s, privacy: Object.keys(p).length ? (p as Survey["privacy"]) : undefined } as Survey;
}

const checkOf = (survey: Survey) => {
  const c = privacyProblems(survey);
  return { ok: c.errors.length === 0, errors: c.errors, warnings: c.warnings, personalData: c.personalData };
};

export function privacyTools(ctx: Ctx) {
  const actor = () => ctx.actor ?? "mcp";
  const base = () => ctx.baseUrl.replace(/\/$/, "");
  const after = async (id: string, revision: number) => {
    const { survey } = await ctx.store.getDraft(id);
    return { surveyId: id, revision, privacy: survey.privacy ?? null, check: checkOf(survey) };
  };

  return [
    // ----- survey level -----------------------------------------------------
    tool({
      name: "get_privacy_settings",
      title: "Privacy settings of a survey",
      description: "The survey's privacy block (notice, purposes, consent items, collection, retention, audience), its identification mode, the personal-data inventory and the privacy check (errors block publishing).",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => {
        const { survey } = await ctx.store.getDraft(surveyId);
        return { surveyId, identification: survey.settings?.identification ?? "anonymous", privacy: survey.privacy ?? null, inventory: dataInventory(survey), check: checkOf(survey), noticeUrl: `${base()}/p/notice/${encodeURIComponent(surveyId)}` };
      },
    }),
    tool({
      name: "set_privacy_notice",
      title: "Set privacy notice",
      description:
        "The privacy notice respondents see on the welcome page (short) and behind the 'Privacy' link on every page (full): who collects the answers (controllers), why (purposes, each with its Art. 6 lawful basis), recipients, transfers, how long, rights and the authority. Bump policyVersion when the wording changes: it is stored with every consent. useInstanceDefaults fills controller and authority from the instance's GDPR settings. Text fields take a string or { en, si, ta }.",
      input: z.object({
        surveyId,
        short: LocalizedText.describe("2-4 plain sentences: who, why, how long, your rights."),
        policyVersion: z.string().min(1).max(40),
        title: LocalizedText.optional(),
        full: LocalizedText.optional(),
        policyUrl: z.string().url().optional(),
        controllers: z.array(Controller).max(5).optional(),
        purposes: z.array(Purpose).max(20).optional(),
        recipients: z.array(z.string().max(300)).max(30).optional(),
        transfers: z.array(z.object({ country: z.string().max(100), safeguard: z.string().max(300) })).max(20).optional(),
        retentionText: LocalizedText.optional(),
        rightsText: LocalizedText.optional(),
        authority: z.object({ name: z.string().max(200), url: z.string().url().optional() }).optional(),
        automatedDecisions: z.string().max(1000).optional(),
        useInstanceDefaults: z.boolean().optional().describe("Fill controllers, authority and policy link from Admin > GDPR & privacy when not given. Default true."),
        expectedRevision: z.number().int().optional(),
      }),
      handler: async ({ surveyId, short, policyVersion, title, full, policyUrl, useInstanceDefaults, expectedRevision, ...rest }) => {
        const defaults = useInstanceDefaults !== false;
        const s = (k: string) => ctx.store.setting<string>(k);
        const controllerName = defaults ? await s("privacy.controllerName") : "";
        const controllers = rest.controllers ?? (controllerName ? [{ name: controllerName, ...((await s("privacy.controllerContact")) ? { contact: await s("privacy.controllerContact") } : {}), ...((await s("privacy.dpoContact")) ? { dpoContact: await s("privacy.dpoContact") } : {}) }] : undefined);
        const authName = defaults ? await s("privacy.authorityName") : "";
        const authority = rest.authority ?? (authName ? { name: authName, ...((await s("privacy.authorityUrl")) ? { url: await s("privacy.authorityUrl") } : {}) } : undefined);
        const url = policyUrl ?? (defaults ? (await s("privacy.policyUrl")) || undefined : undefined);
        const r = await edit(
          ctx,
          surveyId,
          (sv) => setPrivacy(sv, { notice: { ...(title ? { title } : {}), short, ...(full ? { full } : {}), ...(url ? { policyUrl: url } : {}), policyVersion }, ...rest, controllers, authority }),
          expectedRevision,
        );
        return after(surveyId, r.revision);
      },
    }),
    tool({
      name: "get_privacy_notice",
      title: "Privacy notice text",
      description: "The complete notice as a respondent sees it in one language, its SHA-256 (stored with each consent) and the public notice page link.",
      input: z.object({ surveyId, language: z.string().optional(), draft: z.boolean().optional().describe("The draft instead of the live version.") }),
      readOnly: true,
      handler: async ({ surveyId, language, draft }) => {
        const survey = draft ? (await ctx.store.getDraft(surveyId)).survey : await ctx.store.getPublished(surveyId).then((p) => p.survey).catch(async () => (await ctx.store.getDraft(surveyId)).survey);
        const lang = language ?? survey.defaultLanguage ?? "en";
        const t = noticeText(survey, lang);
        if (!t) throw new ToolError("The survey has no privacy notice: set_privacy_notice.");
        return { language: lang, text: t, sha256: createHash("sha256").update(t).digest("hex"), url: `${base()}/p/notice/${encodeURIComponent(surveyId)}?lang=${lang}` };
      },
    }),
    tool({
      name: "set_consent_items",
      title: "Consent checkboxes",
      description:
        "Consent checkboxes on the welcome page (granular: one per purpose, never pre-ticked). required items must be ticked to start; each decision is stored with the notice version, a hash of the notice text, the language and the time, and can be withdrawn from the privacy receipt page. items: null removes them.",
      input: z.object({ surveyId, items: z.array(ConsentItem.omit({ defaultChecked: true })).min(1).max(10).nullable(), declineMessage: LocalizedText.optional(), expectedRevision: z.number().int().optional() }),
      handler: async ({ surveyId, items, declineMessage, expectedRevision }) => {
        const r = await edit(ctx, surveyId, (s) => setPrivacy(s, { consent: items === null ? null : { items, ...(declineMessage ? { declineMessage } : {}) } }), expectedRevision);
        return after(surveyId, r.revision);
      },
    }),
    tool({
      name: "set_privacy_collection",
      title: "What respondents' devices give",
      description:
        "Data minimisation: identification (anonymous = no contact, invitation, IP or user agent kept; the default), IP addresses (off, truncated, full; only for non-anonymous surveys), user agent, timestamps rounded to the day, whether the respondent page may keep unfinished answers on the device (local storage, no cookies) and the privacy receipt link on the end page.",
      input: z.object({
        surveyId,
        identification: z.enum(["anonymous", "optional", "required"]).optional(),
        ip: z.enum(["off", "truncated", "full"]).optional(),
        userAgent: z.boolean().optional(),
        timestamps: z.enum(["exact", "day"]).optional(),
        deviceStorage: z.boolean().optional(),
        selfService: z.boolean().optional(),
        expectedRevision: z.number().int().optional(),
      }),
      handler: async ({ surveyId, identification, selfService, expectedRevision, ...c }) => {
        const r = await edit(
          ctx,
          surveyId,
          (s) => {
            const collection = { ...(s.privacy?.collection ?? {}), ...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) };
            const next = setPrivacy(s, { collection: Object.keys(collection).length ? collection : null, ...(selfService !== undefined ? { selfService } : {}) });
            return identification ? { ...next, settings: { ...(next.settings ?? {}), identification } } : next;
          },
          expectedRevision,
        );
        return after(surveyId, r.revision);
      },
    }),
    tool({
      name: "set_data_class",
      title: "Mark a question's data class",
      description:
        "Mark what a question collects: personal (identifies someone), special (Art. 9: health, ethnicity, religion, politics, union, sexuality, biometrics, genetics), criminal (Art. 10) or none. Redaction, encryption, exports, the inventory and the record of processing follow it. Special data needs privacy.specialCategoryCondition (set_privacy_audience) before publishing.",
      input: z.object({ surveyId, questionId: Id, dataClass: z.enum(DATA_CLASSES), expectedRevision: z.number().int().optional() }),
      handler: async ({ surveyId, questionId, dataClass, expectedRevision }) => {
        const { survey } = await ctx.store.getDraft(surveyId);
        if (!findQuestion(survey, questionId) && !survey.pages.some((p) => p.questions.some((q) => q.type === "dynamic_panel" && q.template.some((t) => t.id === questionId)))) throw new ToolError(`No question '${questionId}'.`);
        const setIn = (qs: unknown[]): unknown[] =>
          qs.map((q) => {
            const x = q as { id: string; type: string; questions?: unknown[]; template?: unknown[] };
            // An explicit "none" is kept too: it records that the designer checked a question the detector flagged.
            if (x.id === questionId) return { ...x, dataClass };
            if (x.type === "panel" && x.questions) return { ...x, questions: setIn(x.questions) };
            if (x.type === "dynamic_panel" && x.template) return { ...x, template: setIn(x.template) };
            return x;
          });
        const r = await edit(ctx, surveyId, (s) => ({ ...s, pages: s.pages.map((p) => ({ ...p, questions: setIn(p.questions) })) }) as Survey, expectedRevision);
        return { ...(await after(surveyId, r.revision)), inventory: dataInventory((await ctx.store.getDraft(surveyId)).survey).find((i) => i.questionId === questionId) };
      },
    }),
    tool({
      name: "privacy_check",
      title: "Privacy check",
      description: "The publish-time privacy check of the draft: errors (publishing is refused while the instance's privacy.publishCheck is 'block') and warnings, with JSON paths and how to fix each, plus why the survey counts as collecting personal data.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => ({ surveyId, publishCheck: await ctx.store.setting<string>("privacy.publishCheck"), ...checkOf((await ctx.store.getDraft(surveyId)).survey) }),
    }),
    tool({
      name: "data_inventory",
      title: "Personal-data inventory",
      description: "Every answerable question with its data class (explicit or by type), the sensitive topics the keyword detector found (en/si/ta) and the class it suggests.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => {
        const items = dataInventory((await ctx.store.getDraft(surveyId)).survey);
        return { surveyId, items, personal: items.filter((i) => i.dataClass !== "none").length, suggestions: items.filter((i) => i.suggested).length };
      },
    }),
    tool({
      name: "set_privacy_audience",
      title: "Audience and special data",
      description:
        "Who answers and the Art. 9 condition: minAge, childrenLikely, employees, parentalConsent (children answer only through a link a parent confirmed: request_parental_consent), the special-category condition (Art. 9(2) letter + text) and the DPIA status. null removes a value.",
      input: z.object({
        surveyId,
        minAge: z.number().int().min(0).max(120).nullable().optional(),
        childrenLikely: z.boolean().optional(),
        employees: z.boolean().optional(),
        parentalConsent: z.boolean().optional(),
        specialCategoryCondition: Privacy.shape.specialCategoryCondition.unwrap().nullable().optional(),
        dpia: Privacy.shape.dpia.unwrap().nullable().optional(),
        expectedRevision: z.number().int().optional(),
      }),
      handler: async ({ surveyId, minAge, childrenLikely, employees, parentalConsent, specialCategoryCondition, dpia, expectedRevision }) => {
        const r = await edit(
          ctx,
          surveyId,
          (s) => {
            const a: Record<string, unknown> = { ...(s.privacy?.audience ?? {}) };
            for (const [k, v] of Object.entries({ minAge, childrenLikely, employees, parentalConsent })) {
              if (v === null) delete a[k];
              else if (v !== undefined) a[k] = v;
            }
            return setPrivacy(s, { audience: Object.keys(a).length ? a : null, specialCategoryCondition, dpia });
          },
          expectedRevision,
        );
        return after(surveyId, r.revision);
      },
    }),
    tool({
      name: "add_age_gate",
      title: "Add an age gate",
      description: "Add a first page asking the respondent's age (q_age) and route anyone younger than minAge to a screenout ending 'underage' that keeps no answers beyond the age. Sets privacy.audience.minAge.",
      input: z.object({ surveyId, minAge: z.number().int().min(1).max(120), title: z.string().max(300).optional(), endingMessage: z.string().max(2000).optional(), expectedRevision: z.number().int().optional() }),
      handler: async ({ surveyId, minAge, title, endingMessage, expectedRevision }) => {
        const r = await edit(
          ctx,
          surveyId,
          (s) => {
            try {
              return addAgeGate(s, minAge, { ...(title ? { title } : {}), ...(endingMessage ? { endingMessage } : {}) });
            } catch (e) {
              throw new ToolError((e as Error).message);
            }
          },
          expectedRevision,
        );
        return { ...(await after(surveyId, r.revision)), outline: r.outline };
      },
    }),
    tool({
      name: "set_retention_policy",
      title: "Retention rule",
      description:
        "How long answers are kept. With surveyId: the survey's own rule (responsesDays + action delete|anonymise, partialsDays, detachIdentityDays, legalHold to pause deletion) and the retentionText shown in the notice. Without surveyId: the instance defaults (admins and privacy officers; same keys plus ipDays, exportsHours, mailBodiesDays, mailMetaDays, contactsInactiveDays, auditDays). Preview with preview_retention_purge.",
      input: z.object({
        surveyId: surveyId.optional(),
        responsesDays: z.number().int().min(0).max(36500).nullable().optional(),
        action: z.enum(["delete", "anonymise"]).nullable().optional(),
        partialsDays: z.number().int().min(0).max(3650).nullable().optional(),
        detachIdentityDays: z.number().int().min(1).max(36500).nullable().optional(),
        legalHold: z.boolean().optional(),
        retentionText: LocalizedText.nullable().optional(),
        ipDays: z.number().int().min(0).max(3650).optional(),
        exportsHours: z.number().int().min(0).max(8760).optional(),
        mailBodiesDays: z.number().int().min(0).max(3650).optional(),
        mailMetaDays: z.number().int().min(0).max(36500).optional(),
        contactsInactiveDays: z.number().int().min(0).max(36500).optional(),
        auditDays: z.number().int().min(0).max(36500).optional(),
        expectedRevision: z.number().int().optional(),
      }),
      handler: async ({ surveyId, retentionText, expectedRevision, legalHold, responsesDays, action, partialsDays, detachIdentityDays, ...instance }) => {
        if (!surveyId) {
          if (ctx.privacyAdmin === false) throw new ToolError("Instance retention defaults need an admin or a privacy officer; give a surveyId to set this survey's own rule.");
          const patch: Record<string, unknown> = {};
          for (const [k, v] of Object.entries({ responsesDays, partialsDays, ...instance })) if (v !== undefined) patch[`privacy.${k}`] = v;
          if (!Object.keys(patch).length) throw new ToolError("Nothing to change.");
          const r = await ctx.store.updateSettings(patch, actor());
          return { scope: "instance", ...r };
        }
        if (Object.values(instance).some((v) => v !== undefined)) throw new ToolError("ipDays, exportsHours, mail*, contactsInactiveDays and auditDays are instance settings: call without surveyId.");
        const r = await edit(
          ctx,
          surveyId,
          (s) => {
            const ret: Record<string, unknown> = { ...(s.privacy?.retention ?? {}) };
            for (const [k, v] of Object.entries({ responsesDays: responsesDays === 0 ? null : responsesDays, action, partialsDays: partialsDays === 0 ? null : partialsDays, detachIdentityDays, legalHold })) {
              if (v === null) delete ret[k];
              else if (v !== undefined) ret[k] = v;
            }
            return setPrivacy(s, { retention: Object.keys(ret).length ? ret : null, retentionText });
          },
          expectedRevision,
        );
        return after(surveyId, r.revision);
      },
    }),
    tool({
      name: "generate_dpia_draft",
      title: "DPIA screening and draft",
      description: "Screen a survey against the WP248 criteria (two or more met usually means a DPIA is needed; some criteria only the organisation can answer) and a Markdown DPIA draft to complete and have reviewed.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => await dpiaDraft(ctx.store, surveyId),
    }),
    tool({
      name: "request_parental_consent",
      title: "Ask a parent for consent",
      description:
        "For surveys with privacy.audience.parentalConsent: make a personal survey link for one child and email the parent a confirmation page (/pc/<token>). Once the parent confirms, the child can answer through the link (it is refused before). Without a mail account (or sendEmail false) the confirmation link is returned to hand over yourself. Confirm sending with the user.",
      input: z.object({ surveyId, parentEmail: z.string().email().max(254), childLabel: z.string().max(100).optional().describe("A label to recognise the child, e.g. a first name or class (avoid full names)."), sendEmail: z.boolean().optional(), accountId: z.string().optional() }),
      handler: async ({ surveyId, parentEmail, childLabel, sendEmail, accountId }) => {
        const { survey } = await ctx.store.getDraft(surveyId);
        if (!survey.privacy?.audience?.parentalConsent) throw new ToolError("Turn on parental consent first: set_privacy_audience { parentalConsent: true }.");
        const token = randomBytes(18).toString("base64url");
        await ctx.store.pepper();
        await ctx.store.db.insertInto("survey_links").values({ token, survey_id: surveyId, contact_id: null, label: `parental consent${childLabel ? `: ${childLabel}` : ""}`, created_at: new Date().toISOString() }).execute();
        await ctx.store.db
          .insertInto("consent_records")
          .values({ id: randomUUID(), survey_id: surveyId, survey_version: null, response_id: null, contact_id: `link:${token}`, subject_hash: ctx.store.keyedHash(parentEmail), item_id: "parental_consent", purpose_id: null, granted: 0, policy_version: survey.privacy?.notice?.policyVersion ?? null, notice_sha256: null, language: survey.defaultLanguage ?? "en", source: "parent-pending", created_at: new Date().toISOString() })
          .execute();
        const confirmUrl = `${base()}/pc/${token}`;
        let queued = false;
        if (sendEmail !== false) {
          const accounts = await ctx.store.listMailAccounts();
          const account = accountId ? accounts.find((a) => a.id === accountId) : (accounts.find((a) => a.isDefault) ?? accounts[0]);
          if (account) {
            const title = typeof survey.title === "string" ? survey.title : (Object.values(survey.title)[0] ?? surveyId);
            await ctx.store.enqueueEmail({ accountId: account.id, toEmail: parentEmail, kind: "notification", subject: `Your consent for: ${title}`, bodyHtml: `<p>We would like your child${childLabel ? ` (${childLabel.replace(/[<>&]/g, "")})` : ""} to take part in the survey <b>${title.replace(/[<>&]/g, "")}</b>.</p><p>Please read what we collect and why, and give or refuse your consent here:<br><a href="${confirmUrl}">${confirmUrl}</a></p>`, bodyText: `Please read and confirm: ${confirmUrl}` });
            queued = true;
          }
        }
        await ctx.store.audit(actor(), "request_parental_consent", surveyId, { queued });
        return { confirmUrl, childLink: `${base()}/s/${encodeURIComponent(surveyId)}?t=${token}`, emailQueued: queued, note: "The child link works only after the parent confirms." };
      },
    }),
    tool({
      name: "list_survey_access",
      title: "Who can open a survey",
      description: "Per-survey access list (least privilege). Empty = every user by role; otherwise only the listed users (view or edit) and admins.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => ({ surveyId, restricted: (await listSurveyAccess(ctx.store, surveyId)).length > 0, users: await listSurveyAccess(ctx.store, surveyId) }),
    }),
    tool({
      name: "set_survey_access",
      title: "Give or remove survey access",
      description: "Add a user to a survey's access list (view or edit) or remove them (access null). Once a survey has a list, users not on it (except admins) can't see it.",
      input: z.object({ surveyId, userId: z.string(), access: z.enum(["view", "edit"]).nullable() }),
      handler: async ({ surveyId, userId, access }) => ({ surveyId, users: await setSurveyAccess(ctx.store, surveyId, userId, access, actor()) }),
    }),

    // ----- people's requests (admins and privacy officers) ----------------
    tool({
      name: "create_subject_request",
      title: "Record a privacy request",
      description:
        "Record a request from a person (access, portability, rectification, erasure, restriction, objection, withdraw_consent, complaint) with the date received. The deadline is one calendar month (complaints: acknowledge within 30 days), extendable by two months for complex requests. Then find_subject_data and act.",
      input: z.object({ type: z.enum(REQUEST_TYPES), ...subject, receivedAt: z.string().datetime({ offset: true }).optional(), notes: z.string().max(5000).optional(), verification: z.string().max(500).optional().describe("How identity was checked, e.g. 'replied from the address on file'.") }),
      privacy: true,
      personal: true,
      handler: async ({ type, receivedAt, notes, verification, ...s }) => await createSubjectRequest(ctx.store, { type, ...ref(s), ...(receivedAt ? { receivedAt } : {}), ...(notes ? { notes } : {}), ...(verification ? { verification } : {}) }, actor()),
    }),
    tool({
      name: "list_subject_requests",
      title: "Privacy requests",
      description: "Privacy requests with deadline, days left and overdue flag; open: true for unfinished ones.",
      input: z.object({ open: z.boolean().optional(), type: z.enum(REQUEST_TYPES).optional(), status: z.array(z.enum(REQUEST_STATUSES)).optional() }),
      readOnly: true,
      privacy: true,
      personal: true,
      handler: async (a) => await listSubjectRequests(ctx.store, a),
    }),
    tool({
      name: "update_subject_request",
      title: "Update a privacy request",
      description: "Change a request's status (verifying, in_progress, done, refused with refusalReason), notes, how identity was verified, or extend the deadline by 1-2 months (reason required; tell the person within the first month).",
      input: z.object({ requestId: z.string(), status: z.enum(REQUEST_STATUSES).optional(), notes: z.string().max(5000).optional(), verification: z.string().max(500).optional(), extendMonths: z.union([z.literal(1), z.literal(2)]).optional(), extensionReason: z.string().max(2000).optional(), refusalReason: z.string().max(2000).optional() }),
      privacy: true,
      handler: async ({ requestId, ...p }) => await updateSubjectRequest(ctx.store, requestId, p, actor()),
    }),
    tool({
      name: "subject_request_stats",
      title: "Privacy request statistics",
      description: "Requests per type and status, open, overdue, due within 7 days, closed late and average days to close (optionally one year), for accountability reports.",
      input: z.object({ year: z.number().int().min(2000).max(2100).optional() }),
      readOnly: true,
      privacy: true,
      handler: async ({ year }) => await subjectRequestStats(ctx.store, year),
    }),
    tool({
      name: "find_subject_data",
      title: "Find a person's data",
      description:
        "Everything Wexmira holds about one person, by email, response id or contact id: contacts and lists, responses (also found through a keyed hash of email answers), the email queue, personal links, consent records, suppressions, privacy requests, audit entries, export files that may contain them, and who received their data (exports, dashboard links, agent reads: Art. 19).",
      input: z.object(subject),
      readOnly: true,
      privacy: true,
      personal: true,
      handler: async (s) => await findSubjectData(ctx.store, ref(s)),
    }),
    tool({
      name: "export_subject_data",
      title: "Copy of a person's data",
      description:
        "A complete copy for an access or portability request: data.json (format wexmira-subject-data v1, machine-readable), data.csv (one row per answer, contact field, consent and email) and a readable data.html, with the Art. 15 information (purposes, recipients, retention, rights). On a local MCP server the files are written to the export folder (deleted after privacy.exportsHours); remotely they come back in the reply.",
      input: z.object({ ...subject, requestId: z.string().optional().describe("Mark this request done when the copy is made.") }),
      readOnly: true,
      privacy: true,
      personal: true,
      handler: async ({ requestId, ...s }) => {
        const r = await exportSubjectData(ctx.store, ref(s), actor());
        if (requestId) await updateSubjectRequest(ctx.store, requestId, { status: "done", result: { exported: true, responses: r.data.responses.length } }, actor());
        if (ctx.remote) return { data: r.data, csv: r.csv };
        const dir = resolve(join(ctx.exportDir, `subject-${new Date().toISOString().replace(/[:.]/g, "-")}`));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "data.json"), JSON.stringify(r.data, null, 2));
        writeFileSync(join(dir, "data.csv"), r.csv);
        writeFileSync(join(dir, "data.html"), r.html);
        for (const f of ["data.json", "data.csv", "data.html"]) await recordExportFile(ctx.store, { path: join(dir, f), kind: `subject-${f}`, personal: true, actor: actor() });
        return { dir, files: ["data.json", "data.csv", "data.html"], responses: r.data.responses.length, contacts: r.data.contacts.length, consents: r.data.consents.length };
      },
    }),
    tool({
      name: "erase_subject_data",
      title: "Erase a person's data",
      description:
        "Right to erasure: delete the person's responses, contacts, list memberships and personal links; blank their emails in the queue (queued ones cancelled); keep consent decisions without identity; redact audit entries naming them; delete cached export files of the surveys involved; keep only a keyed hash on the suppression list so they are never emailed again. The erasure ledger makes it stick after restoring an older backup. Irreversible: confirm with the user first.",
      input: z.object({ ...subject, requestId: z.string().optional(), keepSuppressed: z.boolean().optional().describe("Default true: keep a keyed hash so they are never emailed again."), confirm: z.literal(true) }),
      destructive: true,
      privacy: true,
      handler: async ({ requestId, keepSuppressed, confirm: _c, ...s }) => {
        const r = await eraseSubject(ctx.store, ref(s), { actor: actor(), ...(requestId ? { requestId } : {}), ...(keepSuppressed === false ? { keepSuppressed: false } : {}) });
        const backups = await listBackups(ctx.store);
        if (requestId) await updateSubjectRequest(ctx.store, requestId, { status: "done", result: r }, actor());
        return { erased: r, backups: backups.erasedGoneFromBackupsBy ? `Older backup files still hold the data until ${backups.erasedGoneFromBackupsBy} (rotation); restoring one replays the erasure ledger.` : "No backup files in the backup folder." };
      },
    }),
    tool({
      name: "restrict_subject",
      title: "Restrict processing",
      description: "Restrict (or lift the restriction on) a person's data (Art. 18): kept, but left out of exports, results, dashboards, email and agent reads until lifted; queued emails are cancelled.",
      input: z.object({ ...subject, restricted: z.boolean().describe("true = restrict, false = lift.") }),
      privacy: true,
      handler: async ({ restricted, ...s }) => await restrictSubject(ctx.store, ref(s), restricted, actor()),
    }),
    tool({
      name: "record_objection",
      title: "Record an objection",
      description: "The person objects to processing (Art. 21; absolute for direct marketing): their address goes on the suppression list, an objection is recorded for their responses, and restrict: true also restricts them.",
      input: z.object({ ...subject, purposeId: z.string().optional(), restrict: z.boolean().optional() }),
      privacy: true,
      handler: async ({ purposeId, restrict, ...s }) => await recordObjection(ctx.store, ref(s), { ...(purposeId ? { purposeId } : {}), actor: actor(), ...(restrict ? { restrict } : {}) }),
    }),
    tool({
      name: "rectify_response",
      title: "Correct a response",
      description: "Correct answers of one response (Art. 16): answers { questionId: newValue | null }. The reason is required; the old values are kept only in the audit log.",
      input: z.object({ responseId: z.string(), answers: z.record(z.string(), z.unknown()), reason: z.string().min(3).max(2000) }),
      privacy: true,
      personal: true,
      handler: async ({ responseId, answers, reason }) => await rectifyResponse(ctx.store, responseId, answers, reason, actor()),
    }),
    tool({
      name: "rectify_contact",
      title: "Correct a contact",
      description: "Correct a contact's email, name or attributes (reason required; old values only in the audit log).",
      input: z.object({ contactId: z.string(), email: z.string().optional(), name: z.string().max(200).nullable().optional(), attributes: z.record(z.string(), z.string()).optional(), reason: z.string().min(3).max(2000) }),
      privacy: true,
      personal: true,
      handler: async ({ contactId, reason, ...p }) => await rectifyContact(ctx.store, contactId, p, reason, actor()),
    }),
    tool({
      name: "set_legal_hold",
      title: "Legal hold on a contact",
      description: "Pause automatic deletion of a contact (e.g. during a dispute). Surveys have their own hold: set_retention_policy legalHold.",
      input: z.object({ contactId: z.string(), hold: z.boolean() }),
      privacy: true,
      handler: async ({ contactId, hold }) => {
        await setContactHold(ctx.store, contactId, hold, actor());
        return { contactId, hold };
      },
    }),
    tool({
      name: "list_consent_records",
      title: "Consent records",
      description: "Consent decisions (append-only): survey, version, item, purpose, granted, notice version and SHA-256 of the exact notice text, language, source and time, and withdrawal time and channel. Filter by survey, response, item or a person's email.",
      input: z.object({ surveyId: surveyId.optional(), responseId: z.string().optional(), email: z.string().optional(), itemId: z.string().optional(), limit: z.number().int().min(1).max(1000).optional(), offset: z.number().int().min(0).optional() }),
      readOnly: true,
      privacy: true,
      personal: true,
      handler: async (a) => await listConsentRecords(ctx.store, a),
    }),
    tool({
      name: "withdraw_consent",
      title: "Withdraw consent",
      description: "Record a withdrawal of consent (all items or one) for a person or response. When the processing relied on that consent the answers are restricted at once and an erasure request is opened.",
      input: z.object({ ...subject, itemId: z.string().optional(), channel: z.string().max(40).optional().describe("How it was withdrawn: email, phone, web... Default 'agent'.") }),
      privacy: true,
      handler: async ({ itemId, channel, ...s }) => await withdrawConsent(ctx.store, ref(s), { ...(itemId ? { itemId } : {}), channel: channel ?? "agent", actor: actor() }),
    }),

    // ----- retention and backups ------------------------------------------
    tool({
      name: "preview_retention_purge",
      title: "Retention dry run",
      description: "What the retention rules would delete, anonymise or clear now (per survey and kind), without changing anything; surveys on legal hold are listed.",
      input: z.object({ at: z.string().datetime({ offset: true }).optional().describe("Compute as if it were this time.") }),
      readOnly: true,
      privacy: true,
      handler: async ({ at }) => await runRetention(ctx.store, { dryRun: true, actor: actor(), ...(at ? { at: new Date(at) } : {}) }),
    }),
    tool({
      name: "run_retention_purge",
      title: "Run retention now",
      description: "Apply the retention rules now (normally a daily job): delete or anonymise old responses, unfinished ones, IP addresses, email texts and records, export files, inactive contacts, old audit entries and closed requests. The purge log keeps counts only. Irreversible: run preview_retention_purge and confirm with the user first.",
      input: z.object({ confirm: z.literal(true) }),
      destructive: true,
      privacy: true,
      handler: async () => await runRetention(ctx.store, { actor: actor() }),
    }),
    tool({
      name: "list_retention_runs",
      title: "Retention log",
      description: "Recent retention runs and dry runs with counts.",
      input: z.object({ limit: z.number().int().min(1).max(200).optional() }),
      readOnly: true,
      privacy: true,
      handler: async ({ limit }) => await listRetentionRuns(ctx.store, limit ?? 30),
    }),
    tool({
      name: "create_backup",
      title: "Write a backup",
      description: "Write a full backup file to the backup folder (encrypted with WEXMIRA_SECRET when privacy.backupEncrypt is on), add it to manifest.json and delete files older than privacy.backupRetentionDays.",
      input: z.object({}),
      privacy: true,
      handler: async () => {
        const r = await writeBackupFile(ctx.store, { actor: actor() });
        return { ...r, path: ctx.remote ? undefined : r.path };
      },
    }),
    tool({
      name: "list_backups",
      title: "Backups",
      description: "Backup files (time, encrypted, size, SHA-256, when rotation deletes them) and the date by which erased data has left every backup.",
      input: z.object({}),
      readOnly: true,
      privacy: true,
      handler: async () => {
        const r = await listBackups(ctx.store);
        return ctx.remote ? { ...r, dir: undefined } : r;
      },
    }),

    // ----- breaches -----------------------------------------------------------
    tool({
      name: "log_breach",
      title: "Record a personal data breach",
      description: "Add a breach to the register (record every breach, also ones that need no notification). The authority deadline is awareAt + 72 hours (privacy.breachHours). Then breach_scope to size it and breach_notice_template for the letters.",
      input: z.object({ title: z.string().min(3).max(250), description: z.string().max(10000).optional(), detectedAt: z.string().datetime({ offset: true }).optional(), awareAt: z.string().datetime({ offset: true }).optional(), risk: z.enum(BREACH_RISKS).optional(), dataCategories: z.array(z.string().max(200)).max(30).optional(), subjectsEstimate: z.number().int().min(0).optional(), consequences: z.string().max(5000).optional(), measures: z.string().max(5000).optional() }),
      privacy: true,
      handler: async (b) => await logBreach(ctx.store, b, actor()),
    }),
    tool({
      name: "update_breach",
      title: "Update a breach",
      description: "Status (open, assessing, notified, not_reportable, closed), risk, decision and its reasons, measures, and when the authority and the people were notified.",
      input: z.object({ breachId: z.string(), status: z.enum(BREACH_STATUSES).optional(), risk: z.enum(BREACH_RISKS).optional(), description: z.string().max(10000).optional(), dataCategories: z.array(z.string().max(200)).max(30).optional(), subjectsEstimate: z.number().int().min(0).optional(), consequences: z.string().max(5000).optional(), measures: z.string().max(5000).optional(), decision: z.string().max(5000).optional(), authorityNotifiedAt: z.string().datetime({ offset: true }).optional(), subjectsNotifiedAt: z.string().datetime({ offset: true }).optional() }),
      privacy: true,
      handler: async ({ breachId, ...p }) => await updateBreach(ctx.store, breachId, p, actor()),
    }),
    tool({
      name: "list_breaches",
      title: "Breach register",
      description: "Every recorded breach with its 72-hour deadline, hours left and status.",
      input: z.object({}),
      readOnly: true,
      privacy: true,
      handler: async () => await listBreaches(ctx.store),
    }),
    tool({
      name: "breach_scope",
      title: "Size a breach",
      description: "For a time window (and optionally some surveys): responses, identified responses, contacts, data classes involved and access in the window from the audit log (exports, agent reads, sign-ins). Upper bounds to narrow down.",
      input: z.object({ since: z.string().datetime({ offset: true }), until: z.string().datetime({ offset: true }).optional(), surveyIds: z.array(z.string()).optional() }),
      readOnly: true,
      privacy: true,
      handler: async (w) => await breachScope(ctx.store, w),
    }),
    tool({
      name: "breach_notice_template",
      title: "Breach notice draft",
      description: "A draft notification for the supervisory authority (Art. 33(3) contents) or for the people affected (Art. 34, plain words), filled from the breach record and the instance's GDPR settings.",
      input: z.object({ breachId: z.string(), kind: z.enum(["authority", "individuals"]) }),
      readOnly: true,
      privacy: true,
      handler: async ({ breachId, kind }) => ({ markdown: await breachNotice(ctx.store, breachId, kind) }),
    }),

    // ----- records ------------------------------------------------------------
    tool({
      name: "list_data_flows",
      title: "Data flows",
      description: "Where personal data goes, generated from the configuration (server, database, backups, mail providers, AI agents over MCP and their tokens, API keys, external hosts in surveys, webhooks) with the country, transfer safeguard, processor and DPA status recorded for each.",
      input: z.object({}),
      readOnly: true,
      privacy: true,
      handler: async () => await dataFlows(ctx.store),
    }),
    tool({
      name: "annotate_data_flow",
      title: "Record a data flow's details",
      description: "Record the country/region, transfer safeguard (adequacy, SCCs 2021/914...), processor name and DPA status (e.g. 'signed 2026-03') of one data flow (id from list_data_flows).",
      input: z.object({ flowId: z.string(), country: z.string().max(100).nullable().optional(), safeguard: z.string().max(500).nullable().optional(), processor: z.string().max(200).nullable().optional(), dpa: z.string().max(200).nullable().optional(), notes: z.string().max(2000).nullable().optional() }),
      privacy: true,
      handler: async ({ flowId, ...p }) => await annotateFlow(ctx.store, flowId, p, actor()),
    }),
    tool({
      name: "subprocessor_register",
      title: "Sub-processor register",
      description: "The processors from the data flows as a Markdown table and CSV (for agencies hosting Wexmira for clients).",
      input: z.object({}),
      readOnly: true,
      privacy: true,
      handler: async () => await subprocessorRegister(ctx.store),
    }),
    tool({
      name: "generate_ropa",
      title: "Record of processing (Art. 30)",
      description: "Generate the Art. 30 record of processing from the surveys' privacy settings, data classes, data flows and retention rules, with the technical and organisational measures: entries, Markdown and CSV. A draft to check; not legal advice.",
      input: z.object({ all: z.boolean().optional().describe("Include surveys that collect no personal data.") }),
      readOnly: true,
      privacy: true,
      handler: async ({ all }) => await generateRopa(ctx.store, { ...(all ? { all } : {}) }),
    }),
    tool({
      name: "compliance_checklist",
      title: "GDPR checklist",
      description: "What is configured and what is missing on this instance: organisation details, security (HTTPS, secret, 2FA, TLS), audit chain, publish check, agent access, notices, retention, backups, requests, breaches, processors, contact basis.",
      input: z.object({}),
      readOnly: true,
      privacy: true,
      handler: async () => await complianceChecklist(ctx.store, ctx.store.env, { baseUrl: ctx.baseUrl }),
    }),
    tool({
      name: "security_alerts",
      title: "Security alerts",
      description: "Signs worth a look from the last 7 days: failed sign-ins, large exports, new admins, privacy setting changes, restores, agent bulk reads, tokens with full personal data, breach and request deadlines. New warnings are also emailed to privacy.officerEmail (once a day each; the server checks every hour).",
      input: z.object({}),
      readOnly: true,
      privacy: true,
      handler: async () => {
        const alerts = await securityAlerts(ctx.store);
        await emailOfficerAlerts(ctx.store).catch(() => 0);
        return alerts;
      },
    }),
    tool({
      name: "verify_audit_log",
      title: "Verify the audit log",
      description: "Check the audit log's hash chain: entries whose content was changed and broken links (deleted or inserted rows). Entries from before the chain existed are counted as unchained.",
      input: z.object({}),
      readOnly: true,
      privacy: true,
      handler: async () => await ctx.store.verifyAuditChain(),
    }),
    tool({
      name: "get_subject_request",
      title: "One privacy request",
      description: "One privacy request with its deadline, verification, notes and result.",
      input: z.object({ requestId: z.string() }),
      readOnly: true,
      privacy: true,
      handler: async ({ requestId }) => await getSubjectRequest(ctx.store, requestId),
    }),
  ];
}
