import { type CSSProperties, useState } from "react";
import Slider from "../Slider";

/*
 * One cabin as it is drawn and as it is built, one picture exactly on the other (scripts/make-landing-pictures.mjs), with
 * a line between them to drag. An ordinary slider lies over it, invisible, so that keys, fingers and screen readers work.
 */

/** How much is built at first (%): the line runs through the bed then, half of it drawn and half of it there. */
const AT_FIRST = 74;
const SIZE = { width: 1272, height: 972 };

export default function DrawnAndBuilt() {
  const [built, setBuilt] = useState(AT_FIRST);
  const [moved, setMoved] = useState(false);
  return (
    <figure className="both" data-moved={moved || undefined} style={{ "--built": built / 100 } as CSSProperties}>
      <div className="both-pictures">
        <img className="both-drawn" src="/landing/drawn.svg" alt="" {...SIZE} />
        <img className="both-built" src="/landing/built.webp" alt="A cabin seen from above: living room with kitchen, bedroom, bathroom" {...SIZE} />
        {/* Whoever walks through it, in the drawing's meters. They see the picture "inside" from where they stand. */}
        <svg viewBox="-0.8 -7.3 10.6 8.1" aria-hidden>
          <path className="both-way" d="M4.35 .55V-3.1Q4.35 -5.3 4.75 -5.3" />
          <g transform="translate(4.75 -5.3) rotate(142)">
            <path className="walker-view" d="M0 0L1.7 -.98A1.96 1.96 0 0 1 1.7 .98Z" />
            <circle className="walker-dot" r=".15" />
          </g>
        </svg>
        <Slider
          aria-label="How much of the drawing is built"
          aria-valuetext={`${built} percent`}
          value={built}
          onChange={(share) => {
            setBuilt(share);
            setMoved(true);
          }}
        />
        <span className="both-line" aria-hidden>
          <svg viewBox="-12 -12 24 24">
            <path d="M-4 -5L-9 0L-4 5M4 -5L9 0L4 5" />
          </svg>
        </span>
      </div>
      <figcaption className={built === AT_FIRST ? undefined : "done"}>Drag the line to build the rest of it.</figcaption>
    </figure>
  );
}
