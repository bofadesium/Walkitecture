import { useId } from "react";
import type { Stamp as Kind } from "./career";

const WORDS: Record<Kind, string> = { approved: "APPROVED", returned: "SENT BACK" };

/** A rubber stamp's print, worn where the ink didn't take. */
export default function Stamp({ kind, date, small = false }: { kind: Kind; date?: string; small?: boolean }) {
  const id = useId();
  return (
    <svg className={`stamp ${kind}${small ? " small" : ""}`} viewBox="0 0 300 112" role="img" aria-label={kind === "approved" ? "Approved" : "Sent back"}>
      <filter id={id} x="-2%" y="-2%" width="104%" height="104%">
        <feTurbulence type="fractalNoise" baseFrequency="0.32 0.4" numOctaves="2" seed="8" result="noise" />
        <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -8 5.9" result="worn" />
        <feComposite in="SourceGraphic" in2="worn" operator="in" />
      </filter>
      <g filter={`url(#${id})`}>
        <rect x="5" y="5" width="290" height="102" rx="9" className="stamp-frame" />
        <text x="150" y={small || !date ? 72 : 62} className="stamp-word" textLength={kind === "approved" ? 236 : 246} lengthAdjust="spacingAndGlyphs">
          {WORDS[kind]}
        </text>
        {date && !small && (
          <text x="150" y="90" className="stamp-date">
            {date}
          </text>
        )}
      </g>
    </svg>
  );
}
