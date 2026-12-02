/**
 * Sending providers. Every account is the user's own: Wexmira never
 * sends through a shared server. All the listed services accept SMTP, so
 * one nodemailer transport covers them; HTTP API transports (SES v2,
 * Resend, Postmark, SendGrid, Mailgun) are planned for webhooks and speed.
 */
import nodemailer, { type Transporter } from "nodemailer";

export type ProviderId = "smtp" | "gmail" | "google_workspace" | "outlook" | "ses" | "sendgrid" | "mailgun" | "postmark" | "resend" | "brevo" | "zoho";

export interface SmtpConfig {
  /** Allow an unencrypted SMTP connection (email.requireTls off). */
  allowInsecure?: boolean;
  host?: string;
  port?: number;
  secure?: boolean;
  user: string;
  /** Password, app password or API key. */
  pass?: string;
  /** Gmail / Workspace / Outlook OAuth2 instead of a password. */
  oauth2?: { clientId: string; clientSecret: string; refreshToken: string };
}

export const PROVIDER_PRESETS: Record<ProviderId, { label: string; host?: string; port?: number; secure?: boolean; notes: string }> = {
  smtp: { label: "Any SMTP server", notes: "Enter host, port and login from your provider." },
  gmail: {
    label: "Gmail",
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    notes: "Use an app password (2-Step Verification on) or OAuth2. Personal Gmail allows about 500 recipients a day.",
  },
  google_workspace: {
    label: "Google Workspace",
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    notes: "App password or OAuth2. About 2,000 recipients a day per user.",
  },
  outlook: { label: "Outlook / Microsoft 365", host: "smtp.office365.com", port: 587, secure: false, notes: "SMTP AUTH must be enabled for the mailbox; OAuth2 recommended." },
  ses: { label: "Amazon SES", host: "email-smtp.us-east-1.amazonaws.com", port: 465, secure: true, notes: "Use SES SMTP credentials; change the region in host." },
  sendgrid: { label: "SendGrid", host: "smtp.sendgrid.net", port: 465, secure: true, notes: "User is the literal 'apikey', password is the API key." },
  mailgun: { label: "Mailgun", host: "smtp.mailgun.org", port: 465, secure: true, notes: "Use the domain's SMTP login." },
  postmark: { label: "Postmark", host: "smtp.postmarkapp.com", port: 587, secure: false, notes: "User and password are both the server token." },
  resend: { label: "Resend", host: "smtp.resend.com", port: 465, secure: true, notes: "User 'resend', password is the API key." },
  brevo: { label: "Brevo", host: "smtp-relay.brevo.com", port: 587, secure: false, notes: "Use the SMTP key from the Brevo console." },
  zoho: { label: "Zoho Mail", host: "smtp.zoho.com", port: 465, secure: true, notes: "App-specific password recommended." },
};

export interface OutgoingMessage {
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
}

export interface MailTransport {
  send(msg: OutgoingMessage): Promise<{ messageId: string }>;
  verify(): Promise<void>;
  close(): void;
}

export function createTransport(provider: string, config: SmtpConfig): MailTransport {
  const preset = PROVIDER_PRESETS[provider as ProviderId] ?? PROVIDER_PRESETS.smtp;
  const host = config.host ?? preset.host;
  if (!host) throw new Error("SMTP host is required");
  const port = config.port ?? preset.port ?? 587;
  const t: Transporter = nodemailer.createTransport({
    host,
    port,
    secure: config.secure ?? preset.secure ?? port === 465,
    // Never fall back to plain text on port 587/25 (GDPR Art. 32), except for test servers on this machine.
    requireTLS: !(config.secure ?? preset.secure ?? port === 465) && !config.allowInsecure && !/^(localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(host),
    auth: config.oauth2 ? { type: "OAuth2", user: config.user, ...config.oauth2 } : { user: config.user, pass: config.pass ?? "" },
    pool: true,
    maxConnections: 2,
  });
  return {
    async send(msg) {
      const info = await t.sendMail(msg);
      return { messageId: String(info.messageId ?? "") };
    },
    async verify() {
      await t.verify();
    },
    close() {
      t.close();
    },
  };
}

/** SMTP reply codes 5xx (except 552 mailbox full) mean retrying will not help. */
export function isPermanentError(err: unknown): boolean {
  const code = Number((err as { responseCode?: number })?.responseCode);
  return code >= 500 && code < 600 && code !== 552;
}
