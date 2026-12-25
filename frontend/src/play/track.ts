import type { Point } from "../viewer/roomSizes.ts";
import type { Floor } from "./floor.ts";

const POINT_EVERY = 0.2; // m between the points of the line
/** Farther than this in one step (m) nobody walks: they were put somewhere else, so the line starts again there. */
const JUMP = 1.2;
const STILL = 0.01; // m, and
const TURNED = 0.015; // radians: smaller moves don't redraw the map

export interface Position {
  x: number;
  z: number;
  /** The way they face (radians, clockwise from +z as seen from above). */
  yaw: number;
}

/** Where someone has walked on a plan: the line, how far, how long, and which rooms they have been in. */
export class Track {
  /** The line, in pieces: a new one starts wherever they were put down. */
  readonly lines: Point[][] = [];
  meters = 0;
  seconds = 0;
  /** Every space walked into (see `Floor.spaces`), in order, with the spot where they came in. */
  readonly entered = new Map<string, Point>();
  /** The space they are in now; null in a doorway or outdoors. */
  here: string | null = null;
  at: Position | null = null;
  private last: Point | null = null;
  private shown: Position | null = null;
  private readonly listeners = new Set<() => void>();
  readonly floor: Floor;

  constructor(floor: Floor) {
    this.floor = floor;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Call every frame. `at`: null while they look at the plan from above; `seconds` since the last call. */
  step(at: Position | null, seconds: number): void {
    this.seconds += seconds;
    this.at = at;
    if (!at) {
      if (this.shown) this.changed();
      return;
    }
    const spot: Point = [at.x, at.z];
    const moved = this.last ? Math.hypot(at.x - this.last[0], at.z - this.last[1]) : Infinity;
    if (moved > JUMP) this.lines.push([spot]);
    else {
      this.meters += moved;
      const line = this.lines[this.lines.length - 1];
      const [x, z] = line[line.length - 1];
      if (Math.hypot(at.x - x, at.z - z) >= POINT_EVERY) line.push(spot);
    }
    this.last = spot;
    this.here = this.floor.spaceAt(at.x, at.z);
    if (this.here && !this.entered.has(this.here)) {
      this.entered.set(this.here, spot);
      this.changed();
      return;
    }
    const { shown } = this;
    if (!shown || Math.hypot(at.x - shown.x, at.z - shown.z) > STILL || Math.abs(at.yaw - shown.yaw) > TURNED) this.changed();
  }

  private changed(): void {
    this.shown = this.at;
    for (const listener of [...this.listeners]) listener();
  }
}
