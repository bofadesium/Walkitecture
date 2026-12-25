import type { components } from "../../api/types";
import type { Point, Strip } from "../../viewer/roomSizes.ts";
import type { BabylonSceneSpec, BoxMeshSpec, FurnitureSpec, SceneResponse } from "../../viewer/types";
import { add, distance, dot, left, overlap, sub, turn, unit } from "./geometry.ts";

type Schemas = components["schemas"];
export type Opening = Schemas["Opening"];
export type Wall = Schemas["Wall"] & { openings: Opening[] };
export type Room = Schemas["Room"];
export type Leaf = Schemas["DoorLeafSpec"];
type OpeningSpec = Schemas["OpeningSpec"];
type Vec3 = [number, number, number];

/** A plan being built in the browser: what creative mode edits, undoes and remembers. */
export interface Plan {
  ceiling: number;
  walls: Wall[];
  /** Rooms with a name of their own. The others are named after what stands in them (names.ts). */
  rooms: Room[];
  /** Furniture, as it is drawn. */
  furniture: FurnitureSpec[];
  /** How the drawing's doors hang, by opening id. A door that was moved, or a new one, finds its own way. */
  leaves: Record<string, Leaf>;
  /** Where someone starts to walk. */
  start: Point;
}

/** The plan behind a scene. */
export function planOf({ model, babylon }: SceneResponse): Plan {
  return {
    ceiling: model.ceilingHeight,
    walls: (model.walls ?? []).map((wall) => ({ ...wall, openings: wall.openings ?? [] })),
    rooms: model.rooms ?? [],
    furniture: babylon.furniture,
    leaves: Object.fromEntries(babylon.openings.flatMap(({ id, leaf }) => (leaf ? [[id, leaf]] : []))),
    start: [babylon.camera.position[0], babylon.camera.position[2]],
  };
}

/*
 * The rest turns a plan into the scene the viewer draws, without the server: the same boxes, in the same places, as
 * backend/app/services/babylon_scene.py makes. test/build.test.mjs compares the two on every sample plan.
 */

const BODY_HEIGHT = 6 * 0.3048;
const EYE_HEIGHT = 1.709;
const GLASS = 0.02;
const SLAB = 0.05;
const MAP_MARGIN = 6;
const BOUNDARY = { height: 10, thickness: 0.5 };
const GROUND = { thickness: 0.2, drop: 0.01 };
const SKY = 0.2;
/** A wall end this close to another wall is joined to it (m). */
const JOINT = 0.45;
/** An empty lot is this large (m). */
const LOT = 6;
const MATERIALS: BabylonSceneSpec["materials"] = {
  wall: { color: "#EEEAE2", alpha: 1 },
  header: { color: "#EEEAE2", alpha: 1 },
  sill: { color: "#EEEAE2", alpha: 1 },
  glass: { color: "#9EC9E8", alpha: 0.35 },
  floor: { color: "#C9B79C", alpha: 1 },
  ceiling: { color: "#FAFAF7", alpha: 1 },
  ground: { color: "#4A7F24", alpha: 1 },
  boundary: { color: "#2580BB", alpha: 1 },
  sky: { color: "#5B93B5", alpha: 1 },
};

