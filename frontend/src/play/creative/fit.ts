import { zoneDepth } from "../../viewer/doorZones.ts";
import { mainDirection } from "../../viewer/footprint.ts";
import { corners, type Point, type Strip } from "../../viewer/roomSizes.ts";
import type { FurnitureSpec } from "../../viewer/types";
import { footprint, lengthOfWall, type Opening, type Plan, type Wall, wallBox } from "../plans/build.ts";
import { isSeat, isTable, pieceOf } from "../plans/catalogue.ts";
import { crowds, doorZones } from "../plans/doors.ts";
import { put } from "../plans/furnish.ts";
import { add, distance, dot, left, openingBox, overlap, sub, turn, unit } from "../plans/geometry.ts";

/*
 * Where a held thing goes for a spot someone points at: backs to walls, corners into corners, chairs to tables, doors
 * into walls, walls onto the ends of other walls. Nothing here changes a plan (see edit.ts).
 */

/** Why something can't go where it is held. */
export type Trouble = string | null;

export const NEEDED = "The door needs this space.";

const GAP = 0.02; // m between a piece's back and the wall
/** m from a piece's back to a wall that draws it in, and from its side to a second wall or to its neighbor. */
const PULL = { back: 0.55, side: 0.25, neighbor: 0.2 };
const ASIDE = 0.6; // m that a piece goes out of the way of a door by itself
const TOUCH = 0.05; // m pieces may reach into each other
const TUCK = 0.14; // m a chair goes under its table
const TO_TABLE = 0.75; // m from a table that draws a chair up to it
const YARD = 5; // m of open ground around the building where things can stand (the fence is at 6)

/** The way someone looks who faces a plan's north: along its main walls, as near to +z as those go. */
export function north(walls: Wall[]): Point {
  const angle = mainDirection(walls.map(wallBox));
  return turn([0, 1], angle > Math.PI / 4 ? angle - Math.PI / 2 : angle);
}

/** Half of how far a piece reaches along a direction. */
export function reachAlong({ footprint: [width, depth], facing }: FurnitureSpec, direction: Point): number {
  const front = unit(facing as Point);
  return (Math.abs(dot(front, direction)) * depth + Math.abs(dot(left(front), direction)) * width) / 2;
}

/** A wall seen from a spot: the way from the wall to the spot, how far its face is, and where along the wall that is. */
function beside(wall: Wall, at: Point): { normal: Point; along: Point; away: number; s: number; length: number } {
  const start = wall.start as Point;
  const along = unit(sub(wall.end as Point, start));
  const from = sub(at, start);
  const side = dot(from, left(along));
  const normal = left(along).map((v) => (side < 0 ? -v : v)) as Point;
  return { normal, along, away: Math.abs(side) - wall.thickness / 2, s: dot(from, along), length: lengthOfWall(wall) };
}

/** How someone holds a piece. */
export interface Grip {
  /** Radians they turned it, counter-clockwise from above. */
  turned: number;
  /** The way it faces in the open, before they turned it: away from the plan's north when left out. */
  open?: Point;
}

