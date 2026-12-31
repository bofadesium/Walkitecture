import type { components } from "../../api/types";
import { WIDEST_LEAF, zonesOf } from "../../viewer/doorZones.ts";
import type { Point, Strip } from "../../viewer/roomSizes.ts";
import type { Plan, Wall } from "./build.ts";
import { pieceOf } from "./catalogue.ts";
import { add, dot, footprint, left, lengthOfWall, openingBox, overlap, sub, turn, unit, wallBox } from "./geometry.ts";

/* How doors hang: on which side their hinge is, which way they swing open, and what is in their way there and in front of them. */

type Schemas = components["schemas"];
export type Leaf = Schemas["DoorLeafSpec"];
type OpeningSpec = Schemas["OpeningSpec"];

/** The way a door swings, as one sees it who looks along its wall from the wall's start to its end. */
export interface Swing {
  /** The hinge is on the side of the doorway where the wall starts. */
  atStart: boolean;
  /** It opens to the left of the wall (1) or to the right (-1). */
  side: 1 | -1;
}

/** Clockwise around the doorway, as seen from above. */
const WAYS: readonly Swing[] = [
  { atStart: true, side: 1 },
  { atStart: false, side: 1 },
  { atStart: false, side: -1 },
  { atStart: true, side: -1 },
];

const OPEN = (88 * Math.PI) / 180;
const LEAF_THICKNESS = 0.045;
/** Wider openings are double doors or open passages, and narrower ones hatches: neither gets a leaf (m). */
const LEAF_WIDTH = [0.45, WIDEST_LEAF];
/** The door model, fitted into a doorway of 0.9 × 2.1336 m. */
const FITTED = { width: 0.9, height: 2.1336, position: [0.6658, 1.2179, 0.0019], scaling: [0.9677, 1.1113, 0.9677] };
const BRUSH = 0.03; // m: a leaf may touch this much of what is next to it
const INTO_ZONE = 0.05; // m that something may reach into the clear floor of a door

/** Whether an opening has a door that swings. */
export function isHinged({ type, width }: { type: string; width: number }): boolean {
  return type === "door" && width >= LEAF_WIDTH[0] && width <= LEAF_WIDTH[1];
}

/** Whether an opening is a door that someone can walk through, and not a hatch. */
export const isWalkedThrough = ({ type, width }: { type: string; width: number }) => type === "door" && width >= LEAF_WIDTH[0];

export const sameSwing = (a: Swing, b: Swing) => a.atStart === b.atStart && a.side === b.side;

/** The way a door swings after this one, clockwise around its doorway. */
export function nextSwing(swing: Swing): Swing {
  return WAYS[(WAYS.findIndex((way) => sameSwing(way, swing)) + 1) % WAYS.length];
}

/** The way a leaf swings that hangs in a wall. */
export function swingOf({ rotationY, swing }: Leaf, wall: Wall): Swing {
  const along = unit(sub(wall.end as Point, wall.start as Point));
  const atStart = dot([Math.cos(rotationY), -Math.sin(rotationY)], along) > 0;
  return { atStart, side: swing < 0 === atStart ? 1 : -1 };
}

/** The way a door swings so that its open leaf is on the side, and at the end of the doorway, where a spot is. */
export function swingTowards(spot: Point, wall: Wall, { offset, width }: { offset: number; width: number }): Swing {
  const along = unit(sub(wall.end as Point, wall.start as Point));
  const from = sub(spot, add(wall.start as Point, along, offset + width / 2));
  return { atStart: dot(from, along) < 0, side: dot(from, left(along)) < 0 ? -1 : 1 };
}

/** The way a door swings that isn't left to find its own: as someone wanted it, or as it was drawn. */
export function fixedSwing({ swings, leaves }: Plan, wall: Wall, { id, offset, width }: { id: string; offset: number; width: number }): Swing | null {
  const chosen = swings?.[id];
  if (chosen) return chosen;
  const leaf = leaves[id];
  const middle = add(wall.start as Point, unit(sub(wall.end as Point, wall.start as Point)), offset + width / 2);
  return leaf && hangsAt(leaf, middle, width) ? swingOf(leaf, wall) : null;
}

