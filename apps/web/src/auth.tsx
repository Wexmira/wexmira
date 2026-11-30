import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type Role, type User } from "./api";

interface AuthState {
  user: User | null;
  setupNeeded: boolean;
  loading: boolean;
  setUser: (u: User | null) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    const s = await api<{ setupNeeded: boolean; user: User | null }>("GET", "/api/auth/state");
    setUser(s.user);
    setSetupNeeded(s.setupNeeded);
    setLoading(false);
  }, []);
  const logout = useCallback(async () => {
    await api("POST", "/api/auth/logout");
    setUser(null);
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return <Ctx.Provider value={{ user, setupNeeded, loading, setUser, refresh, logout }}>{children}</Ctx.Provider>;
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
