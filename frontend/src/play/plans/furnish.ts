import type { Point } from "../../viewer/roomSizes.ts";
import type { FurnitureSpec } from "../../viewer/types";
import type { Library } from "./catalogue.ts";

/** The same piece somewhere else: the middle of its footprint at `at`, its front towards `facing`. */
export function put(item: FurnitureSpec, [x, z]: Point, [fx, fz]: Point): FurnitureSpec {
  const turned = Math.atan2(fx, fz) - Math.atan2(item.facing[0], item.facing[1]);
  const [cos, sin] = [Math.cos(turned), Math.sin(turned)];
  // The model's own origin isn't the middle of its footprint: it goes around it.
  const [dx, dz] = [item.position[0] - item.footprintCenter[0], item.position[2] - item.footprintCenter[2]];
  return {
    ...item,
    position: [x + dx * cos + dz * sin, item.position[1], z - dx * sin + dz * cos],
    rotationY: item.rotationY + turned,
    footprintCenter: [x, item.footprintCenter[1], z],
    facing: [fx, fz],
  };
}

/** Furniture written down as [piece, x, z, facing in degrees clockwise from north (+z)]. */
export type Placed = [piece: string, x: number, z: number, facing: number];

export function furnish(library: Library, placed: Placed[], prefix: string): FurnitureSpec[] {
  return placed.map(([id, x, z, facing], i) => {
    const template = library.get(id);
    if (!template) throw new Error(`No piece called "${id}"`);
    const angle = (facing * Math.PI) / 180;
    return { ...put(template, [x, z], [round(Math.sin(angle)), round(Math.cos(angle))]), id: `${prefix}_${i + 1}` };
  });
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
