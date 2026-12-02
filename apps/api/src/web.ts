/**
 * Routes for the web UI: sign-in with local users, user management, and
 * /api/tools/:name, which runs the MCP server's own tool handlers (same
 * input checks, same edit operations, same results), so the UI and MCP
 * clients can never drift apart.
 *
 *   GET    /api/auth/state      { setupNeeded, user }
 *   POST   /api/auth/setup      first admin (only while there are no users)
 *   POST   /api/auth/login      { email, password } -> session cookie
 *   POST   /api/auth/logout
 *   PATCH  /api/me              own name / password (needs currentPassword)
 *   GET    /api/users           admin
 *   POST   /api/users           admin: { email, name?, role, password }
 *   PATCH  /api/users/:id       admin: { name?, role?, disabled?, password? }
 *   DELETE /api/users/:id       admin
 *   GET    /api/tools           the tools and whether the caller's role may use each
 *   POST   /api/tools/:name     run a tool: body = the tool's arguments
 *   POST   /api/auth/2fa        second sign-in step { ticket, code } (authenticator app or recovery code)
 *   POST   /api/me/2fa          start two-factor setup -> { secret, uri }; POST /api/me/2fa/confirm { code }; DELETE /api/me/2fa { password }
 *
 * Roles: viewer = read-only tools; editor = designing, publishing, responses
 * and email campaigns; admin = everything, including users, mail accounts and
 * deleting surveys.
 */
import type { IncomingMessage } from "node:http";
import { beginTotp, checkSecondFactor, confirmTotp, disableTotp, PERSONAL_ACCESS, roleAccess, surveyAccessChecker, USER_ROLES, type PersonalAccess, type UserRole, type UserRow } from "@wexmira/db";
import { allTools, beforeTool, ToolError, type Ctx, type ToolDef } from "@wexmira/mcp";
import { randomBytes } from "node:crypto";
import { HttpError, imageBodyLimit, readJson, ROLE_RANK, send, type AppOptions, type Caller, type Route } from "./app.js";

const COOKIE = "wx_session";

/** Tools only admins may run. */
const ADMIN_TOOLS = new Set([
  "delete_survey",
  "add_mail_account",
  "update_mail_account",
  "remove_mail_account",
  "test_mail_account",
  "process_email_queue",
  "suppress_email",
  "unsuppress_email",
  "delete_contact",
  // Admin dashboard
  "get_settings",
  "update_settings",
  "admin_overview",
  "system_health",
  "list_audit_log",
  "test_database_connection",
]);
/** Tools that touch the server's file system: MCP only (the web UI downloads exports from /api/surveys/:id/export and PDFs from /api/surveys/:id/pdf and .../dashboards/:id/pdf). */
const NOT_ON_WEB = new Set(["export_responses", "export_pdf", "export_dashboard_pdf"]);

export function toolRole(t: ToolDef): UserRole | null {
  if (NOT_ON_WEB.has(t.name)) return null;
  if (ADMIN_TOOLS.has(t.name)) return "admin";
  return t.readOnly ? "viewer" : "editor";
}

const publicUser = (u: UserRow) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  disabled: u.disabled,
  createdAt: u.createdAt,
  lastLoginAt: u.lastLoginAt,
  personalData: u.personalData,
  /** In force: the explicit setting or the role's default. */
  personalAccess: u.personalData ?? roleAccess(u.role),
  privacyOfficer: u.privacyOfficer,
  totpEnabled: u.totpEnabled,
});

/** Admin tools a privacy officer may also run (the audit log, Art. 5(2) accountability). */
const OFFICER_TOOLS = new Set(["list_audit_log"]);

/** Who may run a tool on the web: GDPR administration needs an admin or a privacy officer. */
export function toolAllowed(t: ToolDef, caller: Caller): boolean {
  if (t.privacy) return caller.privacyOfficer;
  if (OFFICER_TOOLS.has(t.name) && caller.privacyOfficer) return true;
  const need = toolRole(t);
  return need !== null && ROLE_RANK[caller.role] >= ROLE_RANK[need];
}

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // Malformed %-encoding: ignore the cookie (for wx_session that means "not signed in").
    }
  }
  return out;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `${name} is required`);
  return v;
};

/** An optional field that must have one JSON type when present (no String()/Boolean() coercion). */
function opt<T>(b: Record<string, unknown>, name: string, type: "string" | "boolean", nullable = false): { [k: string]: T } {
  const v = b[name];
  if (v === undefined) return {};
  if (v === null && nullable) return { [name]: null as T };
  if (typeof v !== type) throw new HttpError(400, `${name} must be a ${type}${nullable ? " or null" : ""}`);
  return { [name]: v as T };
}

