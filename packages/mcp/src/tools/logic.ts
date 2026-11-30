/**
 * Routing and quota tools: skip logic and branching rules, display
 * conditions, quotas, and a simulator so agents can test every path.
 */
import { z } from "zod";
import { Action, Condition, Id, Quota, ops, run } from "@wexmira/schema";
import { edit, ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id.");
const expectedRevision = z.number().int().optional().describe("Revision you last read (optimistic locking).");

const conditionHelp =
  'Condition examples: {"question":"nps","op":"lte","value":6} · {"question":"role","op":"equals","value":"buyer"} · {"question":"features","op":"includesAny","value":["a","b"]} · {"hidden":"segment","op":"equals","value":"smb"} · {"all":[...]} / {"any":[...]} / {"not":{...}}.';

export function logicTools(ctx: Ctx) {
  return [
    tool({
      name: "list_logic",
      title: "List routing logic",
      description: "Every branching/skip rule (with ids, in evaluation order per page) and every display condition (showIf) in the draft.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => ops.listLogic((await ctx.store.getDraft(surveyId)).survey),
    }),
    tool({
      name: "add_logic_rule",
      title: "Add branching / skip rule",
      description:
        `Add a rule to a page, checked after that page is answered: if the condition holds, run the actions. Actions: jumpTo a later page (skip logic / branching), end with an ending (screen out, early finish), setVariable (scoring). Rules run in order; the first jump/end wins. ${conditionHelp}`,
      input: z.object({
        surveyId,
        pageId: Id,
        id: Id.optional().describe("Rule id; generated (rule1, rule2...) when missing."),
        if: Condition,
        then: z.array(Action).min(1),
        index: z.number().int().min(0).optional().describe("Position among the page's rules. Default last."),
        expectedRevision,
      }),
      handler: async ({ surveyId, pageId, id, if: cond, then, index, expectedRevision }) =>
        edit(ctx, surveyId, (s) => ops.addLogicRule(s, pageId, { ...(id ? { id } : {}), if: cond, then }, index), expectedRevision),
    }),
    tool({
      name: "update_logic_rule",
      title: "Update branching / skip rule",
      description: "Replace a rule's condition and/or actions by rule id.",
      input: z.object({ surveyId, ruleId: Id, if: Condition.optional(), then: z.array(Action).min(1).optional(), expectedRevision }),
      handler: async ({ surveyId, ruleId, if: cond, then, expectedRevision }) =>
        edit(ctx, surveyId, (s) => ops.updateLogicRule(s, ruleId, { ...(cond ? { if: cond } : {}), ...(then ? { then } : {}) }), expectedRevision),
    }),
    tool({
      name: "move_logic_rule",
      title: "Reorder rule",
      description: "Change a rule's position within its page (order matters: the first matching jump/end wins).",
      input: z.object({ surveyId, ruleId: Id, index: z.number().int().min(0), expectedRevision }),
      handler: async ({ surveyId, ruleId, index, expectedRevision }) => edit(ctx, surveyId, (s) => ops.moveLogicRule(s, ruleId, index), expectedRevision),
    }),
    tool({
      name: "remove_logic_rule",
      title: "Remove rule",
      description: "Delete a branching/skip rule by id.",
      input: z.object({ surveyId, ruleId: Id, expectedRevision }),
      destructive: true,
      handler: async ({ surveyId, ruleId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.removeLogicRule(s, ruleId), expectedRevision),
    }),
    tool({
      name: "set_display_condition",
      title: "Set display condition",
      description: `Show a page or question only when a condition holds (showIf). condition: null removes it. ${conditionHelp}`,
      input: z.object({ surveyId, targetId: Id.describe("Page or question id."), condition: Condition.nullable(), expectedRevision }),
      handler: async ({ surveyId, targetId, condition, expectedRevision }) => edit(ctx, surveyId, (s) => ops.setShowIf(s, targetId, condition), expectedRevision),
    }),
    tool({
      name: "list_quotas",
      title: "List quotas with progress",
      description: "Quota definitions in the draft with completed counts so far (from live responses) and how many remain.",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => {
        const { survey } = await ctx.store.getDraft(surveyId);
        const counts = await ctx.store.quotaCounts(surveyId);
        return (survey.quotas ?? []).map((q) => ({ ...q, completed: counts[q.id] ?? 0, remaining: Math.max(0, q.limit - (counts[q.id] ?? 0)), full: (counts[q.id] ?? 0) >= q.limit }));
      },
    }),
    tool({
      name: "set_quota",
      title: "Add or update quota",
      description:
        `Add or replace a quota by id: a limit on completed responses matching a condition (e.g. 200 buyers, 50 per region). When full, matching respondents see the quota's ending (default: the quota_full end page). Set checkAfterPage to the screener page so full cells exit early. active:false counts without screening out. ${conditionHelp}`,
      input: z.object({ surveyId, quota: Quota, expectedRevision }),
      handler: async ({ surveyId, quota, expectedRevision }) => edit(ctx, surveyId, (s) => ops.upsertQuota(s, quota), expectedRevision),
    }),
    tool({
      name: "remove_quota",
      title: "Remove quota",
      description: "Delete a quota definition (its counts are kept for the record).",
      input: z.object({ surveyId, quotaId: Id, expectedRevision }),
      destructive: true,
      handler: async ({ surveyId, quotaId, expectedRevision }) => edit(ctx, surveyId, (s) => ops.removeQuota(s, quotaId), expectedRevision),
    }),
    tool({
      name: "simulate_response",
      title: "Simulate a respondent",
      description:
        "Run a set of answers through the draft without storing anything: the pages seen, the ending reached, the answers kept (computed fields filled in), variables, quotas matched, quiz score, validation issues and answers that would be dropped. Pass quotaCounts to test full quotas, seed for random page order, timings for time limits. Use it to check every branch after editing logic.",
      input: z.object({
        surveyId,
        answers: z.record(z.string(), z.unknown()),
        hidden: z.record(z.string(), z.string()).optional(),
        otherText: z.record(z.string(), z.string()).optional(),
        quotaCounts: z.record(z.string(), z.number().int()).optional().describe("Pretend these completed counts; default: live counts."),
        language: z.string().optional(),
        seed: z.string().optional().describe("Randomisation seed: replays one respondent's order of random page groups."),
        timings: z.record(z.string(), z.number().min(0)).optional().describe("Seconds per page id, to test time limits."),
      }),
      readOnly: true,
      handler: async ({ surveyId, answers, hidden, otherText, quotaCounts, language, seed, timings }) => {
        const { survey } = await ctx.store.getDraft(surveyId);
        if (!survey.pages.length) throw new ToolError("Survey has no pages.");
        return run(survey, {
          answers: answers as never,
          ...(hidden ? { hidden } : {}),
          ...(otherText ? { otherText } : {}),
          ...(language ? { language } : {}),
          ...(seed ? { seed } : {}),
          ...(timings ? { timings } : {}),
          quotaCounts: quotaCounts ?? await ctx.store.quotaCounts(surveyId),
        });
      },
    }),
  ];
}
