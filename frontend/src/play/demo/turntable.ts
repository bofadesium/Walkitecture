import type { Finishes } from "../../viewer/finishes";
import { ease } from "./tour.ts";

/*
 * The other kind of demo: the house as a model on a turntable. It rises from its drawing, its walls and floors change
 * while it turns, and at the end it gets a roof.
 */

const RISE = { from: 1.1, to: 4.4 }; // s
const TURN = (2 * Math.PI) / 30; // radians per second
/** How far to the side the camera goes, from straight above (radians): to see into the rooms, and to see the roof. */
const TILT = { rooms: 0.7, roof: 1.08, from: 19, to: 22.5 };
const LID = { up: 18, flat: [19.6, 21.4], off: [22.8, 24], gabled: [24.2, 26] } as const; // m, s

interface Change {
  /** From when on (s). */
  from: number;
  /** What it is called; without it, the last name stays. */
  says?: string;
  finishes: Partial<Finishes>;
}

export const CHANGES: readonly Change[] = [
  { from: 0, finishes: { walls: "wood", pattern: "none", floor: "planks", roof: "flat", roofFromAbove: false } },
  { from: 5, says: "Plaster walls", finishes: { walls: "plaster" } },
  { from: 8.5, says: "Stripes", finishes: { pattern: "stripes" } },
  { from: 12, says: "Leaves", finishes: { pattern: "leaves" } },
  { from: 15.5, says: "Tiles on the floor", finishes: { floor: "tiles" } },
  { from: LID.flat[0], says: "Flat roof", finishes: { roofFromAbove: true } },
  { from: LID.gabled[0], says: "Triangle roof", finishes: { roof: "gabled" } },
  { from: 27.5, says: "Wooden walls", finishes: { walls: "wood", pattern: "none", floor: "planks" } },
];

export const SECONDS = 31.5;

export interface Stand {
  /** How far the model has turned (radians). */
  turned: number;
  /** From straight above to the side (radians). */
  tilt: number;
  /** From the size of its drawing (0) to its own (1). */
  risen: number;
  /** How far the roof is above the walls (m). */
  roof: number;
  /** Which of CHANGES is the last one. */
  change: number;
}

/** How the model stands at a moment. */
export function turntable(at: number): Stand {
  const { from, to } = RISE;
  const starting = Math.max(0, Math.min(at, to) - from);
  const { flat, off, gabled, up } = LID;
  return {
    // It starts turning slowly: half as fast on average until it has risen.
    turned: TURN * (starting ** 2 / (2 * (to - from)) + Math.max(0, at - to)),
    tilt: TILT.rooms * ease(at, from, to) + (TILT.roof - TILT.rooms) * ease(at, TILT.from, TILT.to),
    risen: ease(at, from, to),
    roof: at < gabled[0] ? up * (1 - ease(at, ...flat) + ease(at, ...off)) : up * (1 - ease(at, ...gabled)),
    change: CHANGES.filter((change) => at >= change.from).length - 1,
  };
}

/** What it is called at a moment, or null as long as it is just the model. */
export function saidAt(change: number): string | null {
  for (let i = change; i >= 0; i--) if (CHANGES[i].says) return CHANGES[i].says!;
  return null;
}
