import { roomName } from "./roomWords.ts";
import type { SceneResponse } from "./types";

/**
 * Length, width and height of every room, measured between the faces of the walls as they stand in the 3D plan.
 *
 * Most drawings only give a room's name and where it is written, not its outline, so the room is found by filling
 * the floor from that spot until walls, doors and windows stop it. Where the drawing does have an outline, it also
 * stops there (the kitchen side of an open-plan room). Everything is recomputed from the model, so edits count.
 */
export interface RoomSize {
  id: string;
  /** In English (roomWords.ts). */
  name: string;
  /** The name in the drawing, when that is in another language. */
  written: string | null;
  /** Where the name belongs (scene x, z): a spot in the room. */
  label: Point;
  /** Where the room ends in the drawing, also where there is no wall (scene x, z). Null: the drawing doesn't say. */
  outline: Point[] | null;
  /** Longest and shortest side (m), or null when walls don't enclose the room. */
  length: number | null;
  width: number | null;
  /** The room isn't a plain rectangle: length and width are taken at its widest points. */
  irregular: boolean;
  /** Other rooms in the same space, with no wall between: the size is that of the whole space. */
  openTo: string[];
  /** The same name is written twice in one space (the sample's reception): this is not the first. */
  repeated: boolean;
  /** Where to show the room's name (scene x, z): in the middle of the room, or of the widest part of an L. */
  spot: [number, number];
  /** Free floor centered on that spot (m): along x, along z, and across in any direction. */
  space: { x: number; z: number; around: number } | null;
  /** Wall height (m). */
  height: number;
  /** The height is the 10 ft every plan starts with: floor plans don't say how high the walls are. */
  heightAssumed: boolean;
}

/** Wall height given to every new plan (backend `default_ceiling_height`, 10 ft). */
const DEFAULT_HEIGHT = 10 * 0.3048;
const CELL = 0.025; // m
const COARSE = 0.05; // m: enough to tell which room a name is in
const MAX_CELLS = 3_000_000; // very large plans get coarser cells
const MARGIN = 4; // cells of open ground around the building: a fill that gets there has left it
const NEAR_NAME = 1; // m: how far a name may move from its place in a space shared with other rooms
const NEAR_LABEL = 0.5; // m: a name written on a wall belongs to the nearest floor this close
const RECTANGLE = 0.98; // share of its bounding rectangle a rectangular room fills
const SNAP = 2; // cells: a side this close to a wall face is that face (exact, not to the nearest cell)
const RIGHT_ANGLE = Math.PI / 2;
const CRACK = 0.25; // m
const BESIDE = 1.5; // m: how far outside its room a drawing may write a name
const HALLWAY = 3; // doors or more: no bathroom has that many
/** Rooms that some things only stand in, by the room's name and the furniture's category. */
const TELLING: readonly [RegExp, readonly string[]][] = [
  [/bath|toilet|shower|\bwc\b/i, ["toilet", "shower", "bathtub"]],
  [/bed/i, ["bed"]],
  [/kitchen/i, ["kitchen", "fridge"]],
];

/** A wall or opening seen from above. `angle`: its direction, counter-clockwise from +x in (x, z). */
export interface Strip {
  x: number;
  z: number;
  length: number;
  thickness: number;
  angle: number;
}

export type Point = [number, number];

/** A room's name, and where it belongs. */
type RoomLabel = Pick<RoomSize, "id" | "name" | "written" | "label">;

/** A closed-in piece of floor, with the names that are written there and the furniture that tells what rooms are. */
interface Space {
  cells: Int32Array;
  labels: RoomLabel[];
  things: { category: string; at: Point }[];
}

/**
 * The names of the rooms, each of them in its room. Drawings write the name of a small room beside it, where there is space:
 * "bathroom 2" in the hallway, next to the bathroom's door. Such a name goes into the room beside it that has no name of its
 * own, if that is where the toilet is.
 */
