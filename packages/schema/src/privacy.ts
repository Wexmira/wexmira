/**
 * GDPR helpers that only need the survey document, shared by the server, the
 * MCP tools, the web editor and the respondent page:
 *
 * - the data class of each question (explicit `dataClass`, else a default by type)
 *   and a keyword detector that suggests "special" (Art. 9) or "criminal" (Art. 10)
 *   in English, Sinhala and Tamil (the Sinhala and Tamil words need native review);
 * - the personal-data inventory of a survey (feeds the Art. 30 record);
 * - the publish-time privacy check (errors block publishing when the instance
 *   setting privacy.publishCheck is "block");
 * - the notice text (hashed with every consent), redaction of responses for
 *   people and agents without access to personal data, and DPIA screening.
 *
 * Nothing here is legal advice: the checks catch common mistakes, they can't
 * decide an organisation's lawful basis or whether a DPIA is needed.
 */
import { allQuestions, isAnswerable, text } from "./engine.js";
import type { Issue } from "./validate.js";
import type { DataClass, LawfulBasis, Question, Survey } from "./survey.js";

export type PersonalDataMode = "full" | "pseudonymised" | "redacted";
export const PERSONAL_DATA_MODES: PersonalDataMode[] = ["redacted", "pseudonymised", "full"];
export const REDACTED = "[redacted]";

export const LAWFUL_BASIS_LABELS: Record<LawfulBasis, string> = {
  consent: "Consent (Art. 6(1)(a))",
  contract: "Contract (Art. 6(1)(b))",
  legal_obligation: "Legal obligation (Art. 6(1)(c))",
  vital_interests: "Vital interests (Art. 6(1)(d))",
  public_task: "Public task (Art. 6(1)(e))",
  legitimate_interests: "Legitimate interests (Art. 6(1)(f))",
};

export const SPECIAL_CATEGORIES = ["health", "ethnicity", "religion", "politics", "union", "sexuality", "biometric", "genetic", "criminal"] as const;
export type SensitiveCategory = (typeof SPECIAL_CATEGORIES)[number];

/** Keywords per category (lower case). Matching is on word starts for Latin script, substrings for Sinhala and Tamil. */
const KEYWORDS: Record<SensitiveCategory, string[]> = {
  health: [
    "health", "illness", "disease", "diagnos", "medical", "medication", "medicine", "disabilit", "pregnan", "mental", "depression", "anxiety", "diabet", "cancer", "hiv", "covid", "vaccin", "symptom", "hospital", "therapy",
    "සෞඛ්‍ය", "රෝග", "ආබාධ", "ගැබ්", "ඖෂධ", "மருத்துவ", "உடல்நல", "நோய்", "மாற்றுத்திறன்", "கர்ப்ப", "மருந்து",
  ],
  ethnicity: ["ethnic", "race", "racial", "caste", "skin colour", "skin color", "nationality of origin", "ජාතිය", "ජනවාර්ගික", "කුලය", "இனம்", "இனத்", "சாதி"],
  religion: ["religio", "faith", "belief", "church", "mosque", "temple", "kovil", "worship", "atheis", "ආගම", "ආගමික", "විශ්වාස", "மதம்", "மத ", "சமய", "நம்பிக்கை"],
  politics: ["politic", "vote", "voting", "party member", "election", "දේශපාලන", "ඡන්ද", "පක්ෂ", "அரசியல்", "வாக்கு", "கட்சி"],
  union: ["trade union", "union member", "labour union", "labor union", "වෘත්තීය සමිති", "தொழிற்சங்க"],
  sexuality: ["sexual", "sex life", "gay", "lesbian", "bisexual", "lgbt", "transgender", "ලිංගික", "பாலியல்", "பாலின"],
  biometric: ["fingerprint", "face scan", "facial recognition", "biometric", "iris", "voiceprint", "ඇඟිලි සලකුණ", "கைரேகை"],
  genetic: ["genetic", "dna", "genome", "heredit", "ජාන", "மரபணு"],
  criminal: ["criminal", "conviction", "convicted", "offence", "offense", "arrest", "prison", "police record", "අපරාධ", "සිරගත", "குற்ற", "சிறை"],
};

