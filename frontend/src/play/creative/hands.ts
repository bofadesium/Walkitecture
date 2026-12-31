import type { Aim } from "../../viewer/engine";
import type { Preview } from "../../viewer/ghost";
import type { Point, Strip } from "../../viewer/roomSizes.ts";
import type { FurnitureSpec, MeshMeta } from "../../viewer/types";
import type { ShownZone } from "../../viewer/zones";
import { footprint, lengthOfWall, type Opening, type Plan, sceneOf, type Wall, wallBox } from "../plans/build.ts";
import { HOLES, type Library, PIECES, pieceOf } from "../plans/catalogue.ts";
import { blockedDoors, checkedZones, crowds, fixedSwing, type Leaf, nextSwing, sameSwing, type Swing, swingOf, swingTowards } from "../plans/doors.ts";
import { distance, openingBox, sub, turn } from "../plans/geometry.ts";
import { freshId, usualThickness, without, withFurniture, withOpening, withSwing, withWall, withWallMoved } from "./edit.ts";
import { fitFurniture, fitOpening, type Grip, gripOf, startTrouble, type Trouble, wallEnd, wallShift, wallStart, wallTrouble } from "./fit.ts";

/** What someone holds. `from`: the plan it was picked up from, for putting it back. */
export type Held =
  | { kind: "piece"; name: string; item: FurnitureSpec; grip: Grip; /** Where on it they hold it, from its middle. */ at: Point; from: Plan | null }
  | {
      kind: "hole"; name: string; hole: Omit<Opening, "offset">; from: Plan | null;
      /** The way a door swings, for as long as it stays in this wall. In another one it finds its own way. */
      swing?: { wall: string; way: Swing } | null;
    }
  /** A door by its leaf: it swings to wherever the pointer goes. `was`: the way it swung before. */
  | { kind: "leaf"; name: string; id: string; was: Swing; way: Swing; from: Plan }
  /** Drawing walls, one after the other: the next one starts at `start`. */
  | { kind: "pencil"; name: string; start: Point | null; from: null }
  | { kind: "wall"; name: string; wall: Wall; grabbed: Point; from: Plan };

export interface Placement {
  preview: Preview;
  /** The plan with it put down; null where it can't go or nothing would change. */
  plan: Plan | null;
  trouble: Trouble;
  /** How long the new wall is, or how far the moved one goes (m). */
  meters: number | null;
  /** What they hold after putting it down. */
  next: Held | null;
  /** The floor that doors need, for whatever could stand in it. */
  zones: ShownZone[];
  /** A door: the way it swings there, and what is in its way, which doesn't keep it from going there. */
  swing?: { wall: string; way: Swing; hits: string | null } | null;
}

const EIGHTH = Math.PI / 4;
const POST = 0.25; // m: the start of a wall, before there is a wall
const RIGHT = Math.PI / 2;

/** Picks something from the template by its id: "wall", one of HOLES or one of PIECES. */
export function take(id: string, plan: Plan, library: Library): Held | null {
  if (id === "wall") return { kind: "pencil", name: "Wall", start: null, from: null };
  const hole = HOLES.find((one) => one.id === id);
  if (hole) {
    const { name, type, width, height, sillHeight } = hole;
    // Under a low ceiling, openings end below it.
    const tallest = Math.max(0.3, plan.ceiling - 0.1 - sillHeight);
    return { kind: "hole", name, hole: { id: freshId(plan, type), type, width, height: Math.min(height, tallest), sillHeight }, from: null };
  }
  const piece = PIECES.find((one) => one.id === id);
  const template = library.get(id);
  if (!piece || !template) return null;
  return { kind: "piece", name: piece.name, item: { ...template, id: freshId(plan, "furniture") }, grip: { turned: 0 }, at: [0, 0], from: null };
}

/** Which thing of the plan someone points at. `meta`: what the view says is there. */
export function thingAt(aim: Aim, meta: MeshMeta | null, plan: Plan): string | null {
  if (meta?.kind === "furniture") return meta.objectId;
  // Doorways have nothing in them to point at, and from above one sees the top of a wall rather than its foot.
  return meta?.openingId ?? openingAt(aim.onWalls, plan) ?? openingAt(aim.spot, plan) ?? meta?.wallId ?? null;
}

function openingAt([x, z]: Point, plan: Plan): string | null {
  for (const wall of plan.walls) {
    for (const opening of wall.openings) {
      const strip = openingBox(wall, opening);
      const [dx, dz] = turn([x - strip.x, z - strip.z], -strip.angle);
      if (Math.abs(dx) < strip.length / 2 && Math.abs(dz) < strip.thickness / 2 + 0.03) return opening.id;
    }
  }
  return null;
}

