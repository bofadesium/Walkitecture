import type { ReactNode } from "react";

/* Line icons, drawn with the same pen as the plans. They stand next to a word, or their button has a label. */

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      {children}
    </svg>
  );
}

export const BackIcon = () => (
  <Icon>
    <path d="M11 3.5L5.5 9L11 14.5" />
  </Icon>
);

export const UndoIcon = () => (
  <Icon>
    <path d="M6.5 3L2.5 7l4 4M3 7h7.2a4.4 4.4 0 0 1 0 8.8H6" />
  </Icon>
);

export const RedoIcon = () => (
  <Icon>
    <path d="M11.5 3l4 4-4 4M15 7H7.8a4.4 4.4 0 0 0 0 8.8H12" />
  </Icon>
);

/** A plan's north arrow: it points to the top of the drawing, however the view is turned (--turned, set by the viewer). */
export const NorthIcon = () => (
  <Icon>
    <g style={{ transform: "rotate(var(--turned, 0rad))", transformOrigin: "9px 9px" }}>
      <circle cx="9" cy="9.5" r="7" />
      <path d="M9 2.5L12 13.5L9 11.5L6 13.5Z" fill="currentColor" stroke="none" />
    </g>
  </Icon>
);