/** Special-category or criminal topics the text seems to touch (empty when none). */
export function detectSensitive(...texts: string[]): SensitiveCategory[] {
  const hay = ` ${texts.join(" ").toLowerCase()} `;
  const out: SensitiveCategory[] = [];
  for (const [cat, words] of Object.entries(KEYWORDS) as [SensitiveCategory, string[]][]) {
    const hit = words.some((w) => (/^[\x00-\x7f]+$/.test(w) ? new RegExp(`[^a-z0-9]${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(hay) : hay.includes(w)));
    if (hit) out.push(cat);
  }
  return out;
}

/** The class a question's type implies when the designer set none. */
export function defaultDataClass(q: Question): DataClass {
  if (q.type === "open_text" && (q.inputType === "email" || q.inputType === "phone")) return "personal";
  if (q.type === "file_upload" || q.type === "signature") return "personal";
  return "none";
}

/** The data class in force: the designer's choice, else the type's default. */
export function effectiveDataClass(q: Question): DataClass {
  return ("dataClass" in q && q.dataClass) || defaultDataClass(q);
}

const isPersonalClass = (c: DataClass) => c !== "none";

/** Every answerable question, also inside dynamic panel templates (their answers live in the panel's answer). */
function questionsDeep(survey: Survey): { q: Question; parent?: string }[] {
  const out: { q: Question; parent?: string }[] = [];
  for (const q of allQuestions(survey)) {
    out.push({ q });
    if (q.type === "dynamic_panel") for (const c of q.template) out.push({ q: c as Question, parent: q.id });
  }
  return out;
}

const questionTexts = (q: Question, lang: string): string[] => {
  const t: string[] = [];
  if ("title" in q && q.title) t.push(text(q.title, lang));
  if ("description" in q && q.description) t.push(text(q.description, lang));
  if ("options" in q && Array.isArray(q.options)) for (const o of q.options as { label: string | Record<string, string> }[]) t.push(text(o.label, lang));
  return t;
};

export interface InventoryItem {
  questionId: string;
  /** The dynamic panel the question repeats in. */
  parent?: string;
  title: string;
  type: string;
  dataClass: DataClass;
  /** Set by the designer (dataClass on the question) rather than implied by the type. */
  explicit: boolean;
  /** Topics the keyword detector found (suggests "special" or "criminal"). */
  detected: SensitiveCategory[];
  suggested: DataClass | null;
}

/** Which questions collect personal, special-category or criminal data. */
export function dataInventory(survey: Survey): InventoryItem[] {
  const langs = survey.languages ?? [survey.defaultLanguage ?? "en"];
  const lang = survey.defaultLanguage ?? "en";
  return questionsDeep(survey)
    .filter(({ q }) => isAnswerable(q))
    .map(({ q, parent }) => {
      const detected = detectSensitive(...langs.flatMap((l) => questionTexts(q, l)));
      const cls = effectiveDataClass(q);
      // The designer's own choice wins: suggest only for questions without an explicit class.
      const explicit = "dataClass" in q && !!q.dataClass;
      const suggested: DataClass | null = detected.length && !explicit && cls !== "special" && cls !== "criminal" ? (detected.every((d) => d === "criminal") ? "criminal" : "special") : null;
      return {
        questionId: q.id,
        ...(parent ? { parent } : {}),
        title: "title" in q && q.title ? text(q.title, lang) : q.id,
        type: q.type,
        dataClass: cls,
        explicit,
        detected,
        suggested,
      };
    });
}

/** Question ids whose answers are personal (any class but none), including dynamic panel template questions. */
export function personalQuestionIds(survey: Survey): Set<string> {
  return new Set(dataInventory(survey).filter((i) => isPersonalClass(i.dataClass)).map((i) => i.questionId));
}

/** Question ids with special-category or criminal answers. */
export function sensitiveQuestionIds(survey: Survey): Set<string> {
  return new Set(dataInventory(survey).filter((i) => i.dataClass === "special" || i.dataClass === "criminal").map((i) => i.questionId));
}

/** Why the survey collects personal data (empty: it doesn't, as far as the software can tell). */
export function personalDataReasons(survey: Survey): string[] {
  const reasons: string[] = [];
  const id = survey.settings?.identification ?? "anonymous";
  if (id !== "anonymous") reasons.push(`identification is ${id} (responses are linked to contacts)`);
  const inv = dataInventory(survey).filter((i) => isPersonalClass(i.dataClass));
  if (inv.length) reasons.push(`${inv.length} question(s) collect ${[...new Set(inv.map((i) => i.dataClass))].join("/")} data: ${inv.slice(0, 5).map((i) => i.questionId).join(", ")}`);
  const c = survey.privacy?.collection;
  if (id !== "anonymous" && c?.ip && c.ip !== "off") reasons.push(`IP addresses are stored (${c.ip})`);
  if (id !== "anonymous" && c?.userAgent) reasons.push("browser user agents are stored");
  if (survey.privacy?.consent) reasons.push("consent decisions are recorded");
  if ((survey.hiddenFields ?? []).some((h) => /e-?mail|phone|name|customer|user_?id|contact/i.test(h.id))) reasons.push("hidden fields look like identifiers");
  return reasons;
}

/** http(s) addresses on respondent pages that make the browser contact another server (and so reveal the respondent's IP to it). */
export function externalResources(survey: Survey): { path: string; url: string }[] {
  const out: { path: string; url: string }[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") {
      if (/^https?:\/\//i.test(v) && /(url|image|logo|font)/i.test(path.split(".").pop() ?? "") && !/redirect|policyUrl|\.links|buttons|blocks\[\d+\]\.url$/i.test(path)) out.push({ path, url: v });
      if (path.endsWith("customCss")) for (const m of v.matchAll(/url\(\s*['"]?(https?:\/\/[^'")\s]+)/gi)) out.push({ path, url: m[1]! });
      return;
    }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (k !== "metadata" && k !== "privacy") walk(x, `${path}.${k}`);
  };
  walk(survey, "$");
  return out;
}

const DEFAULT_RIGHTS =
  "You can ask to see, correct, restrict or delete your answers, object to their use, get them in a portable file and withdraw consent at any time. You can also complain to a data protection authority.";

/** The default rights text (English). */
export const defaultRightsText = () => DEFAULT_RIGHTS;

/**
 * The complete notice as shown to a respondent in one language: title, short text, full text, controllers,
 * purposes with their legal basis, recipients, transfers, retention, rights, authority and policy link.
 * Its SHA-256 is stored with every consent decision, so the exact wording can be proven later.
 */
export function noticeText(survey: Survey, lang: string): string {
  const p = survey.privacy;
  if (!p) return "";
  const T = (v: string | Record<string, string> | undefined) => text(v, lang, survey.defaultLanguage ?? "en");
  const lines: string[] = [];
  if (p.notice) {
    lines.push(T(p.notice.title) || "Privacy notice", T(p.notice.short));
    if (p.notice.full) lines.push(T(p.notice.full));
  }
  for (const c of p.controllers ?? []) lines.push(`Controller: ${c.name}${c.contact ? `, ${c.contact}` : ""}${c.address ? `, ${c.address}` : ""}${c.dpoContact ? `. Data protection officer: ${c.dpoContact}` : ""}${c.euRepresentative ? `. EU representative: ${c.euRepresentative}` : ""}`);
  for (const pu of p.purposes ?? []) lines.push(`Purpose: ${T(pu.text)} (${LAWFUL_BASIS_LABELS[pu.lawfulBasis]}${pu.legitimateInterest ? `: ${pu.legitimateInterest}` : ""})`);
  if (p.recipients?.length) lines.push(`Recipients: ${p.recipients.join("; ")}`);
  for (const t of p.transfers ?? []) lines.push(`Transfer to ${t.country}: ${t.safeguard}`);
  if (p.retentionText) lines.push(`Retention: ${T(p.retentionText)}`);
  lines.push(`Your rights: ${T(p.rightsText) || DEFAULT_RIGHTS}`);
  if (p.authority) lines.push(`Supervisory authority: ${p.authority.name}${p.authority.url ? ` (${p.authority.url})` : ""}`);
  if (p.automatedDecisions) lines.push(`Automated decisions: ${p.automatedDecisions}`);
  if (p.notice?.policyUrl) lines.push(`Privacy policy: ${p.notice.policyUrl}`);
  if (p.notice?.policyVersion) lines.push(`Version: ${p.notice.policyVersion}`);
  for (const c of p.consent?.items ?? []) lines.push(`Consent ${c.id}: ${T(c.label)}`);
  return lines.filter(Boolean).join("\n");
}

export interface PrivacyCheck {
  /** Block publishing (when the instance's privacy.publishCheck is "block"). */
  errors: Issue[];
  warnings: Issue[];
  /** Why the survey counts as collecting personal data. */
  personalData: string[];
}

/** The publish-time privacy check. */
export function privacyProblems(survey: Survey): PrivacyCheck {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const p = survey.privacy;
  const reasons = personalDataReasons(survey);
  const inv = dataInventory(survey);
  const identification = survey.settings?.identification ?? "anonymous";

  if (reasons.length && !p?.notice?.short) {
    errors.push({ path: "$.privacy.notice", message: `This survey collects personal data (${reasons.join("; ")}) but has no privacy notice. Add one with set_privacy_notice (who, why, how long, rights; Art. 13 GDPR).` });
  }
  const special = inv.filter((i) => i.dataClass === "special" || i.dataClass === "criminal");
  if (special.length && !p?.specialCategoryCondition) {
    errors.push({ path: "$.privacy.specialCategoryCondition", message: `Questions ${special.map((i) => i.questionId).join(", ")} collect special-category or criminal-offence data: set privacy.specialCategoryCondition (the Art. 9(2) condition, e.g. 'a' explicit consent) before publishing, and consider a DPIA.` });
  }
  if (special.length && p?.specialCategoryCondition?.article9 === "a" && !(p.consent?.items ?? []).some((c) => c.required)) {
    errors.push({ path: "$.privacy.consent", message: "Explicit consent (Art. 9(2)(a)) is the condition for the special-category questions, but there is no required consent item: add one with set_consent_items." });
  }
  const purposeIds = new Set((p?.purposes ?? []).map((x) => x.id));
  (p?.consent?.items ?? []).forEach((c, i) => {
    if (c.defaultChecked) errors.push({ path: `$.privacy.consent.items[${i}].defaultChecked`, message: `Consent item '${c.id}' is pre-ticked: consent must be an active choice (no pre-ticked boxes). Remove defaultChecked.` });
    if (c.purposeId && !purposeIds.has(c.purposeId)) errors.push({ path: `$.privacy.consent.items[${i}].purposeId`, message: `Consent item '${c.id}' points at purpose '${c.purposeId}', which is not in privacy.purposes.` });
  });
  if (p?.consent && !p.notice) errors.push({ path: "$.privacy.notice", message: "Consent items need a privacy notice (consent must be informed)." });
  const ids = new Set<string>();
  (p?.consent?.items ?? []).forEach((c, i) => {
    if (ids.has(c.id)) errors.push({ path: `$.privacy.consent.items[${i}].id`, message: `Consent item id '${c.id}' is used twice.` });
    ids.add(c.id);
  });
  (p?.purposes ?? []).forEach((pu, i) => {
    if (pu.lawfulBasis === "legitimate_interests" && !pu.legitimateInterest) warnings.push({ path: `$.privacy.purposes[${i}].legitimateInterest`, message: `Purpose '${pu.id}' relies on legitimate interests: describe the interest and your balancing test.` });
    if (pu.lawfulBasis === "consent" && !(p?.consent?.items ?? []).some((c) => c.purposeId === pu.id)) warnings.push({ path: `$.privacy.purposes[${i}]`, message: `Purpose '${pu.id}' relies on consent but no consent item covers it.` });
  });

  if (reasons.length && !p?.retention && !p?.retentionText) warnings.push({ path: "$.privacy.retention", message: "No retention rule: say how long answers are kept (set_retention_policy) so they are deleted automatically." });
  if (reasons.length && p?.notice && !(p.controllers ?? []).length) warnings.push({ path: "$.privacy.controllers", message: "The notice names no controller (the organisation responsible); the instance default is used if one is set under GDPR settings." });
  if (reasons.length && p?.notice && !(p.purposes ?? []).length) warnings.push({ path: "$.privacy.purposes", message: "List at least one purpose with its lawful basis (Art. 6)." });

  if (identification === "anonymous") {
    const identifying = inv.filter((i) => i.dataClass === "personal");
    if (identifying.length) warnings.push({ path: "$.settings.identification", message: `The survey is anonymous but questions ${identifying.map((i) => i.questionId).join(", ")} ask for identifying data, so the answers are not anonymous. Say so in the notice or remove them.` });
    const freeText = inv.filter((i) => i.type === "open_text" && i.dataClass === "none");
    if (freeText.length) warnings.push({ path: "$.pages", message: `Free-text questions (${freeText.slice(0, 5).map((i) => i.questionId).join(", ")}) let people type their name or other identifying details; responses can't be promised to be anonymous.` });
    if (p?.collection?.ip && p.collection.ip !== "off") warnings.push({ path: "$.privacy.collection.ip", message: "IP addresses are never stored for anonymous surveys; this setting has no effect until identification is optional or required." });
    const hidden = (survey.hiddenFields ?? []).map((h) => h.id);
    if (hidden.length) warnings.push({ path: "$.hiddenFields", message: `The survey is anonymous but has hidden fields (${hidden.slice(0, 5).join(", ")}). Values filled from the contact list on email invitations and personal links (email, customer ids, other attributes) are dropped from anonymous responses; values in the survey link's URL are kept, so never put names, emails or customer ids there.` });
  } else if (p?.collection?.ip === "full") {
    warnings.push({ path: "$.privacy.collection.ip", message: "Full IP addresses are stored. Prefer 'truncated' (still pseudonymous personal data) and keep them only briefly (privacy.ipDays)." });
  }
  for (const i of inv.filter((x) => x.suggested)) {
    warnings.push({ path: `$..[?(@.id=='${i.questionId}')].dataClass`, message: `Question '${i.questionId}' looks like it collects ${i.detected.join(", ")} data: mark it '${i.suggested}' with set_data_class (or 'none' if it doesn't).` });
  }
  const ext = externalResources(survey);
  if (ext.length) {
    warnings.push({ path: ext[0]!.path, message: `Respondent pages load ${ext.length} resource(s) from other servers (${[...new Set(ext.map((e) => new URL(e.url).hostname))].slice(0, 4).join(", ")}), which sees each respondent's IP address. Import pictures into the media library (upload_image) and use the bundled fonts; by default the respondent page's security policy blocks them.` });
  }
  if (p?.audience?.childrenLikely && identification !== "anonymous") warnings.push({ path: "$.settings.identification", message: "Children may answer: anonymous collection is recommended, with a child-friendly notice, and a DPIA." });
  if (p?.audience?.childrenLikely && p.audience.minAge === undefined) warnings.push({ path: "$.privacy.audience.minAge", message: "Children may answer: set a minimum age and add an age gate (add_age_gate); under 16 (13 in the UK) consent needs a parent (privacy.audience.parentalConsent)." });
  if (p?.audience?.parentalConsent && identification === "anonymous") errors.push({ path: "$.settings.identification", message: "Parental consent needs personal links (identification optional or required): each child answers through the link the parent confirmed." });
  return { errors, warnings, personalData: reasons };
}

// ---------------------------------------------------------------------------
// Redaction for people and agents without access to personal data
// ---------------------------------------------------------------------------

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<![\w])\+?\d[\d\s().-]{7,}\d(?![\w])/g;
// Sri Lankan NIC (old 9 digits + V/X, new 12 digits).
const NIC_RE = /\b(\d{9}[vVxX]|\d{12})\b/g;

/** Remove email addresses, phone numbers and ID numbers from free text. */
export function scrubText(s: string): string {
  return s.replace(EMAIL_RE, "[email]").replace(NIC_RE, "[id]").replace(PHONE_RE, "[phone]");
}

/** The parts of a stored response that can identify someone. */
export interface RedactableResponse {
  id: string;
  answers: Record<string, unknown>;
  otherText: Record<string, string>;
  comments: Record<string, string>;
  hidden: Record<string, string>;
  contactId: string | null;
  inviteId: string | null;
}

function scrubValue(v: unknown): unknown {
  if (typeof v === "string") return scrubText(v);
  if (Array.isArray(v)) return v.map(scrubValue);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubValue(x)]));
  return v;
}

