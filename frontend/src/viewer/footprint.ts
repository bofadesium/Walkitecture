import { corners, FloorGrid, foldAngle, type Point, type Strip, wallStrips } from "./roomSizes.ts";
import { roomName } from "./roomWords.ts";
import type { BabylonSceneSpec } from "./types";

/** A straight piece of an outline: from (u0, v0) to (u1, v1), with (nu, nv) pointing out of the area. */
export interface Edge {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  nu: number;
  nv: number;
}

/** A rectangle in the building's own directions (m). */
export interface Block {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

const CELL = 0.05; // m
/** Gaps in the outer walls up to twice this wide (m) are closed, trying the smallest first: drawings leave some open. */
const CLOSINGS = [0, 0.5, 1, 2];
const MARGIN = 2.5; // m of open ground around the grid, more than the largest closing
const LABELS_INSIDE = 0.75; // share of the room names an outline has to contain
const LEAST_AREA = 0.4; // share of its bounding rectangle a building covers
/** What may well be open to the outside. */
const OUTDOORS = /\b(terrace|balcony|porch|patio|garden|yard|courtyard|light well|deck|veranda|loggia|pool|carport|parking)\b/i;
/** Free-standing walls and pieces thinner than this (m) get no roof, and notches narrower than this are roofed over. */
const THIN = 0.8;

/**
 * Which part of the plan's rectangle the building really covers, walls included: everything you can't get to from
 * outside without going through a wall, a door or a window. Plans aren't always rectangles, and the scene spec only has
 * their bounds. Worked out on small square cells laid along the building's main wall direction (u, v).
 */
export class Footprint {
  readonly grid: FloorGrid;
  /** 1 for cells of the building. */
  readonly inside: Uint8Array;
  /** The same without thin free-standing pieces and narrow notches: what gets a ceiling and a roof. */
  readonly covered: Uint8Array;
  /** The walls and openings in (u, v). */
  readonly strips: Strip[];
  private readonly openings: Strip[];
  private readonly cos: number;
  private readonly sin: number;

  constructor(spec: BabylonSceneSpec) {
    const world = wallStrips(spec);
    const angle = mainDirection(world);
    this.cos = Math.cos(angle);
    this.sin = Math.sin(angle);
    this.strips = world.map((strip) => {
      const [x, z] = this.toPlan([strip.x, strip.z]);
      return { ...strip, x, z, angle: strip.angle - angle };
    });
    this.openings = this.strips.slice(this.strips.length - spec.openings.length);
    const points = this.strips.flatMap(corners);
    if (!points.length) points.push(this.toPlan([spec.bounds.min[0], spec.bounds.min[2]]), this.toPlan([spec.bounds.max[0], spec.bounds.max[2]]));
    const range = (axis: 0 | 1) => points.reduce(([lo, hi], p) => [Math.min(lo, p[axis]), Math.max(hi, p[axis])], [Infinity, -Infinity]);
    const [[u0, u1], [v0, v1]] = [range(0), range(1)];
    this.grid = new FloorGrid(this.strips, { min: [u0, 0, v0], max: [u1, 0, v1] }, CELL, Math.ceil(MARGIN / CELL));

    const rooms = (spec.rooms ?? []).map(({ name, position: [x, , z] }) => ({ cell: this.cellAt(this.toPlan([x, z])), outdoors: OUTDOORS.test(roomName(name)) }));
    const area = ((u1 - u0) * (v1 - v0)) / this.grid.cell ** 2;
    const isBuilding = (inside: Uint8Array) =>
      rooms.filter(({ cell }) => inside[cell]).length >= rooms.length * LABELS_INSIDE && inside.reduce((sum, cell) => sum + cell, 0) >= area * LEAST_AREA;
    const closings = [...CLOSINGS];
    let inside: Uint8Array | null = null;
    while (!inside && closings.length) {
      const closed = this.enclosed(closings.shift()!);
      if (isBuilding(closed)) inside = closed;
    }
    this.inside = inside ?? this.rectangle({ u0, v0, u1, v1 });
    // The others are indoors as well: a hallway may be open to the outside where the drawing shows an entrance without a door.
    for (const reach of closings) {
      const open = rooms.filter(({ cell, outdoors }) => !outdoors && !this.inside[cell]);
      if (!open.length) break;
      const closed = this.enclosed(reach);
      for (const { cell } of open) this.takeIn(cell, closed);
    }
    const thin = Math.round(THIN / 2 / this.grid.cell);
    const closed = this.shrink(this.grow(this.inside, thin), thin);
    const opened = this.grow(this.shrink(closed, thin), thin);
    this.covered = opened.some((cell) => cell) ? opened : this.inside;
  }

  /** Scene (x, z) in the building's own directions, and back. */
  toPlan([x, z]: Point): Point {
    return [x * this.cos + z * this.sin, -x * this.sin + z * this.cos];
  }

