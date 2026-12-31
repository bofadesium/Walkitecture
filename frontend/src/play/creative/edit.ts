import type { Point } from "../../viewer/roomSizes.ts";
import type { FurnitureSpec, SceneResponse } from "../../viewer/types";
import { footprint, lengthOfWall, type Opening, type Plan, type Wall, wallBox } from "../plans/build.ts";
import { zoneDepth } from "../../viewer/doorZones.ts";
import { checkedZones, isWalkedThrough, type Swing } from "../plans/doors.ts";
import { put } from "../plans/furnish.ts";
import { add, dot, left, overlap, sub, unit } from "../plans/geometry.ts";
import { freeWall, LARGEST, LEAST_WALL, NEEDED, reachAlong, type Trouble } from "./fit.ts";

/* Changes to a plan. Every one returns a new plan and leaves the old one as it is, so that undo can go back to it. */

const THICKNESS = 0.15; // m, for a plan without walls yet
const ATTACHED = 0.25; // m: a wall that ends this close to another one moves with it
const CLEAR = 0.02; // m between a wall and what it pushes
const SQUEEZE = 0.05; // m that things may reach into each other

/** An id nothing in the plan has yet. */
export function freshId(plan: Plan, kind: string): string {
  const taken = new Set([...plan.walls.flatMap(({ id, openings }) => [id, ...openings.map((opening) => opening.id)]), ...plan.furniture.map(({ id }) => id)]);
  let n = 1;
  while (taken.has(`${kind}_${n}`)) n++;
  return `${kind}_${n}`;
}

export function withFurniture(plan: Plan, item: FurnitureSpec): Plan {
  const known = plan.furniture.some(({ id }) => id === item.id);
  return { ...plan, furniture: known ? plan.furniture.map((other) => (other.id === item.id ? item : other)) : [...plan.furniture, item] };
}

/** New walls are as thick as most of the plan's are. */
export function usualThickness(plan: Plan): number {
  const byThickness = new Map<number, number>();
  for (const wall of plan.walls) byThickness.set(wall.thickness, (byThickness.get(wall.thickness) ?? 0) + lengthOfWall(wall));
  return [...byThickness].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [THICKNESS, 0])[0];
}

export function withWall(plan: Plan, from: Point, to: Point): Plan {
  const wall: Wall = { id: freshId(plan, "wall"), start: from, end: to, thickness: usualThickness(plan), height: plan.ceiling, openings: [] };
  return { ...plan, walls: [...plan.walls, wall] };
}

/** Puts an opening into a wall, taking it out of the one it was in. */
export function withOpening(plan: Plan, wallId: string, opening: Opening): Plan {
  const without = (wall: Wall) => wall.openings.filter(({ id }) => id !== opening.id);
  return {
    ...plan,
    walls: plan.walls.map((wall) => {
      if (wall.id === wallId) return { ...wall, openings: [...without(wall), opening].sort((a, b) => a.offset - b.offset) };
      return wall.openings.some(({ id }) => id === opening.id) ? { ...wall, openings: without(wall) } : wall;
    }),
  };
}

/** Makes a door swing a certain way from now on, wherever in its wall it goes. */
export function withSwing(plan: Plan, id: string, way: Swing): Plan {
  return { ...plan, swings: { ...plan.swings, [id]: way } };
}

/** Takes out a piece of furniture, an opening, or a wall with everything in it. */
export function without(plan: Plan, id: string): Plan {
  // A later door may get the same id, but swings its own way.
  const gone = new Set([id, ...(plan.walls.find((wall) => wall.id === id)?.openings.map((opening) => opening.id) ?? [])]);
  const swings = plan.swings && Object.fromEntries(Object.entries(plan.swings).filter(([door]) => !gone.has(door)));
  return {
    ...plan,
    ...(swings && { swings }),
    walls: plan.walls
      .filter((wall) => wall.id !== id)
      .map((wall) => (wall.openings.some((opening) => opening.id === id) ? { ...wall, openings: wall.openings.filter((opening) => opening.id !== id) } : wall)),
    furniture: plan.furniture.filter((item) => item.id !== id),
  };
}

export function withCeiling(plan: Plan, ceiling: number): Plan {
  return { ...plan, ceiling, walls: plan.walls.map((wall) => ({ ...wall, height: ceiling })) };
}

/**
 * Moves a wall sideways by `by` m (to its left). Walls that end on it stretch or shrink to follow, their doors and
 * windows staying where they are, and furniture it would run over is pushed along.
 */
