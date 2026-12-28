import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "./Logo";

interface Props {
  /** On the page with one's own plans: who is logged in, and the way out. */
  own?: boolean;
  /** Links of the page's own. */
  children?: ReactNode;
}

/** The top of every page that isn't a 3D view: the logo, and the way to one's own plans. */
export default function SiteHeader({ own = false, children }: Props) {
  const { user, logout } = useAuth();
  return (
    <header className="site-header">
      <Logo />
      <nav className="site-nav" aria-label="Site">
        {children}
        {own ? (
          <>
            <span className="site-user">{user?.username}</span>
            <button type="button" onClick={logout}>
              Log out
            </button>
          </>
        ) : user ? (
          <Link className="button" to="/plans">
            Your plans
          </Link>
        ) : (
          <>
            <Link className="button ghost" to="/login">
              Log in
            </Link>
            <Link className="button" to="/register">
              Sign up
            </Link>
          </>
        )}
      </nav>
    </header>
  );
}