/** A door leaf on its hinge, standing `closed` along the wall and opening `towards` one side of it. */
export function leafOn(hinge: Point, closed: Point, towards: Point, width: number, height: number): Leaf {
  const [w, h] = [width / FITTED.width, height / FITTED.height];
  const [px, py, pz] = FITTED.position;
  const [sx, sy, sz] = FITTED.scaling;
  return {
    url: "/furniture/door_by_wesley_thompson.glb",
    hinge: [hinge[0], 0, hinge[1]],
    rotationY: -Math.atan2(closed[1], closed[0]),
    swing: dot(towards, left(closed)) > 0 ? -OPEN : OPEN,
    modelPosition: [px * w, py * h, pz * w],
    modelRotationY: Math.PI / 2,
    scaling: [sx * w, sy * h, sz * w],
    size: [width, height, LEAF_THICKNESS],
  };
}

/** The leaf of a door that swings a certain way. */
function leafIn(wall: Wall, { position, width, height }: OpeningSpec, { atStart, side }: Swing): Leaf {
  const along = unit(sub(wall.end as Point, wall.start as Point));
  const closed: Point = atStart ? along : [-along[0], -along[1]];
  const hinge = add([position[0], position[2]], closed, -width / 2);
  return leafOn(hinge, closed, left(along).map((v) => v * side) as Point, width, height);
}

/** The floor a leaf goes over on its way open; the last strip is where it ends up. */
function sweep({ hinge, rotationY, swing, size: [width] }: Leaf): Strip[] {
  return [0.3, 0.65, 1].map((part) => {
    const angle = -(rotationY + part * swing);
    const [x, z] = add([hinge[0], hinge[2]], turn([1, 0], angle), width / 2);
    return { x, z, length: width, thickness: LEAF_THICKNESS, angle };
  });
}

/** Gives every single door a leaf: the way someone chose, else as it was drawn, else where there is room to open. */
export function hangDoors({ walls, furniture, leaves, swings = {} }: Plan, openings: OpeningSpec[]): void {
  const solid = walls.map((wall) => ({ wall, box: wallBox(wall) }));
  const pieces = furniture.map(footprint);
  const swept: Strip[] = [];
  const hang = (spec: OpeningSpec, leaf: Leaf) => {
    spec.leaf = leaf;
    swept.push(...sweep(leaf));
  };
  const doors = openings.filter(isHinged).map((spec) => ({ spec, wall: walls.find(({ id }) => id === spec.wallId)! }));
  const zones = doorZones({ walls });
  // These first: the others keep clear of them. The drawing's own were checked with the whole plan in view.
  for (const { spec, wall } of doors) {
    const chosen = swings[spec.id];
    const drawn = leaves[spec.id];
    if (chosen) hang(spec, leafIn(wall, spec, chosen));
    else if (drawn && hangsAt(drawn, [spec.position[0], spec.position[2]], spec.width)) hang(spec, drawn);
  }
  for (const { spec, wall } of doors) {
    if (spec.leaf) continue;
    const obstacles = [...solid.filter((other) => other.wall !== wall).map((other) => other.box), ...pieces, ...swept];
    const along = unit(sub(wall.end as Point, wall.start as Point));
    const offset = dot(sub([spec.position[0], spec.position[2]], wall.start as Point), along) - spec.width / 2;
    let best: { cost: number; leaf: Leaf } | null = null;
    for (const atStart of [true, false]) {
      const corner = atStart ? offset : lengthOfWall(wall) - offset - spec.width;
      for (const side of [1, -1] as const) {
        const leaf = leafIn(wall, spec, { atStart, side });
        const strips = sweep(leaf);
        const hit = strips.reduce((sum, strip) => sum + obstacles.filter((box) => overlap(strip, box) > BRUSH).length, 0);
        const before = zones.filter(({ id, strip }) => id !== spec.id && overlap(strips.at(-1)!, strip) > BRUSH).length;
        // Room to open counts most, then not standing in front of other doors, then a hinge next to a corner, the usual place for it.
        const cost = hit * 1000 + before * 100 + corner + (side < 0 ? 0.001 : 0);
        if (!best || cost < best.cost) best = { cost, leaf };
      }
    }
    hang(spec, best!.leaf);
  }
}

