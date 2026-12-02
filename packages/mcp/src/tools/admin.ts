/**
 * Instance administration for agents: settings (no secrets), overview numbers,
 * system health, the audit log and a database connection check. On the web
 * these tools need the admin role.
 */
import { statfs } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { describeDb, MIGRATIONS, SETTING_BY_KEY, SETTING_GROUPS, testConnection, type SettingGroup, type Store } from "@wexmira/db";
import { peopleView, ToolError, type Ctx } from "../context.js";
import { tool } from "../registry.js";

const VERSION: string = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const startedAt = Date.now();

/** Versions, uptime, database, migrations, queue sizes, table sizes, memory and disk. Shared with the API's health page. */
export async function systemHealth(store: Store) {
  const ping = await store.ping().catch((e: Error) => ({ engine: store.engine, version: `unreachable: ${e.message}` }));
  const applied = await store.migrations();
  const latest = Math.max(...MIGRATIONS.map((m) => m.id));
  let disk: { path: string; freeBytes: number; totalBytes: number } | null = null;
  try {
    const s = await statfs(process.cwd());
    disk = { path: process.cwd(), freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
  } catch {
    disk = null;
  }
  const mem = process.memoryUsage();
  const queue = await store.queueStats();
  return {
    app: { name: "Wexmira", version: VERSION, node: process.version, platform: `${process.platform} ${process.arch}`, pid: process.pid },
    uptimeSeconds: Math.round(process.uptime()),
    processStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    toolsLoadedAt: new Date(startedAt).toISOString(),
    database: { engine: store.engine, target: describeDb(store.config), version: ping.version, migrations: { applied, latest, pending: MIGRATIONS.map((m) => m.id).filter((id) => !applied.includes(id)) } },
    queue: { waiting: (queue.queued ?? 0) + (queue.sending ?? 0), failed: queue.failed ?? 0, byStatus: queue, paused: await store.setting<boolean>("email.queuePaused") },
    tables: await store.tableCounts(),
    memory: { rssBytes: mem.rss, heapUsedBytes: mem.heapUsed },
    disk,
    secretsConfigured: !!process.env.WEXMIRA_SECRET,
  };
}

/** Every string inside a value passed through f (numbers and keys unchanged). */
const scrubDeep = (x: unknown, f: (s: string) => string): unknown =>
  typeof x === "string" ? f(x) : Array.isArray(x) ? x.map((y) => scrubDeep(y, f)) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, scrubDeep(y, f)])) : x;

export function adminTools(ctx: Ctx) {
  const actor = () => ctx.actor ?? "mcp";
  return [
    tool({
      name: "get_settings",
      title: "Instance settings",
      description:
        "The instance settings (general, email, security, storage, exports, themes, localisation) with their values, defaults and where each comes from (default, database, env = read-only). Secret settings only show whether they are set.",
      input: z.object({ group: z.enum(SETTING_GROUPS as [SettingGroup, ...SettingGroup[]]).optional() }),
      readOnly: true,
      handler: async ({ group }) => await ctx.store.listSettings(group ? { group } : {}),
    }),
    tool({
      name: "update_settings",
      title: "Change settings",
      description:
        "Change instance settings: { \"general.name\": \"CX Lab\", \"email.maxAttempts\": 3, ... }; null puts one back to its default. Keys and allowed values: get_settings. Secret settings (passwords, webhook secrets) can only be set in the web admin, and settings fixed by an environment variable can't be changed here. Tell the user what you change.",
      input: z.object({ settings: z.record(z.string(), z.unknown()).describe("Setting key -> new value (or null for the default).") }),
      handler: async ({ settings }) => {
        const secret = Object.keys(settings).filter((k) => SETTING_BY_KEY.get(k)?.secret);
        if (secret.length) throw new ToolError(`Secret settings can only be changed in the web admin (Settings): ${secret.join(", ")}`);
        const r = await ctx.store.updateSettings(settings, actor());
        return { ...r, settings: (await ctx.store.listSettings()).filter((s) => r.changed.includes(s.key)) };
      },
    }),
    tool({
      name: "admin_overview",
      title: "Admin overview",
      description: "Key numbers of this Wexmira instance: surveys by status, published versions, responses (by status, last 7 and 30 days, per day), email queue, contacts, users, tokens and the surveys with the most completes.",
      input: z.object({}),
      readOnly: true,
      handler: async () => await ctx.store.overview(),
    }),
    tool({
      name: "system_health",
      title: "System health",
      description: "App and Node versions, uptime, database engine/version and migration status, email queue sizes (and whether sending is paused), rows per table, memory and free disk space.",
      input: z.object({}),
      readOnly: true,
      handler: async () => await systemHealth(ctx.store),
    }),
    tool({
      name: "list_audit_log",
      title: "Audit log",
      description: "Who did what and when (publishing, settings, users, deletions, email...), newest first. Filter by actor (e.g. 'mcp', 'web:ana@example.com'), action, a search word and a time range.",
      input: z.object({
        actor: z.string().optional(),
        action: z.string().optional(),
        search: z.string().optional(),
        since: z.string().datetime({ offset: true }).optional(),
        until: z.string().datetime({ offset: true }).optional(),
        limit: z.number().int().min(1).max(500).optional().describe("Default 50."),
        offset: z.number().int().min(0).optional(),
      }),
      readOnly: true,
      personal: true,
      handler: async (a) => {
        const v = await peopleView(ctx);
        // Without personal-data access an email can't be searched for (that would confirm who is in the data).
        if (!v.full && a.search && /@/.test(a.search)) throw new ToolError("Searching the audit log for an email address needs personal-data access.");
        const r = await ctx.store.listAudit(a);
        const entries = v.full ? r.entries : r.entries.map((e) => ({ ...e, target: v.text(e.target), detail: scrubDeep(e.detail, v.text) }));
        return { ...r, entries, actions: await ctx.store.auditActions() };
      },
    }),
    tool({
      name: "test_database_connection",
      title: "Test a database connection",
      description:
        "Connect to a database URL (sqlite:, postgres:, cockroachdb:, mysql:, mariadb:, mssql:) without changing anything: server version, whether it is empty or already has Wexmira tables (and their migrations). Passwords are hidden in the reply. Use before moving Wexmira to another engine (see docs/DATABASES.md).",
      input: z.object({ url: z.string().min(3).max(2000) }),
      readOnly: true,
      handler: async ({ url }) => await testConnection(url),
    }),
  ];
}
