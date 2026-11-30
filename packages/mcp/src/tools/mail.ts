/**
 * Distribution tools: the user's own mail accounts, contacts and lists,
 * invitation campaigns, the email queue, reminders and suppressions.
 * Sending is outward-facing, so send_campaign needs confirm: true and
 * the agent should show the preview to the user first.
 */
import { z } from "zod";
import { Id } from "@wexmira/schema";
import { MailWorker, PROVIDER_PRESETS, createTransport, links, renderEmail, unknownTags, type SmtpConfig } from "@wexmira/mail";
import { ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const providerIds = Object.keys(PROVIDER_PRESETS) as [string, ...string[]];

export function mailTools(ctx: Ctx) {
  const worker = new MailWorker(ctx.store, { baseUrl: ctx.baseUrl });
  return [
    tool({
      name: "list_mail_providers",
      title: "Mail provider presets",
      description: "Supported sending providers (Gmail, Google Workspace, Outlook, any SMTP, SES, SendGrid, Mailgun, Postmark, Resend, Brevo, Zoho) with default host/port and setup notes.",
      input: z.object({}),
      readOnly: true,
      handler: async () => PROVIDER_PRESETS,
    }),
    tool({
      name: "add_mail_account",
      title: "Add mail account",
      description:
        "Connect the user's own sending account. Credentials are encrypted at rest (needs WEXMIRA_SECRET) and never returned. Ask the user for the password or app password; do not invent one. Set ratePerMinute/dailyLimit to stay within the provider's limits (Gmail: about 500/day).",
      input: z.object({
        name: z.string(),
        provider: z.enum(providerIds),
        fromEmail: z.string().email(),
        fromName: z.string().optional(),
        replyTo: z.string().email().optional(),
        host: z.string().optional(),
        port: z.number().int().optional(),
        secure: z.boolean().optional(),
        user: z.string(),
        pass: z.string().optional(),
        oauth2: z.object({ clientId: z.string(), clientSecret: z.string(), refreshToken: z.string() }).optional(),
        ratePerMinute: z.number().int().min(1).max(1000).optional(),
        dailyLimit: z.number().int().min(1).optional(),
        isDefault: z.boolean().optional(),
      }),
      handler: async (a) => {
        const config: SmtpConfig = { user: a.user, ...(a.pass ? { pass: a.pass } : {}), ...(a.oauth2 ? { oauth2: a.oauth2 } : {}), ...(a.host ? { host: a.host } : {}), ...(a.port ? { port: a.port } : {}), ...(a.secure !== undefined ? { secure: a.secure } : {}) };
        const id = await ctx.store.addMailAccount({
          name: a.name,
          provider: a.provider,
          fromEmail: a.fromEmail,
          ...(a.fromName ? { fromName: a.fromName } : {}),
          ...(a.replyTo ? { replyTo: a.replyTo } : {}),
          config,
          ...(a.ratePerMinute ? { ratePerMinute: a.ratePerMinute } : {}),
          ...(a.dailyLimit ? { dailyLimit: a.dailyLimit } : {}),
          ...(a.isDefault ? { isDefault: true } : {}),
        });
        await ctx.store.audit(ctx.actor ?? "mcp", "add_mail_account", id, { provider: a.provider, fromEmail: a.fromEmail });
        return { id, next: "Run test_mail_account to check the login." };
      },
    }),
    tool({
      name: "list_mail_accounts",
      title: "List mail accounts",
      description: "Connected sending accounts (no credentials).",
      input: z.object({}),
      readOnly: true,
      handler: async () => await ctx.store.listMailAccounts(),
    }),
    tool({
      name: "test_mail_account",
      title: "Test mail account",
      description: "Log in to the account's server to check the settings. With sendTo, also sends one test email to that address.",
      input: z.object({ accountId: z.string(), sendTo: z.string().email().optional() }),
      handler: async ({ accountId, sendTo }) => {
        const acct = await ctx.store.getMailAccountSecret(accountId);
        const t = createTransport(acct.provider, acct.config as unknown as SmtpConfig);
        try {
          await t.verify();
          await ctx.store.markMailAccountVerified(accountId);
          if (sendTo) {
            const r = await t.send({ from: acct.fromEmail, to: sendTo, subject: "Wexmira test email", html: "<p>Your mail settings work.</p>", text: "Your mail settings work." });
            return { verified: true, testMessageId: r.messageId };
          }
          return { verified: true };
        } catch (e) {
          throw new ToolError(`Login failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          t.close();
        }
      },
    }),
    tool({
      name: "import_contacts",
      title: "Import contacts",
      description:
        "Add or update contacts and optionally put them on a list (created by name if new). Record where consent came from (consentSource). Suppressed addresses are kept but never emailed. Attributes fill hidden fields and {{contact.x}} merge tags.",
      input: z.object({
        contacts: z.array(z.object({ email: z.string(), name: z.string().optional(), attributes: z.record(z.string(), z.string()).optional() })).min(1).max(10_000),
        consentSource: z.string().describe("e.g. 'customer database, transactional relationship' or 'signup form 2026-10'."),
        listId: z.string().optional(),
        listName: z.string().optional().describe("Create a new list with this name."),
      }),
      handler: async ({ contacts, consentSource, listId, listName }) => {
        const list = listId ?? (listName ? await ctx.store.createList(listName) : undefined);
        const ids: string[] = [];
        const rejected: { email: string; reason: string }[] = [];
        for (const c of contacts) {
          try {
            ids.push(await ctx.store.upsertContact({ ...c, consentSource, consentAt: new Date().toISOString() }));
          } catch (e) {
            rejected.push({ email: c.email, reason: e instanceof Error ? e.message : String(e) });
          }
        }
        if (list) await ctx.store.addToList(list, ids);
        let suppressed = 0;
        for (const c of contacts) if (await ctx.store.isSuppressed(c.email)) suppressed++;
        return { listId: list ?? null, imported: ids.length, rejected, suppressed };
      },
    }),
    tool({
      name: "create_campaign",
      title: "Create invitation campaign",
      description:
        "Draft an invitation email for a survey and a contact list. Merge tags: {{survey_link}} (required), {{unsubscribe_link}}, {{name}}, {{first_name}}, {{email}}, {{contact.<attribute>}}. An unsubscribe footer is added automatically if missing. Nothing is sent until send_campaign.",
      input: z.object({
        surveyId: Id,
        listId: z.string(),
        accountId: z.string().optional().describe("Default: the default mail account."),
        subject: z.string().min(1),
        bodyHtml: z.string().min(1),
        bodyText: z.string().optional(),
        sendAt: z.string().datetime({ offset: true }).optional().describe("Schedule; default as soon as sent."),
        reminders: z.array(z.object({ afterDays: z.number().min(1), subject: z.string().optional() })).max(3).optional(),
      }),
      handler: async (c) => {
        if (!c.bodyHtml.includes("survey_link")) throw new ToolError("The body must contain {{survey_link}}.");
        const bad = unknownTags(`${c.subject} ${c.bodyHtml} ${c.bodyText ?? ""}`);
        if (bad.length) throw new ToolError(`Unknown merge tags: ${bad.join(", ")}`);
        const accounts = await ctx.store.listMailAccounts();
        const accountId = c.accountId ?? accounts.find((a) => a.isDefault)?.id ?? accounts[0]?.id;
        if (!accountId) throw new ToolError("No mail account. Add one with add_mail_account.");
        if ((await ctx.store.getSurveyRow(c.surveyId)).status !== "open") throw new ToolError("Publish the survey (publish_survey) before creating a campaign.");
        const id = await ctx.store.createCampaign({ ...c, accountId } as Parameters<typeof ctx.store.createCampaign>[0]);
        return { campaignId: id, next: "Show preview_campaign_email to the user, then send_campaign with confirm: true." };
      },
    }),
    tool({
      name: "preview_campaign_email",
      title: "Preview invitation",
      description: "Render the campaign email for one contact (or a sample) exactly as it will be sent, with links.",
      input: z.object({ campaignId: z.string(), email: z.string().optional() }),
      readOnly: true,
      handler: async ({ campaignId, email }) => {
        const c = await ctx.store.getCampaign(campaignId);
        if (!c) throw new ToolError(`No campaign '${campaignId}'`);
        const l = links(ctx.baseUrl, { token: "PREVIEW" }, c.surveyId);
        return renderEmail({ subject: c.subject, html: c.bodyHtml, text: c.bodyText }, { ...l, email: email ?? "sample@example.com", name: "Sample Person" });
      },
    }),
    tool({
      name: "send_campaign",
      title: "Send campaign",
      description:
        "Queue one invitation per list member (skipping suppressed and already-invited contacts). Emails go out through the queue at the account's rate limit. Requires confirm: true after the user approved the preview and the recipient count.",
      input: z.object({ campaignId: z.string(), confirm: z.literal(true) }),
      destructive: true,
      handler: async ({ campaignId }) => {
        const r = await ctx.store.enqueueCampaign(campaignId);
        await ctx.store.audit(ctx.actor ?? "mcp", "send_campaign", campaignId, r);
        return { ...r, next: "The API server's worker sends them; or call process_email_queue." };
      },
    }),
    tool({
      name: "process_email_queue",
      title: "Process email queue now",
      description: "Run one pass of the email worker (sends due emails within rate limits). Useful when no API server is running.",
      input: z.object({}),
      handler: async () => worker.tick(),
    }),
    tool({
      name: "email_queue_status",
      title: "Email queue status",
      description: "Counts by status (queued, sending, sent, failed, suppressed, cancelled) and responded, overall or for one campaign; with list, the latest rows and errors.",
      input: z.object({ campaignId: z.string().optional(), list: z.enum(["queued", "sent", "failed", "suppressed", "cancelled"]).optional(), limit: z.number().int().max(500).optional() }),
      readOnly: true,
      handler: async ({ campaignId, list, limit }) => ({
        stats: await ctx.store.queueStats(campaignId),
        ...(list
          ? {
              rows: (await ctx.store.listQueue({ ...(campaignId ? { campaignId } : {}), status: list, limit: limit ?? 50 })).map((r) => ({ id: r.id, to: r.toEmail, kind: r.kind, status: r.status, attempts: r.attempts, lastError: r.lastError, nextAttemptAt: r.nextAttemptAt })),
            }
          : {}),
      }),
    }),
    tool({
      name: "control_campaign",
      title: "Pause, resume or cancel",
      description: "pause: stop sending (queued emails wait). resume: continue. cancel: drop every queued email.",
      input: z.object({ campaignId: z.string(), action: z.enum(["pause", "resume", "cancel"]) }),
      handler: async ({ campaignId, action }) => {
        await ctx.store.setCampaignStatus(campaignId, action === "pause" ? "paused" : action === "resume" ? "sending" : "cancelled");
        return { campaignId, action, stats: await ctx.store.queueStats(campaignId) };
      },
    }),
    tool({
      name: "send_reminders",
      title: "Send reminders",
      description: "Queue a reminder for invitees who have not responded or unsubscribed and were invited at least afterDays ago. Requires confirm: true.",
      input: z.object({ campaignId: z.string(), afterDays: z.number().min(1), subject: z.string().optional(), confirm: z.literal(true) }),
      handler: async ({ campaignId, afterDays, subject }) => ({ queued: await ctx.store.enqueueReminders(campaignId, afterDays, subject) }),
    }),
    tool({
      name: "list_suppressions",
      title: "Unsubscribes and bounces",
      description: "Addresses that will never be emailed again (unsubscribed, bounced, complained or added manually).",
      input: z.object({}),
      readOnly: true,
      handler: async () => await ctx.store.listSuppressions(),
    }),
    tool({
      name: "suppress_email",
      title: "Suppress address",
      description: "Stop all future email to an address (e.g. the person asked by phone). Queued emails to it are dropped.",
      input: z.object({ email: z.string().email(), reason: z.enum(["unsubscribe", "manual", "bounce", "complaint"]).optional() }),
      handler: async ({ email, reason }) => {
        await ctx.store.suppress(email, reason ?? "manual");
        return { suppressed: email };
      },
    }),
  ];
}
