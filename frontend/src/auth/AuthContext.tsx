import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { getToken, isPassing, setToken, setUnauthorizedHandler } from "../api/client";
import * as endpoints from "../api/endpoints";
import type { TokenResponse, UserOut } from "../api/schema";

interface AuthState {
  user: UserOut | null;
  /** True until the stored token has been checked against /api/auth/me. */
  loading: boolean;
  /** Why that takes longer: the server can't be reached for now. */
  waiting: boolean;
  login(username: string, password: string): Promise<void>;
  register(username: string, password: string): Promise<void>;
  logout(): void;
}

const TRY_AGAIN = { first: 1000, last: 15_000 }; // ms until the next try, twice as long every time

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserOut | null>(null);
  const [loading, setLoading] = useState(() => getToken() !== null);

  const [waiting, setWaiting] = useState(false);

  /** Forget the login in this browser. */
  const forget = useCallback(() => {
    setToken(null);
    setUser(null);
    setLoading(false);
  }, []);

  const logout = useCallback(() => {
    // Sent with the token before it is forgotten. Without a connection you are still logged out here.
    if (getToken()) endpoints.logout().catch(() => undefined);
    forget();
  }, [forget]);

  useEffect(() => {
    setUnauthorizedHandler(forget);
    const token = getToken();
    let timer = 0;
    let alive = true;
    /** Asks who this is. A server that doesn't answer for a moment ends no login. */
    const ask = (wait: number) =>
      endpoints.me().then(
        (known) => {
          if (!alive || getToken() !== token) return; // logged in as someone, or logged out, since
          setUser(known);
          setLoading(false);
        },
        (error: unknown) => {
          if (!alive || getToken() !== token) return;
          if (!isPassing(error)) return forget();
          setWaiting(true);
          timer = window.setTimeout(() => void ask(Math.min(2 * wait, TRY_AGAIN.last)), wait);
        },
      );
    if (token) void ask(TRY_AGAIN.first);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      setUnauthorizedHandler(null);
    };
  }, [forget]);

  const accept = useCallback((response: TokenResponse) => {
    setToken(response.accessToken);
    setUser(response.user);
    setLoading(false);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      waiting: loading && waiting,
      login: async (username, password) => accept(await endpoints.login(username, password)),
      register: async (username, password) => accept(await endpoints.register(username, password)),
      logout,
    }),
    [user, loading, waiting, accept, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