export function sceneOf(plan: Plan): SceneResponse {
  const { walls, ceiling } = plan;
  const meshes: BoxMeshSpec[] = [];
  const openings: OpeningSpec[] = [];
  for (const wall of walls) buildWall(wall, span(wall, walls), meshes, openings);
  hangDoors(plan, openings);

  const ends = walls.flatMap(({ start, end }) => [start, end] as Point[]);
  // No walls: an open floor around where one starts.
  if (!ends.length) ends.push(add(plan.start, [-1, -1], LOT / 2), add(plan.start, [1, 1], LOT / 2));
  const pad = Math.max(0, ...walls.map((wall) => wall.thickness)) / 2;
  const [x0, x1] = [Math.min(...ends.map((p) => p[0])) - pad, Math.max(...ends.map((p) => p[0])) + pad];
  const [z0, z1] = [Math.min(...ends.map((p) => p[1])) - pad, Math.max(...ends.map((p) => p[1])) + pad];
  const [cx, cz] = [(x0 + x1) / 2, (z0 + z1) / 2];
  const box = (id: string, kind: string, position: Vec3, size: Vec3, rotationY = 0) =>
    meshes.push({ id, kind, wallId: null, openingId: null, position, size, rotationY } as BoxMeshSpec);
  box("floor", "floor", [cx, -SLAB / 2, cz], [x1 - x0, SLAB, z1 - z0]);
  box("ceiling", "ceiling", [cx, ceiling + SLAB / 2, cz], [x1 - x0, SLAB, z1 - z0]);

  const [mx0, mx1, mz0, mz1] = [x0 - MAP_MARGIN, x1 + MAP_MARGIN, z0 - MAP_MARGIN, z1 + MAP_MARGIN];
  const { height: h, thickness: t } = BOUNDARY;
  const [wide, deep] = [mx1 - mx0 + 2 * t, mz1 - mz0 + 2 * t];
  box("map:ground", "ground", [cx, -GROUND.drop - GROUND.thickness / 2, cz], [wide, GROUND.thickness, deep]);
  box("map:boundary:south", "boundary", [cx, h / 2, mz0 - t / 2], [wide, h, t]);
  box("map:boundary:north", "boundary", [cx, h / 2, mz1 + t / 2], [wide, h, t]);
  box("map:boundary:west", "boundary", [mx0 - t / 2, h / 2, cz], [deep, h, t], Math.PI / 2);
  box("map:boundary:east", "boundary", [mx1 + t / 2, h / 2, cz], [deep, h, t], Math.PI / 2);
  box("map:sky", "sky", [cx, h + SKY / 2, cz], [wide, SKY, deep]);

  const [sx, sz] = plan.start;
  return {
    planId: "",
    version: 1,
    model: { schemaVersion: 1, units: "meters", ceilingHeight: ceiling, walls, rooms: plan.rooms, furniture: [] },
    babylon: {
      schemaVersion: 1,
      units: "meters",
      coordinateSystem: "Babylon world space, y up; plan x -> x, plan y -> z",
      wallHeight: ceiling,
      bounds: { min: [x0, 0, z0], max: [x1, ceiling, z1] },
      mapBounds: { min: [mx0, -GROUND.drop, mz0], max: [mx1, h, mz1] },
      meshes,
      openings,
      furniture: plan.furniture,
      rooms: plan.rooms.flatMap(({ id, name, labelPosition: at }) => (at ? [{ id, name, position: [at[0], EYE_HEIGHT, at[1]] as Vec3 }] : [])),
      camera: { position: [sx, EYE_HEIGHT, sz], target: [sx, EYE_HEIGHT, sz + 1], eyeHeight: EYE_HEIGHT, bodyHeight: BODY_HEIGHT },
      materials: MATERIALS,
    },
  };
}

export function lengthOfWall({ start, end }: Wall): number {
  return distance(start as Point, end as Point);
}

/** One wall's boxes over its span, cut around its openings: a header above each, a sill and glass in windows. */
function buildWall(wall: Wall, [from, to]: [number, number], meshes: BoxMeshSpec[], openings: OpeningSpec[]): void {
  const length = lengthOfWall(wall);
  if (length <= 0) return;
  const start = wall.start as Point;
  const along = unit(sub(wall.end as Point, start));
  const rotationY = -Math.atan2(along[1], along[0]);
  const { thickness, height } = wall;
  const box = (id: string, kind: string, s0: number, s1: number, y0: number, y1: number, depth: number, openingId: string | null = null) => {
    const [x, z] = add(start, along, (s0 + s1) / 2);
    meshes.push({
      id: `${wall.id}:${kind}:${id}`, kind, wallId: wall.id, openingId,
      position: [x, (y0 + y1) / 2, z], size: [s1 - s0, y1 - y0, depth], rotationY,
    } as BoxMeshSpec);
  };
  let cursor = from;
  let index = 0;
  for (const opening of [...wall.openings].sort((a, b) => a.offset - b.offset)) {
    const [a, b] = [Math.max(opening.offset, 0), Math.min(opening.offset + opening.width, length)];
    if (a - cursor > 1e-3) box(String(index++), "wall", cursor, a, 0, height, thickness);
    const { sillHeight } = opening;
    const top = Math.min(sillHeight + opening.height, height);
    if (height - top > 1e-3) box(opening.id, "header", a, b, top, height, thickness, opening.id);
    if (opening.type === "window") {
      if (sillHeight > 1e-3) box(opening.id, "sill", a, b, 0, sillHeight, thickness, opening.id);
      box(opening.id, "glass", a, b, sillHeight, top, GLASS, opening.id);
    }
    const [x, z] = add(start, along, (a + b) / 2);
    openings.push({
      id: opening.id, type: opening.type, wallId: wall.id, position: [x, sillHeight + opening.height / 2, z],
      width: b - a, height: opening.height, sillHeight, rotationY, leaf: null,
    });
    cursor = Math.max(cursor, b);
  }
  if (to - cursor > 1e-3) box(String(index), "wall", cursor, to, 0, height, thickness);
}

