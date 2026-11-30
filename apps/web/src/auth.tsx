import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, setSignedOutHandler, type Role, type User } from "./api";

interface AuthState {
  user: User | null;
  setupNeeded: boolean;
  loading: boolean;
  /** Set when the session ended on its own (shown on the sign-in page). */
  notice: string;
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
  const setUser = useCallback((u: User | null) => {
    setUserState(u);
    if (u) setNotice("");
  }, []);
  const refresh = useCallback(async () => {
    const s = await api<{ setupNeeded: boolean; user: User | null }>("GET", "/api/auth/state");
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
  return <Ctx.Provider value={{ user, setupNeeded, loading, notice, setUser, refresh, logout }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth outside AuthProvider");
  return c;
}

const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 };

/** Whether the signed-in user has at least this role (the server checks again on every call). */
export function useCan(role: Role): boolean {
  const { user } = useAuth();
  return !!user && RANK[user.role] >= RANK[role];
}
