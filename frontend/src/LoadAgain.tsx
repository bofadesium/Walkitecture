import { Component, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

/**
 * Says so when a page doesn't load; without this, React leaves the screen empty. Usually some of the page's files didn't arrive:
 * the connection is busy, or the site was updated after the visitor came and the old files are gone. Loading it again helps in
 * both cases.
 */
export default function LoadAgain({ children }: { children: ReactNode }) {
  return <Catch path={useLocation().pathname}>{children}</Catch>;
}

type Props = { path: string; children: ReactNode };
type State = { path: string; failed: boolean };

class Catch extends Component<Props, State> {
  state: State = { path: this.props.path, failed: false };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  /** Whoever goes on to another page gets to see that one. */
  static getDerivedStateFromProps({ path }: Props, state: State): Partial<State> | null {
    return path === state.path ? null : { path, failed: false };
  }

  render() {
    if (!this.state.failed) return this.props.children;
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
