import type { Point, Strip } from "./roomSizes.ts";

/*
 * The clear floor a door needs on both sides of its wall, so that someone can walk up to it, open it and step through: as
 * wide as the door and as deep as its leaf reaches. Uploads get the same from the server (`door_clearances` in
 * backend/app/services/guardrails/boxes.py). Creative mode keeps it free, and whoever walks into it finds the door open.
 *
 * A doorway is a strip here: `length` is the door's width, `thickness` the wall's.
 */

/** Wider doors are double doors or open passages: no single leaf hangs in them (m). */
export const WIDEST_LEAF = 1.2;
const PASSAGE = 0.8; // m of clear floor at those
const BODY = 0.3; // m from the middle of whoever walks to their side
const AHEAD = 0.7; // s before someone gets to a door that it opens
const FARTHEST = 2.5; // m, however fast they run
const BESIDE = 0.15; // m that they may miss the doorway by: the wall guides them in

/** How far the clear floor reaches from the wall (m). */
export const zoneDepth = (width: number) => (width <= WIDEST_LEAF ? width : PASSAGE);

/** The clear floor of a doorway, on the left of its wall and on the right. */
export function zonesOf({ x, z, length, thickness, angle }: Strip): [Strip, Strip] {
  const depth = zoneDepth(length);
  const zone = (side: number): Strip => {
    const out = (side * (thickness + depth)) / 2;
    return { x: x - Math.sin(angle) * out, z: z + Math.cos(angle) * out, length, thickness: depth, angle };
  };
  return [zone(1), zone(-1)];
}

/** A direction as the doorway sees it: along its wall, and across it. */
function seenFrom({ angle }: Strip, [dx, dz]: Point): Point {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [dx * cos + dz * sin, dz * cos - dx * sin];
}

/** Whether a spot is in the doorway or in its clear floor, or `around` m from it. */
export function inZone(doorway: Strip, [x, z]: Point, around = 0): boolean {
  const [along, across] = seenFrom(doorway, [x - doorway.x, z - doorway.z]);
  const { length, thickness } = doorway;
  return Math.abs(along) < length / 2 + around && Math.abs(across) < thickness / 2 + zoneDepth(length) + around;
}

/** Whether someone at a spot who goes this way (m/s) is about to walk through the doorway, not just past it. */
export function headsFor(doorway: Strip, [x, z]: Point, going: Point): boolean {
  const [along, across] = seenFrom(doorway, [x - doorway.x, z - doorway.z]);
  const [sideways, through] = seenFrom(doorway, going);
  const { length, thickness } = doorway;
  const away = Math.abs(across) - thickness / 2;
  if (away < BODY && Math.abs(along) < length / 2 && Math.abs(through) > Math.abs(sideways) / 2) return true; // in it, or right at it
  if (across * through >= 0) return false; // along the wall, or away from it
  const reach = Math.min(FARTHEST, Math.max(zoneDepth(length), Math.hypot(...going) * AHEAD));
  return away < reach && Math.abs(along - (sideways * across) / through) < length / 2 + BESIDE;
}