/** From where to where a wall is built (m along it from its start): its ends reach into the walls they meet. */
function span(wall: Wall, walls: Wall[]): [number, number] {
  const length = lengthOfWall(wall);
  if (length <= 0) return [0, 0];
  const along = unit(sub(wall.end as Point, wall.start as Point));
  return [-reach(wall.start as Point, [-along[0], -along[1]], wall, walls), length + reach(wall.end as Point, along, wall, walls)];
}

/** How far a wall's end goes on along `outward` to join the wall it meets: see `_end_extension` on the server. */
function reach(point: Point, outward: Point, wall: Wall, walls: Wall[]): number {
  let best: { beside: boolean; ahead: number; extension: number } | null = null;
  const better = (beside: boolean, ahead: number) => !best || Number(beside) < Number(best.beside) || (beside === best.beside && ahead < best.ahead);
  for (const other of walls) {
    const length = lengthOfWall(other);
    if (other === wall || length <= 0) continue;
    const [start, end] = [other.start as Point, other.end as Point];
    const direction = unit(sub(end, start));
    const normal = left(direction);
    const cos = dot(outward, normal);
    const half = other.thickness / 2;
    if (Math.abs(cos) < 0.2) {
      if (Math.abs(dot(sub(point, start), normal)) > (wall.thickness + other.thickness) / 2 + 0.01) continue;
      for (const q of [start, end]) {
        const ahead = dot(sub(q, point), outward);
        if (ahead >= 0 && ahead <= JOINT && better(false, ahead)) best = { beside: false, ahead, extension: ahead };
      }
      continue;
    }
    const ahead = dot(sub(start, point), normal) / cos;
    if (ahead < -half / Math.abs(cos) - 0.01 || ahead > JOINT + half / Math.abs(cos)) continue;
    const at = dot(sub(add(point, outward, ahead), start), direction);
    if (at < -JOINT || at > length + JOINT) continue;
    const margin = wall.thickness / 2 + 0.05;
    const corner = at < margin || at > length - margin;
    const beside = at < 0 || at > length;
    if (better(beside, ahead)) best = { beside, ahead, extension: ahead + (corner ? half / Math.abs(cos) : 0) };
  }
  return Math.max(0, best?.extension ?? 0);
}

/* ---- Doors ------------------------------------------------------------------------------------------ */

const OPEN = (88 * Math.PI) / 180;
const LEAF_THICKNESS = 0.045;
/** Wider openings are double doors or open passages, and narrower ones hatches: neither gets a leaf (m). */
const LEAF_WIDTH = [0.45, 1.2];
/** The door model, fitted into a doorway of 0.9 × 2.1336 m. */
const FITTED = { width: 0.9, height: 2.1336, position: [0.6658, 1.2179, 0.0019], scaling: [0.9677, 1.1113, 0.9677] };
const BRUSH = 0.03; // m: a leaf may touch this much of what is next to it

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

/** The floor a leaf takes while it stands `angle` open. */
function leafAt(hinge: Point, closed: Point, towards: Point, width: number, angle: number): Strip {
  const along = turn(closed, dot(towards, left(closed)) > 0 ? angle : -angle);
  const [x, z] = add(hinge, along, width / 2);
  return { x, z, length: width, thickness: LEAF_THICKNESS, angle: Math.atan2(along[1], along[0]) };
}