/** Puts a piece down at a spot. */
export function fitFurniture(piece: FurnitureSpec, at: Point, { turned, open }: Grip, plan: Plan): { item: FurnitureSpec; trouble: Trouble } {
  const { id, backToWall, corner } = pieceOf(piece) ?? { id: undefined, backToWall: false };
  const others = plan.furniture.filter((other) => other.id !== piece.id);
  const [px, pz] = north(plan.walls);
  const back = corner ? Math.PI : 0; // its model looks the other way
  let item = put(piece, at, turn(open ?? turn([-px, -pz], back), turned));

  const table = isSeat(id) ? nearestTable(at, others) : null;
  if (table) {
    const towards = turn(table.towards, turned);
    item = put(piece, add(table.edge, table.towards, TUCK - piece.footprint[1] / 2), towards);
  } else if (backToWall) {
    const walls = plan.walls.map((wall) => ({ wall, ...beside(wall, at) })).filter(({ s, length }) => s > -0.05 && s < length + 0.05);
    const near = walls.reduce<(typeof walls)[number] | null>((best, wall) => (!best || wall.away < best.away ? wall : best), null);
    if (near) {
      let facing = turn(near.normal, back + turned);
      // An L has a back on its right too: that one goes to the nearer side wall.
      if (corner && wallAhead(at, left(near.normal), plan.walls) > wallAhead(at, left(near.normal).map((v) => -v) as Point, plan.walls)) facing = turn(facing, Math.PI / 2);
      const standing = put(piece, at, facing);
      const reach = reachAlong(standing, near.normal);
      if (near.away < reach + PULL.back) {
        item = put(piece, add(at, near.normal, reach + GAP - near.away), facing);
        item = nextTo(item, near.along, others);
      }
    }
  }
  item = clearOfWalls(item, plan.walls, backToWall && !table);
  const trouble = troubleWith(item, others, plan);
  const aside = trouble === NEEDED && !table ? clearOfDoors(item, others, plan) : null;
  return aside ? { item: aside, trouble: null } : { item, trouble };
}

/** How to hold a piece that already stands somewhere, so that it keeps the way it stands. */
export function gripOf(item: FurnitureSpec, plan: Plan): Grip {
  const facing = item.facing as Point;
  const [fx, fz] = fitFurniture(item, [item.footprintCenter[0], item.footprintCenter[2]], { turned: 0, open: facing }, plan).item.facing;
  const turned = Math.atan2(facing[1], facing[0]) - Math.atan2(fz, fx);
  return Math.abs(Math.sin(turned / 2)) < 1e-3 ? { turned: 0, open: facing } : { turned, open: turn(facing, -turned) };
}

/** How far it is from a spot to the next wall in a direction (m). */
function wallAhead(at: Point, direction: Point, walls: Wall[]): number {
  let nearest = Infinity;
  for (const wall of walls) {
    const start = wall.start as Point;
    const along = unit(sub(wall.end as Point, start));
    const slant = dot(direction, left(along));
    if (Math.abs(slant) < 0.2) continue;
    const t = dot(sub(start, at), left(along)) / slant;
    const s = dot(sub(add(at, direction, t), start), along);
    if (t > 0 && t < nearest && s > -0.1 && s < lengthOfWall(wall) + 0.1) nearest = t;
  }
  return nearest;
}

