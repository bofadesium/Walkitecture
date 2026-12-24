import type { Block, Footprint } from "./footprint.ts";
import type { Point } from "./roomSizes.ts";

export type RoofKind = "gabled" | "flat";
export type RoofPart = "shingles" | "trim" | "wall" | "deck";
export type Point3 = [number, number, number];

/** A flat piece of the roof, in scene coordinates. `normal` points to the side you see. */
export interface RoofFace {
  part: RoofPart;
  corners: Point3[];
  normal: Point3;
}

export interface Roof {
  faces: RoofFace[];
  /** Corners of its convex solids, for the shadow on the ground. */
  solids: Point3[][];
  /** Its gables, the main one first; none on a flat roof. */
  gables: Gable[];
}

/** One gable: the rectangle it covers, which way its ridge runs, and how steep it is (rise per meter). */
export interface Gable extends Block {
  ridge: "u" | "v";
  slope: number;
  /** Height of the ridge above the eaves (m). */
  rise: number;
  /** Which ends (low, high side of the ridge) disappear into another gable, and so have no gable wall. */
  joined: [boolean, boolean];
}

const SLOPE = 0.5; // about 27°
const MAX_RISE = 3.2; // m: large buildings get a flatter roof instead of a towering one
const LOWER = 0.85; // a wing's ridge is at most this high compared to the roof it runs into
const OVERHANG = 0.4; // m, the eaves
const FASCIA = 0.2; // m, height of the board along the eaves
const RAKE = 0.16; // m, height of the boards along the slopes
const NARROWEST = 0.8; // m: what is left over narrower than this only gets the eaves' board on top
const MOST_GABLES = 12;
const FLAT_OVERHANG = 0.2;
const FLAT_HEIGHT = 0.28;
const FLAT_RIM = 0.14; // m, the raised edge of a flat roof
const ABOVE_WALLS = 0.004; // m, so that nothing flickers against the wall tops and the ceiling

/**
 * Splits the building's outline into gables: the largest rectangle gets the main roof, and every wing gets its own
 * lower gable running into it, as builders do. An L gets two, a T two or three.
 */
export function gables(footprint: Footprint): Gable[] {
  const found: Gable[] = [];
  let left = footprint.covered;
  while (found.length < MOST_GABLES) {
    const block = footprint.largestBlock(left);
    if (!block) break;
    const [width, depth] = [block.u1 - block.u0, block.v1 - block.v0];
    if (Math.min(width, depth) < NARROWEST) break;
    left = footprint.without(left, block);
    if (!found.length) {
      const span = Math.min(width, depth) + 2 * OVERHANG;
      const rise = Math.min((span / 2) * SLOPE, MAX_RISE);
      found.push({ ...block, ridge: width >= depth ? "u" : "v", slope: rise / (span / 2), rise, joined: [false, false] });
      continue;
    }
    // Which sides stand against a roof that is already there? The ridge runs toward that one.
    const beside = (a: Point, b: Point) =>
      found.find((gable) => {
        const [u, v] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const reach = 0.02;
        const spans = a[0] === b[0]
          ? Math.min(gable.v1, b[1]) - Math.max(gable.v0, a[1]) > 0.9 * (b[1] - a[1]) && u > gable.u0 - reach && u < gable.u1 + reach
          : Math.min(gable.u1, b[0]) - Math.max(gable.u0, a[0]) > 0.9 * (b[0] - a[0]) && v > gable.v0 - reach && v < gable.v1 + reach;
        return spans;
      });
    const { u0, v0, u1, v1 } = block;
    const step = footprint.grid.cell / 2;
    const alongU = [beside([u0 - step, v0], [u0 - step, v1]), beside([u1 + step, v0], [u1 + step, v1])];
    const alongV = [beside([u0, v0 - step], [u1, v0 - step]), beside([u0, v1 + step], [u1, v1 + step])];
    const [canU, canV] = [alongU, alongV].map((ends) => ends.some(Boolean));
    const ridge = canU === canV ? (width >= depth ? "u" : "v") : canU ? "u" : "v";
    const ends = ridge === "u" ? alongU : alongV;
    const span = (ridge === "u" ? depth : width) + 2 * OVERHANG;
    const others = ends.filter((end) => !!end);
    const highest = others.length ? Math.min(...others.map((end) => end.rise)) * LOWER : MAX_RISE;
    const rise = Math.min((span / 2) * SLOPE, highest);
    // Into the other roof until its slope is as high as this ridge.
    const into = ends.map((end) => (end ? rise / end.slope + 0.05 : 0));
    const joined: [boolean, boolean] = [!!ends[0], !!ends[1]];
    const wing = { ...block, ridge, slope: rise / (span / 2), rise, joined } as Gable;
    if (ridge === "u") [wing.u0, wing.u1] = [u0 - into[0], u1 + into[1]];
    else [wing.v0, wing.v1] = [v0 - into[0], v1 + into[1]];
    found.push(wing);
  }
  return found;
}

