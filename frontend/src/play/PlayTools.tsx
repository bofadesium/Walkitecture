import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ViewControls } from "../viewer/ViewerPage";

interface Props {
  view: ViewControls;
  /** Buttons of the mode's own. */
  children?: ReactNode;
  /** What leaving is called. */
  leave?: string;
  /** Whether one can switch between walking and the view from above (default: yes). */
  switches?: boolean;
}

/** The corner every mode has: the view from above, the headset, and the way back to the modes. */
export default function PlayTools({ view, children, leave = "Leave", switches = true }: Props) {
  return (
    <nav className="play-tools" aria-label="View">
      {children}
      {switches && !view.xr && (
        <button type="button" onClick={view.toggleMode}>
          {view.mode === "first-person" ? "From above" : "Walk"}
          {!view.touch && <kbd>T</kbd>}
        </button>
      )}
      {view.headset}
      <Link className="button" to="/play">
        {leave}
      </Link>
    </nav>
  );
}