  toScene([u, v]: Point): Point {
    return [u * this.cos - v * this.sin, u * this.sin + v * this.cos];
  }

  private cellAt([u, v]: Point): number {
    const { x0, z0, cell, columns, rows } = this.grid;
    const [c, r] = [Math.floor((u - x0) / cell), Math.floor((v - z0) / cell)];
    return c < 0 || r < 0 || c >= columns || r >= rows ? 0 : r * columns + c;
  }

  /** What is at a point of the scene. */
  at(x: number, z: number): "room" | "wall" | "opening" | "outdoors" {
    const at = this.toPlan([x, z]);
    const cell = this.cellAt(at);
    if (!this.inside[cell]) return "outdoors";
    const within = (strip: Strip) => {
      const [cos, sin] = [Math.cos(strip.angle), Math.sin(strip.angle)];
      const [du, dv] = [at[0] - strip.x, at[1] - strip.z];
      return Math.abs(du * cos + dv * sin) < strip.length / 2 && Math.abs(dv * cos - du * sin) < strip.thickness / 2;
    };
    if (this.openings.some(within)) return "opening";
    return this.strips.some(within) ? "wall" : "room";
  }

  /** Cells that can't be reached from the grid's corner when walls reach `reach` m further. */
  private enclosed(reach: number): Uint8Array {
    const { solid, columns } = this.grid;
    const steps = Math.round(reach / this.grid.cell);
    const wall = this.grow(solid, steps);
    const outside = new Uint8Array(solid.length);
    const queue = [0];
    outside[0] = 1;
    for (let i = 0; i < queue.length; i++) {
      const index = queue[i];
      const c = index % columns;
      for (const next of [c ? index - 1 : -1, c < columns - 1 ? index + 1 : -1, index - columns, index + columns]) {
        if (next < 0 || next >= solid.length || outside[next] || wall[next]) continue;
        outside[next] = 1;
        queue.push(next);
      }
    }
    return this.grow(outside, steps).map((cell, i) => (cell && !solid[i] ? 0 : 1));
  }

  /** Count the floor around a cell as inside, as far as it is `closed`. */
  private takeIn(start: number, closed: Uint8Array): void {
    const { inside } = this;
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      const cell = queue[i];
      if (inside[cell] || !closed[cell]) continue;
      inside[cell] = 1;
      queue.push(cell - 1, cell + 1, cell - this.grid.columns, cell + this.grid.columns);
    }
  }

  private rectangle(block: Block): Uint8Array {
    return this.grid.solid.map((_, index) => {
      const [u, v] = this.grid.at(index);
      return u > block.u0 && u < block.u1 && v > block.v0 && v < block.v1 ? 1 : 0;
    });
  }

  /** `mask` reaching `steps` cells further on every side, corners staying square. */
  grow(mask: Uint8Array, steps: number): Uint8Array {
    if (steps <= 0) return mask;
    const { columns, rows } = this.grid;
    const sweep = (from: Uint8Array, count: number, lines: number, step: number, lineStep: number) => {
      const to = new Uint8Array(from.length);
      for (let line = 0; line < lines; line++) {
        const start = line * lineStep;
        let last = -Infinity;
        for (let i = 0; i < count + steps; i++) {
          if (i < count && from[start + i * step]) last = i;
          if (i >= steps && i - last <= 2 * steps) to[start + (i - steps) * step] = 1;
        }
      }
      return to;
    };
    return sweep(sweep(mask, columns, rows, 1, columns), rows, columns, columns, 1);
  }

  shrink(mask: Uint8Array, steps: number): Uint8Array {
    const flip = (cells: Uint8Array) => cells.map((cell) => (cell ? 0 : 1));
    return steps <= 0 ? mask : flip(this.grow(flip(mask), steps));
  }

  /** `meters` as a whole number of cells. */
  cells(meters: number): number {
    return Math.round(meters / this.grid.cell);
  }

  /** The largest rectangle of cells in `mask`, or null when it is empty. */
  largestBlock(mask: Uint8Array): Block | null {
    const { columns, rows } = this.grid;
    const heights = new Int32Array(columns + 1);
    let best = { area: 0, c0: 0, c1: 0, r0: 0, r1: 0 };
    for (let r = 0; r < rows; r++) {
      const stack: number[] = [];
      for (let c = 0; c <= columns; c++) {
        heights[c] = c < columns && mask[r * columns + c] ? heights[c] + 1 : 0;
        while (stack.length && heights[stack[stack.length - 1]] >= heights[c]) {
          const height = heights[stack.pop()!];
          const c0 = stack.length ? stack[stack.length - 1] + 1 : 0;
          if (height * (c - c0) > best.area) best = { area: height * (c - c0), c0, c1: c, r0: r + 1 - height, r1: r + 1 };
        }
        stack.push(c);
      }
    }
    return best.area ? this.block(best.c0, best.r0, best.c1, best.r1) : null;
  }