/** Gives every single door a leaf that opens where there is room for it. */
function hangDoors({ walls, furniture, leaves }: Plan, openings: OpeningSpec[]): void {
  const solid = walls.map((wall) => ({ wall, box: wallBox(wall) }));
  const pieces = furniture.map(footprint);
  const swept: Strip[] = [];
  const angles = [0.3, 0.65, 1].map((part) => part * OPEN);
  const doors = openings.filter(({ type, width }) => type === "door" && width >= LEAF_WIDTH[0] && width <= LEAF_WIDTH[1]);
  // The drawing's own doors first, as they were checked with the whole plan in view: the new ones keep clear of them.
  for (const spec of doors) {
    const known = leaves[spec.id];
    if (!known || !hangsAt(known, spec)) continue;
    spec.leaf = known;
    const closed: Point = [Math.cos(known.rotationY), -Math.sin(known.rotationY)];
    const towards = known.swing < 0 ? left(closed) : left([-closed[0], -closed[1]]);
    swept.push(...angles.map((angle) => leafAt([known.hinge[0], known.hinge[2]], closed, towards, spec.width, angle)));
  }
  for (const spec of doors) {
    if (spec.leaf) continue;
    const wall = walls.find(({ id }) => id === spec.wallId)!;
    const obstacles = [...solid.filter((other) => other.wall !== wall).map((other) => other.box), ...pieces, ...swept];
    const along = unit(sub(wall.end as Point, wall.start as Point));
    const middle: Point = [spec.position[0], spec.position[2]];
    const offset = dot(sub(middle, wall.start as Point), along) - spec.width / 2;
    let best: { cost: number; hinge: Point; closed: Point; towards: Point } | null = null;
    for (const atStart of [true, false]) {
      const closed: Point = atStart ? along : [-along[0], -along[1]];
      const hinge = add(middle, closed, -spec.width / 2);
      const corner = atStart ? offset : lengthOfWall(wall) - offset - spec.width;
      for (const side of [1, -1]) {
        const towards = left(along).map((v) => v * side) as Point;
        const hits = angles.reduce(
          (sum, angle) => sum + obstacles.filter((box) => overlap(leafAt(hinge, closed, towards, spec.width, angle), box) > BRUSH).length,
          0,
        );
        // Room to open counts most, then a hinge next to a corner, the usual place for it.
        const cost = hits * 1000 + corner + (side < 0 ? 0.001 : 0);
        if (!best || cost < best.cost) best = { cost, hinge, closed, towards };
      }
    }
    const { hinge, closed, towards } = best!;
    spec.leaf = leafOn(hinge, closed, towards, spec.width, spec.height);
    swept.push(...angles.map((angle) => leafAt(hinge, closed, towards, spec.width, angle)));
  }
}

/** Whether a leaf still hangs in its doorway: nobody moved the door since. */
function hangsAt(leaf: Leaf, { position, width, rotationY }: OpeningSpec): boolean {
  const [cos, sin] = [Math.cos(rotationY), -Math.sin(rotationY)];
  return (
    Math.abs(leaf.size[0] - width) < 0.01 &&
    [-1, 1].some((side) => Math.hypot(position[0] + (side * cos * width) / 2 - leaf.hinge[0], position[2] + (side * sin * width) / 2 - leaf.hinge[2]) < 0.02)
  );
}

/** A wall from above, between its end points. */
export function wallBox({ start, end, thickness }: Wall): Strip {
  const [dx, dz] = sub(end as Point, start as Point);
  return { x: (start[0] + end[0]) / 2, z: (start[1] + end[1]) / 2, length: Math.hypot(dx, dz), thickness, angle: Math.atan2(dz, dx) };
}

/** The floor a piece of furniture stands on. */
export function footprint({ footprintCenter: [x, , z], footprint: [length, thickness], facing }: FurnitureSpec): Strip {
  // `facing` points along the depth; the width runs across it.
  return { x, z, length, thickness, angle: Math.atan2(facing[1], facing[0]) - Math.PI / 2 };
}