/** A door that swings, and what is in its way. */
export interface Door {
  id: string;
  leaf: Leaf;
  hits: string | null;
}

export function doorsOf(plan: Plan): Door[] {
  const { openings } = sceneOf(plan).babylon;
  const blocked = blockedDoors(plan, openings);
  return openings.flatMap(({ id, leaf }) => (leaf ? [{ id, leaf, hits: blocked.get(id) ?? null }] : []));
}

/**
 * The door whose swing someone points at from above: the quarter circle on the plan. Its lines come before anything that lies
 * under them, and the area between them only before walls. `reach`: how near to a line is on it (m).
 */
export function swingAt(aim: Aim, meta: MeshMeta | null, plan: Plan, doors: readonly Door[], reach: number): string | null {
  if (!aim.above || openingAt(aim.onWalls, plan)) return null; // that's the door itself
  let inside: string | null = null;
  for (const { id, leaf } of doors) {
    const { hinge: [x, , z], rotationY, swing, size: [width] } = leaf;
    const [dx, dz] = turn(sub(aim.onWalls, [x, z]), rotationY); // from the hinge, with the shut leaf along x
    const [r, angle] = [Math.hypot(dx, dz), Math.atan2(dz, dx) * -Math.sign(swing)];
    if (angle < 0 || angle > RIGHT + 0.2 || r > width + reach) continue;
    if (Math.abs(r - width) < reach || r * Math.abs(Math.sin(angle - Math.abs(swing))) < reach) return id;
    inside ??= angle < RIGHT ? id : null;
  }
  return meta?.kind === "furniture" ? null : inside;
}

/** Takes hold of a door's leaf. */
export function takeLeaf({ id, leaf }: Door, plan: Plan): Held {
  const way = swingOf(leaf, wallWith(id, plan));
  return { kind: "leaf", name: "Door", id, was: way, way, from: plan };
}

/** The plan with a door swinging the next way, clockwise around its doorway. */
export function swungOn({ id, leaf }: Door, plan: Plan): Plan {
  return withSwing(plan, id, nextSwing(swingOf(leaf, wallWith(id, plan))));
}

/** Picks something up from the plan. The plan without it, for as long as it is held, is `without(plan, id)`. */
export function pickUp(id: string, aim: Aim, plan: Plan): Held | null {
  const item = plan.furniture.find((one) => one.id === id);
  if (item) {
    const [x, , z] = item.footprintCenter;
    // Not farther out than its own edge: from above one may have pointed at its top.
    const reach = Math.hypot(...item.footprint) / 2;
    const at = sub(aim.spot, [x, z]);
    const far = Math.hypot(...at);
    return {
      kind: "piece", name: pieceOf(item)?.name ?? "Furniture", item, grip: gripOf(item, plan),
      at: far > reach ? [(at[0] * reach) / far, (at[1] * reach) / far] : at, from: plan,
    };
  }
  for (const wall of plan.walls) {
    if (wall.id === id) return { kind: "wall", name: "Wall", wall, grabbed: aim.onWalls, from: plan };
    const opening = wall.openings.find((one) => one.id === id);
    if (!opening) continue;
    const { offset: _, ...hole } = opening;
    const known = HOLES.find(({ type, width, sillHeight }) => type === hole.type && width === hole.width && sillHeight === hole.sillHeight);
    const way = fixedSwing(plan, wall, opening);
    return { kind: "hole", name: known?.name ?? (hole.type === "door" ? "Door" : "Window"), hole, from: plan, swing: way && { wall: wall.id, way } };
  }
  return null;
}

/** The plan as it is while something is held. */
export function shownWhile(held: Held | null, plan: Plan): Plan {
  if (!held?.from) return plan;
  if (held.kind === "piece") return without(plan, held.item.id);
  if (held.kind === "leaf") return withSwing(plan, held.id, held.way);
  return held.kind === "hole" ? without(plan, held.hole.id) : plan;
}

/** Turns a piece an eighth of a circle clockwise, or makes a door swing the next way. `placement`: where it is held. */
export function turned(held: Held, placement: Placement | null = null): Held {
  if (held.kind === "piece") return { ...held, grip: { ...held.grip, turned: held.grip.turned - EIGHTH } };
  const swing = placement?.swing;
  return held.kind === "hole" && swing ? { ...held, swing: { wall: swing.wall, way: nextSwing(swing.way) } } : held;
}

/** The floor that the doors of a plan need. `box`: something held over it. */
const zonesIn = (plan: Plan, box?: Strip): ShownZone[] =>
  checkedZones(plan).map((zone) => ({ strip: zone.strip, crowded: !!zone.by || (!!box && crowds(box, zone)) }));

