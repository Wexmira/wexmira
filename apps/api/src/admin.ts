/**
 * Admin dashboard routes (admin role, or an admin API key):
 *
 *   GET    /api/admin/overview             key numbers for the admin home page
 *   GET    /api/admin/settings?group=      settings with source (default / database / env), secrets masked
 *   PATCH  /api/admin/settings             { key: value | null }; secrets are write-only
 *   GET    /api/admin/health               versions, uptime, database, queue, tables, memory, disk
 *   GET    /api/admin/audit                ?actor= action= search= since= until= limit= offset=
 *   GET    /api/admin/database             engine, masked target, migrations, row counts, how it is configured
 *   POST   /api/admin/database/test        { url } or { engine, host, port, database, user, password, ssl, path }
 *   GET    /api/admin/database/backup      JSON backup of every table (download)
 *   POST   /api/admin/database/restore     ?confirm=RESTORE, body = a backup; saves a safety backup first
 *   POST   /api/admin/database/copy        { url | fields, overwrite? }: copy all data into another (empty) database
 *   GET    /api/admin/tokens               API keys and MCP access tokens (?revoked=1 includes revoked ones)
 *   POST   /api/admin/tokens               { name, kind: api|mcp, role, expiresAt? } -> the token, shown once
 *   DELETE /api/admin/tokens/:id           revoke
 *
 * Public: POST /api/hooks/bounce?secret=   { email, type: bounce|complaint } from the mail provider.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { backupDatabase, copyDatabase, describeDb, MIGRATIONS, restoreDatabase, SETTING_GROUPS, testConnection, USER_ROLES, type SettingGroup, type UserRole, readBackup } from "@wexmira/db";
import type { Secrets } from "@wexmira/db";
import { systemHealth } from "@wexmira/mcp";
import { HttpError, readJson, send, type AppOptions, type Route } from "./app.js";

/** Engines the database page offers, with the URL shape and default port. */
export const ENGINES = [
  { engine: "sqlite", label: "SQLite (built in)", template: "sqlite:./wexmira.db", port: null },
  { engine: "postgres", label: "PostgreSQL 13+", template: "postgres://user:password@host:5432/wexmira", port: 5432 },
  { engine: "mysql", label: "MySQL 8+", template: "mysql://user:password@host:3306/wexmira", port: 3306 },
  { engine: "mariadb", label: "MariaDB 10.6+", template: "mariadb://user:password@host:3306/wexmira", port: 3306 },
  { engine: "mssql", label: "Microsoft SQL Server 2019+", template: "mssql://user:password@host:1433/wexmira?trustServerCertificate=true", port: 1433 },
  { engine: "cockroachdb", label: "CockroachDB", template: "cockroachdb://user:password@host:26257/wexmira?sslmode=require", port: 26257 },
] as const;

/** A connection URL from the form fields (or the URL itself when given). */
export function connectionUrl(b: Record<string, unknown>): string {
  if (typeof b.url === "string" && b.url.trim()) return b.url.trim();
  const engine = String(b.engine ?? "");
  const e = ENGINES.find((x) => x.engine === engine);
  if (!e) throw new HttpError(400, `engine must be one of ${ENGINES.map((x) => x.engine).join(", ")}`);
  if (engine === "sqlite") {
    if (typeof b.path !== "string" || !b.path.trim()) throw new HttpError(400, "path is required for SQLite");
    return `sqlite:${b.path.trim()}`;
  }
  const host = String(b.host ?? "").trim();
  const database = String(b.database ?? "").trim();
  if (!host || !/^[A-Za-z0-9.\-_[\]:]+$/.test(host)) throw new HttpError(400, "host is required (a name or an IP address)");
  if (!database) throw new HttpError(400, "database is required");
  const port = b.port === undefined || b.port === "" || b.port === null ? e.port : Number(b.port);
  if (!Number.isInteger(port) || port! < 1 || port! > 65535) throw new HttpError(400, "port must be 1-65535");
  const user = String(b.user ?? "");
  const password = String(b.password ?? "");
  const auth = user ? `${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ""}@` : "";
  const params = new URLSearchParams();
  if (b.ssl === true) params.set(engine === "mssql" ? "encrypt" : "sslmode", engine === "mssql" ? "true" : "require");
  if (engine === "mssql") params.set("trustServerCertificate", b.trustServerCertificate === false ? "false" : "true");
  const q = params.toString();
  return `${engine}://${auth}${host}:${port}/${encodeURIComponent(database)}${q ? `?${q}` : ""}`;
}

const masked = (url: string) => url.replace(/\/\/([^:@/]+):[^@/]*@/, "//$1:***@");