export function withWallMoved(plan: Plan, id: string, by: number): { plan: Plan; trouble: Trouble } {
  const moving = plan.walls.find((wall) => wall.id === id)!;
  const start = moving.start as Point;
  const along = unit(sub(moving.end as Point, start));
  const normal = left(along);
  const length = lengthOfWall(moving);
  let trouble: Trouble = null;

  const walls = plan.walls.map((wall): Wall => {
    if (wall.id === id) return { ...wall, start: add(start, normal, by), end: add(wall.end as Point, normal, by) };
    const direction = unit(sub(wall.end as Point, wall.start as Point));
    const slant = dot(direction, normal);
    if (Math.abs(slant) < 0.2) return wall; // runs beside it
    const attached = (end: Point) => {
      const from = sub(end, start);
      const s = dot(from, along);
      return Math.abs(dot(from, normal)) < ATTACHED && s > -ATTACHED && s < length + ATTACHED;
    };
    // Along its own direction, so that it stays straight.
    const follow = (end: Point) => add(end, direction, by / slant);
    const [a, b] = [wall.start as Point, wall.end as Point];
    const [atStart, atEnd] = [attached(a), attached(b)];
    if (!atStart && !atEnd) return wall;
    const [newStart, newEnd] = [atStart ? follow(a) : a, atEnd ? follow(b) : b];
    const newLength = dot(sub(newEnd, newStart), direction);
    const before = atStart ? by / slant : 0;
    const openings = wall.openings.map((opening) => ({ ...opening, offset: opening.offset - before }));
    if (newLength < LEAST_WALL || openings.some(({ offset, width }) => offset < 0.05 || offset + width > newLength - 0.05)) {
      trouble ??= newLength < LEAST_WALL ? "There's another wall in the way." : "There's a door or a window in the way.";
    }
    return { ...wall, start: newStart, end: newEnd, openings };
  });

  const moved = walls.find((wall) => wall.id === id)!;
  const ground = wallBox(moved);
  const furniture = pushed(plan.furniture, moving, by);
  const next = { ...plan, walls, furniture };
  if (furniture.some((item, i) => item !== plan.furniture[i] && walls.some((wall) => overlap(footprint(item), wallBox(wall)) > SQUEEZE))) {
    trouble ??= "There's no room left for the furniture.";
  }
  // Openings of the moved wall that another wall now runs into.
  for (const { id: opening, offset, width } of moved.openings) {
    if (!freeWall(moved, next, opening).some(([from, to]) => offset > from - 0.06 && offset + width < to + 0.06)) trouble ??= "There's another wall in the way.";
  }
  if (walls.some((wall) => wall.id !== id && Math.abs(dot(unit(sub(wall.end as Point, wall.start as Point)), normal)) < 0.05 && overlap(wallBox(wall), ground) > 0.05)) {
    trouble ??= "There's another wall in the way.";
  }
  // Zones come in the order of the walls, before and after.
  const before = checkedZones(plan);
  if (checkedZones(next).some(({ by: thing }, i) => thing && !before[i].by)) trouble ??= NEEDED;
  const points = walls.flatMap((wall) => [wall.start, wall.end] as Point[]);
  for (const axis of [0, 1]) {
    const values = points.map((point) => point[axis]);
    if (Math.max(...values) - Math.min(...values) > LARGEST) trouble ??= "That's as large as a plan can get.";
  }
  return { plan: next, trouble };
}

/**
 * The furniture on the side a wall moves to, out of its way and out of the clear floor of its doors: each piece takes along
 * the ones it would run into.
 */
function pushed(furniture: FurnitureSpec[], wall: Wall, by: number): FurnitureSpec[] {
  const start = wall.start as Point;
  const along = unit(sub(wall.end as Point, start));
  const ahead = left(along).map((v) => v * Math.sign(by)) as Point;
  const place = ({ footprintCenter: [x, , z] }: FurnitureSpec): Point => [x, z];
  const shifts = furniture.map((item) => {
    const from = sub(place(item), start);
    const away = dot(from, ahead);
    const [across, s] = [reachAlong(item, along), dot(from, along)];
    if (away < 0 || s < -across || s > lengthOfWall(wall) + across) return 0;
    const gap = away - wall.thickness / 2 - reachAlong(item, ahead);
    const door = wall.openings.filter(isWalkedThrough).find(({ offset, width }) => s + across > offset && s - across < offset + width);
    // What already stood too near to a door comes no nearer.
    const keeps = door ? Math.max(CLEAR, Math.min(gap, zoneDepth(door.width))) : CLEAR;
    return Math.max(0, keeps + Math.abs(by) - gap);
  });
  const shifted = (i: number) => (shifts[i] ? put(furniture[i], add(place(furniture[i]), ahead, shifts[i]), furniture[i].facing as Point) : furniture[i]);
  for (let changed = true, round = 0; changed && round < furniture.length; round++) {
    changed = false;
    for (let i = 0; i < furniture.length; i++) {
      for (let k = 0; k < furniture.length; k++) {
        if (shifts[k] >= shifts[i] - 1e-6) continue;
        const before = Math.max(SQUEEZE, overlap(footprint(furniture[i]), footprint(furniture[k])));
        if (overlap(footprint(shifted(i)), footprint(shifted(k))) <= before + 1e-6) continue;
        shifts[k] = shifts[i];
        changed = true;
      }
    }
  }
  return furniture.map((_, i) => shifted(i));
}

/** Which objects look different in the second scene, for `Viewer.applyUpdate`. */
export function changedIds(before: SceneResponse, after: SceneResponse): string[] {
  if (before.babylon.wallHeight !== after.babylon.wallHeight) return ["building"];
  const changed = new Set<string>();
  const compare = (parts: (scene: SceneResponse) => Map<string, unknown>) => {
    const [old, now] = [parts(before), parts(after)];
    for (const id of new Set([...old.keys(), ...now.keys()])) {
      const [a, b] = [old.get(id), now.get(id)];
      if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) changed.add(id);
    }
  };
  compare(({ babylon }) => new Map(babylon.furniture.map((item) => [item.id, item])));
  compare(({ babylon }) => {
    const byWall = new Map<string, unknown[]>();
    const add = (id: string, part: unknown) => byWall.set(id, [...(byWall.get(id) ?? []), part]);
    for (const mesh of babylon.meshes) if (mesh.wallId) add(mesh.wallId, mesh);
    for (const opening of babylon.openings) add(opening.wallId, opening);
    return byWall;
  });
  return [...changed];
}