/**
 * A copy of a response for someone who may not see personal data. "full" returns it unchanged. Otherwise
 * answers to personal/special/criminal questions become "[redacted]" (also inside dynamic panels), free text
 * loses email addresses, phone and ID numbers, hidden fields are redacted, and the contact and invitation
 * links are dropped ("redacted") or replaced by a pseudonym ("pseudonymised", via the pseudonym callback).
 */
export function redactResponse<R extends RedactableResponse>(survey: Survey, r: R, mode: PersonalDataMode, pseudonym?: (id: string) => string, opts: { keepHidden?: boolean } = {}): R {
  if (mode === "full") return r;
  const personal = personalQuestionIds(survey);
  const types = new Map(questionsDeep(survey).map(({ q }) => [q.id, q.type]));
  const answers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r.answers ?? {})) {
    if (personal.has(k)) answers[k] = REDACTED;
    else if (types.get(k) === "dynamic_panel" && Array.isArray(v)) answers[k] = v.map((e) => (e && typeof e === "object" ? Object.fromEntries(Object.entries(e as Record<string, unknown>).map(([ck, cv]) => [ck, personal.has(ck) ? REDACTED : scrubValue(cv)])) : e));
    else answers[k] = types.get(k) === "open_text" || types.get(k) === "multiple_text" || types.get(k) === "matrix_dynamic" || types.get(k) === "matrix_dropdown" ? scrubValue(v) : v;
  }
  const map = (o: Record<string, string> | undefined, f: (k: string, v: string) => string) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, f(k, v)]));
  return {
    ...r,
    answers,
    otherText: map(r.otherText, (k, v) => (personal.has(k) ? REDACTED : scrubText(v))),
    comments: map(r.comments, (k, v) => (personal.has(k) ? REDACTED : scrubText(v))),
    hidden: opts.keepHidden ? r.hidden : map(r.hidden, () => REDACTED),
    contactId: r.contactId && mode === "pseudonymised" && pseudonym ? pseudonym(r.contactId) : null,
    inviteId: null,
    ...("ip" in (r as object) ? { ip: null } : {}),
    ...("userAgent" in (r as object) ? { userAgent: null } : {}),
  };
}

