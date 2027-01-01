import { corners, type Point, type Strip } from "../viewer/roomSizes.ts";
import type { BabylonSceneSpec } from "../viewer/types";

const CELL = 0.06; // m
/** The walker's body is 0.3 m around: the middle of a path keeps this far from everything (m), a cell's reach less. */
const CLEAR = 0.285;
/** Ways closer to a wall than this (m) count as longer than they are, so that paths keep to the middle. */
const ROOMY = 0.65;
const CROWDED = 5; // how many times longer, right against the wall
/** A doorway narrower than this lets nobody through (m). */
export const NARROWEST_DOOR = 0.62;
const NEAREST = 1.5; // m: how far a wanted spot may be moved to where the walker fits
const STEP = 0.1; // m between the points of a finished route
const ROUNDING = 4; // steps on both sides that a corner is rounded over

/** Where the walker can go on the whole lot, and the way from one spot to another: through doors, around furniture. */
export class Walkways {
  private readonly x0: number;
  private readonly z0: number;
  private readonly columns: number;
  private readonly rows: number;
  /** Distance from each cell to the nearest obstacle (m), up to ROOMY. */
  private readonly clearance: Float32Array;

  /** `extra`: solid things the scene spec doesn't know, such as the trees in the yard. */
  constructor(spec: BabylonSceneSpec, extra: Strip[] = []) {
    const [x0, , z0] = spec.mapBounds.min;
    const [x1, , z1] = spec.mapBounds.max;
    this.x0 = x0;
    this.z0 = z0;
    this.columns = Math.max(1, Math.ceil((x1 - x0) / CELL));
    this.rows = Math.max(1, Math.ceil((z1 - z0) / CELL));
    this.clearance = new Float32Array(this.columns * this.rows).fill(ROOMY);
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.columns; c++) {
        const edge = (Math.min(c, r, this.columns - 1 - c, this.rows - 1 - r) + 0.5) * CELL;
        if (edge < ROOMY) this.clearance[r * this.columns + c] = edge;
      }
    }
    for (const strip of [...obstacles(spec), ...extra]) this.block(strip);
  }

  private block(strip: Strip): void {
    const { clearance, columns, rows, x0, z0 } = this;
    const [cos, sin] = [Math.cos(strip.angle), Math.sin(strip.angle)];
    const points = corners(strip);
    const range = (values: number[], origin: number, count: number) => [
      Math.max(0, Math.floor((Math.min(...values) - ROOMY - origin) / CELL)),
      Math.min(count - 1, Math.ceil((Math.max(...values) + ROOMY - origin) / CELL)),
    ];
    const [c0, c1] = range(points.map((p) => p[0]), x0, columns);
    const [r0, r1] = range(points.map((p) => p[1]), z0, rows);
    for (let r = r0; r <= r1; r++) {
      const dz = z0 + (r + 0.5) * CELL - strip.z;
      for (let c = c0; c <= c1; c++) {
        const dx = x0 + (c + 0.5) * CELL - strip.x;
        const along = Math.max(Math.abs(dx * cos + dz * sin) - strip.length / 2, 0);
        const across = Math.max(Math.abs(dz * cos - dx * sin) - strip.thickness / 2, 0);
        const index = r * columns + c;
        clearance[index] = Math.min(clearance[index], Math.hypot(along, across));
      }
    }
  }

  private at(index: number): Point {
    const c = index % this.columns;
    return [this.x0 + (c + 0.5) * CELL, this.z0 + ((index - c) / this.columns + 0.5) * CELL];
  }

  private cellAt([x, z]: Point): number | null {
    const [c, r] = [Math.floor((x - this.x0) / CELL), Math.floor((z - this.z0) / CELL)];
    return c < 0 || r < 0 || c >= this.columns || r >= this.rows ? null : r * this.columns + c;
  }

  private clearAt(point: Point): number {
    const cell = this.cellAt(point);
    return cell === null ? 0 : this.clearance[cell];
  }

  /** The nearest cell the walker fits in, or null when there is none close by. */
  private nearest([x, z]: Point): number | null {
    const [c, r] = [Math.floor((x - this.x0) / CELL), Math.floor((z - this.z0) / CELL)];
    const reach = Math.ceil(NEAREST / CELL);
    let best: number | null = null;
    let distance = Infinity;
    for (let dr = -reach; dr <= reach; dr++) {
      for (let dc = -reach; dc <= reach; dc++) {
        const away = dr * dr + dc * dc;
        if (away >= distance || r + dr < 0 || r + dr >= this.rows || c + dc < 0 || c + dc >= this.columns) continue;
        const index = (r + dr) * this.columns + c + dc;
        if (this.clearance[index] < CLEAR) continue;
        best = index;
        distance = away;
      }
    }
    return best;
  }

  /** The ways to one spot from everywhere: worked out once, then every route there is quick. */
  toward(to: Point): Destination | null {
    const start = this.nearest(to);
    if (start === null) return null;
    const { clearance, columns, rows } = this;
    const cost = new Float64Array(clearance.length).fill(Infinity);
    const next = new Int32Array(clearance.length).fill(-1);
    const heap = new Heap();
    cost[start] = 0;
    heap.push(start, 0);
    for (let top = heap.pop(); top; top = heap.pop()) {
      const [index, reached] = top;
      if (reached > cost[index]) continue;
      const c = index % columns;
      const r = (index - c) / columns;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if ((!dr && !dc) || c + dc < 0 || c + dc >= columns || r + dr < 0 || r + dr >= rows) continue;
          const to = index + dr * columns + dc;
          if (clearance[to] < CLEAR) continue;
          const crowding = 1 + CROWDED * ((ROOMY - clearance[to]) / ROOMY) ** 2;
          const total = reached + (dr && dc ? Math.SQRT2 : 1) * CELL * crowding;
          if (total >= cost[to]) continue;
          cost[to] = total;
          next[to] = index;
          heap.push(to, total);
        }
      }
    }
    return {
      at: this.at(start),
      reaches: (point) => {
        const cell = this.cellAt(point);
        return cell !== null && cost[cell] < Infinity;
      },
      from: (point) => {
        const first = this.nearest(point);
        if (first === null || cost[first] === Infinity) return null;
        const cells: Point[] = [];
        for (let index = first; index !== -1; index = next[index]) cells.push(this.at(index));
        return this.smooth(this.pull(cells));
      },
    };
  }

  /** The way from one spot to another, as points STEP apart, or null when there is none. */
  route(from: Point, to: Point): Point[] | null {
    return this.toward(to)?.from(from) ?? null;
  }

  /** Straightens a route of cells wherever the straight line keeps as much room as the cells it replaces. */
  private pull(points: Point[]): Point[] {
    const kept = [points[0]];
    for (let i = 0; i < points.length - 1; ) {
      let best = i + 1;
      let least = ROOMY;
      for (let j = i + 1; j < points.length; j++) {
        least = Math.min(least, this.clearAt(points[j]));
        // A long way around can't be cut short further on: stop looking there.
        if (j - i > 400) break;
        if (this.sees(points[i], points[j], least - CELL)) best = j;
      }
      kept.push(points[best]);
      i = best;
    }
    return kept;
  }

  private sees(a: Point, b: Point, clear: number): boolean {
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / CELL);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (this.clearAt([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) < Math.max(CLEAR, clear)) return false;
    }
    return true;
  }

  /** Points STEP apart along the route, with its corners rounded. */
  private smooth(points: Point[]): Point[] {
    const even = resample(points, STEP);
    const rounded = even.map((point, i) => {
      const reach = Math.min(ROUNDING, i, even.length - 1 - i);
      const near = even.slice(i - reach, i + reach + 1);
      const middle: Point = [near.reduce((sum, p) => sum + p[0], 0) / near.length, near.reduce((sum, p) => sum + p[1], 0) / near.length];
      return this.clearAt(middle) >= Math.min(CLEAR, this.clearAt(point)) - CELL ? middle : point;
    });
    return resample(rounded, STEP); // where a corner is too tight to be rounded, they are farther apart by now
  }
}

