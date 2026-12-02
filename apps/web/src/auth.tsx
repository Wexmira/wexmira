import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, setSignedOutHandler, type Instance, type Role, type User } from "./api";
import { textOn } from "@wexmira/schema";
import { setDateFormat } from "./util";

/** Brand colour and date format from the instance settings. */
function applyInstance(i: Instance) {
  const color = typeof i["general.brandColor"] === "string" && /^#[0-9a-f]{6}$/i.test(i["general.brandColor"]) ? i["general.brandColor"] : null;
  // The design system derives hover, soft and dark-mode shades from --brand-base; button text follows its lightness.
  const root = document.documentElement.style;
  if (color) {
    root.setProperty("--brand-base", color);
    root.setProperty("--on-brand-base", textOn(color));
  } else {
    root.removeProperty("--brand-base");
    root.removeProperty("--on-brand-base");
  }
  setDateFormat(i["localisation.dateFormat"]);
  if (typeof i["general.name"] === "string" && i["general.name"]) document.title = i["general.name"];
}

interface AuthState {
  user: User | null;
  setupNeeded: boolean;
  loading: boolean;
  /** Set when the session ended on its own (shown on the sign-in page). */
  notice: string;
  /** Public instance settings: name, branding, export defaults, languages, date format. */
  instance: Instance;
  setUser: (u: User | null) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [instance, setInstance] = useState<Instance>({});
  const setUser = useCallback((u: User | null) => {
    setUserState(u);
    if (u) setNotice("");
  }, []);
  const refresh = useCallback(async () => {
    const s = await api<{ setupNeeded: boolean; user: User | null; instance?: Instance }>("GET", "/api/auth/state");
    setInstance(s.instance ?? {});
    applyInstance(s.instance ?? {});
    setUser(s.user);
    setSetupNeeded(s.setupNeeded);
    setLoading(false);
  }, [setUser]);
  const logout = useCallback(async () => {
    await api("POST", "/api/auth/logout");
    setUser(null);
  }, [setUser]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Any 401 while signed in: drop the user so the shell shows the sign-in page (the URL stays, so
  // signing in again returns to the same page).
  useEffect(() => {
    setSignedOutHandler(() =>
      setUserState((u) => {
        if (u) setNotice("Your session has ended. Sign in again to continue.");
        return null;
      }),
    );
    return () => setSignedOutHandler(null);
  }, []);
  return <Ctx.Provider value={{ user, setupNeeded, loading, notice, instance, setUser, refresh, logout }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth outside AuthProvider");
  return c;
}

const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 };

/** Admins and privacy officers: GDPR requests, retention, breaches and records (the server checks again). */
export function useCanPrivacy(): boolean {
  const { user } = useAuth();
  return !!user && (user.role === "admin" || !!user.privacyOfficer);
}

/** Whether the signed-in user has at least this role (the server checks again on every call). */
export function useCan(role: Role): boolean {
  const { user } = useAuth();
  return !!user && RANK[user.role] >= RANK[role];
}
