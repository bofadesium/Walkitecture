import { Component, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

declare global {
  interface Window {
    /** In index.html, which has to do without the site's scripts. */
    loadAgain?: () => (() => void) | null;
  }
}

/**
 * Says so when a page doesn't load; without this, React leaves the screen empty. Usually some of the page's files didn't arrive:
 * the connection is busy, or the site was updated after the visitor came and the old files are gone. Loading it again helps in
 * both cases, and happens by itself a few times.
 */
export default function LoadAgain({ children }: { children: ReactNode }) {
  return <Catch path={useLocation().pathname}>{children}</Catch>;
}

type Props = { path: string; children: ReactNode };
type State = { path: string; failed: boolean; trying: boolean };

/** What browsers and Vite say about files that don't arrive. Any other error is a mistake of ours, which would come back. */
const NOT_ARRIVED = /dynamically imported module|importing a module script|unable to preload css/i;

class Catch extends Component<Props, State> {
  state: State = { path: this.props.path, failed: false, trying: false };
  private stop: (() => void) | null = null;

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  /** Whoever goes on to another page gets to see that one. */
  static getDerivedStateFromProps({ path }: Props, state: State): Partial<State> | null {
    return path === state.path ? null : { path, failed: false, trying: false };
  }

  componentDidCatch(error: unknown) {
    if (!NOT_ARRIVED.test(String(error))) return;
    this.stop = window.loadAgain?.() ?? null;
    this.setState({ trying: !!this.stop });
  }

  componentDidUpdate(before: Props) {
    if (before.path === this.props.path || this.state.failed) return;
    this.stop?.();
    this.stop = null;
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.state.trying) return <p className="loading">The server isn't answering. Trying again…</p>;
    return (
      <div className="loading stack" role="alert">
        <p>This page didn't load.</p>
        <div>
          <button className="primary" onClick={() => window.location.reload()}>
            Load it again
          </button>
        </div>
      </div>
    );
  }
}