  private block(c0: number, r0: number, c1: number, r1: number): Block {
    const { x0, z0, cell } = this.grid;
    return { u0: x0 + c0 * cell, v0: z0 + r0 * cell, u1: x0 + c1 * cell, v1: z0 + r1 * cell };
  }

  /** `mask` with a rectangle taken out. */
  without(mask: Uint8Array, block: Block): Uint8Array {
    return mask.map((cell, index) => {
      if (!cell) return 0;
      const [u, v] = this.grid.at(index);
      return u > block.u0 && u < block.u1 && v > block.v0 && v < block.v1 ? 0 : 1;
    });
  }

  /** Share of the cells along a line from (u0, v0) to (u1, v1) that are in `mask`. */
  share(mask: Uint8Array, [u0, v0]: Point, [u1, v1]: Point): number {
    const count = Math.max(1, Math.round(Math.hypot(u1 - u0, v1 - v0) / this.grid.cell));
    let found = 0;
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      found += mask[this.cellAt([u0 + (u1 - u0) * t, v0 + (v1 - v0) * t])];
    }
    return found / count;
  }

  /** `mask` as a few rectangles that don't overlap. */
  blocks(mask: Uint8Array): Block[] {
    const { columns, rows } = this.grid;
    const done: Block[] = [];
    let open = new Map<string, { c0: number; c1: number; r0: number }>();
    for (let r = 0; r <= rows; r++) {
      const now = new Map<string, { c0: number; c1: number; r0: number }>();
      for (let c = 0; r < rows && c < columns; c++) {
        if (!mask[r * columns + c]) continue;
        const c0 = c;
        while (c < columns && mask[r * columns + c]) c++;
        const key = `${c0}:${c}`;
        now.set(key, open.get(key) ?? { c0, c1: c, r0: r });
      }
      for (const [key, { c0, c1, r0 }] of open) if (!now.has(key)) done.push(this.block(c0, r0, c1, r));
      open = now;
    }
    return done;
  }

  /** The edges of `mask`. */
  edges(mask: Uint8Array): Edge[] {
    return this.sides((at, across) => (mask[at] && (across < 0 || !mask[across]) ? 1 : 0)).map(({ edge }) => edge);
  }

  /** Where areas touch: the edges between the cells with one number in `owner` and those with a higher one. */
  borders(owner: Uint16Array): { between: [number, number]; edge: Edge }[] {
    const pairs = 2 ** 16;
    return this.sides((at, across) => (across >= 0 && owner[at] && owner[across] > owner[at] ? owner[at] * pairs + owner[across] : 0))
      .sort((a, b) => a.kind - b.kind)
      .map(({ kind, edge }) => ({ between: [Math.floor(kind / pairs), kind % pairs], edge }));
  }

  /** Straight stretches of cell sides of the same kind, 0 being none. `kindOf` gets a cell and the one across, -1 beyond the grid. */
  private sides(kindOf: (at: number, across: number) => number): { kind: number; edge: Edge }[] {
    const { columns, rows, x0, z0, cell } = this.grid;
    const found: { kind: number; edge: Edge }[] = [];
    for (const [nu, nv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const [lines, count] = nu ? [columns, rows] : [rows, columns];
      for (let line = 0; line < lines; line++) {
        const inGrid = line + nu + nv >= 0 && line + nu + nv < lines;
        const at = (line + (nu + nv > 0 ? 1 : 0)) * cell;
        let [start, kind] = [0, 0];
        for (let i = 0; i <= count; i++) {
          const index = nu ? i * columns + line : line * columns + i;
          const now = i < count ? kindOf(index, inGrid ? index + nu + nv * columns : -1) : 0;
          if (now === kind) continue;
          const [from, to] = [start * cell, i * cell];
          if (kind) {
            found.push({
              kind,
              edge: nu
                ? { u0: x0 + at, u1: x0 + at, v0: z0 + from, v1: z0 + to, nu, nv }
                : { u0: x0 + from, u1: x0 + to, v0: z0 + at, v1: z0 + at, nu, nv },
            });
          }
          start = i;
          kind = now;
        }
      }
    }
    return found;
  }
}

/** The direction most of the wall length runs in (0 up to 90°). */
export function mainDirection(strips: Strip[]): number {
  const lengths = new Map<number, number>();
  for (const { angle, length } of strips) {
    const key = Math.round((foldAngle(angle) * 1800) / Math.PI);
    lengths.set(key, (lengths.get(key) ?? 0) + length);
  }
  let best: [number, number] = [0, 0];
  for (const entry of lengths) if (entry[1] > best[1]) best = entry;
  return (best[0] * Math.PI) / 1800;
}
