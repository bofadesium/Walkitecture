import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "./Logo";

/** The top of the public pages: the logo, and the way to one's own plans. `children`: links of the page's own. */
export default function SiteHeader({ children }: { children?: ReactNode }) {
  const { user } = useAuth();
  return (
    <header className="site-header">
      <Logo />
      <nav className="site-nav" aria-label="Site">
        {children}
        {user ? (
          <Link className="button primary" to="/plans">
            Your plans →
          </Link>
        ) : (
          <>
            <Link className="button ghost" to="/login">
              Log in
            </Link>
            <Link className="button primary" to="/register">
              Sign up
            </Link>
          </>
        )}
      </nav>
    </header>
  );
}