export function roomLabels({ model, babylon: spec }: SceneResponse, grid?: FloorGrid): RoomLabel[] {
  const labels = (spec.rooms ?? []).map(({ id, name: written, position: [x, , z] }): RoomLabel => {
    const name = roomName(written);
    return { id, name, written: plainly(name) === plainly(written) ? null : plainly(written, false), label: [x, z] };
  });
  const outlined = new Set((model.rooms ?? []).filter(({ polygon }) => polygon).map(({ id }) => id));
  const telling = labels.flatMap((label) => {
    const [words, things] = TELLING.find(([words]) => words.test(label.name)) ?? [];
    return words && things && !outlined.has(label.id) ? [{ label, words, things }] : [];
  });
  if (!telling.length || labels.length < 2) return labels;

  const floor = grid ?? new FloorGrid(wallStrips(spec), spec.bounds, COARSE);
  const spaces: Space[] = [];
  const spaceAt = (spot: Point): Space | null => {
    const start = floor.floorNear(spot);
    const cells = start === null ? null : floor.space(start);
    if (!cells) return null; // outdoors
    const known = spaces.find((space) => space.cells === cells);
    if (!known) spaces.push({ cells, labels: [], things: [] });
    return known ?? spaces.at(-1)!;
  };
  for (const label of labels) spaceAt(label.label)?.labels.push(label);
  for (const { category, footprintCenter: [x, , z] } of spec.furniture) {
    if (TELLING.some(([, things]) => things.includes(category))) spaceAt([x, z])?.things.push({ category, at: [x, z] });
  }

  let doors: Point[][] | null = null;
  const doorsTo = (space: Space): number => (doors ??= besideOpenings(spec, "door")).filter((sides) => sides.some((spot) => spaceAt(spot) === space)).length;

  for (const { label, words, things } of telling) {
    const here = spaceAt(label.label);
    if (here) {
      // The only name there may well be right, and so is one that something there belongs to: each thing to the nearest name.
      if (new Set(here.labels.map(({ name }) => name)).size < 2 && doorsTo(here) < HALLWAY) continue;
      const alike = here.labels.filter(({ name }) => words.test(name));
      const nearest = (at: Point) => alike.reduce((a, b) => (apart(b.label, at) < apart(a.label, at) ? b : a));
      if (here.things.some(({ category, at }) => things.includes(category) && nearest(at) === label)) continue;
    }
    const beside = spaces.flatMap((space) => {
      const thing = space.labels.length ? undefined : space.things.find(({ category }) => things.includes(category));
      const away = thing ? space.cells.reduce((least, cell) => Math.min(least, apart(floor.at(cell), label.label)), Infinity) : Infinity;
      return thing && away <= BESIDE ? [{ space, thing, away }] : [];
    });
    if (!beside.length) continue;
    const { space, thing } = beside.reduce((a, b) => (b.away < a.away ? b : a));
    here?.labels.splice(here.labels.indexOf(label), 1);
    space.labels.push(label);
    label.label = thing.at;
  }
  return labels;
}

const apart = ([ax, az]: Point, [bx, bz]: Point) => Math.hypot(ax - bx, az - bz);
const plainly = (name: string, small = true) => (small ? name.toLowerCase() : name).replace(/\s+/g, " ").trim();

