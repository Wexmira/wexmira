/**
 * Distribution tools: the user's own mail accounts, contacts and lists,
 * invitation campaigns, the email queue, reminders and suppressions.
 * Sending is outward-facing, so send_campaign needs confirm: true and
 * the agent should show the preview to the user first.
 */
import { z } from "zod";
import { Id } from "@wexmira/schema";
import { MailWorker, PROVIDER_PRESETS, createTransport, links, renderEmail, unknownTags, type SmtpConfig } from "@wexmira/mail";
import { ToolError, type Ctx, peopleView, personalMode } from "../context.js";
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
        if (!a.pass && !a.oauth2) throw new ToolError("A password (or app password / API key) or OAuth2 is needed: pass `pass` or `oauth2`. Ask the user for it; don't invent one.");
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
        lawfulBasis: z
          .enum(["consent", "soft_opt_in", "contract", "legitimate_interests", "legal_obligation", "public_task", "vital_interests"])
          .optional()
          .describe("GDPR basis for emailing these contacts (for the whole file). Marketing campaigns only reach contacts with consent or soft_opt_in. Required when the instance setting privacy.requireContactBasis is on."),
        consentTextVersion: z.string().max(40).optional().describe("Version of the consent text they agreed to, if any."),
        listId: z.string().optional(),
        listName: z.string().optional().describe("Create a new list with this name."),
      }),
      handler: async ({ contacts, consentSource, lawfulBasis, consentTextVersion, listId, listName }) => {
        if (!lawfulBasis && (await ctx.store.setting<boolean>("privacy.requireContactBasis"))) throw new ToolError("This instance needs a lawful basis for every contact import (privacy.requireContactBasis): set lawfulBasis for the file.");
        if (listId && !(await ctx.store.listLists()).some((l) => l.id === listId)) throw new ToolError(`No list '${listId}'`);
        const list = listId ?? (listName ? await ctx.store.createList(listName) : undefined);
        const ids: string[] = [];
        const rejected: { email: string; reason: string }[] = [];
        for (const c of contacts) {
          try {
            ids.push(await ctx.store.upsertContact({ ...c, consentSource, consentAt: new Date().toISOString(), ...(lawfulBasis ? { lawfulBasis } : {}), ...(consentTextVersion ? { consentTextVersion } : {}) }));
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
        kind: z.enum(["research", "transactional", "marketing"]).optional().describe("research (default): a survey invitation; marketing: promotional content, sent only to contacts with consent or a soft opt-in on record (ePrivacy)."),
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
      description:
        "Render the campaign email exactly as it will be sent, with links. With email, the contact's name and attributes are merged in (contactFound says whether the contact exists); without it, a sample person.",
      input: z.object({ campaignId: z.string(), email: z.string().optional() }),
      readOnly: true,
      handler: async ({ campaignId, email }) => {
        const c = await ctx.store.getCampaign(campaignId);
        if (!c) throw new ToolError(`No campaign '${campaignId}'`);
        const l = links(ctx.baseUrl, { token: "PREVIEW" }, c.surveyId);
        const contact = email ? await ctx.store.findContactByEmail(email) : null;
        const person = contact
          ? { email: contact.email, name: contact.name, attributes: contact.attributes }
          : { email: email ?? "sample@example.com", name: email ? null : "Sample Person" };
        return { ...renderEmail({ subject: c.subject, html: c.bodyHtml, text: c.bodyText }, { ...l, ...person }), ...(email ? { contactFound: !!contact } : {}) };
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
      description: "Counts by status (queued, sending, sent, failed, suppressed, cancelled) and responded, overall or for one campaign; with list (a status or all), the latest rows with attempts, errors and the next retry time.",
      input: z.object({
        campaignId: z.string().optional(),
        list: z.enum(["all", "queued", "sending", "sent", "failed", "suppressed", "cancelled"]).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      }),
      readOnly: true,
      personal: true,
      handler: async ({ campaignId, list, limit }) => {
        const v = await peopleView(ctx);
        return {
        stats: await ctx.store.queueStats(campaignId),
        ...(list
          ? {
              rows: (await ctx.store.listQueue({ ...(campaignId ? { campaignId } : {}), ...(list !== "all" ? { status: list } : {}), limit: limit ?? 50 })).map((r) => ({
                id: r.id,
                campaignId: r.campaignId,
                to: v.email(r.toEmail),
                kind: r.kind,
                status: r.status,
                attempts: r.attempts,
                lastError: v.text(r.lastError),
                nextAttemptAt: r.nextAttemptAt,
                createdAt: r.createdAt,
                sentAt: r.sentAt,
                respondedAt: r.respondedAt,
              })),
            }
          : {}),
        };
      },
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
      personal: true,
      handler: async () => {
        const v = await peopleView(ctx);
        return (await ctx.store.listSuppressions()).map((r) => ({ ...r, email: v.email(r.email), detail: v.text(r.detail) }));
      },
    }),
    tool({
      name: "suppress_email",
      title: "Suppress address",
      description: "Stop all future email to an address (e.g. the person asked by phone). Queued emails to it are dropped.",
      input: z.object({ email: z.string().email(), reason: z.enum(["unsubscribe", "manual", "bounce", "complaint"]).optional() }),
      handler: async ({ email, reason }) => {
        await ctx.store.suppress(email, reason ?? "manual");
        await ctx.store.audit(ctx.actor ?? "mcp", "suppress_email", email, { reason: reason ?? "manual" });
        return { suppressed: email };
      },
    }),
    tool({
      name: "unsuppress_email",
      title: "Remove a suppression",
      description:
        "Allow email to an address again. Only for entries added manually or by a bounce (e.g. a fixed mailbox). People who unsubscribed or complained can't be re-added by you; they must opt in again themselves.",
      input: z.object({ email: z.string().email() }),
      handler: async ({ email }) => {
        await ctx.store.unsuppress(email);
        await ctx.store.audit(ctx.actor ?? "mcp", "unsuppress_email", email);
        return { unsuppressed: email };
      },
    }),
    tool({
      name: "update_mail_account",
      title: "Change mail account",
      description:
        "Change a sending account: name, sender, limits, default, or the server login (host, port, secure, user, pass, oauth2). Leave pass out to keep the stored password. A login change clears the verified mark: run test_mail_account again.",
      input: z.object({
        accountId: z.string(),
        name: z.string().min(1).optional(),
        fromEmail: z.string().email().optional(),
        fromName: z.string().nullable().optional(),
        replyTo: z.string().email().nullable().optional(),
        host: z.string().nullable().optional().describe("null = back to the provider's default host."),
        port: z.number().int().min(1).max(65535).nullable().optional(),
        secure: z.boolean().nullable().optional(),
        user: z.string().optional(),
        pass: z.string().optional(),
        oauth2: z.object({ clientId: z.string(), clientSecret: z.string(), refreshToken: z.string() }).nullable().optional(),
        ratePerMinute: z.number().int().min(1).max(1000).optional(),
        dailyLimit: z.number().int().min(1).nullable().optional(),
        isDefault: z.boolean().optional(),
      }),
      handler: async ({ accountId, host, port, secure, user, pass, oauth2, ...rest }) => {
        const login = Object.fromEntries(Object.entries({ host, port, secure, user, pass, oauth2 }).filter(([, v]) => v !== undefined));
        await ctx.store.updateMailAccount(accountId, { ...rest, ...(Object.keys(login).length ? { config: login } : {}) } as Parameters<typeof ctx.store.updateMailAccount>[1]);
        await ctx.store.audit(ctx.actor ?? "mcp", "update_mail_account", accountId, { ...rest, login: Object.keys(login) });
        return (await ctx.store.listMailAccounts()).find((a) => a.id === accountId);
      },
    }),
    tool({
      name: "remove_mail_account",
      title: "Remove mail account",
      description: "Delete a sending account and its stored credentials. Refused while emails are still waiting to go out through it.",
      input: z.object({ accountId: z.string(), confirm: z.literal(true) }),
      destructive: true,
      handler: async ({ accountId }) => {
        await ctx.store.deleteMailAccount(accountId);
        await ctx.store.audit(ctx.actor ?? "mcp", "remove_mail_account", accountId);
        return { removed: accountId };
      },
    }),
    tool({
      name: "list_contact_lists",
      title: "Contact lists",
      description: "Contact lists with their member counts.",
      input: z.object({}),
      readOnly: true,
      handler: async () => await ctx.store.listLists(),
    }),
    tool({
      name: "list_contacts",
      title: "List contacts",
      description: "Contacts (all, or one list), newest first, with consent source and whether the address is suppressed. search matches email or name.",
      input: z.object({ listId: z.string().optional(), search: z.string().optional(), limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional() }),
      readOnly: true,
      personal: true,
      handler: async ({ listId, search, limit, offset }) => {
        const r = await ctx.store.listContacts({ ...(listId ? { listId } : {}), ...(search ? { search } : {}), limit: limit ?? 50, offset: offset ?? 0 });
        if ((await personalMode(ctx)) === "full") return r;
        // Without personal-data access: no addresses, names or attributes, only ids and states.
        const mask = (e: string) => e.replace(/^(.).*@(.).*(\.[^.]+)$/, "$1***@$2***$3");
        return { ...r, contacts: r.contacts.map((c) => ({ ...c, email: mask(c.email), name: c.name ? "[redacted]" : null, attributes: Object.fromEntries(Object.keys(c.attributes).map((k) => [k, "[redacted]"])) })) };
      },
    }),
    tool({
      name: "rename_contact_list",
      title: "Rename list",
      description: "Give a contact list a new name.",
      input: z.object({ listId: z.string(), name: z.string().min(1).max(200) }),
      handler: async ({ listId, name }) => {
        await ctx.store.renameList(listId, name);
        return { listId, name };
      },
    }),
    tool({
      name: "remove_from_list",
      title: "Remove from list",
      description: "Take contacts off a list (they stay in the address book and on other lists).",
      input: z.object({ listId: z.string(), contactIds: z.array(z.string()).min(1).max(10_000) }),
      handler: async ({ listId, contactIds }) => ({ removed: await ctx.store.removeFromList(listId, contactIds) }),
    }),
    tool({
      name: "delete_contact_list",
      title: "Delete list",
      description: "Delete a list (its contacts stay). Refused while a draft, scheduled, sending or paused campaign uses it.",
      input: z.object({ listId: z.string(), confirm: z.literal(true) }),
      destructive: true,
      handler: async ({ listId }) => {
        await ctx.store.deleteList(listId);
        await ctx.store.audit(ctx.actor ?? "mcp", "delete_contact_list", listId);
        return { deleted: listId };
      },
    }),
    tool({
      name: "delete_contact",
      title: "Erase contact",
      description: "Erase a contact (e.g. a GDPR/PDPA request): removed from all lists, emails still waiting to them are cancelled. Their responses are kept; delete those with delete_response. A suppression for the address stays.",
      input: z.object({ contactId: z.string(), confirm: z.literal(true) }),
      destructive: true,
      handler: async ({ contactId }) => {
        await ctx.store.deleteContact(contactId);
        await ctx.store.audit(ctx.actor ?? "mcp", "delete_contact", contactId);
        return { deleted: contactId };
      },
    }),
    tool({
      name: "list_campaigns",
      title: "List campaigns",
      description: "Invitation campaigns (all, or for one survey), newest first: status (draft, scheduled, sending, paused, done, cancelled), list, account, reminders and queue counts.",
      input: z.object({ surveyId: Id.optional() }),
      readOnly: true,
      handler: async ({ surveyId }) => (await ctx.store.listCampaigns(surveyId)).map(({ bodyHtml: _h, bodyText: _t, ...c }) => c),
    }),
    tool({
      name: "get_campaign",
      title: "Campaign details",
      description: "One campaign with its email text, queue counts and, for a draft, how many list members would get it (suppressed ones are skipped).",
      input: z.object({ campaignId: z.string() }),
      readOnly: true,
      handler: async ({ campaignId }) => {
        const c = (await ctx.store.listCampaigns()).find((x) => x.id === campaignId);
        if (!c) throw new ToolError(`No campaign '${campaignId}'`);
        let recipients: { members: number; suppressed: number } | undefined;
        if (c.listId) {
          const { contacts } = await ctx.store.listContacts({ listId: c.listId, limit: 1_000_000 });
          recipients = { members: contacts.length, suppressed: contacts.filter((x) => x.suppressed).length };
        }
        return { ...c, ...(recipients ? { recipients } : {}) };
      },
    }),
    tool({
      name: "update_campaign",
      title: "Edit campaign",
      description: "Change a draft campaign (not yet sent): list, account, subject, body, schedule (sendAt, null = send when sent) or reminders.",
      input: z.object({
        campaignId: z.string(),
        listId: z.string().optional(),
        accountId: z.string().optional(),
        subject: z.string().min(1).optional(),
        bodyHtml: z.string().min(1).optional(),
        bodyText: z.string().nullable().optional(),
        sendAt: z.string().datetime({ offset: true }).nullable().optional(),
        reminders: z.array(z.object({ afterDays: z.number().min(1), subject: z.string().optional() })).max(3).optional(),
      }),
      handler: async ({ campaignId, ...patch }) => {
        if (patch.bodyHtml !== undefined && !patch.bodyHtml.includes("survey_link")) throw new ToolError("The body must contain {{survey_link}}.");
        const bad = unknownTags(`${patch.subject ?? ""} ${patch.bodyHtml ?? ""} ${patch.bodyText ?? ""}`);
        if (bad.length) throw new ToolError(`Unknown merge tags: ${bad.join(", ")}`);
        if (patch.listId && !(await ctx.store.listLists()).some((l) => l.id === patch.listId)) throw new ToolError(`No list '${patch.listId}'`);
        if (patch.accountId && !(await ctx.store.listMailAccounts()).some((a) => a.id === patch.accountId)) throw new ToolError(`No mail account '${patch.accountId}'`);
        await ctx.store.updateCampaign(campaignId, patch as Parameters<typeof ctx.store.updateCampaign>[1]);
        return await ctx.store.getCampaign(campaignId);
      },
    }),
    tool({
      name: "delete_campaign",
      title: "Delete campaign",
      description: "Delete a draft, done or cancelled campaign with its queue rows (invite links from it stop tracking responses). Cancel a sending campaign first.",
      input: z.object({ campaignId: z.string(), confirm: z.literal(true) }),
      destructive: true,
      handler: async ({ campaignId }) => {
        await ctx.store.deleteCampaign(campaignId);
        await ctx.store.audit(ctx.actor ?? "mcp", "delete_campaign", campaignId);
        return { deleted: campaignId };
      },
    }),
    tool({
      name: "retry_failed_emails",
      title: "Retry failed emails",
      description: "Put failed emails back on the queue (one queueId, a whole campaign, or all), with the attempt count reset. Suppressed addresses are skipped. Fix the cause first (e.g. the account login).",
      input: z.object({ campaignId: z.string().optional(), queueId: z.string().optional() }),
      handler: async ({ campaignId, queueId }) => await ctx.store.retryFailed({ ...(campaignId ? { campaignId } : {}), ...(queueId ? { queueId } : {}) }),
    }),
    tool({
      name: "cancel_email",
      title: "Cancel one email",
      description: "Drop one email that is still waiting in the queue.",
      input: z.object({ queueId: z.string() }),
      handler: async ({ queueId }) => {
        await ctx.store.cancelQueued(queueId);
        return { cancelled: queueId };
      },
    }),
  ];
}
