/** GDPR helpers on the survey document: data classes, keyword detection, the privacy check, redaction, notice text, age gate, DPIA screening. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { addAgeGate, dataInventory, detectSensitive, dpiaScreening, effectiveDataClass, externalResources, noticeText, privacyProblems, redactResponse, run, scrubText, Survey, validateSurvey } from "./index.js";

const base = (over: Record<string, unknown> = {}) =>
  Survey.parse({
    schemaVersion: 1,
    id: "pv",
    title: "Clinic feedback",
    pages: [
      {
        id: "p1",
        questions: [
          { id: "email", type: "open_text", inputType: "email", title: "Your email" },
          { id: "health", type: "single_choice", title: "Do you have a long-term illness?", options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] },
          { id: "comments", type: "open_text", title: "Anything else?" },
          { id: "nps", type: "nps", title: "Would you recommend us?" },
        ],
      },
    ],
    ...over,
  });

test("data classes: defaults by type, explicit wins, keywords suggest special in en/si/ta", () => {
  const s = base();
  const inv = dataInventory(s);
  assert.equal(inv.find((i) => i.questionId === "email")!.dataClass, "personal");
  assert.equal(inv.find((i) => i.questionId === "nps")!.dataClass, "none");
  assert.deepEqual(inv.find((i) => i.questionId === "health")!.detected, ["health"]);
  assert.equal(inv.find((i) => i.questionId === "health")!.suggested, "special");
  assert.deepEqual(detectSensitive("ඔබගේ ආගම කුමක්ද?"), ["religion"]);
  assert.deepEqual(detectSensitive("உங்கள் அரசியல் கருத்து"), ["politics"]);
  assert.deepEqual(detectSensitive("How was the parking?"), []);
  // "vote" must match the word, not "devoted".
  assert.deepEqual(detectSensitive("A devoted customer"), []);
  const q = { id: "x", type: "open_text", title: "Name", dataClass: "personal" } as never;
  assert.equal(effectiveDataClass(q), "personal");
});

test("privacy check: notice, special categories, pre-ticked consent, unknown purpose, external resources, anonymous with identifiers", () => {
  const noNotice = privacyProblems(base());
  assert.ok(noNotice.errors.some((e) => e.path === "$.privacy.notice"));
  assert.ok(noNotice.personalData.some((r) => /question/.test(r)));
  assert.ok(noNotice.warnings.some((w) => /anonymous but questions email/.test(w.message)));
  assert.ok(noNotice.warnings.some((w) => /health/.test(w.message) && /set_data_class/.test(w.message)));

  const s = base({
    privacy: {
      notice: { short: "We run this survey.", policyVersion: "1" },
      purposes: [{ id: "care", text: "Improve care", lawfulBasis: "consent" }],
      consent: { items: [{ id: "c1", label: "I agree", purposeId: "nope", defaultChecked: true }] },
    },
    theme: { logoUrl: "https://cdn.example.com/logo.png", customCss: ".q{background:url(https://evil.example/x.png)}" },
  });
  const withSpecial = { ...s, pages: [{ ...s.pages[0]!, questions: s.pages[0]!.questions.map((q) => (q.id === "health" ? { ...q, dataClass: "special" as const } : q)) }] };
  const c = privacyProblems(withSpecial);
  const paths = c.errors.map((e) => e.path);
  assert.ok(paths.includes("$.privacy.specialCategoryCondition"));
  assert.ok(paths.includes("$.privacy.consent.items[0].defaultChecked"));
  assert.ok(paths.includes("$.privacy.consent.items[0].purposeId"));
  assert.ok(!paths.includes("$.privacy.notice"));
  assert.ok(c.warnings.some((w) => /cdn\.example\.com/.test(w.message) && /evil\.example/.test(w.message)));
  assert.deepEqual(externalResources(s).map((e) => new URL(e.url).hostname).sort(), ["cdn.example.com", "evil.example"]);

  const ok = privacyProblems(
    base({
      pages: [{ id: "p1", questions: [{ id: "nps", type: "nps", title: "Would you recommend us?" }] }],
    }),
  );
  assert.deepEqual([ok.errors, ok.personalData], [[], []]);
  // The privacy block is part of the survey format: a full survey with it still validates.
  assert.equal(validateSurvey(withSpecial).ok, true);
});

test("redaction: personal answers, hidden fields, free text and contact ids for callers without access", () => {
  const s = base();
  const r = { id: "r1", answers: { email: "ana@example.com", comments: "Call me on +94 77 123 4567 or ana@example.com, NIC 199012345678", nps: 9 }, otherText: {}, comments: {}, hidden: { customer_id: "C-77" }, contactId: "c-1", inviteId: "tok" };
  const red = redactResponse(s, r, "redacted");
  assert.equal(red.answers.email, "[redacted]");
  assert.equal(red.answers.nps, 9);
  assert.equal(red.answers.comments, "Call me on [phone] or [email], NIC [id]");
  assert.deepEqual([red.hidden, red.contactId, red.inviteId], [{ customer_id: "[redacted]" }, null, null]);
  const pseudo = redactResponse(s, r, "pseudonymised", (id) => `p_${id}`);
  assert.equal(pseudo.contactId, "p_c-1");
  assert.equal(redactResponse(s, r, "full"), r);
  assert.equal(redactResponse(s, r, "redacted", undefined, { keepHidden: true }).hidden.customer_id, "C-77");
  assert.equal(scrubText("no numbers here"), "no numbers here");
});

test("notice text covers controller, purposes with basis, rights and the consent wording, per language", () => {
  const s = base({
    defaultLanguage: "en",
    languages: ["en", "si"],
    privacy: {
      notice: { short: { en: "Short notice", si: "කෙටි දැන්වීම" }, policyVersion: "2026-12" },
      controllers: [{ name: "Acme", contact: "privacy@acme.example" }],
      purposes: [{ id: "svc", text: "Improve the service", lawfulBasis: "legitimate_interests", legitimateInterest: "Feedback" }],
      consent: { items: [{ id: "c1", label: { en: "I agree", si: "මම එකඟයි" }, required: true }] },
    },
  });
  const en = noticeText(s, "en");
  assert.match(en, /Controller: Acme, privacy@acme\.example/);
  assert.match(en, /Legitimate interests \(Art\. 6\(1\)\(f\)\): Feedback/);
  assert.match(en, /Consent c1: I agree/);
  assert.match(en, /Version: 2026-12/);
  assert.match(noticeText(s, "si"), /කෙටි දැන්වීම[\s\S]*මම එකඟයි/);
  assert.notEqual(noticeText(s, "si"), en);
});

test("age gate: under-age respondents end on 'underage' and nothing else is asked", () => {
  const s = addAgeGate(base({ privacy: { notice: { short: "x", policyVersion: "1" } } }), 16);
  assert.equal(s.pages[0]!.id, "age_gate");
  assert.equal(s.privacy?.audience?.minAge, 16);
  assert.equal(validateSurvey(s).ok, true);
  const young = run(s, { answers: { q_age: 12 } }, true);
  assert.deepEqual([young.finished, young.ending], [true, "underage"]);
  const adult = run(s, { answers: { q_age: 30 } }, false);
  assert.notEqual(adult.ending, "underage");
  assert.throws(() => addAgeGate(s, 18), /already has an age gate/);
});

test("DPIA screening counts the WP248 criteria Wexmira can see", () => {
  const s = base({ settings: { identification: "required" }, hiddenFields: [{ id: "customer_id" }], privacy: { audience: { employees: true } } });
  const special = { ...s, pages: [{ ...s.pages[0]!, questions: s.pages[0]!.questions.map((q) => (q.id === "health" ? { ...q, dataClass: "special" as const } : q)) }] };
  const d = dpiaScreening(special, { contacts: 10_000 });
  const met = d.criteria.filter((c) => c.met === true).map((c) => c.id);
  assert.deepEqual(met.sort(), ["large_scale", "matching", "sensitive", "vulnerable"]);
  assert.equal(d.likelyNeeded, true);
  assert.equal(dpiaScreening(base()).likelyNeeded, false);
});