export interface Destination {
  /** Where it is: the spot asked for, or the nearest one that the walker fits in. */
  at: Point;
  /** The way there from a spot, or from the nearest one that the walker fits in. */
  from(point: Point): Point[] | null;
  /** Whether the walker fits in this very spot and can go there from it. */
  reaches(point: Point): boolean;
}

/** Everything in the scene spec that stops the walker, doors that open aside. */
function obstacles(spec: BabylonSceneSpec): Strip[] {
  const boxes = spec.meshes
    .filter((mesh) => mesh.kind === "wall" || mesh.kind === "sill" || mesh.kind === "glass")
    .map((mesh) => ({ x: mesh.position[0], z: mesh.position[2], length: mesh.size[0], thickness: mesh.size[2], angle: -mesh.rotationY }));
  const tight = spec.openings
    .filter((opening) => opening.type === "door" && opening.width < NARROWEST_DOOR)
    .map((opening) => ({ x: opening.position[0], z: opening.position[2], length: opening.width, thickness: 0.1, angle: -opening.rotationY }));
  const furniture = spec.furniture.map(({ footprintCenter: [x, , z], footprint: [length, thickness], facing }) => ({
    x, z, length, thickness, angle: Math.atan2(facing[1], facing[0]) - Math.PI / 2,
  }));
  return [...boxes, ...tight, ...furniture];
}

