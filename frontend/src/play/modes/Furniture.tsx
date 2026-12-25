import { pieceSymbol } from "../plans/symbols";

/** A piece, its size, where its middle is (m), and how far it is turned clockwise (degrees; its back is up at first). */
type Piece = [piece: string, w: number, d: number, x: number, y: number, turned?: number];

const METER = 52; // px: the doors of the plan are 48 px wide

/** The studio, down in its room: two drawing tables, and the boss between a visitor's chair and the cabinets. */
export const STUDIO: Piece[] = [
  ["desk", 1.6, 0.85, 1.45, 0.95], ["office_chair", 0.6, 0.6, 1.45, 1.75, 180],
  ["desk", 1.6, 0.85, 3.5, 0.95], ["office_chair", 0.6, 0.6, 3.5, 1.75, 180],
  ["desk", 1.8, 0.85, 6.3, 2.45, 270], ["office_chair", 0.6, 0.6, 7.1, 2.45, 90], ["chair", 0.48, 0.5, 5.45, 2.45, 270],
  ["bookcase_wide", 1.3, 0.42, 8.2, 1.8, 90], ["bookcase_wide", 1.3, 0.42, 8.2, 3.15, 90],
];

/** Somewhere to sit back, in the corner of its room. */
export const LOUNGE: Piece[] = [
  ["couch_medium", 2.1, 0.92, 3.6, 1.45, 90], ["coffee_table", 1.15, 0.55, 2.4, 1.45, 90],
  ["couch_small", 0.95, 0.85, 2.2, 3.12, 180], ["coffee_table", 0.55, 0.55, 3.7, 3.2],
];

/** Furniture as a plan shows it, in thin lines. */
export default function Furniture({ pieces, width, depth }: { pieces: Piece[]; /** Of the drawing (m). */ width: number; depth: number }) {
  return (
    <svg className="mode-furniture" width={width * METER} height={depth * METER} viewBox={`0 0 ${width} ${depth}`} aria-hidden>
      {pieces.map(([piece, w, d, x, y, turned = 0]) => {
        const { hole, lines } = pieceSymbol(piece, w, d);
        return <path key={`${x} ${y}`} d={hole + lines} transform={`translate(${x} ${y}) rotate(${turned})`} />;
      })}
    </svg>
  );
}