export function measureRooms(scene: SceneResponse): RoomSize[] {
  const { model, babylon: spec } = scene;
  if (!spec.rooms?.length) return [];
  const height = spec.wallHeight;
  const heightAssumed = Math.abs(height - DEFAULT_HEIGHT) < 1e-3;

  const strips = wallStrips(spec);
  const grid = new FloorGrid(strips, spec.bounds);
  const directions = [...new Set(strips.map((s) => Math.round((foldAngle(s.angle) * 1800) / Math.PI)))].map((d) => (d * Math.PI) / 1800);
  const outlines = new Map((model.rooms ?? []).map((r) => [r.id, r.polygon as Point[] | null | undefined]));

  const rooms = roomLabels(scene, grid).map((room) => {
    const outline = outlines.get(room.id);
    const start = grid.floorNear(room.label, outline);
    return { room, outline, start, cells: start === null ? null : outline ? grid.fill(start, outline) : grid.space(start) };
  });
  const sizes = rooms.map(({ room, outline }): RoomSize => ({
    ...room, outline: outline ?? null, height, heightAssumed, length: null, width: null, irregular: false, openTo: [], repeated: false, spot: room.label, space: null,
  }));

  // Names with no wall between them share one space, which is measured once.
  for (const cells of new Set(rooms.map((room) => room.cells))) {
    if (!cells?.length) continue;
    const depth = grid.depth(cells);
    const here = rooms.flatMap(({ room, outline, start, cells: own }, index) => (start !== null && depth[start] ? [{ room, outline, index, own }] : []));
    const measured = here.filter(({ own }) => own === cells);

    // The room's own direction: the wall direction with the smallest rectangle around it.
    const sides = [...strips.flatMap(corners), ...(measured[0].outline ?? [])];
    let best: { a: number; b: number; area: number } | null = null;
    for (const angle of directions) {
      const [a, b] = [angle, angle + RIGHT_ANGLE].map((dir) => {
        const [lo, hi] = grid.extent(cells, dir);
        return snap(hi, sides, dir, grid.cell * SNAP) - snap(lo, sides, dir, grid.cell * SNAP);
      });
      if (!best || a * b < best.area * 0.999) best = { a, b, area: a * b };
    }
    const { a, b, area } = best!;
    const irregular = (cells.length * grid.cell * grid.cell) / area < RECTANGLE;

    const names = new Set(here.map(({ room }) => room.name));
    for (const { room, index } of measured) {
      const openTo = [...names].filter((name) => name !== room.name);
      sizes[index] = {
        ...sizes[index],
        length: Math.max(a, b),
        width: Math.min(a, b),
        irregular,
        openTo,
        repeated: here.some((other) => other.room.name === room.name && other.index < index),
        // Rooms that share a space keep their names near where the drawing has them.
        ...grid.clearing(cells, room.label, openTo.length ? NEAR_NAME : Infinity, depth),
      };
    }
  }
  return sizes;
}

/** The walls' footprints as rendered, and those of the doors and windows in them. */
function footprints(spec: SceneResponse["babylon"]): { walls: Strip[]; openings: Strip[] } {
  const walls: Strip[] = [];
  const thickness = new Map<string, number>();
  for (const mesh of spec.meshes) {
    if (mesh.kind !== "wall") continue;
    if (mesh.wallId) thickness.set(mesh.wallId, mesh.size[2]);
    walls.push({ x: mesh.position[0], z: mesh.position[2], length: mesh.size[0], thickness: mesh.size[2], angle: -mesh.rotationY });
  }
  const openings = spec.openings.map((o) => ({
    x: o.position[0], z: o.position[2], length: o.width, thickness: thickness.get(o.wallId) ?? 0.1, angle: -o.rotationY,
  }));
  return { walls, openings };
}

/**
 * All of them: doors and windows close a room like a wall. A wall that is drawn a crack short of the next one reaches it here:
 * nobody gets through there, and the rooms on both sides aren't one.
 */
export function wallStrips(spec: SceneResponse["babylon"]): Strip[] {
  const { walls, openings } = footprints(spec);
  const strips = [...walls, ...openings];
  return [...walls.map((wall) => withoutCracks(wall, strips)), ...openings];
}

/** For every door or every window, a spot on the floor on each of its sides. */
export function besideOpenings(spec: SceneResponse["babylon"], type: "door" | "window"): Point[][] {
  return footprints(spec).openings.flatMap(({ x, z, angle, thickness }, i) => {
    const off = thickness / 2 + 0.1;
    const side = (to: 1 | -1): Point => [x - to * Math.sin(angle) * off, z + to * Math.cos(angle) * off];
    return spec.openings[i].type === type ? [[side(1), side(-1)]] : [];
  });
}

