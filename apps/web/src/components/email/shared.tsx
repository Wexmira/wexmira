/** Types and small helpers shared by the Email pages. */
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../../api";

export interface MailAccount {
  id: string;
  name: string;
  provider: string;
  fromEmail: string;
  ratePerMinute: number;
  dailyLimit: number | null;
  isDefault: boolean;
  verifiedAt: string | null;
}

export interface ContactList {
  id: string;
  name: string;
  members: number;
  createdAt: string;
}

export interface Contact {
  id: string;
  email: string;
  name: string | null;
  attributes: Record<string, string>;
  consentSource: string | null;
  consentAt: string | null;
  createdAt: string;
  suppressed: string | null;
}

export interface Campaign {
  id: string;
  surveyId: string;
  listId: string | null;
  accountId: string | null;
  listName: string | null;
  accountName: string | null;
  subject: string;
  bodyHtml?: string;
  bodyText?: string | null;
  status: "draft" | "scheduled" | "sending" | "paused" | "done" | "cancelled";
  sendAt: string | null;
  reminders: { afterDays: number; subject?: string }[];
  createdAt: string;
  stats: Record<string, number>;
  recipients?: { members: number; suppressed: number };
}

export interface QueueItem {
  id: string;
  campaignId: string | null;
  to: string;
  kind: string;
  status: string;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
  sentAt: string | null;
  respondedAt: string | null;
}

/** Load data with a reload function; errors land in `error`. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[], initial: T) {
  const [data, setData] = useState<T>(initial);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const reload = useCallback(async () => {
    try {
      setData(await fn());
      setError("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoaded(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, setError, reload, loaded };
}

/** Run an action: clears messages, shows an error or a notice, then reloads. */
export function useAction(reload: () => Promise<void>) {
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done?: string | ((r: any) => string)) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const r = await fn();
      if (done) setNotice(typeof done === "function" ? done(r) : done);
      await reload();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, error, notice, busy, setError, setNotice };
}

export function Messages({ error, notice }: { error?: string; notice?: string }) {
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
    </>
  );
}

export const STATUS_ORDER = ["queued", "sending", "sent", "failed", "suppressed", "cancelled"] as const;

/** Queue counts as small labelled numbers. */
export function QueueCounts({ stats }: { stats: Record<string, number> }) {
  const shown = STATUS_ORDER.filter((s) => stats[s]);
  if (!shown.length && !stats.responded) return <span className="muted small">nothing queued</span>;
  return (
    <span className="qcounts">
      {shown.map((s) => (
        <span key={s} className={`qc qc-${s}`}>
          {stats[s]} {s}
        </span>
      ))}
      {stats.responded !== undefined && <span className="qc qc-responded">{stats.responded} responded</span>}
    </span>
  );
}

/**
 * Parse CSV (RFC 4180: quotes, doubled quotes, commas and newlines inside
 * quotes). Also accepts semicolon or tab separated files, as Excel writes in
 * some locales.
 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0]!;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

/** Contacts from CSV rows: a header with an email column; name optional; every other column becomes an attribute. */
export function contactsFromCsv(rows: string[][]): { contacts: { email: string; name?: string; attributes?: Record<string, string> }[]; problem?: string } {
  const [head, ...body] = rows;
  if (!head) return { contacts: [], problem: "The file is empty" };
  const cols = head.map((h) => h.trim());
  const lower = cols.map((h) => h.toLowerCase());
  const ei = lower.findIndex((h) => h === "email" || h === "e-mail" || h === "email address");
  if (ei < 0) return { contacts: [], problem: "The first row needs an 'email' column" };
  const ni = lower.findIndex((h) => h === "name" || h === "full name");
  const contacts = body
    .map((r) => {
      const attributes: Record<string, string> = {};
      cols.forEach((h, i) => {
        if (i !== ei && i !== ni && h && r[i]?.trim()) attributes[h] = r[i]!.trim();
      });
      const name = ni >= 0 ? r[ni]?.trim() : "";
      return { email: (r[ei] ?? "").trim(), ...(name ? { name } : {}), ...(Object.keys(attributes).length ? { attributes } : {}) };
    })
    .filter((c) => c.email);
  return { contacts };
}
