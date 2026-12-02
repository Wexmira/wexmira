/**
 * Collecting answers: share links (with hidden fields and language), embed
 * code, collection rules (close date, response limit, identification, one
 * response per person, partial saves) and personal links handed out without
 * email. Collection rules are read from the draft, so they apply at once.
 */
import { z } from "zod";
import { Id, LanguageCode } from "@wexmira/schema";
import { edit, peopleView, ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id.");

export function collectTools(ctx: Ctx) {
  const base = () => ctx.baseUrl.replace(/\/$/, "");
  const surveyLink = (id: string, params: Record<string, string> = {}) => {
    const q = new URLSearchParams(params).toString();
    return `${base()}/s/${encodeURIComponent(id)}${q ? `?${q}` : ""}`;
  };

  return [
    tool({
      name: "get_share_links",
      title: "Share links and embed code",
      description:
        "The public link to a survey, a link with hidden-field values and a language preset (?segment=smb&lang=si), iframe embed code, and whether the survey takes responses now (and why not). Hidden fields not declared in the survey are refused.",
      input: z.object({
        surveyId,
        hidden: z.record(z.string(), z.string()).optional().describe("Values for declared hidden fields, e.g. { source: 'facebook' }."),
        language: LanguageCode.optional(),
      }),
      readOnly: true,
      handler: async ({ surveyId, hidden, language }) => {
        const { survey } = await ctx.store.getDraft(surveyId);
        const declared = new Set((survey.hiddenFields ?? []).map((h) => h.id));
        const unknown = Object.keys(hidden ?? {}).filter((k) => !declared.has(k));
        if (unknown.length) throw new ToolError(`Not hidden fields of this survey: ${unknown.join(", ")}. Add them with set_hidden_field first.`);
        if (language && !(survey.languages ?? [survey.defaultLanguage ?? "en"]).includes(language)) throw new ToolError(`The survey has no '${language}' translation.`);
        const link = surveyLink(surveyId);
        const withParams = surveyLink(surveyId, { ...(hidden ?? {}), ...(language ? { lang: language } : {}) });
        const status = await ctx.store.collectionStatus(surveyId);
        return {
          link,
          ...(withParams !== link ? { linkWithParams: withParams } : {}),
          embedHtml: `<iframe src="${withParams}" title="Survey" style="width:100%;min-height:640px;border:0" loading="lazy"></iframe>`,
          hiddenFields: [...declared],
          collection: status,
          note: status.accepting ? "The link takes responses now." : `The link does not take responses: ${status.reason}.`,
        };
      },
    }),
    tool({
      name: "set_collection_settings",
      title: "Collection settings",
      description:
        "When and how a survey collects answers: closeAt (ISO time; null = no end), responseLimit (completed responses; null = no limit), identification (anonymous: responses keep no link to the contact; optional; required: only personal invitation links work), oneResponsePerPerson (per invitation link), savePartial (store unfinished answers page by page). Applies at once, no re-publish needed. Open or close the survey with set_survey_status.",
      input: z.object({
        surveyId,
        closeAt: z.string().datetime({ offset: true }).nullable().optional(),
        responseLimit: z.number().int().min(1).nullable().optional(),
        identification: z.enum(["anonymous", "optional", "required"]).optional(),
        oneResponsePerPerson: z.boolean().optional(),
        savePartial: z.boolean().optional(),
        expectedRevision: z.number().int().optional(),
      }),
      handler: async ({ surveyId, expectedRevision, ...patch }) => {
        const r = await edit(
          ctx,
          surveyId,
          (s) => {
            const settings: Record<string, unknown> = { ...(s.settings ?? {}) };
            for (const [k, v] of Object.entries(patch)) {
              if (v === undefined) continue;
              if (v === null) delete settings[k];
              else settings[k] = v;
            }
            return { ...s, settings };
          },
          expectedRevision,
        );
        return { surveyId, revision: r.revision, collection: await ctx.store.collectionStatus(surveyId) };
      },
    }),
    tool({
      name: "create_personal_links",
      title: "Personal links for a list",
      description:
        "One personal survey link per contact on a list, for sending by SMS, chat or print instead of email. Each link fills the contact's hidden fields, counts as answered once used, and works with identification 'required' and one response per person. Contacts who already have a link keep it. Returns every link for the list.",
      input: z.object({ surveyId, listId: z.string(), label: z.string().max(200).optional().describe("Where the links go, e.g. 'WhatsApp, December'.") }),
      personal: true,
      handler: async ({ surveyId, listId, label }) => {
        const v = await peopleView(ctx);
        const r = await ctx.store.createLinks(surveyId, listId, label);
        await ctx.store.audit(ctx.actor ?? "mcp", "create_personal_links", surveyId, { listId, ...r });
        const links = (await ctx.store.listLinks(surveyId, { listId })).map((l) => ({ email: v.email(l.email), name: v.name(l.name), link: surveyLink(surveyId, { t: l.token }), respondedAt: l.respondedAt }));
        return { ...r, links };
      },
    }),
    tool({
      name: "list_personal_links",
      title: "List personal links",
      description: "Personal links of a survey (optionally only one list's contacts) with who has answered.",
      input: z.object({ surveyId, listId: z.string().optional() }),
      readOnly: true,
      personal: true,
      handler: async ({ surveyId, listId }) => {
        const v = await peopleView(ctx);
        const links = await ctx.store.listLinks(surveyId, listId ? { listId } : {});
        return {
          total: links.length,
          responded: links.filter((l) => l.respondedAt).length,
          links: links.map((l) => ({ token: l.token, email: v.email(l.email), name: v.name(l.name), label: l.label, link: surveyLink(surveyId, { t: l.token }), createdAt: l.createdAt, respondedAt: l.respondedAt })),
        };
      },
    }),
    tool({
      name: "delete_personal_links",
      title: "Withdraw personal links",
      description: "Withdraw personal links (the given tokens, or all of the survey's): they stop working. Responses already given stay.",
      input: z.object({ surveyId, tokens: z.array(z.string()).optional(), confirm: z.literal(true) }),
      destructive: true,
      handler: async ({ surveyId, tokens }) => {
        const n = await ctx.store.deleteLinks(surveyId, tokens);
        await ctx.store.audit(ctx.actor ?? "mcp", "delete_personal_links", surveyId, { deleted: n });
        return { deleted: n };
      },
    }),
  ];
}