/** Where what is held would go. `plan`: the plan without it. `step`: the grid for walls (m). */
export function placementOf(held: Held, aim: Aim, plan: Plan, step: number): Placement | null {
  switch (held.kind) {
    case "piece": {
      const { item, trouble } = fitFurniture(held.item, sub(aim.spot, held.at), held.grip, plan);
      const preview: Preview = { item, outline: footprint(item), ok: !trouble };
      return { preview, trouble, plan: trouble ? null : withFurniture(plan, item), meters: null, next: null, zones: zonesIn(plan, footprint(item)) };
    }
    case "hole": {
      const fitted = fitOpening(held.hole, aim.onWalls, plan);
      if (!fitted) return null;
      const { wall, opening, trouble } = fitted;
      const strip = openingBox(wall, opening);
      // From above, up to the top of the wall: that is all one sees of it.
      const to = aim.above ? wall.height + 0.03 : Math.min(wall.height, opening.sillHeight + opening.height);
      const block = { strip: { ...strip, thickness: strip.thickness + 0.06 }, from: opening.sillHeight, to };
      const inWall = withOpening(plan, wall.id, opening);
      const put = held.swing?.wall === wall.id ? withSwing(inWall, opening.id, held.swing.way) : inWall;
      const door = doorsOf(put).find(({ id }) => id === opening.id);
      const swing = door && { wall: wall.id, way: swingOf(door.leaf, wall), hits: door.hits };
      const zones = opening.type === "door" ? zonesIn(put) : [];
      return { preview: { block, door: door && { ...door, blocked: !!door.hits }, ok: !trouble }, trouble, plan: trouble ? null : put, meters: null, next: null, zones, swing };
    }
    case "leaf": {
      const wall = wallWith(held.id, plan);
      const way = swingTowards(aim.onWalls, wall, wall.openings.find(({ id }) => id === held.id)!);
      const swung = withSwing(plan, held.id, way);
      const { hits } = doorsOf(swung).find(({ id }) => id === held.id)!;
      return { preview: { ok: true }, trouble: null, plan: sameSwing(way, held.was) ? null : swung, meters: null, next: null, zones: [], swing: { wall: wall.id, way, hits } };
    }
    case "pencil": {
      const thickness = usualThickness(plan);
      if (!held.start) {
        const [x, z] = wallStart(aim.onWalls, plan, step);
        const trouble = startTrouble([x, z], plan, thickness);
        const post = { strip: { x, z, length: POST, thickness: POST, angle: 0 }, from: 0, to: plan.ceiling + 0.03 };
        return { preview: { block: post, ok: !trouble }, trouble, plan: null, meters: null, next: trouble ? held : { ...held, start: [x, z] }, zones: zonesIn(plan) };
      }
      const end = wallEnd(held.start, aim.onWalls, plan, step);
      const trouble = wallTrouble(held.start, end, plan, thickness);
      const strip = wallBox({ id: "", start: held.start, end, thickness, height: 0, openings: [] });
      // A wall that ends on another one is finished; from an open end the next one goes on.
      const closed = plan.walls.some((wall) => distanceTo(wall, end) < 0.02);
      return {
        preview: { block: { strip, from: 0, to: plan.ceiling + 0.03 }, ok: !trouble }, trouble,
        plan: trouble ? null : withWall(plan, held.start, end), meters: distance(held.start, end),
        next: trouble ? held : { ...held, start: closed ? null : end }, zones: zonesIn(plan, strip),
      };
    }
    case "wall": {
      const by = wallShift(held.wall, held.grabbed, aim.onWalls, step);
      const { plan: moved, trouble } = by ? withWallMoved(plan, held.wall.id, by) : { plan, trouble: null };
      const strip = wallBox(moved.walls.find(({ id }) => id === held.wall.id)!);
      const block = { strip: { ...strip, thickness: strip.thickness + 0.04 }, from: 0, to: plan.ceiling + 0.03 };
      return { preview: { block, ok: !trouble }, trouble, plan: trouble || !by ? null : moved, meters: Math.abs(by), next: null, zones: zonesIn(moved) };
    }
  }
}

const wallWith = (opening: string, plan: Plan) => plan.walls.find(({ openings }) => openings.some(({ id }) => id === opening))!;

function distanceTo(wall: Wall, point: Point): number {
  const box = wallBox(wall);
  const [along, across] = turn(sub(point, [box.x, box.z]), -box.angle);
  return Math.hypot(Math.max(0, Math.abs(along) - lengthOfWall(wall) / 2), across);
}
