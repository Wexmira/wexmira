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
 *
 * Roles: viewer = read-only tools; editor = designing, publishing, responses
 * and email campaigns; admin = everything, including users, mail accounts and
 * deleting surveys.
 */
import type { IncomingMessage } from "node:http";
import { USER_ROLES, type UserRole, type UserRow } from "@wexmira/db";
import { allTools, ToolError, type Ctx, type ToolDef } from "@wexmira/mcp";
import { HttpError, readJson, ROLE_RANK, send, type AppOptions, type Caller, type Route } from "./app.js";

const COOKIE = "wx_session";
const SESSION_HOURS = 24 * 7;

/** Tools only admins may run. */
const ADMIN_TOOLS = new Set(["delete_survey", "add_mail_account", "test_mail_account", "process_email_queue", "suppress_email"]);
/** Tools that touch the server's file system: MCP only (the web UI downloads exports from /api/surveys/:id/export). */
const NOT_ON_WEB = new Set(["export_responses"]);

export function toolRole(t: ToolDef): UserRole | null {
  if (NOT_ON_WEB.has(t.name)) return null;
  if (ADMIN_TOOLS.has(t.name)) return "admin";
  return t.readOnly ? "viewer" : "editor";
}

const publicUser = (u: UserRow) => ({ id: u.id, email: u.email, name: u.name, role: u.role, disabled: u.disabled, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt });

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `${name} is required`);
  return v;
};

export function webRoutes(route: Route, opts: AppOptions) {
  const { store } = opts;
  const baseUrl = opts.baseUrl ?? "http://localhost:8787";
  const secure = opts.secureCookies ?? baseUrl.startsWith("https:");

  const setCookie = (token: string, maxAgeSeconds: number) =>
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;

  // Failed sign-ins per client address: 10 per 15 minutes.
  const failures = new Map<string, { n: number; until: number }>();
  const limited = (ip: string) => {
    const f = failures.get(ip);
    return !!f && f.until > Date.now() && f.n >= 10;
  };
  const failed = (ip: string) => {
    const f = failures.get(ip);
    if (!f || f.until < Date.now()) failures.set(ip, { n: 1, until: Date.now() + 15 * 60_000 });
    else f.n++;
  };

  const startSession = async (res: Parameters<typeof send>[0], user: UserRow) => {
    const s = await store.createSession(user.id, SESSION_HOURS);
    res.setHeader("set-cookie", setCookie(s.token, SESSION_HOURS * 3600));
  };

  const body = async (req: IncomingMessage) => {
    const b = await readJson(req);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Send a JSON object");
    return b as Record<string, unknown>;
  };

  route("GET", "/api/auth/state", async (req, res) => {
    const user = await sessionUser(req);
    send(res, 200, { setupNeeded: (await store.countUsers()) === 0, user: user ? publicUser(user) : null });
  });

  route("POST", "/api/auth/setup", async (req, res) => {
    checkSameOrigin(req);
    if ((await store.countUsers()) > 0) throw new HttpError(409, "Setup is done; sign in instead");
    const b = await body(req);
    const user = await store.createUser({ email: str(b.email, "email"), ...(typeof b.name === "string" ? { name: b.name } : {}), role: "admin", password: str(b.password, "password") });
    await store.audit(`web:${user.email}`, "setup_admin", user.id);
    await startSession(res, user);
    send(res, 200, { user: publicUser(user) });
  });

  route("POST", "/api/auth/login", async (req, res) => {
    checkSameOrigin(req);
    const ip = req.socket.remoteAddress ?? "?";
    if (limited(ip)) throw new HttpError(429, "Too many failed sign-ins; try again in 15 minutes");
    const b = await body(req);
    const user = await store.verifyLogin(str(b.email, "email"), str(b.password, "password"));
    if (!user) {
      failed(ip);
      throw new HttpError(401, "Wrong email or password");
    }
    failures.delete(ip);
    await startSession(res, user);
    send(res, 200, { user: publicUser(user) });
  });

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
      if (b.password !== undefined) {
        if (!(await store.verifyLogin(me.email, String(b.currentPassword ?? "")))) throw new HttpError(403, "Current password is wrong");
      }
      const user = await store.updateUser(me.id, { ...(b.name !== undefined ? { name: b.name === null ? null : String(b.name) } : {}), ...(b.password !== undefined ? { password: String(b.password) } : {}) });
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
      const user = await store.createUser({ email: str(b.email, "email"), ...(typeof b.name === "string" ? { name: b.name } : {}), role, password: str(b.password, "password") });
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
      const user = await store.updateUser(id!, {
        ...(b.name !== undefined ? { name: b.name === null ? null : String(b.name) } : {}),
        ...(b.email !== undefined ? { email: String(b.email) } : {}),
        ...(b.role !== undefined ? { role: b.role as UserRole } : {}),
        ...(b.disabled !== undefined ? { disabled: Boolean(b.disabled) } : {}),
        ...(b.password !== undefined ? { password: String(b.password) } : {}),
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

  const ctxFor = (caller: Caller): Ctx => ({ store, baseUrl, exportDir: "exports", actor: caller.actor });
  const toolList = allTools(ctxFor({ user: null, role: "admin", actor: "web" }));

  route(
    "GET",
    "/api/tools",
    async (_q, res, _p, _u, caller) =>
      send(
        res,
        200,
        toolList.map((t) => {
          const need = toolRole(t);
          return { name: t.name, title: t.title, readOnly: !!t.readOnly, destructive: !!t.destructive, role: need, allowed: need !== null && ROLE_RANK[caller!.role] >= ROLE_RANK[need] };
        }),
      ),
    "viewer",
  );

  route(
    "POST",
    "/api/tools/:name",
    async (req, res, [name], _u, caller) => {
      // Tools are built per request so the audit log names the web user.
      const t = allTools(ctxFor(caller!)).find((x) => x.name === name);
      if (!t) throw new HttpError(404, `Unknown tool '${name}'`);
      const need = toolRole(t);
      if (need === null) throw new HttpError(403, `${name} is only available over MCP`);
      if (ROLE_RANK[caller!.role] < ROLE_RANK[need]) throw new HttpError(403, `${name} needs the ${need} role`);
      const args = t.input.safeParse(await readJson(req));
      if (!args.success) throw new HttpError(400, "Invalid arguments", args.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
      try {
        send(res, 200, (await t.handler(args.data)) ?? null);
      } catch (e) {
        if (e instanceof ToolError) throw new HttpError(400, e.message, e.details);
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
    if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, "Cross-site request refused");
  }

  return { sessionUser, checkSameOrigin };
}