/** Whether a leaf still hangs in its doorway: nobody moved the door since. */
function hangsAt({ hinge, rotationY, size }: Leaf, middle: Point, width: number): boolean {
  const [x, z] = add([hinge[0], hinge[2]], [Math.cos(rotationY), -Math.sin(rotationY)], width / 2);
  return Math.abs(size[0] - width) < 0.01 && Math.hypot(x - middle[0], z - middle[1]) < 0.02;
}

/** Whether a leaf runs into something, rather than along its face: a hinge may be right in a corner. */
function stops(box: Strip, leaf: Strip): boolean {
  const core = { ...box, length: Math.max(0.01, box.length - 2 * BRUSH), thickness: Math.max(0.01, box.thickness - 2 * BRUSH) };
  return overlap({ ...leaf, thickness: 0.002 }, core) > 0;
}

/** What the doors of a plan run into when they open, by opening id; doors with room to open aren't in it. */
export function blockedDoors({ walls, furniture }: Plan, openings: readonly OpeningSpec[]): Map<string, string> {
  const doors = openings.flatMap(({ id, wallId, leaf }) => (leaf ? [{ id, wallId, strips: sweep(leaf) }] : []));
  const pieces = furniture.map((item) => ({ box: footprint(item), name: nameOf(item) }));
  const blocked = new Map<string, string>();
  for (const { id, wallId, strips } of doors) {
    const what =
      pieces.find(({ box }) => strips.some((leaf) => stops(box, leaf)))?.name ??
      (walls.some((wall) => wall.id !== wallId && strips.some((leaf) => stops(wallBox(wall), leaf))) ? "a wall" : null) ??
      (doors.some((other) => other.id !== id && other.strips.some((leaf) => strips.some((strip) => overlap(strip, leaf) > BRUSH))) ? "another door" : null);
    if (what) blocked.set(id, what);
  }
  return blocked;
}

/** The clear floor on one side of a door (doorZones.ts). */
export interface DoorZone {
  /** The door's. */
  id: string;
  wallId: string;
  strip: Strip;
}

/** The clear floor of every door that someone can walk through, on both sides. */
export function doorZones({ walls }: Pick<Plan, "walls">): DoorZone[] {
  return walls.flatMap((wall) =>
    wall.openings
      .filter(isWalkedThrough)
      .flatMap((door) => zonesOf(openingBox(wall, door)).map((strip) => ({ id: door.id, wallId: wall.id, strip }))),
  );
}

/** Whether something stands in the clear floor of a door. */
export const crowds = (box: Strip, { strip }: DoorZone) => overlap(box, strip) > INTO_ZONE;

/** The clear floor of every door, each with what stands in it (`by`), or null where it is clear. */
export function checkedZones({ walls, furniture }: Pick<Plan, "walls" | "furniture">): (DoorZone & { by: string | null })[] {
  const pieces = furniture.map((item) => ({ box: footprint(item), name: nameOf(item) }));
  const solid = walls.map((wall) => ({ id: wall.id, box: wallBox(wall) }));
  return doorZones({ walls }).map((zone) => {
    const wall = () => solid.some(({ id, box }) => id !== zone.wallId && crowds(box, zone));
    return { ...zone, by: pieces.find(({ box }) => crowds(box, zone))?.name ?? (wall() ? "a wall" : null) };
  });
}

const nameOf = (item: Plan["furniture"][number]) => `the ${(pieceOf(item)?.name ?? "furniture").toLowerCase()}`;