export function webRoutes(route: Route, opts: AppOptions) {
  const { store } = opts;
  const baseUrl = opts.baseUrl ?? "http://localhost:8787";
  const secure = opts.secureCookies ?? baseUrl.startsWith("https:");

  const setCookie = (token: string, maxAgeSeconds: number) =>
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;

  // Failed sign-ins in a 15-minute window: security.maxFailedLogins (10) per account from one address, 10x that per
  // address. Counting per account keeps one person's typos from locking out everyone behind the same proxy or office NAT.
  const failures = new Map<string, { n: number; until: number }>();
  const over = (key: string, max: number) => {
    const f = failures.get(key);
    return !!f && f.until > Date.now() && f.n >= max;
  };
  const limited = async (ip: string, email: string) => {
    const max = await store.setting<number>("security.maxFailedLogins");
    return over(`a:${ip}:${email}`, max) || over(`ip:${ip}`, max * 10);
  };
  const failed = (ip: string, email: string) => {
    for (const key of [`a:${ip}:${email}`, `ip:${ip}`]) {
      const f = failures.get(key);
      if (!f || f.until < Date.now()) failures.set(key, { n: 1, until: Date.now() + 15 * 60_000 });
      else f.n++;
    }
    if (failures.size > 10_000) for (const [k, f] of failures) if (f.until < Date.now()) failures.delete(k);
  };

  const startSession = async (res: Parameters<typeof send>[0], user: UserRow) => {
    const hours = await store.setting<number>("security.sessionHours");
    const s = await store.createSession(user.id, hours);
    res.setHeader("set-cookie", setCookie(s.token, hours * 3600));
  };

  /** Public settings (name, branding, export defaults, languages): also shown on the sign-in page. */
  const instance = async () => Object.fromEntries((await store.listSettings({ publicOnly: true })).map((s) => [s.key, s.value]));

  const body = async (req: IncomingMessage) => {
    const b = await readJson(req);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Send a JSON object");
    return b as Record<string, unknown>;
  };

  route("GET", "/api/auth/state", async (req, res) => {
    const user = await sessionUser(req);
    send(res, 200, { setupNeeded: (await store.countUsers()) === 0, user: user ? publicUser(user) : null, instance: await instance() });
  });

  route("POST", "/api/auth/setup", async (req, res) => {
    checkSameOrigin(req);
    if ((await store.countUsers()) > 0) throw new HttpError(409, "Setup is done; sign in instead");
    const b = await body(req);
    const user = await store.createUser({ email: str(b.email, "email"), ...opt<string>(b, "name", "string"), role: "admin", password: str(b.password, "password") });
    await store.audit(`web:${user.email}`, "setup_admin", user.id);
    await startSession(res, user);
    send(res, 200, { user: publicUser(user) });
  });

  // Second sign-in step: a short-lived ticket after the password, redeemed with an authenticator code.
  const tickets = new Map<string, { userId: string; until: number; setup: boolean }>();
  const newTicket = (userId: string, setup: boolean) => {
    for (const [k, t] of tickets) if (t.until < Date.now()) tickets.delete(k);
    const ticket = randomBytes(24).toString("base64url");
    tickets.set(ticket, { userId, until: Date.now() + 5 * 60_000, setup });
    return ticket;
  };

  route("POST", "/api/auth/login", async (req, res) => {
    checkSameOrigin(req);
    const ip = req.socket.remoteAddress ?? "?";
    const b = await body(req);
    const email = str(b.email, "email").trim().toLowerCase();
    if (await limited(ip, email)) throw new HttpError(429, "Too many failed sign-ins; try again in 15 minutes");
    const user = await store.verifyLogin(email, str(b.password, "password"));
    if (!user) {
      failed(ip, email);
      await store.audit(`web:${email.slice(0, 120)}`, "login_failed", email.slice(0, 254));
      throw new HttpError(401, "Wrong email or password");
    }
    failures.delete(`a:${ip}:${email}`);
    if (user.totpEnabled) return send(res, 200, { twoFactor: "required", ticket: newTicket(user.id, false) });
    // Admins must use two-factor sign-in (security.require2faAdmins): set it up now, before the session starts.
    if (user.role === "admin" && (await store.setting<boolean>("security.require2faAdmins"))) {
      const s = await beginTotp(store, user);
      return send(res, 200, { twoFactor: "setup", ticket: newTicket(user.id, true), ...s });
    }
    await store.audit(`web:${user.email}`, "login", user.id);
    await startSession(res, user);
    send(res, 200, { user: publicUser(user) });
  });

  route("POST", "/api/auth/2fa", async (req, res) => {
    checkSameOrigin(req);
    const ip = req.socket.remoteAddress ?? "?";
    const b = await body(req);
    const t = tickets.get(str(b.ticket, "ticket"));
    if (!t || t.until < Date.now()) throw new HttpError(401, "The sign-in step expired; sign in again");
    const user = await store.getUser(t.userId);
    if (await limited(ip, user.email)) throw new HttpError(429, "Too many failed sign-ins; try again in 15 minutes");
    const code = str(b.code, "code");
    let recoveryCodes: string[] | undefined;
    if (t.setup) {
      try {
        recoveryCodes = (await confirmTotp(store, user.id, code)).recoveryCodes;
      } catch {
        failed(ip, user.email);
        throw new HttpError(401, "That code is not right; try the next one from your app");
      }
    } else if (!(await checkSecondFactor(store, user.id, code))) {
      failed(ip, user.email);
      await store.audit(`web:${user.email}`, "login_failed", user.email, { step: "2fa" });
      throw new HttpError(401, "That code is not right; try the next one from your app");
    }
    tickets.delete(String(b.ticket));
    await store.audit(`web:${user.email}`, "login", user.id, { twoFactor: true });
    const fresh = await store.getUser(user.id);
    await startSession(res, fresh);
    send(res, 200, { user: publicUser(fresh), ...(recoveryCodes ? { recoveryCodes } : {}) });
  });

  route(
    "POST",
    "/api/me/2fa",
    async (_q, res, _p, _u, caller) => {
      const me = caller!.user;
      if (!me) throw new HttpError(400, "The API key has no profile");
      send(res, 200, await beginTotp(store, me));
    },
    "viewer",
  );

  route(
    "POST",
    "/api/me/2fa/confirm",
    async (req, res, _p, _u, caller) => {
      const me = caller!.user;
      if (!me) throw new HttpError(400, "The API key has no profile");
      const b = await body(req);
      send(res, 200, await confirmTotp(store, me.id, str(b.code, "code")));
    },
    "viewer",
  );

  route(
    "DELETE",
    "/api/me/2fa",
    async (req, res, _p, url, caller) => {
      const me = caller!.user;
      if (!me) throw new HttpError(400, "The API key has no profile");
      const password = url.searchParams.get("password") ?? "";
      if (!(await store.verifyLogin(me.email, password))) throw new HttpError(403, "Current password is wrong");
      if (me.role === "admin" && (await store.setting<boolean>("security.require2faAdmins"))) throw new HttpError(409, "Admins must keep two-factor sign-in on this instance");
      await disableTotp(store, me.id, caller!.actor);
      send(res, 200, { ok: true });
    },
    "viewer",
  );

  route("POST", "/api/auth/logout", async (req, res) => {
    const token = cookies(req)[COOKIE];
    if (token) await store.deleteSession(token);
    res.setHeader("set-cookie", setCookie("", 0));
    send(res, 200, { ok: true });
  });

  route(
    "PATCH",
    "/api/me",
    async (req, res, _p, _u, caller) => {
      const me = caller!.user;
      if (!me) throw new HttpError(400, "The API key has no profile");
      const b = await body(req);
      const patch = { ...opt<string | null>(b, "name", "string", true), ...opt<string>(b, "password", "string") };
      if (patch.password !== undefined) {
        if (typeof b.currentPassword !== "string" || !(await store.verifyLogin(me.email, b.currentPassword))) throw new HttpError(403, "Current password is wrong");
      }
      const user = await store.updateUser(me.id, patch);
      // A new password ends every session, including this one: start a fresh one.
      if (b.password !== undefined) await startSession(res, user);
      send(res, 200, { user: publicUser(user) });
    },
    "viewer",
  );

  route("GET", "/api/users", async (_q, res) => send(res, 200, (await store.listUsers()).map(publicUser)), "admin");

  route(
    "POST",
    "/api/users",
    async (req, res, _p, _u, caller) => {
      const b = await body(req);
      const role = b.role as UserRole;
      if (!USER_ROLES.includes(role)) throw new HttpError(400, `role must be one of ${USER_ROLES.join(", ")}`);
      const user = await store.createUser({ email: str(b.email, "email"), ...opt<string>(b, "name", "string"), role, password: str(b.password, "password") });
      await store.audit(caller!.actor, "create_user", user.email, { role });
      send(res, 201, publicUser(user));
    },
    "admin",
  );

  route(
    "PATCH",
    "/api/users/:id",
    async (req, res, [id], _u, caller) => {
      const b = await body(req);
      if (b.role !== undefined && !USER_ROLES.includes(b.role as UserRole)) throw new HttpError(400, `role must be one of ${USER_ROLES.join(", ")}`);
      if (b.personalData !== undefined && b.personalData !== null && !PERSONAL_ACCESS.includes(b.personalData as PersonalAccess)) throw new HttpError(400, `personalData must be one of ${PERSONAL_ACCESS.join(", ")} or null`);
      const user = await store.updateUser(id!, {
        ...opt<string | null>(b, "name", "string", true),
        ...opt<string>(b, "email", "string"),
        ...(b.role !== undefined ? { role: b.role as UserRole } : {}),
        ...opt<boolean>(b, "disabled", "boolean"),
        ...opt<string>(b, "password", "string"),
        ...(b.personalData !== undefined ? { personalData: b.personalData as PersonalAccess | null } : {}),
        ...opt<boolean>(b, "privacyOfficer", "boolean"),
        ...opt<boolean>(b, "reset2fa", "boolean"),
      });
      await store.audit(caller!.actor, "update_user", user.email, { ...b, password: b.password !== undefined ? "(changed)" : undefined });
      send(res, 200, publicUser(user));
    },
    "admin",
  );

  route(
    "DELETE",
    "/api/users/:id",
    async (_q, res, [id], _u, caller) => {
      if (caller!.user?.id === id) throw new HttpError(400, "You can't delete your own account");
      const u = await store.getUser(id!);
      await store.deleteUser(id!);
      await store.audit(caller!.actor, "delete_user", u.email);
      send(res, 200, { deleted: id });
    },
    "admin",
  );

  const ctxFor = (caller: Caller, surveyAccess?: (id: string, write?: boolean) => boolean): Ctx => ({
    store,
    baseUrl,
    exportDir: "exports",
    actor: caller.actor,
    remote: true,
    personalData: caller.personal,
    privacyAdmin: caller.privacyOfficer,
    ...(surveyAccess ? { surveyAccess } : {}),
    ...(opts.webDir ? { webDir: opts.webDir } : {}),
  });
  const toolList = allTools(ctxFor({ user: null, role: "admin", actor: "web", personal: "full", privacyOfficer: true, surveyIds: null }));

  route(
    "GET",
    "/api/tools",
    async (_q, res, _p, _u, caller) =>
      send(
        res,
        200,
        toolList.map((t) => {
          const need = toolRole(t);
          return { name: t.name, title: t.title, readOnly: !!t.readOnly, destructive: !!t.destructive, role: t.privacy ? "privacy" : need, allowed: toolAllowed(t, caller!) };
        }),
      ),
    "viewer",
  );

  route(
    "POST",
    "/api/tools/:name",
    async (req, res, [name], _u, caller) => {
      // Tools are built per request so the audit log names the web user.
      const ctx = ctxFor(caller!, await surveyAccessChecker(store, { user: caller!.user, surveyIds: caller!.surveyIds }));
      const t = allTools(ctx).find((x) => x.name === name);
      if (!t) throw new HttpError(404, `Unknown tool '${name}'`);
      const need = toolRole(t);
      if (need === null) throw new HttpError(403, `${name} is only available over MCP`);
      if (t.privacy && !caller!.privacyOfficer) throw new HttpError(403, `${name} needs an admin or a privacy officer`);
      if (!toolAllowed(t, caller!)) throw new HttpError(403, `${name} needs the ${need} role`);
      const args = t.input.safeParse(await readJson(req, name === "upload_image" ? await imageBodyLimit(store) : undefined));
      if (!args.success) throw new HttpError(400, "Invalid arguments", args.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
      try {
        await beforeTool(ctx, t, args.data as Record<string, unknown>);
        send(res, 200, (await t.handler(args.data)) ?? null);
      } catch (e) {
        if (e instanceof ToolError) throw new HttpError(e.status ?? 400, e.message, e.details);
        throw e;
      }
    },
    "viewer",
  );

  async function sessionUser(req: IncomingMessage): Promise<UserRow | null> {
    const token = cookies(req)[COOKIE];
    return token ? store.sessionUser(token) : null;
  }

  /** Cookie-authenticated writes: JSON body and (when the browser sends it) an Origin matching the Host. */
  function checkSameOrigin(req: IncomingMessage): void {
    const type = String(req.headers["content-type"] ?? "");
    if (req.method !== "DELETE" && !type.startsWith("application/json")) throw new HttpError(415, "Send JSON (content-type: application/json)");
    const origin = req.headers.origin;
    if (origin && URL.parse(origin)?.host !== req.headers.host) throw new HttpError(403, "Cross-site request refused"); // "null" (sandboxed iframe, file://) parses to null
  }

  return { sessionUser, checkSameOrigin };
}