export function adminRoutes(route: Route, opts: AppOptions & { secrets?: Secrets; env?: Record<string, string | undefined> }) {
  const { store } = opts;
  const env = opts.env ?? process.env;
  const body = async (req: Parameters<Parameters<Route>[2]>[0], limit?: number) => {
    const b = await readJson(req, limit);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Send a JSON object");
    return b as Record<string, unknown>;
  };

  route("GET", "/api/admin/overview", async (_q, res) => send(res, 200, await store.overview()), "admin");

  route(
    "GET",
    "/api/admin/settings",
    async (_q, res, _p, url) => {
      const group = url.searchParams.get("group");
      if (group && !SETTING_GROUPS.includes(group as SettingGroup)) throw new HttpError(400, `group must be one of ${SETTING_GROUPS.join(", ")}`);
      send(res, 200, { groups: SETTING_GROUPS, settings: await store.listSettings(group ? { group: group as SettingGroup } : {}), secretsConfigured: !!opts.secrets });
    },
    "admin",
  );

  route(
    "PATCH",
    "/api/admin/settings",
    async (req, res, _p, _u, caller) => {
      const patch = await body(req);
      const r = await store.updateSettings(patch, caller!.actor);
      send(res, 200, { ...r, settings: await store.listSettings() });
    },
    "admin",
  );

  route("GET", "/api/admin/health", async (_q, res) => send(res, 200, await systemHealth(store)), "admin");

  route(
    "GET",
    "/api/admin/audit",
    async (_q, res, _p, url) => {
      const p = url.searchParams;
      const time = (k: string) => {
        const v = p.get(k);
        if (!v) return undefined;
        if (Number.isNaN(Date.parse(v))) throw new HttpError(400, `${k} must be an ISO date or time`);
        return new Date(v).toISOString();
      };
      const num = (k: string, d: number) => {
        const v = p.get(k);
        const n = v === null ? d : Number(v);
        if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `${k} must be a whole number`);
        return n;
      };
      const since = time("since");
      const until = time("until");
      const r = await store.listAudit({
        ...(p.get("actor") ? { actor: p.get("actor")! } : {}),
        ...(p.get("action") ? { action: p.get("action")! } : {}),
        ...(p.get("search") ? { search: p.get("search")! } : {}),
        ...(since ? { since } : {}),
        ...(until ? { until } : {}),
        limit: Math.min(num("limit", 50), 500),
        offset: num("offset", 0),
      });
      send(res, 200, { ...r, actions: await store.auditActions() });
    },
    "admin",
  );

  route(
    "GET",
    "/api/admin/database",
    async (_q, res) => {
      const applied = await store.migrations();
      const rows = await store.db.selectFrom("schema_migrations").select(["id", "applied_at"]).orderBy("id").execute();
      const ping = await store.ping();
      send(res, 200, {
        engine: store.engine,
        dialect: store.dialect,
        target: describeDb(store.config),
        version: ping.version,
        configuredBy: env.WEXMIRA_DB_URL ? "WEXMIRA_DB_URL" : env.WEXMIRA_CONFIG ? "WEXMIRA_CONFIG" : env.WEXMIRA_DB ? "WEXMIRA_DB" : "default (./wexmira.db)",
        migrations: {
          applied,
          latest: Math.max(...MIGRATIONS.map((m) => m.id)),
          pending: MIGRATIONS.map((m) => m.id).filter((id) => !applied.includes(id)),
          list: rows.map((r) => ({ id: Number(r.id), appliedAt: String(r.applied_at) })),
        },
        tables: await store.tableCounts(),
        engines: ENGINES,
        secretsConfigured: !!opts.secrets,
      });
    },
    "admin",
  );

  route(
    "POST",
    "/api/admin/database/test",
    async (req, res, _p, _u, caller) => {
      const url = connectionUrl(await body(req));
      const r = await testConnection(url);
      await store.audit(caller!.actor, "test_database_connection", r.target, { ok: r.ok, engine: r.engine });
      send(res, 200, { ...r, envLine: `WEXMIRA_DB_URL=${masked(url)}` });
    },
    "admin",
  );

  route(
    "GET",
    "/api/admin/database/backup",
    async (_q, res, _p, _u, caller) => {
      const b = await backupDatabase(store);
      await store.audit(caller!.actor, "database_backup", store.engine, Object.fromEntries(Object.entries(b.tables).map(([t, r]) => [t, r.length])));
      res.setHeader("content-disposition", `attachment; filename="wexmira-backup-${b.createdAt.slice(0, 19).replace(/[:T]/g, "-")}.json"`);
      send(res, 200, JSON.stringify(b));
    },
    "admin",
  );

  route(
    "POST",
    "/api/admin/database/restore",
    async (req, res, _p, url, caller) => {
      if (url.searchParams.get("confirm") !== "RESTORE") throw new HttpError(400, "Add ?confirm=RESTORE: every table is replaced by the backup and everyone is signed out");
      // Plain backups, or encrypted ones (made with this server's WEXMIRA_SECRET).
      const backup = readBackup((await readJson(req, 500_000_000)) as object, opts.secrets);
      // Keep what is there now, in case the restore was a mistake.
      const dir = resolve(env.WEXMIRA_BACKUP_DIR ?? "backups");
      mkdirSync(dir, { recursive: true });
      const safety = join(dir, `wexmira-before-restore-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
      writeFileSync(safety, JSON.stringify(await backupDatabase(store)));
      const r = await restoreDatabase(store, backup);
      await store.audit(caller!.actor, "database_restore", store.engine, { ...r.tables, safetyBackup: safety });
      send(res, 200, { ...r, safetyBackup: safety, signedOut: true });
    },
    "admin",
  );

  route(
    "POST",
    "/api/admin/database/copy",
    async (req, res, _p, _u, caller) => {
      const b = await body(req);
      const url = connectionUrl(b);
      const check = await testConnection(url);
      if (!check.ok) throw new HttpError(400, `Can't connect: ${check.error}`);
      const r = await copyDatabase(store, url, { ...(opts.secrets ? { secrets: opts.secrets } : {}), overwrite: b.overwrite === true });
      await store.audit(caller!.actor, "database_copy", r.target, r.tables);
      send(res, 200, {
        ...r,
        envLine: `WEXMIRA_DB_URL=${masked(url)}`,
        next: [
          "Stop Wexmira (and any MCP clients using this database).",
          `Set WEXMIRA_DB_URL in .env (or the service's environment) to the new database URL, with its real password.`,
          "Keep WEXMIRA_SECRET the same, or mail account passwords can't be read.",
          "Start Wexmira again and check Admin > Database: the engine and the row counts should match.",
          "Responses that arrive between the copy and the restart stay in the old database: copy during a quiet time, or close surveys first.",
        ],
      });
    },
    "admin",
  );

  route(
    "GET",
    "/api/admin/tokens",
    async (_q, res, _p, url) => send(res, 200, await store.listApiTokens({ includeRevoked: url.searchParams.get("revoked") === "1" })),
    "admin",
  );

  route(
    "POST",
    "/api/admin/tokens",
    async (req, res, _p, _u, caller) => {
      const b = await body(req);
      if (typeof b.name !== "string") throw new HttpError(400, "name is required");
      if (b.kind !== "api" && b.kind !== "mcp") throw new HttpError(400, "kind must be api or mcp");
      if (!USER_ROLES.includes(b.role as UserRole)) throw new HttpError(400, `role must be one of ${USER_ROLES.join(", ")}`);
      if (b.expiresAt !== undefined && b.expiresAt !== null && typeof b.expiresAt !== "string") throw new HttpError(400, "expiresAt must be an ISO date or null");
      if (b.personalData !== undefined && b.personalData !== null && !["full", "pseudonymised", "redacted"].includes(String(b.personalData))) throw new HttpError(400, "personalData must be full, pseudonymised, redacted or null");
      if (b.surveyIds !== undefined && b.surveyIds !== null && (!Array.isArray(b.surveyIds) || b.surveyIds.some((x) => typeof x !== "string"))) throw new HttpError(400, "surveyIds must be a list of survey ids");
      const r = await store.createApiToken({
        name: b.name,
        kind: b.kind,
        role: b.role as UserRole,
        expiresAt: (b.expiresAt as string | null | undefined) ?? null,
        createdBy: caller!.actor,
        personalData: (b.personalData as "full" | "pseudonymised" | "redacted" | null | undefined) ?? null,
        surveyIds: (b.surveyIds as string[] | null | undefined) ?? null,
      });
      await store.audit(caller!.actor, "create_token", r.row.name, { kind: r.row.kind, role: r.row.role, prefix: r.row.prefix, expiresAt: r.row.expiresAt });
      send(res, 201, { ...r, mcpUrl: `${(opts.baseUrl ?? "http://localhost:8787").replace(/\/$/, "")}/mcp` });
    },
    "admin",
  );

  route(
    "DELETE",
    "/api/admin/tokens/:id",
    async (_q, res, [id], _u, caller) => {
      const row = await store.revokeApiToken(id!);
      await store.audit(caller!.actor, "revoke_token", row.name, { kind: row.kind, prefix: row.prefix });
      send(res, 200, row);
    },
    "admin",
  );

  // Bounce and complaint notifications from the mail provider (or a forwarding script).
  route("POST", "/api/hooks/bounce", async (req, res, _p, url) => {
    const secret = await store.setting<string>("email.bounceWebhookSecret");
    const got = Buffer.from(url.searchParams.get("secret") ?? "");
    const want = Buffer.from(secret);
    if (!secret || got.length !== want.length || !timingSafeEqual(got, want)) throw new HttpError(403, "Unknown or missing secret");
    const b = await body(req);
    const email = typeof b.email === "string" ? b.email.trim() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "email is required");
    const type = b.type === "complaint" ? "complaint" : "bounce";
    await store.suppress(email, type, typeof b.detail === "string" ? b.detail.slice(0, 500) : "webhook");
    await store.audit("webhook", `${type}_received`, email);
    send(res, 200, { suppressed: email, reason: type });
  });
}
