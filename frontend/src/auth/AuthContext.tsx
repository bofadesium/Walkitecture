import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { getToken, setToken, setUnauthorizedHandler } from "../api/client";
import * as endpoints from "../api/endpoints";
import type { TokenResponse, UserOut } from "../api/schema";

interface AuthState {
  user: UserOut | null;
  /** True until the stored token has been checked against /api/auth/me. */
  loading: boolean;
  login(username: string, password: string): Promise<void>;
  register(username: string, password: string): Promise<void>;
  logout(): void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserOut | null>(null);
  const [loading, setLoading] = useState(() => getToken() !== null);

  /** Forget the login in this browser. */
  const forget = useCallback(() => {
    setToken(null);
    setUser(null);
  }, []);

  const logout = useCallback(() => {
    // Sent with the token before it is forgotten. Without a connection you are still logged out here.
    if (getToken()) endpoints.logout().catch(() => undefined);
    forget();
  }, [forget]);

  useEffect(() => {
    setUnauthorizedHandler(forget);
    if (getToken()) {
      endpoints
        .me()
        .then(setUser)
        .catch(() => forget())
        .finally(() => setLoading(false));
    }
    return () => setUnauthorizedHandler(null);
  }, [forget]);

  const accept = useCallback((response: TokenResponse) => {
    setToken(response.accessToken);
    setUser(response.user);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      login: async (username, password) => accept(await endpoints.login(username, password)),
      register: async (username, password) => accept(await endpoints.register(username, password)),
      logout,
    }),
    [user, loading, accept, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
