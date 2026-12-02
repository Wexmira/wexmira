/**
 * Email queue worker. Claims due rows from the store, renders them, sends
 * them through the account's own transport and records the outcome.
 * Respects each account's per-minute rate and daily limit, never sends to
 * suppressed addresses, and adds RFC 8058 one-click unsubscribe headers
 * (required by Gmail and Yahoo for bulk senders).
 */
import type { QueueRow, Store } from "@wexmira/db";
import { createTransport, isPermanentError, type MailTransport, type SmtpConfig } from "./providers.js";
import { renderEmail } from "./template.js";

export interface WorkerOptions {
  /** Public base URL of the API, e.g. https://surveys.example.com */
  baseUrl: string;
  batchSize?: number;
  /** For tests: replace the real transport. */
  transportFactory?: (provider: string, config: SmtpConfig) => MailTransport;
}

export function links(baseUrl: string, row: Pick<QueueRow, "token">, surveyId: string) {
  const base = baseUrl.replace(/\/$/, "");
  return {
    surveyLink: `${base}/s/${encodeURIComponent(surveyId)}?t=${row.token}`,
    unsubscribeLink: `${base}/u/${row.token}`,
    privacyLink: `${base}/p/notice/${encodeURIComponent(surveyId)}`,
  };
}

export class MailWorker {
  private transports = new Map<string, MailTransport>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private store: Store,
    private opts: WorkerOptions,
  ) {}

  private async transport(accountId: string) {
    let t = this.transports.get(accountId);
    const acct = await this.store.getMailAccountSecret(accountId);
    if (!t) {
      const requireTls = await this.store.setting<boolean>("email.requireTls");
      t = (this.opts.transportFactory ?? createTransport)(acct.provider, { ...(acct.config as unknown as SmtpConfig), ...(requireTls ? {} : { allowInsecure: true }) });
      this.transports.set(accountId, t);
    }
    return { t, acct };
  }

  private async surveyFor(row: QueueRow): Promise<string> {
    return row.campaignId ? ((await this.store.getCampaign(row.campaignId))?.surveyId ?? "") : "";
  }

  /** How many more emails this account may send right now. */
  private async allowance(accountId: string, ratePerMinute: number, dailyLimit: number | null): Promise<number> {
    const minute = ratePerMinute - await this.store.sentSince(accountId, new Date(Date.now() - 60_000).toISOString());
    const day = dailyLimit === null ? Infinity : dailyLimit - await this.store.sentSince(accountId, new Date(Date.now() - 86_400_000).toISOString());
    return Math.max(0, Math.min(minute, day));
  }

  /** One pass over the queue. Returns counts for logging and tests. */
  async tick(): Promise<{ sent: number; failed: number; deferred: number; suppressed: number }> {
    const out = { sent: 0, failed: 0, deferred: 0, suppressed: 0 };
    // Admin > Email: "Pause all sending" keeps everything in the queue.
    if (await this.store.setting<boolean>("email.queuePaused")) return out;
    const maxAttempts = await this.store.setting<number>("email.maxAttempts");
    const suppressBounces = await this.store.setting<boolean>("email.suppressHardBounces");
    const unsubscribeHeaders = await this.store.setting<boolean>("email.listUnsubscribe");
    const rows = await this.store.claimDue(this.opts.batchSize ?? 50);
    const budget = new Map<string, number>();
    for (const row of rows) {
      if (!row.accountId) {
        await this.store.markFailed(row.id, "No mail account set", { permanent: true });
        out.failed++;
        continue;
      }
      if (row.kind !== "test" && await this.store.isSuppressed(row.toEmail)) {
        await this.store.markQueueSuppressed(row.id);
        out.suppressed++;
        continue;
      }
      const { t, acct } = await this.transport(row.accountId);
      if (!budget.has(acct.id)) budget.set(acct.id, await this.allowance(acct.id, acct.ratePerMinute, acct.dailyLimit));
      if (budget.get(acct.id)! <= 0) {
        // Over the rate limit: release the row untouched for the next minute.
        await this.store.deferQueued(row.id, new Date(Date.now() + 60_000).toISOString());
        out.deferred++;
        continue;
      }
      budget.set(acct.id, budget.get(acct.id)! - 1);

      const contact = row.contactId ? await this.store.getContact(row.contactId) : null;
      const l = links(this.opts.baseUrl, row, await this.surveyFor(row));
      const msg = renderEmail({ subject: row.subject, html: row.bodyHtml, text: row.bodyText }, { ...l, email: row.toEmail, name: contact?.name, attributes: contact?.attributes });
      try {
        const res = await t.send({
          from: acct.fromName ? `"${acct.fromName.replace(/"/g, "")}" <${acct.fromEmail}>` : acct.fromEmail,
          to: row.toEmail,
          ...(acct.replyTo ? { replyTo: acct.replyTo } : {}),
          subject: msg.subject,
          html: msg.html,
          text: msg.text,
          headers: {
            ...(unsubscribeHeaders ? { "List-Unsubscribe": `<${l.unsubscribeLink}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {}),
            "X-Wexmira-Token": row.token,
          },
        });
        await this.store.markSent(row.id, res.messageId);
        out.sent++;
      } catch (err) {
        const permanent = isPermanentError(err);
        await this.store.markFailed(row.id, err instanceof Error ? err.message : String(err), { permanent, maxAttempts });
        if (suppressBounces && permanent && Number((err as { responseCode?: number }).responseCode) === 550) {
          await this.store.suppress(row.toEmail, "bounce", err instanceof Error ? err.message : undefined);
        }
        out.failed++;
      }
    }
    if (rows.length) await this.store.finishCampaigns();
    return out;
  }

  start(intervalMs = 15_000): void {
    if (this.timer) return;
    const loop = async () => {
      try {
        await this.tick();
      } catch (e) {
        console.error("[mail] tick failed:", e);
      }
      this.timer = setTimeout(loop, intervalMs);
    };
    void loop();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const t of this.transports.values()) t.close();
    this.transports.clear();
  }
}