function withoutCracks(wall: Strip, strips: readonly Strip[]): Strip {
  const along: Point = [Math.cos(wall.angle), Math.sin(wall.angle)];
  /** How far it is from one end (1 or -1) to the next wall, if that is only a crack. */
  const crack = (end: number) => {
    const beyond = (gap: number): Point => [wall.x + along[0] * end * (wall.length / 2 + gap), wall.z + along[1] * end * (wall.length / 2 + gap)];
    const [x, z] = beyond(0);
    const close = strips.filter((other) => other !== wall && Math.hypot(other.x - x, other.z - z) < (other.length + other.thickness) / 2 + CRACK);
    for (let gap = 0.01; gap < CRACK; gap += 0.02) {
      const spot = beyond(gap);
      if (close.some((other) => isIn(spot, other))) return gap > 0.01 ? gap : 0;
    }
    return 0;
  };
  const [before, after] = [crack(-1), crack(1)];
  if (!before && !after) return wall;
  const moved = (after - before) / 2;
  return { ...wall, x: wall.x + along[0] * moved, z: wall.z + along[1] * moved, length: wall.length + before + after };
}

function isIn([x, z]: Point, strip: Strip): boolean {
  const [cos, sin] = [Math.cos(strip.angle), Math.sin(strip.angle)];
  const [dx, dz] = [x - strip.x, z - strip.z];
  return Math.abs(dx * cos + dz * sin) <= strip.length / 2 && Math.abs(dz * cos - dx * sin) <= strip.thickness / 2;
}

/** An angle as one of the four equal directions of a rectangle: 0 up to 90°. */
export function foldAngle(angle: number): number {
  const folded = ((angle % RIGHT_ANGLE) + RIGHT_ANGLE) % RIGHT_ANGLE;
  return RIGHT_ANGLE - folded < 1e-3 ? 0 : folded;
}

export function corners({ x, z, length, thickness, angle }: Strip): Point[] {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [-1, 1].flatMap((i) =>
    [-1, 1].map((j): Point => {
      const [along, across] = [(i * length) / 2, (j * thickness) / 2];
      return [x + along * cos - across * sin, z + along * sin + across * cos];
    }),
  );
}

/** `value` along `dir`, moved onto the nearest wall corner or outline point within `reach`. */
function snap(value: number, points: Point[], dir: number, reach: number): number {
  const [cos, sin] = [Math.cos(dir), Math.sin(dir)];
  let best = value;
  let distance = reach;
  for (const [x, z] of points) {
    const at = x * cos + z * sin;
    if (Math.abs(at - value) < distance) {
      distance = Math.abs(at - value);
      best = at;
    }
  }
  return best;
}

