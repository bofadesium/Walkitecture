import { corners, type Point, type Strip } from "../../viewer/roomSizes.ts";
import type { FurnitureSpec } from "../../viewer/types";
import type { Opening, Wall } from "./build.ts";

export function add([x, z]: Point, [dx, dz]: Point, times = 1): Point {
  return [x + dx * times, z + dz * times];
}

export function sub([x, z]: Point, [ox, oz]: Point): Point {
  return [x - ox, z - oz];
}

export function dot([ax, az]: Point, [bx, bz]: Point): number {
  return ax * bx + az * bz;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function unit([x, z]: Point): Point {
  const length = Math.hypot(x, z);
  return length ? [x / length, z / length] : [1, 0];
}

/** Turned a quarter to the left (counter-clockwise as seen from above). */
export function left([x, z]: Point): Point {
  return [-z, x];
}

/** Turned by `angle` radians, counter-clockwise as seen from above. */
export function turn([x, z]: Point, angle: number): Point {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [x * cos - z * sin, x * sin + z * cos];
}

/** How deep two rectangles reach into each other (m); 0 or less: apart. */
export function overlap(a: Strip, b: Strip): number {
  const apart = Math.hypot(a.x - b.x, a.z - b.z) - (Math.hypot(a.length, a.thickness) + Math.hypot(b.length, b.thickness)) / 2;
  if (apart > 0) return -apart; // too far away to look closer
  const [ca, cb] = [corners(a), corners(b)];
  let depth = Infinity;
  for (const angle of [a.angle, a.angle + Math.PI / 2, b.angle, b.angle + Math.PI / 2]) {
    const axis: Point = [Math.cos(angle), Math.sin(angle)];
    const [pa, pb] = [ca.map((point) => dot(point, axis)), cb.map((point) => dot(point, axis))];
    depth = Math.min(depth, Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)));
    if (depth <= 0) return depth;
  }
  return depth;
}

export function lengthOfWall({ start, end }: Wall): number {
  return distance(start as Point, end as Point);
}

/** A wall from above, between its end points. */
export function wallBox({ start, end, thickness }: Wall): Strip {
  const [dx, dz] = sub(end as Point, start as Point);
  return { x: (start[0] + end[0]) / 2, z: (start[1] + end[1]) / 2, length: Math.hypot(dx, dz), thickness, angle: Math.atan2(dz, dx) };
}

/** An opening from above, as deep as its wall. */
export function openingBox(wall: Wall, opening: Opening): Strip {
  const start = wall.start as Point;
  const along = unit(sub(wall.end as Point, start));
  const [x, z] = add(start, along, opening.offset + opening.width / 2);
  return { x, z, length: opening.width, thickness: wall.thickness, angle: Math.atan2(along[1], along[0]) };
}

/** The floor a piece of furniture stands on. */
export function footprint({ footprintCenter: [x, , z], footprint: [length, thickness], facing }: FurnitureSpec): Strip {
  // `facing` points along the depth; the width runs across it.
  return { x, z, length, thickness, angle: Math.atan2(facing[1], facing[0]) - Math.PI / 2 };
}