/** Points `step` apart along a line, its ends included. */
export function resample(points: Point[], step: number): Point[] {
  const out: Point[] = [points[0]];
  let left = step;
  for (let i = 1; i < points.length; i++) {
    let [x, z] = points[i - 1];
    const [x1, z1] = points[i];
    let length = Math.hypot(x1 - x, z1 - z);
    while (length >= left) {
      x += ((x1 - x) * left) / length;
      z += ((z1 - z) * left) / length;
      length -= left;
      left = step;
      out.push([x, z]);
    }
    left -= length;
  }
  const last = points[points.length - 1];
  const end = out[out.length - 1];
  if (Math.hypot(last[0] - end[0], last[1] - end[1]) > step / 10) out.push(last);
  return out;
}

export function lengthOf(points: Point[]): number {
  return points.reduce((sum, [x, z], i) => (i ? sum + Math.hypot(x - points[i - 1][0], z - points[i - 1][1]) : 0), 0);
}

/** A binary heap of cells, cheapest first. */
class Heap {
  private readonly cells: number[] = [];
  private readonly costs: number[] = [];

  push(cell: number, cost: number): void {
    const { cells, costs } = this;
    let i = cells.length;
    for (let up = (i - 1) >> 1; i > 0 && costs[up] > cost; up = (i - 1) >> 1) {
      cells[i] = cells[up];
      costs[i] = costs[up];
      i = up;
    }
    cells[i] = cell;
    costs[i] = cost;
  }

  pop(): [number, number] | null {
    const { cells, costs } = this;
    if (!cells.length) return null;
    const top: [number, number] = [cells[0], costs[0]];
    const [cell, cost] = [cells.pop()!, costs.pop()!];
    const count = cells.length;
    if (!count) return top;
    let i = 0;
    for (let down = 1; down < count; down = 2 * i + 1) {
      if (down + 1 < count && costs[down + 1] < costs[down]) down++;
      if (costs[down] >= cost) break;
      cells[i] = cells[down];
      costs[i] = costs[down];
      i = down;
    }
    cells[i] = cell;
    costs[i] = cost;
    return top;
  }
}
