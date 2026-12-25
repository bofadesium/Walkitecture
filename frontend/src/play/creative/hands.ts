import type { Aim } from "../../viewer/engine";
import type { Preview } from "../../viewer/ghost";
import type { Point, Strip } from "../../viewer/roomSizes.ts";
import type { FurnitureSpec, MeshMeta } from "../../viewer/types";
import { footprint, lengthOfWall, type Opening, type Plan, type Wall, wallBox } from "../plans/build.ts";
import { HOLES, type Library, PIECES, pieceOf } from "../plans/catalogue.ts";
import { distance, sub, turn } from "../plans/geometry.ts";
import { freshId, usualThickness, without, withFurniture, withOpening, withWall, withWallMoved } from "./edit.ts";
import { fitFurniture, fitOpening, type Grip, gripOf, openingBox, startTrouble, type Trouble, wallEnd, wallShift, wallStart, wallTrouble } from "./fit.ts";

/** What someone holds. `from`: the plan it was picked up from, for putting it back. */
export type Held =
  | { kind: "piece"; name: string; item: FurnitureSpec; grip: Grip; /** Where on it they hold it, from its middle. */ at: Point; from: Plan | null }
  | { kind: "hole"; name: string; hole: Omit<Opening, "offset">; from: Plan | null }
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
}

const EIGHTH = Math.PI / 4;
const POST = 0.25; // m: the start of a wall, before there is a wall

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
  if (meta?.openingId) return meta.openingId;
  // Doorways have nothing in them to point at, and from above one sees the top of a wall rather than its foot.
  const near = (strip: Strip, [x, z]: Point) => {
    const [dx, dz] = turn([x - strip.x, z - strip.z], -strip.angle);
    return Math.abs(dx) < strip.length / 2 && Math.abs(dz) < strip.thickness / 2 + 0.03;
  };
  for (const wall of plan.walls) {
    for (const opening of wall.openings) if (near(openingBox(wall, opening), aim.onWalls) || near(openingBox(wall, opening), aim.spot)) return opening.id;
  }
  if (meta?.wallId) return meta.wallId;
  return null;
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
    return { kind: "hole", name: known?.name ?? (hole.type === "door" ? "Door" : "Window"), hole, from: plan };
  }
  return null;
}

/** The plan as it is while something is held. */
export function shownWhile(held: Held | null, plan: Plan): Plan {
  if (!held?.from) return plan;
  if (held.kind === "piece") return without(plan, held.item.id);
  return held.kind === "hole" ? without(plan, held.hole.id) : plan;
}

/** Turns a piece an eighth of a circle clockwise. */
export function turned(held: Held): Held {
  return held.kind === "piece" ? { ...held, grip: { ...held.grip, turned: held.grip.turned - EIGHTH } } : held;
}

/** Where what is held would go. `plan`: the plan without it. `step`: the grid for walls (m). */
export function placementOf(held: Held, aim: Aim, plan: Plan, step: number): Placement | null {
  switch (held.kind) {
    case "piece": {
      const { item, trouble } = fitFurniture(held.item, sub(aim.spot, held.at), held.grip, plan);
      const preview: Preview = { item, outline: footprint(item), ok: !trouble };
      return { preview, trouble, plan: trouble ? null : withFurniture(plan, item), meters: null, next: null };
    }
    case "hole": {
      const fitted = fitOpening(held.hole, aim.onWalls, plan);
      if (!fitted) return null;
      const { wall, opening, trouble } = fitted;
      const strip = openingBox(wall, opening);
      // From above, up to the top of the wall: that is all one sees of it.
      const to = aim.above ? wall.height + 0.03 : Math.min(wall.height, opening.sillHeight + opening.height);
      const block = { strip: { ...strip, thickness: strip.thickness + 0.06 }, from: opening.sillHeight, to };
      return { preview: { block, ok: !trouble }, trouble, plan: trouble ? null : withOpening(plan, wall.id, opening), meters: null, next: null };
    }
    case "pencil": {
      const thickness = usualThickness(plan);
      if (!held.start) {
        const [x, z] = wallStart(aim.onWalls, plan, step);
        const trouble = startTrouble([x, z], plan, thickness);
        const post = { strip: { x, z, length: POST, thickness: POST, angle: 0 }, from: 0, to: plan.ceiling + 0.03 };
        return { preview: { block: post, ok: !trouble }, trouble, plan: null, meters: null, next: trouble ? held : { ...held, start: [x, z] } };
      }
      const end = wallEnd(held.start, aim.onWalls, plan, step);
      const trouble = wallTrouble(held.start, end, plan, thickness);
      const strip = wallBox({ id: "", start: held.start, end, thickness, height: 0, openings: [] });
      // A wall that ends on another one is finished; from an open end the next one goes on.
      const closed = plan.walls.some((wall) => distanceTo(wall, end) < 0.02);
      return {
        preview: { block: { strip, from: 0, to: plan.ceiling + 0.03 }, ok: !trouble }, trouble,
        plan: trouble ? null : withWall(plan, held.start, end), meters: distance(held.start, end),
        next: trouble ? held : { ...held, start: closed ? null : end },
      };
    }
    case "wall": {
      const by = wallShift(held.wall, held.grabbed, aim.onWalls, step);
      const { plan: moved, trouble } = by ? withWallMoved(plan, held.wall.id, by) : { plan, trouble: null };
      const strip = wallBox(moved.walls.find(({ id }) => id === held.wall.id)!);
      const block = { strip: { ...strip, thickness: strip.thickness + 0.04 }, from: 0, to: plan.ceiling + 0.03 };
      return { preview: { block, ok: !trouble }, trouble, plan: trouble || !by ? null : moved, meters: Math.abs(by), next: null };
    }
  }
}

function distanceTo(wall: Wall, point: Point): number {
  const box = wallBox(wall);
  const [along, across] = turn(sub(point, [box.x, box.z]), -box.angle);
  return Math.hypot(Math.max(0, Math.abs(along) - lengthOfWall(wall) / 2), across);
}