/** Out of every wall it reaches into, and up to the ones right beside it (`drawn`). */
function clearOfWalls(item: FurnitureSpec, walls: Wall[], drawn: boolean): FurnitureSpec {
  for (let round = 0; round < 3; round++) {
    let moved = false;
    for (const wall of walls) {
      const at: Point = [item.footprintCenter[0], item.footprintCenter[2]];
      const { normal, along, away, s, length } = beside(wall, at);
      const across = reachAlong(item, along);
      if (s < -across + TOUCH || s > length + across - TOUCH) continue;
      const missing = reachAlong(item, normal) + GAP - away;
      if (missing > 1e-6 || (drawn && round === 0 && missing > -PULL.side && missing < -1e-6)) {
        item = put(item, add(at, normal, missing), item.facing as Point);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return item;
}

/** Out of the clear floor of a door, by the shortest way that leads somewhere it can stand; null when that is too far. */
function clearOfDoors(item: FurnitureSpec, others: FurnitureSpec[], plan: Plan): FurnitureSpec | null {
  const at: Point = [item.footprintCenter[0], item.footprintCenter[2]];
  const box = footprint(item);
  const ways = doorZones(plan)
    .filter((zone) => crowds(box, zone))
    .flatMap(({ strip }) => {
      const along: Point = [Math.cos(strip.angle), Math.sin(strip.angle)];
      const from = sub(at, [strip.x, strip.z]);
      return [[along, strip.length], [left(along), strip.thickness]].flatMap(([axis, size]) => {
        const way = axis as Point;
        const reach = (size as number) / 2 + reachAlong(item, way);
        return [1, -1].map((side) => ({ way, by: side * reach - dot(from, way) }));
      });
    })
    .filter(({ by }) => Math.abs(by) < ASIDE)
    .sort((a, b) => Math.abs(a.by) - Math.abs(b.by));
  for (const { way, by } of ways) {
    const moved = put(item, add(at, way, by), item.facing as Point);
    if (!troubleWith(moved, others, plan)) return moved;
  }
  return null;
}

/** Edge to edge with a neighbor along the same wall. */
function nextTo(item: FurnitureSpec, along: Point, others: FurnitureSpec[]): FurnitureSpec {
  const at: Point = [item.footprintCenter[0], item.footprintCenter[2]];
  const across = left(along);
  let best: number | null = null;
  for (const other of others) {
    const way = sub([other.footprintCenter[0], other.footprintCenter[2]], at);
    // On the same wall: their places across it overlap.
    if (Math.abs(dot(way, across)) > (reachAlong(item, across) + reachAlong(other, across)) * 0.8) continue;
    const between = dot(way, along);
    const gap = Math.abs(between) - reachAlong(item, along) - reachAlong(other, along);
    if (gap > PULL.neighbor || gap < -reachAlong(item, along)) continue;
    const move = Math.sign(between) * gap;
    if (best === null || Math.abs(move) < Math.abs(best)) best = move;
  }
  return best === null ? item : put(item, add(at, along, best), item.facing as Point);
}

/** The table a chair at this spot belongs to: the point on its edge, and the way from the chair to the table. */
function nearestTable(at: Point, others: FurnitureSpec[]): { edge: Point; towards: Point } | null {
  let best: { away: number; edge: Point; towards: Point } | null = null;
  for (const table of others) {
    if (!isTable(pieceOf(table)?.id)) continue;
    const front = unit(table.facing as Point);
    const side = left(front);
    const center: Point = [table.footprintCenter[0], table.footprintCenter[2]];
    const from = sub(at, center);
    const [halfWidth, halfDepth] = [table.footprint[0] / 2, table.footprint[1] / 2];
    const [x, y] = [dot(from, side), dot(from, front)];
    const away = Math.max(Math.abs(x) - halfWidth, Math.abs(y) - halfDepth);
    if (away > TO_TABLE || (best && away >= best.away)) continue;
    const beyondWidth = Math.abs(x) - halfWidth > Math.abs(y) - halfDepth;
    const out = beyondWidth ? (side.map((v) => v * (x < 0 ? -1 : 1)) as Point) : (front.map((v) => v * (y < 0 ? -1 : 1)) as Point);
    // Anywhere along that side, but not past its corners.
    const [slide, room] = beyondWidth ? [y, halfDepth] : [x, halfWidth];
    const edge = add(add(center, out, beyondWidth ? halfWidth : halfDepth), beyondWidth ? front : side, Math.max(-room + 0.2, Math.min(room - 0.2, slide)));
    best = { away, edge, towards: [-out[0], -out[1]] };
  }
  return best;
}

function troubleWith(item: FurnitureSpec, others: FurnitureSpec[], plan: Plan): Trouble {
  const box = footprint(item);
  const corners = ends(plan.walls);
  if (corners.length && [0, 1].some((axis) => {
    const values = corners.map((point) => point[axis]);
    const at = axis ? box.z : box.x;
    return at < Math.min(...values) - YARD || at > Math.max(...values) + YARD;
  })) return "That's outside the fence.";
  if (plan.walls.some((wall) => overlap(box, wallBox(wall)) > TOUCH)) return "There's a wall in the way.";
  if (doorZones(plan).some((zone) => crowds(box, zone))) return NEEDED;
  const id = pieceOf(item)?.id;
  for (const other of others) {
    const otherId = pieceOf(other)?.id;
    if ((isSeat(id) && isTable(otherId)) || (isTable(id) && isSeat(otherId))) continue; // chairs go under tables
    if (overlap(box, footprint(other)) > TOUCH) return "Something is already standing there.";
  }
  return null;
}

/* ---- Doors and windows ------------------------------------------------------------------------------ */

const TO_WALL = 1.2; // m from a wall that a door or window jumps into it
const JAMB = 0.06; // m of wall between an opening and what is next to it
const TO_MIDDLE = 0.15; // m from the middle of the free wall that draws an opening to it
const GRAZE = 0.04; // m that furniture may reach into the clear floor of a new door: a bit less than doors.ts lets pass

export interface FittedOpening {
  wall: Wall;
  opening: Opening;
  trouble: Trouble;
}

/**
 * Puts a door or a window into the wall nearest to a spot, clear of the others and of walls that meet it there. A door goes
 * where there is also room to walk up to it.
 */
export function fitOpening(hole: Omit<Opening, "offset">, at: Point, plan: Plan): FittedOpening | null {
  const walls = plan.walls
    .map((wall) => {
      const { s, length } = beside(wall, at);
      const along = unit(sub(wall.end as Point, wall.start as Point));
      return { wall, s, length, away: distance(at, add(wall.start as Point, along, Math.max(0, Math.min(length, s)))) };
    })
    .filter(({ away }) => away < TO_WALL)
    .sort((a, b) => a.away - b.away);
  if (!walls.length) return null;
  const { wall, s, length } = walls[0];
  const wanted = s - hole.width / 2;
  const wideEnough = ([from, to]: [number, number]) => to - from >= hole.width - 1e-6;
  const inFront = hole.type === "door" ? takenInFront(wall, zoneDepth(hole.width), plan) : [];
  const free = freeWall(wall, plan, hole.id, inFront).filter(wideEnough);
  const places = free.map(([from, to]) => {
    const middle = (from + to - hole.width) / 2;
    return Math.abs(wanted - middle) < TO_MIDDLE ? middle : Math.max(from, Math.min(to - hole.width, wanted));
  });
  const offset = places.reduce<number | null>((best, place) => (best === null || Math.abs(place - wanted) < Math.abs(best - wanted) ? place : best), null);
  if (offset === null) {
    const middle = Math.max(0, Math.min(length - hole.width, wanted));
    return { wall, opening: { ...hole, offset: middle }, trouble: inFront.length && freeWall(wall, plan, hole.id).some(wideEnough) ? "Something stands where people would walk up to it." : "There's no room for it in this wall." };
  }
  return { wall, opening: { ...hole, offset }, trouble: null };
}

/** The stretches of a wall (m from its start) that have furniture or another wall in front of them, less than `depth` m away. */
function takenInFront(wall: Wall, depth: number, plan: Plan): [number, number][] {
  const start = wall.start as Point;
  const along = unit(sub(wall.end as Point, start));
  const face = wall.thickness / 2;
  const boxes = [...plan.furniture.map(footprint), ...plan.walls.filter((other) => other !== wall).map(wallBox)];
  return boxes.flatMap((box) => {
    const [a, b, c, d] = corners(box).map((corner): Point => [dot(sub(corner, start), along), dot(sub(corner, start), left(along))]);
    return [1, -1].flatMap((side): [number, number][] => {
      // The part of its outline that lies between the wall and `depth`.
      const [from, to] = [face + GRAZE, face + depth - GRAZE];
      const inside = [[a, b], [b, d], [d, c], [c, a]].flatMap(([p, q]) => {
        const [y0, y1] = [p[1] * side, q[1] * side];
        if (y0 === y1) return y0 > from && y0 < to ? [p[0], q[0]] : [];
        const [t0, t1] = [(from - y0) / (y1 - y0), (to - y0) / (y1 - y0)].sort((one, other) => one - other);
        const [begin, end] = [Math.max(0, t0), Math.min(1, t1)];
        return begin < end ? [begin, end].map((t) => p[0] + (q[0] - p[0]) * t) : [];
      });
      const [least, most] = [Math.min(...inside) + GRAZE, Math.max(...inside) - GRAZE];
      return least < most ? [[least, most]] : [];
    });
  });
}

/** The stretches of a wall (m from its start) with no opening and no other wall. `others`: more that aren't free. */
export function freeWall(wall: Wall, plan: Plan, except?: string, others: [number, number][] = []): [number, number][] {
  const start = wall.start as Point;
  const length = lengthOfWall(wall);
  const along = unit(sub(wall.end as Point, start));
  const taken: [number, number][] = [[-Infinity, JAMB], [length - JAMB, Infinity], ...others];
  for (const { id, offset, width } of wall.openings) if (id !== except) taken.push([offset - JAMB, offset + width + JAMB]);
  for (const other of plan.walls) {
    if (other === wall || lengthOfWall(other) <= 0) continue;
    // Where the other wall comes within reach of this one's side.
    const direction = unit(sub(other.end as Point, other.start as Point));
    const slant = Math.abs(dot(direction, left(along)));
    if (slant < 0.2) continue;
    const half = other.thickness / 2 / slant + JAMB;
    const [a, b] = [other.start as Point, other.end as Point].map((end) => dot(sub(end, start), left(along)));
    const margin = wall.thickness / 2 + 0.1;
    if (Math.min(a, b) > margin || Math.max(a, b) < -margin) continue;
    const t = Math.max(0, Math.min(1, a / (a - b)));
    const s = dot(sub(add(other.start as Point, sub(other.end as Point, other.start as Point), t), start), along);
    taken.push([s - half, s + half]);
  }
  taken.sort((a, b) => a[0] - b[0]);
  const free: [number, number][] = [];
  let from = -Infinity;
  for (const [a, b] of taken) {
    if (a > from && from > -Infinity) free.push([from, a]);
    from = Math.max(from, b);
  }
  return free;
}

/* ---- Walls -------------------------------------------------------------------------------------------- */

const TO_END = 0.32; // m from another wall's end that draws a wall's end to it
const TO_LINE = 0.3; // m from the middle of another wall, likewise
const TO_ALIGN = 0.14; // m off the line of another wall's end
/** Shorter walls aren't built (m). */
export const LEAST_WALL = 0.4;
/** A plan can be this wide and deep (m). */
export const LARGEST = 40;

const ends = (walls: Wall[]) => walls.flatMap(({ start, end }) => [start, end] as Point[]);

/** Where a wall begins for a spot someone points at. `step`: the grid (m). */
export function wallStart(at: Point, plan: Plan, step: number): Point {
  const corner = nearest(at, ends(plan.walls), TO_END);
  if (corner) return corner;
  const up = north(plan.walls);
  const right: Point = [up[1], -up[0]];
  const origin = (plan.walls[0]?.start as Point | undefined) ?? [0, 0];
  const from = sub(at, origin);
  const [x, y] = [dot(from, right), dot(from, up)].map((v) => Math.round(v / step) * step);
  const onGrid = add(add(origin, right, x), up, y);
  // On a wall: its middle line, at the grid's step along it.
  let best: { away: number; point: Point } | null = null;
  for (const wall of plan.walls) {
    const { along, s, length } = beside(wall, at);
    const foot = add(wall.start as Point, along, Math.max(0, Math.min(length, s)));
    const away = distance(at, foot);
    if (away > TO_LINE || (best && away > best.away)) continue;
    const t = Math.max(0, Math.min(length, dot(sub(onGrid, wall.start as Point), along)));
    best = { away, point: add(wall.start as Point, along, t) };
  }
  return best?.point ?? onGrid;
}

/** Where a wall from `from` ends: straight or at 45°, onto what it meets, in line with other corners, else on the step. */
export function wallEnd(from: Point, at: Point, plan: Plan, step: number): Point {
  const corners = ends(plan.walls).filter((end) => distance(end, from) >= LEAST_WALL);
  const corner = nearest(at, corners, TO_END);
  if (corner) return corner;
  const way = sub(at, from);
  if (Math.hypot(...way) < 1e-6) return from;
  const up = north(plan.walls);
  const base = Math.atan2(up[1], up[0]);
  const eighth = Math.round((Math.atan2(way[1], way[0]) - base) / (Math.PI / 4));
  const angle = eighth * (Math.PI / 4) + base;
  const along: Point = [Math.cos(angle), Math.sin(angle)];
  const wanted = Math.max(LEAST_WALL, dot(way, along));
  let best: { off: number; t: number } | null = null;
  const consider = (t: number, reach: number) => {
    const off = Math.abs(t - wanted);
    if (t >= LEAST_WALL && off < reach && (!best || off < best.off)) best = { off, t };
  };
  for (const wall of plan.walls) {
    const start = wall.start as Point;
    const direction = unit(sub(wall.end as Point, start));
    const slant = dot(along, left(direction));
    if (Math.abs(slant) < 0.2) continue;
    const t = dot(sub(start, from), left(direction)) / slant;
    const s = dot(sub(add(from, along, t), start), direction);
    if (s > -0.1 && s < lengthOfWall(wall) + 0.1) consider(t, TO_LINE + 0.1);
  }
  if (!best && eighth % 2 === 0) for (const end of corners) consider(dot(sub(end, from), along), TO_ALIGN);
  const t = (best as { t: number } | null)?.t ?? Math.max(1, Math.round(wanted / step)) * step;
  return add(from, along, Math.max(LEAST_WALL, t));
}

function nearest(at: Point, points: Point[], reach: number): Point | null {
  let best: Point | null = null;
  for (const point of points) {
    if (distance(at, point) < (best ? distance(at, best) : reach)) best = point;
  }
  return best;
}

/** Why a wall can't begin there. */
export function startTrouble(at: Point, plan: Plan, thickness: number): Trouble {
  const post: Strip = { x: at[0], z: at[1], length: thickness, thickness, angle: mainDirection(plan.walls.map(wallBox)) };
  return inTheWay(post, plan);
}

/** Why a wall can't be built there. */
export function wallTrouble(from: Point, to: Point, plan: Plan, thickness: number): Trouble {
  if (distance(from, to) < LEAST_WALL - 1e-6) return "That's too short for a wall.";
  const all = [...ends(plan.walls), from, to];
  for (const axis of [0, 1]) {
    const values = all.map((point) => point[axis]);
    if (Math.max(...values) - Math.min(...values) > LARGEST) return "That's as large as a plan can get.";
  }
  const box = wallBox({ start: from, end: to, thickness, height: 1, id: "", openings: [] });
  const parallel = (other: Strip) => Math.abs(Math.sin(box.angle - other.angle)) < 0.05;
  if (plan.walls.map(wallBox).some((other) => parallel(other) && overlap(box, other) > 0.1)) return "There's already a wall.";
  return inTheWay(box, plan);
}

function inTheWay(box: Strip, plan: Plan): Trouble {
  if (plan.walls.some((wall) => wall.openings.some((opening) => overlap(box, openingBox(wall, opening)) > 0.02))) {
    return "That would wall up a door or a window.";
  }
  if (plan.furniture.some((item) => overlap(box, footprint(item)) > TOUCH)) return "Some furniture is in the way.";
  return doorZones(plan).some((zone) => crowds(box, zone)) ? NEEDED : null;
}

/** How far a held wall has been moved (m, to its left): in steps, and onto the line of other walls. */
export function wallShift(wall: Wall, grabbed: Point, at: Point, step: number): number {
  const normal = left(unit(sub(wall.end as Point, wall.start as Point)));
  return Math.round(dot(sub(at, grabbed), normal) / step) * step;
}
