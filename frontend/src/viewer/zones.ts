import type { Scene } from "@babylonjs/core";
import { corners, type Point, type Strip } from "./roomSizes";
import { EDGE, flatMesh, INK, Pen, REDLINE } from "./swings";

/** The clear floor on one side of a door. */
export interface ShownZone {
  strip: Strip;
  /** Something is in it, or would be. */
  crowded: boolean;
}

const PX = { dash: 7, gap: 5, line: 1.6, edge: 1.1 }; // on the screen (CSS px)
const FILL = { free: 0.12, crowded: 0.42 };
const ON_FLOOR = 0.012; // m
const WALKING = 90; // CSS pixels per meter that the lines are drawn for while walking

/** Shows the clear floor that doors need: dashed, as floor plans draw what has to stay free, and red where it isn't. */
export class Zones {
  private readonly areas;
  private readonly lines;
  private shown = "";

  constructor(scene: Scene) {
    this.areas = flatMesh(scene, "zones:areas", true);
    this.areas.alphaIndex = 0; // under the rooms' names
    this.lines = flatMesh(scene, "zones:lines", false);
  }

  /** `onWalls`: the height to draw them at, seen from above, and how large the plan is there; null while walking, for the floor. */
  show(zones: readonly ShownZone[], onWalls: { height: number; pixelsPerMeter: number } | null): void {
    const [height, scale] = onWalls ? [onWalls.height, onWalls.pixelsPerMeter] : [ON_FLOOR, WALKING];
    const key = zones.length ? JSON.stringify([zones, height, Math.round(Math.log(scale) * 12)]) : "";
    if (key === this.shown) return;
    this.shown = key;
    const [areas, lines] = [new Pen(height), new Pen(height + 0.003)];
    for (const { strip, crowded } of zones) {
      const color = crowded ? REDLINE : INK;
      const [a, b, c, d] = corners(strip);
      areas.band([a, b], [c, d], [...color, crowded ? FILL.crowded : FILL.free], 0);
      for (const [from, to] of [[a, b], [b, d], [d, c], [c, a]]) dashed(lines, from, to, color, 1 / scale);
    }
    areas.applyTo(this.areas);
    lines.applyTo(this.lines);
    for (const mesh of [this.areas, this.lines]) mesh.setEnabled(zones.length > 0);
  }

  dispose(): void {
    for (const mesh of [this.areas, this.lines]) mesh.dispose(false, true);
  }
}

/** A dashed line with a dark rim, so that it shows on light floors too. `px`: a CSS pixel (m). */
function dashed(pen: Pen, from: Point, to: Point, color: readonly number[], px: number): void {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const along: Point = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
  const at = (s: number, aside: number): Point => [from[0] + along[0] * s - along[1] * aside, from[1] + along[1] * s + along[0] * aside];
  // Whole dashes, with one in either corner.
  const count = Math.max(1, Math.round((length / px + PX.gap) / (PX.dash + PX.gap)));
  const dash = (length - (count - 1) * PX.gap * px) / count;
  for (let i = 0; i < count; i++) {
    const start = i * (dash + PX.gap * px);
    for (const [layer, edge, ink] of [[0, PX.edge, EDGE], [1, 0, color]] as const) {
      const [side, end] = [(PX.line / 2 + edge) * px, edge * px];
      pen.band([at(start - end, -side), at(start + dash + end, -side)], [at(start - end, side), at(start + dash + end, side)], [...ink, 1], layer);
    }
  }
}
