import assert from "node:assert/strict";
import { test } from "node:test";
import type { Survey } from "@wexmira/schema";
import { Store } from "./index.js";

const survey: Survey = {
  schemaVersion: 1,
  id: "fb",
  title: "Feedback",
  hiddenFields: [{ id: "staff" }],
  pages: [
    {
      id: "p1",
      questions: [
        { id: "score", type: "rating", title: "Score", required: true, allowComment: true },
        { id: "team", type: "single_choice", title: "Team", enableIf: { hidden: "staff", op: "equals", value: "1" }, defaultValue: "sales", options: [{ id: "sales", label: "Sales" }, { id: "ops", label: "Ops" }] },
      ],
    },
    { id: "p2", showIf: { question: "score", op: "lte", value: 2 }, questions: [{ id: "fix", type: "open_text", title: "What should we fix?", allowComment: true }] },
  ],
};

test("store keeps comments and saves the engine's accepted answers", () => {
  const store = new Store(":memory:");
  store.createSurvey(survey);
  store.publish("fb");
  const { response } = store.submitResponse("fb", {
    answers: { score: 5, team: "ops", fix: "forged" },
    comments: { score: "Great service", fix: "never shown" },
  });
  assert.equal(response!.status, "complete");
  assert.deepEqual(response!.answers, { score: 5, team: "sales" }, "read-only default kept, unseen page dropped");
  assert.deepEqual(response!.comments, { score: "Great service" });
  store.close();
});
