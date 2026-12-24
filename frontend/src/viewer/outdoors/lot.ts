import type { Point3 } from "../roof";
import type { BabylonSceneSpec, BoxMeshSpec } from "../types";

/** A rectangle on the ground (m), in the lot's own directions. */
export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** A door to the outside: where you step off the house's floor, and which way that is. */
export interface OutsideDoor {
  x: number;
  z: number;
  out: [number, number];
  width: number;
}

/**
 * The piece of land the house stands on, seen from the street: x runs along the street, z from the street to the back.
 * The origin is the middle of the lot; the street is at -z, behind the front property line at z = -depth / 2.
 */
export interface Lot {
  /** The lot's middle and turn (rotation.y) in the scene. */
  center: { x: number; z: number };
  yaw: number;
  width: number;
  depth: number;
  /** The house's floor on the lot, and its height (m). */
  house: Rect;
  height: number;
  /** Corners of the roof's convex solids. */
  roof: Point3[][];
  doors: OutsideDoor[];
  /** The front door, on the street side; null when the plan shows no way out. */
  entrance: OutsideDoor | null;
}

/** How far a door may stand back from the edge of the house's floor (a porch, a recess) and still lead outside (m). */
const MAX_RECESS = 5;

/** Whether the straight way from (x, z) to (x2, z2) runs into a wall box. */
function blocked(x: number, z: number, x2: number, z2: number, wall: BoxMeshSpec): boolean {
  const [cos, sin] = [Math.cos(wall.rotationY), Math.sin(wall.rotationY)];
  const local = (px: number, pz: number) => {
    const [dx, dz] = [px - wall.position[0], pz - wall.position[2]];
    return [dx * cos - dz * sin, dx * sin + dz * cos];
  };
  const [from, to] = [local(x, z), local(x2, z2)];
  let [enter, leave] = [0, 1];
  for (const axis of [0, 1]) {
    const half = wall.size[axis * 2] / 2;
    const step = to[axis] - from[axis];
    if (Math.abs(step) < 1e-6) {
      if (Math.abs(from[axis]) > half) return false;
      continue;
    }
    const [a, b] = [(-half - from[axis]) / step, (half - from[axis]) / step];
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter < leave;
}

/** Doors with nothing between them and the edge of the house, in scene directions. */
function outsideDoors(spec: BabylonSceneSpec): (OutsideDoor & { recess: number })[] {
  const [x0, , z0] = spec.bounds.min;
  const [x1, , z1] = spec.bounds.max;
  const walls = spec.meshes.filter((box) => box.kind === "wall" || box.kind === "sill");
  const doors: (OutsideDoor & { recess: number })[] = [];
  for (const opening of spec.openings) {
    if (opening.type === "window") continue;
    const [x, , z] = opening.position;
    for (const sign of [1, -1]) {
      // Straight out of the wall, along the axis nearest to its normal.
      const [nx, nz] = [Math.sin(opening.rotationY) * sign, Math.cos(opening.rotationY) * sign];
      const out: [number, number] = Math.abs(nx) > Math.abs(nz) ? [Math.sign(nx), 0] : [0, Math.sign(nz)];
      const recess = out[0] ? (out[0] > 0 ? x1 - x : x - x0) : out[1] > 0 ? z1 - z : z - z0;
      const edge = { x: x + out[0] * recess, z: z + out[1] * recess };
      if (recess > MAX_RECESS || recess < 0) continue;
      const others = walls.filter((wall) => wall.wallId !== opening.wallId);
      if (others.some((wall) => blocked(x, z, edge.x, edge.z, wall))) continue;
      doors.push({ ...edge, out, width: opening.width, recess });
      break;
    }
  }
  return doors;
}

/**
 * The lot around a plan. A plan has no property lines, so the lot is an assumption: the open ground the scene spec
 * leaves around the building (`mapBounds`), with the street on the side of the front door (the widest door to the
 * outside), or along the plan's bottom edge when there is none.
 */
export function layLot(spec: BabylonSceneSpec, roof: Point3[][]): Lot {
  const [x0, , z0] = spec.mapBounds.min;
  const [x1, , z1] = spec.mapBounds.max;
  const center = { x: (x0 + x1) / 2, z: (z0 + z1) / 2 };
  const found = outsideDoors(spec);
  const widest = found.reduce<(typeof found)[number] | null>(
    (best, door) => (!best || door.width - door.recess * 0.1 > best.width - best.recess * 0.1 + 0.01 ? door : best),
    null,
  );
  const yaw = widest ? Math.atan2(-widest.out[0], -widest.out[1]) : 0;
  const [cos, sin] = [Math.round(Math.cos(yaw)), Math.round(Math.sin(yaw))];
  const turn = (x: number, z: number): [number, number] => [x * cos - z * sin, x * sin + z * cos];
  const doorOnLot = (door: OutsideDoor): OutsideDoor => {
    const [x, z] = turn(door.x - center.x, door.z - center.z);
    return { x, z, out: turn(...door.out), width: door.width };
  };
  const [ax, az] = turn(spec.bounds.min[0] - center.x, spec.bounds.min[2] - center.z);
  const [bx, bz] = turn(spec.bounds.max[0] - center.x, spec.bounds.max[2] - center.z);
  return {
    center,
    yaw,
    width: sin ? z1 - z0 : x1 - x0,
    depth: sin ? x1 - x0 : z1 - z0,
    house: { x0: Math.min(ax, bx), x1: Math.max(ax, bx), z0: Math.min(az, bz), z1: Math.max(az, bz) },
    height: spec.wallHeight,
    roof: roof.map((solid) =>
      solid.map(([x, y, z]): Point3 => {
        const [a, b] = turn(x - center.x, z - center.z);
        return [a, y, b];
      }),
    ),
    doors: found.map(doorOnLot),
    entrance: widest && doorOnLot(widest),
  };
}