/** The roof over a building whose walls end at `top` (m). */
export function buildRoof(footprint: Footprint, kind: RoofKind, top: number): Roof {
  const faces: RoofFace[] = [];
  const base = top + ABOVE_WALLS;
  const at = (u: number, v: number, y: number): Point3 => {
    const [x, z] = footprint.toScene([u, v]);
    return [x, y, z];
  };
  const face = (part: RoofPart, corners: [number, number, number][], [nu, ny, nv]: Point3) => {
    const [nx, nz] = footprint.toScene([nu, nv]);
    faces.push({ part, corners: corners.map(([u, y, v]) => at(u, v, y)), normal: [nx, ny, nz] });
  };
  const level = (part: RoofPart, mask: Uint8Array, y: number, up: 1 | -1) => {
    for (const { u0, v0, u1, v1 } of footprint.blocks(mask)) face(part, [[u0, y, v0], [u1, y, v0], [u1, y, v1], [u0, y, v1]], [0, up, 0]);
  };
  const sides = (part: RoofPart, mask: Uint8Array, y0: number, y1: number) => {
    for (const { u0, v0, u1, v1, nu, nv } of footprint.edges(mask)) face(part, [[u0, y0, v0], [u1, y0, v1], [u1, y1, v1], [u0, y1, v0]], [nu, 0, nv]);
  };

  if (kind === "flat") {
    const slab = footprint.grow(footprint.covered, footprint.cells(FLAT_OVERHANG));
    const deck = footprint.shrink(slab, footprint.cells(FLAT_OVERHANG));
    const rim = slab.map((cell, i) => (cell && !deck[i] ? 1 : 0));
    const deckY = base + FLAT_HEIGHT;
    level("trim", slab, base, -1);
    level("deck", deck, deckY, 1);
    level("trim", rim, deckY + FLAT_RIM, 1);
    sides("trim", slab, base, deckY + FLAT_RIM);
    for (const { u0, v0, u1, v1, nu, nv } of footprint.edges(deck)) {
      face("trim", [[u0, deckY, v0], [u1, deckY, v1], [u1, deckY + FLAT_RIM, v1], [u0, deckY + FLAT_RIM, v0]], [-nu, 0, -nv]);
    }
    const solids = footprint.blocks(slab).map((b) => box(b, base, deckY + FLAT_RIM, at));
    return { faces, solids, gables: [] };
  }

  const slab = footprint.grow(footprint.covered, footprint.cells(OVERHANG));
  const eaves = base + FASCIA;
  level("trim", slab, base, -1);
  level("shingles", slab, eaves, 1);
  sides("trim", slab, base, eaves);
  const all = gables(footprint);
  const solids: Point3[][] = [];
  for (const { u0, v0, u1, v1, ridge, slope, rise, joined } of all) {
    // In the gable's own directions: s along the ridge, t across it.
    const [s0, s1, t0, t1] = ridge === "u" ? [u0, u1, v0, v1] : [v0, v1, u0, u1];
    const own = (s: number, y: number, t: number): Point3 => (ridge === "u" ? [s, y, t] : [t, y, s]);
    const [a, b] = [joined[0] ? s0 : s0 - OVERHANG, joined[1] ? s1 : s1 + OVERHANG];
    const [front, back, middle] = [t0 - OVERHANG, t1 + OVERHANG, (t0 + t1) / 2];
    const peak = eaves + rise;
    const steep = Math.hypot(1, slope);
    for (const [edge, side] of [[front, -1], [back, 1]]) {
      const slab3 = (drop: number): Point3[] => [own(a, eaves - drop, edge), own(b, eaves - drop, edge), own(b, peak - drop, middle), own(a, peak - drop, middle)];
      face("shingles", slab3(0), own(0, 1 / steep, (side * slope) / steep));
      face("trim", slab3(RAKE), own(0, -1 / steep, (-side * slope) / steep));
      for (const [end, out, hidden] of [[a, -1, joined[0]], [b, 1, joined[1]]] as [number, number, boolean][]) {
        if (hidden) continue;
        face("trim", [own(end, eaves - RAKE, edge), own(end, eaves, edge), own(end, peak, middle), own(end, peak - RAKE, middle)], own(out, 0, 0));
      }
    }
    for (const [end, out, hidden] of [[s0, -1, joined[0]], [s1, 1, joined[1]]] as [number, number, boolean][]) {
      if (hidden) continue;
      const low = eaves + slope * OVERHANG;
      face("wall", [own(end, eaves, t0), own(end, low, t0), own(end, peak, middle), own(end, low, t1), own(end, eaves, t1)], own(out, 0, 0));
    }
    solids.push([[a, front], [b, front], [b, back], [a, back]].map(([s, t]) => own(s, base, t)).concat([own(a, peak, middle), own(b, peak, middle)]).map(([u, y, v]) => at(u, v, y)));
  }
  return { faces, solids, gables: all };
}

function box({ u0, v0, u1, v1 }: Block, y0: number, y1: number, at: (u: number, v: number, y: number) => Point3): Point3[] {
  return [y0, y1].flatMap((y) => [at(u0, v0, y), at(u1, v0, y), at(u1, v1, y), at(u0, v1, y)]);
}
