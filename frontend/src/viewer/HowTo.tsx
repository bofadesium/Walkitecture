import { useEffect, useState } from "react";
import type { Viewer } from "./engine";

const FAR_ENOUGH = 2.5; // m
/** They have walked since the page was opened: they know how. */
let walkedBefore = false;

/** How to walk with the keyboard and the mouse, until they have done it. After that, only how to look around again. */
export default function HowTo({ viewer, locked }: { viewer: Viewer; locked: boolean }) {
  const [walked, setWalked] = useState(walkedBefore);
  useEffect(() => {
    if (walked) return;
    let from = viewer.standing;
    const observer = viewer.scene.onAfterRenderObservable.add(() => {
      const at = viewer.standing;
      from ??= at;
      if (!at || !from || Math.hypot(at.x - from.x, at.z - from.z) < FAR_ENOUGH) return;
      walkedBefore = true;
      setWalked(true);
    });
    return () => void viewer.scene.onAfterRenderObservable.remove(observer);
  }, [viewer, walked]);

  if (walked) return locked ? null : <p className="how-to">Click the view to look around</p>;
  return (
    <ul className="how-to">
      {!locked && (
        <li>
          <Mouse /> Click, then look around
        </li>
      )}
      <li>
        <span className="wasd">
          {["W", "A", "S", "D"].map((key) => (
            <kbd key={key}>{key}</kbd>
          ))}
        </span>
        Walk
      </li>
      <li>
        <kbd>Shift</kbd> Run
      </li>
      <li>
        <kbd>E</kbd> Open a door
      </li>
      {locked && (
        <li>
          <kbd>Esc</kbd> Get the mouse back
        </li>
      )}
    </ul>
  );
}

const Mouse = () => (
  <svg className="mouse" width="24" height="36" viewBox="0 0 24 36" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
    <path d="M12 1.5H9.5A8 8 0 0 0 1.5 9.5V15H12Z" fill="currentColor" stroke="none" />
    <rect x="1.5" y="1.5" width="21" height="33" rx="10.5" />
    <path d="M1.5 15H22.5M12 1.5V15" />
  </svg>
);