function insidePolygon(x: number, z: number, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i];
    const [xj, zj] = polygon[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** The floor as small square cells, solid where a wall, door or window stands. */
export class FloorGrid {
  readonly cell: number;
  readonly x0: number;
  readonly z0: number;
  readonly columns: number;
  readonly rows: number;
  readonly solid: Uint8Array;
  /** The free floor in the pieces that walls divide it into: the piece of every cell (counted from 1), and the cells of each. */
  private pieces: { at: Int32Array; cells: (Int32Array | null)[] } | null = null;

  constructor(strips: Strip[], bounds: { min: number[]; max: number[] }, cell = CELL, margin = MARGIN) {
    const [w, d] = [bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2]];
    this.cell = Math.max(cell, Math.sqrt((w * d) / MAX_CELLS));
    this.x0 = bounds.min[0] - margin * this.cell;
    this.z0 = bounds.min[2] - margin * this.cell;
    this.columns = Math.ceil(w / this.cell) + 2 * margin;
    this.rows = Math.ceil(d / this.cell) + 2 * margin;
    this.solid = new Uint8Array(this.columns * this.rows);
    for (const strip of strips) this.block(strip);
  }

  private block(strip: Strip): void {
    const { cell } = this;
    const points = corners(strip);
    const [cos, sin] = [Math.cos(strip.angle), Math.sin(strip.angle)];
    // At least a cell and a half thick, so that a fill can't slip through a thin slanted wall.
    const [halfLength, halfThickness] = [strip.length / 2 + 1e-6, Math.max(strip.thickness / 2, cell * 0.75) + 1e-6];
    const range = (values: number[], origin: number, count: number) => [
      Math.max(0, Math.floor((Math.min(...values) - origin) / cell) - 1),
      Math.min(count - 1, Math.ceil((Math.max(...values) - origin) / cell) + 1),
    ];
    const [c0, c1] = range(points.map((p) => p[0]), this.x0, this.columns);
    const [r0, r1] = range(points.map((p) => p[1]), this.z0, this.rows);
    for (let r = r0; r <= r1; r++) {
      const dz = this.z0 + (r + 0.5) * cell - strip.z;
      for (let c = c0; c <= c1; c++) {
        const dx = this.x0 + (c + 0.5) * cell - strip.x;
        if (Math.abs(dx * cos + dz * sin) <= halfLength && Math.abs(dz * cos - dx * sin) <= halfThickness) {
          this.solid[r * this.columns + c] = 1;
        }
      }
    }
  }

  at(index: number): Point {
    const c = index % this.columns;
    return [this.x0 + (c + 0.5) * this.cell, this.z0 + ((index - c) / this.columns + 0.5) * this.cell];
  }

  /** The cell at a spot, or null beyond the grid. */
  cellAt(x: number, z: number): number | null {
    const [c, r] = [Math.floor((x - this.x0) / this.cell), Math.floor((z - this.z0) / this.cell)];
    return c >= 0 && r >= 0 && c < this.columns && r < this.rows ? r * this.columns + c : null;
  }

  private free(index: number, outline?: Point[] | null): boolean {
    return !this.solid[index] && (!outline || insidePolygon(...this.at(index), outline));
  }

  /** The free cell nearest to a point, or null when there is none close by. */
  floorNear([x, z]: Point, outline?: Point[] | null): number | null {
    const [c, r] = [Math.floor((x - this.x0) / this.cell), Math.floor((z - this.z0) / this.cell)];
    const reach = Math.ceil(NEAR_LABEL / this.cell);
    let best: number | null = null;
    let distance = Infinity;
    for (let dr = -reach; dr <= reach; dr++) {
      for (let dc = -reach; dc <= reach; dc++) {
        const away = dr * dr + dc * dc;
        if (away >= distance || r + dr < 0 || r + dr >= this.rows || c + dc < 0 || c + dc >= this.columns) continue;
        const index = (r + dr) * this.columns + c + dc;
        if (!this.free(index, outline)) continue;
        best = index;
        distance = away;
      }
    }
    return best;
  }

  /** The free cells at most `reach` (m) from a point. */
  around([x, z]: Point, reach: number): number[] {
    const cells: number[] = [];
    const range = (at: number, origin: number, count: number) =>
      [Math.max(0, Math.floor((at - reach - origin) / this.cell)), Math.min(count - 1, Math.floor((at + reach - origin) / this.cell))];
    const [c0, c1] = range(x, this.x0, this.columns);
    const [r0, r1] = range(z, this.z0, this.rows);
    for (let r = r0; r <= r1; r++) {
      for (let index = r * this.columns + c0; index <= r * this.columns + c1; index++) {
        const [cx, cz] = this.at(index);
        if (!this.solid[index] && Math.hypot(cx - x, cz - z) <= reach) cells.push(index);
      }
    }
    return cells;
  }

  /** The floor that walls close in around a free cell, the same list for every cell in it. Null: outdoors. */
  space(cell: number): Int32Array | null {
    const { at, cells } = (this.pieces ??= this.divide());
    return cells[at[cell] - 1];
  }

  private divide(): NonNullable<FloorGrid["pieces"]> {
    const { solid, columns } = this;
    const at = new Int32Array(solid.length);
    const cells: (Int32Array | null)[] = [];
    /** The free cells, piece by piece. */
    const order = new Int32Array(solid.length);
    const steps = [-1, 1, -columns, columns];
    let count = 0;
    for (let start = 0; start < solid.length; start++) {
      if (solid[start] || at[start]) continue;
      const first = count;
      let outdoors = false;
      order[count++] = start;
      at[start] = cells.length + 1;
      for (let i = first; i < count; i++) {
        const c = order[i] % columns;
        outdoors ||= c === 0 || c === columns - 1 || order[i] < columns || order[i] >= solid.length - columns;
        for (const step of steps) {
          const next = order[i] + step;
          if (solid[next] !== 0 || at[next]) continue; // also beyond the grid
          at[next] = cells.length + 1;
          order[count++] = next;
        }
      }
      cells.push(outdoors ? null : order.subarray(first, count));
    }
    return { at, cells };
  }

  /** Every cell reachable from `start`, or null when that leads out of the building. */
  fill(start: number, outline?: Point[] | null): number[] | null {
    const seen = new Uint8Array(this.solid.length);
    const cells = [start];
    seen[start] = 1;
    for (let i = 0; i < cells.length; i++) {
      const index = cells[i];
      const c = index % this.columns;
      if (c === 0 || c === this.columns - 1 || index < this.columns || index >= this.solid.length - this.columns) return null;
      for (const next of [index - 1, index + 1, index - this.columns, index + this.columns]) {
        if (seen[next]) continue;
        seen[next] = 1;
        if (this.free(next, outline)) cells.push(next);
      }
    }
    return cells;
  }

  /** How far the cells reach along a direction (m), from their outer edges. */
  extent(cells: Iterable<number>, dir: number): [number, number] {
    const [cos, sin] = [Math.cos(dir), Math.sin(dir)];
    let lo = Infinity;
    let hi = -Infinity;
    for (const index of cells) {
      const [x, z] = this.at(index);
      const at = x * cos + z * sin;
      if (at < lo) lo = at;
      if (at > hi) hi = at;
    }
    return [lo - this.cell / 2, hi + this.cell / 2];
  }

  /** For each of `cells`, how far it is (in cells) to the nearest one that isn't among them; 0 for all others. */
  depth(cells: ArrayLike<number>): Float32Array {
    const { columns } = this;
    // Two sweeps, straight steps 1 and diagonal ones √2.
    const depth = new Float32Array(this.solid.length);
    const sorted = Int32Array.from(cells).sort();
    for (const index of sorted) depth[index] = Infinity;
    const relax = (index: number, step: number) => {
      const nearest = Math.min(
        depth[index + step] + 1,
        depth[index + step * columns] + 1,
        depth[index + step * columns - 1] + Math.SQRT2,
        depth[index + step * columns + 1] + Math.SQRT2,
      );
      if (nearest < depth[index]) depth[index] = nearest;
    };
    for (let i = 0; i < sorted.length; i++) relax(sorted[i], -1);
    for (let i = sorted.length - 1; i >= 0; i--) relax(sorted[i], 1);
    return depth;
  }

  /**
   * The spot among `cells` with the most free floor around it, at most `reach` from `label`. In a long room many
   * spots are equally good: the one in the middle of them wins.
   */
  clearing(cells: ArrayLike<number>, label: Point, reach: number, depth = this.depth(cells)): Pick<RoomSize, "spot" | "space"> {
    const { columns, cell } = this;
    const allowed = reach === Infinity ? Array.from(cells) : this.around(label, Math.max(reach, NEAR_LABEL)).filter((index) => depth[index]);
    const most = allowed.reduce((max, index) => Math.max(max, depth[index]), 0);
    const best = allowed.filter((index) => depth[index] >= most - 1);
    const mean = best.map((index) => this.at(index)).reduce((sum, p) => [sum[0] + p[0], sum[1] + p[1]], [0, 0]);
    const middle: Point = [mean[0] / best.length, mean[1] / best.length];
    let spot = best[0];
    let distance = Infinity;
    for (const index of best) {
      const [x, z] = this.at(index);
      const off = Math.hypot(x - middle[0], z - middle[1]);
      if (off < distance) {
        distance = off;
        spot = index;
      }
    }
    // Free floor on both sides of the spot: twice the shorter one.
    const run = (step: number) => {
      let n = 0;
      while (depth[spot + (n + 1) * step] > 0 && depth[spot - (n + 1) * step] > 0) n++;
      return (2 * n + 1) * cell;
    };
    return { spot: this.at(spot), space: { x: run(1), z: run(columns), around: 2 * depth[spot] * cell } };
  }
}