// ---------------------------------------------------------------------------
// Age gate and DPIA screening
// ---------------------------------------------------------------------------

/**
 * Add an age question on a new first page and route respondents younger than minAge to a screenout ending
 * ("underage"). Returns a new survey; the ids are age_gate / q_age / underage.
 */
export function addAgeGate(survey: Survey, minAge: number, opts: { title?: string; endingTitle?: string; endingMessage?: string } = {}): Survey {
  if (survey.pages.some((p) => p.id === "age_gate")) throw new Error("The survey already has an age gate (page age_gate).");
  const page = {
    id: "age_gate",
    questions: [
      {
        id: "q_age",
        type: "open_text" as const,
        inputType: "number" as const,
        title: opts.title ?? "How old are you?",
        required: true,
        validation: { min: 0, max: 120 },
      },
    ],
    logic: [{ id: "age_gate_rule", if: { question: "q_age", op: "lt" as const, value: minAge }, then: [{ type: "end" as const, ending: "underage" }] }],
  };
  const ending = {
    id: "underage",
    kind: "screenout" as const,
    title: opts.endingTitle ?? "Thank you",
    message: opts.endingMessage ?? `This survey is for people aged ${minAge} or over. No answers were kept.`,
  };
  return {
    ...survey,
    pages: [page as Survey["pages"][number], ...survey.pages],
    // Keep a normal ending first: without one the engine would end every respondent on the screenout.
    endings: [
      ...((survey.endings ?? []).some((e) => (e.kind ?? "complete") === "complete") ? [] : [{ id: "thanks", title: "Thank you" }]),
      ...(survey.endings ?? []).filter((e) => e.id !== "underage"),
      ending,
    ],
    privacy: { ...(survey.privacy ?? {}), audience: { ...(survey.privacy?.audience ?? {}), minAge } },
  };
}

