import "../plastic.css";
import { holeSymbol, pieceSymbol } from "../plans/symbols";

const METER = 96 / 2.54; // px: 1:100, like the template itself
const SIZE = { w: 6.5, h: 3.05 }; // m on the plan

/** What is cut out, its size and where its middle is (m). */
const PIECES: [piece: string, w: number, h: number, x: number, y: number][] = [
  ["bed_king", 1.9, 2.05, 1.3, 1.65],
  ["couch_medium", 2, 0.92, 3.65, 1.08],
  ["coffee_table", 1.1, 0.55, 3.65, 2.3],
  ["table_round", 1.05, 1.05, 5.5, 1.14],
  ["toilet", 0.42, 0.68, 4.72, 2.3],
];

/** A piece of creative mode's drawing template. */
export default function Template() {
  const cuts = PIECES.map(([piece, w, h, x, y]) => ({ ...pieceSymbol(piece, w, h), x, y }));
  const door = { ...holeSymbol("door"), x: 5.62, y: 2.66 };
  return (
    <svg className="mode-template plastic" width={SIZE.w * METER} height={SIZE.h * METER} viewBox={`0 0 ${SIZE.w} ${SIZE.h}`} aria-hidden>
      <path className="template-ruler" d={Array.from({ length: 65 }, (_, i) => `M${i / 10 + 0.02} 0v${i % 10 ? (i % 5 ? 0.12 : 0.2) : 0.28}`).join("")} />
      {[...cuts, door].map(({ hole, lines, x, y }) => (
        <g key={`${x} ${y}`} transform={`translate(${x} ${y})`}>
          <path className="cut-edge" d={hole} transform={`translate(${1 / METER} ${1.2 / METER})`} />
          <path className="cut-hole" d={hole} />
          <path className="cut-lines" d={lines} />
        </g>
      ))}
    </svg>
  );
}
