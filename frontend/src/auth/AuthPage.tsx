import { type FormEvent, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { errorMessage } from "../api/client";
import { Logo } from "../brand/Logo";
import { usePageTitle } from "../pageTitle";
import { SAMPLE } from "../viewer/fixtures";
import { useAuth } from "./AuthContext";
import "./auth.css";

/** Login and registration share one form; `mode` picks the endpoint. */
export default function AuthPage({ mode }: { mode: "login" | "register" }) {
  const auth = useAuth();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = (location.state as { from?: string } | null)?.from ?? "/plans";
  const isLogin = mode === "login";
  const heading = isLogin ? "Log in" : "Create an account";
  usePageTitle(heading);

  if (auth.user) return <Navigate to={next} replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (isLogin) await auth.login(username.trim(), password);
      else await auth.register(username.trim(), password);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth">
      <Logo />
      <div className="sheet">
        <h1>{heading}</h1>
        <form onSubmit={submit} className="stack">
          <label>
            Username
            <input
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              minLength={3}
              maxLength={64}
              pattern="[A-Za-z0-9_.@\-]+"
              title="3 to 64 characters: letters, digits, _ . @ and -"
              required
            />
            {!isLogin && <span className="hint">At least 3 characters: letters, digits, _ . @ and -</span>}
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={isLogin ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              maxLength={128}
              required
            />
            {!isLogin && <span className="hint">At least 8 characters</span>}
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={busy}>
            {busy ? "One moment…" : isLogin ? "Log in" : "Create account"}
          </button>
        </form>
        <p>
          {isLogin ? "No account yet? " : "Already have one? "}
          <Link to={isLogin ? "/register" : "/login"} state={location.state}>
            {isLogin ? "Create one" : "Log in"}
          </Link>
        </p>
      </div>
      <p>
        Just looking? <a href={`/viewer?fixture=${SAMPLE}`}>Walk a sample office</a> or <Link to="/play">play</Link>, without an account.
      </p>
    </main>
  );
}