export interface DpiaCriterion {
  id: string;
  label: string;
  met: boolean | null;
  why: string;
}

/**
 * WP248 (EDPB-endorsed) screening criteria: two or more met usually means a DPIA is needed.
 * met = null: Wexmira can't tell; the organisation answers it.
 */
export function dpiaScreening(survey: Survey, facts: { contacts?: number; responses?: number; mcpFullAccess?: boolean } = {}): { criteria: DpiaCriterion[]; met: number; likelyNeeded: boolean } {
  const inv = dataInventory(survey);
  const special = inv.filter((i) => i.dataClass === "special" || i.dataClass === "criminal");
  const aud = survey.privacy?.audience ?? {};
  const identified = (survey.settings?.identification ?? "anonymous") !== "anonymous";
  const large = (facts.contacts ?? 0) >= 5000 || (facts.responses ?? 0) >= 5000;
  const criteria: DpiaCriterion[] = [
    { id: "evaluation", label: "Evaluation or scoring (profiling, predicting)", met: survey.pages.some((p) => p.questions.some((q) => "correctAnswer" in q && q.correctAnswer !== undefined)) || null, why: "Quiz scoring or segment scoring of individuals." },
    { id: "automated", label: "Automated decisions with legal or similar effect", met: survey.privacy?.automatedDecisions ? true : null, why: "privacy.automatedDecisions describes one." },
    { id: "monitoring", label: "Systematic monitoring", met: identified && (survey.privacy?.collection?.ip ?? "off") !== "off" ? true : null, why: "Identified respondents with IP addresses stored." },
    { id: "sensitive", label: "Special-category, criminal or highly personal data", met: special.length > 0, why: special.length ? `Questions ${special.map((i) => i.questionId).join(", ")}.` : "No question is marked special or criminal." },
    { id: "large_scale", label: "Large scale", met: large ? true : null, why: `${facts.contacts ?? 0} contacts, ${facts.responses ?? 0} responses (threshold used here: 5,000).` },
    { id: "matching", label: "Matching or combining datasets", met: identified && (survey.hiddenFields ?? []).length > 0 ? true : null, why: "Hidden fields filled from a contact list or CRM joined to answers." },
    { id: "vulnerable", label: "Vulnerable people (children, employees, patients...)", met: aud.childrenLikely || aud.employees ? true : null, why: aud.childrenLikely ? "Children may answer." : aud.employees ? "Respondents are employees." : "Not marked in privacy.audience." },
    { id: "innovative", label: "Innovative technology (e.g. AI agents reading identified answers)", met: facts.mcpFullAccess && identified ? true : null, why: facts.mcpFullAccess ? "MCP access with full personal data is enabled." : "MCP sees redacted or pseudonymised data." },
    { id: "prevents", label: "Prevents people from using a service or right", met: null, why: "The organisation decides." },
  ];
  const met = criteria.filter((c) => c.met === true).length;
  return { criteria, met, likelyNeeded: met >= 2 };
}
