import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { NorthIcon } from "../brand/Icons";
import type { ViewControls } from "../viewer/ViewerPage";

interface Props {
  view: ViewControls;
  /** Buttons of the mode's own. */
  children?: ReactNode;
  /** What leaving is called. */
  leave?: string;
  /** Whether one can switch between walking and the view from above (default: yes). */
  switches?: boolean;
  /** Walking through the plan is the page's main button. */
  walkFirst?: boolean;
}

/** The corner every mode has: the view from above, the headset, and the way back to the modes. */
export default function PlayTools({ view, children, leave = "Leave", switches = true, walkFirst = false }: Props) {
  const walking = view.mode === "first-person";
  return (
    <nav className="play-tools" aria-label="View">
      {switches && view.askew && (
        <button type="button" className="straighten" onClick={view.straighten}>
          <NorthIcon /> Straighten
        </button>
      )}
      {children}
      {switches && !view.xr && (
        <button type="button" className={walkFirst && !walking ? "play-go" : undefined} onClick={view.toggleMode}>
          {walking ? "From above" : "Walk through it"}
          {!view.touch && <kbd>T</kbd>}
        </button>
      )}
      {view.headset}
      <ToModes>{leave}</ToModes>
    </nav>
  );
}

/** Back to the page with the three modes, out of the door of this one. */
export function ToModes({ children }: { children: ReactNode }) {
  const from = useLocation().pathname.split("/")[2];
  return (
    <Link className="button" to="/play" state={{ from }}>
      {children}
    </Link>
  );
}
