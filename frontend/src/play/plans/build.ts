import type { components } from "../../api/types";
import type { Point } from "../../viewer/roomSizes.ts";
import type { BabylonSceneSpec, BoxMeshSpec, FurnitureSpec, SceneResponse } from "../../viewer/types";
import { hangDoors, type Leaf, type Swing } from "./doors.ts";
import { add, dot, left, lengthOfWall, sub, unit } from "./geometry.ts";

export { footprint, lengthOfWall, wallBox } from "./geometry.ts";

type Schemas = components["schemas"];
export type Opening = Schemas["Opening"];
export type Wall = Schemas["Wall"] & { openings: Opening[] };
export type Room = Schemas["Room"];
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
  /** The way a door swings, by opening id, for those that someone turned. */
  swings?: Record<string, Swing>;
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
  let best: [beside: number, millimeters: number, extension: number] | null = null;
  const take = (beside: boolean, ahead: number, extension: number) => {
    const joint: [number, number, number] = [Number(beside), Math.round(Math.abs(ahead) * 1000), extension];
    const k = joint.findIndex((value, i) => value !== best?.[i]);
    if (!best || (k >= 0 && joint[k] < best[k])) best = joint;
  };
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
        if (ahead >= -0.01 && ahead <= JOINT) take(false, ahead, ahead + (Math.min(half, wall.thickness / 2) * Math.abs(cos)) / 2);
      }
      continue;
    }
    const ahead = dot(sub(start, point), normal) / cos;
    if (ahead < -half / Math.abs(cos) - 0.01 || ahead > JOINT + half / Math.abs(cos)) continue;
    const at = dot(sub(add(point, outward, ahead), start), direction);
    if (at < -JOINT || at > length + JOINT) continue;
    const margin = wall.thickness / 2 + 0.05;
    const corner = at < margin || at > length - margin;
    const straightOn = Math.max(0, dot(outward, direction) * (at < length / 2 ? 1 : -1));
    const beside = at < -0.01 || at > length + 0.01;
    const over = corner ? Math.max(0, half - (straightOn * wall.thickness) / 2) / Math.abs(cos) : 0;
    take(beside, ahead, ahead + over);
  }
  return Math.max(0, best?.[2] ?? 0);
}
