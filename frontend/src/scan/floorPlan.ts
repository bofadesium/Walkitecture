/*
 * A floor plan from a scan of a home: the points of a Gaussian splat (or of a scanned mesh) in, a plan seen from above out.
 *
 * A scan comes in its own units and the right way up only by luck: RealityScan's COLMAP export, and the splat trained from it,
 * keep the cameras' coordinates. So the scan is first set straight:
 *  1. Up is the direction the points spread least in (a storey is wider than it is high), and the floor is below the ceiling
 *     because more of what is in a room stands on the floor than hangs from the ceiling.
 *  2. The floor and the ceiling are the two flat, crowded layers at the bottom and the top. Their distance is the room's height,
 *     which sets the scale: 2.5 m unless told otherwise.
 *  3. Walls are turned to run along the plan's sides: the turn at which the walls' points pile up in the fewest columns.
 * Then the points between knee and head height, where walls are and most furniture isn't, are counted in 5 cm cells. Crowded
 * cells are wall; the cells with floor under them are the rooms. Doors stay open: a door is lower than the slice's top.
 */

export type Vec3 = [number, number, number];

/** What a scan is read as: points (x, y, z after one another) and, for each, how solid it is (0 to 1). */
export interface Cloud {
  points: Float32Array;
  /** A splat's opacity; a mesh's points are all solid. */
  solid?: Float32Array;
}

export interface PlanOptions {
  /** The room's height, floor to ceiling, in meters. */
  roomHeight?: number;
  /** Turn the scan upside down: for when the floor was taken for the ceiling. */
  flip?: boolean;
  /** One cell of the plan, in meters. */
  cell?: number;
}

/** How the scan was set straight: what turns its points into meters above the floor and along the plan. */
export interface Frame {
  /** The scan's middle, in its own units. */
  center: Vec3;
  /** The plan's east, north and up, in the scan's own units, each one long. */
  east: Vec3;
  north: Vec3;
  up: Vec3;
  /** The floor and the ceiling, along up from the middle, in the scan's units. */
  floor: number;
  ceiling: number;
  /** Meters in one of the scan's units. */
  meters: number;
}

export interface FloorPlan {
  frame: Frame;
  /** One cell, in meters. */
  cell: number;
  /** Cells across and down. Row 0 is the north side. */
  width: number;
  height: number;
  /** The plan's west and north edges, in meters along east and north. */
  west: number;
  northEdge: number;
  /** 1 where there is wall (or something tall), row after row. */
  walls: Uint8Array;
  /** 1 where there is floor. */
  floor: Uint8Array;
  /** Points that were used, and how many were left out as faint. */
  used: number;
  faint: number;
}

const ROOM_HEIGHT = 2.5;
const CELL = 0.05;
const MOST_CELLS = 900;
const MOST_POINTS = 400_000;
/** The slice where walls are counted, as shares of the room's height: about 0.9 m to 1.85 m in a 2.5 m room. */
const SLICE = [0.36, 0.74] as const;
/** Splats fainter than this are mist, not surfaces. */
const FAINT = 0.25;

/** The plan of a scan. Throws when there are too few points to make one. */
export function floorPlan(cloud: Cloud, options: PlanOptions = {}): FloorPlan {
  const { points, faint } = solidPoints(cloud);
  if (points.length / 3 < 500) throw new Error("The scan has too few points to make a floor plan.");
  const frame = straighten(points, options);
  return planOf(points, frame, options.cell ?? CELL, faint);
}

/** The solid points, a few hundred thousand at most, spread evenly over the scan. */
function solidPoints({ points, solid }: Cloud) {
  const count = Math.floor(points.length / 3);
  let kept = 0;
  let faint = 0;
  for (let i = 0; i < count; i++) {
    if (solid && solid[i] < FAINT) faint++;
    else kept++;
  }
  const every = Math.max(1, Math.ceil(kept / MOST_POINTS));
  const out = new Float32Array(Math.ceil(kept / every) * 3);
  let n = 0;
  let seen = 0;
  for (let i = 0; i < count; i++) {
    if (solid && solid[i] < FAINT) continue;
    if (seen++ % every) continue;
    const x = points[i * 3];
    const y = points[i * 3 + 1];
    const z = points[i * 3 + 2];
    if (!Number.isFinite(x + y + z)) continue;
    out[n++] = x;
    out[n++] = y;
    out[n++] = z;
  }
  return { points: out.subarray(0, n), faint };
}

/** Up, the floor, the ceiling, the scale and the walls' direction. */
export function straighten(points: Float32Array, { roomHeight = ROOM_HEIGHT, flip = false }: PlanOptions = {}): Frame {
  const count = points.length / 3;
  const center: Vec3 = [0, 0, 0];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) center[k] += points[i * 3 + k] / count;
  const spread = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    const d = [0, 1, 2].map((k) => points[i * 3 + k] - center[k]);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) spread[a * 3 + b] += (d[a] * d[b]) / count;
  }
  const { vectors } = eigen(spread);
  let up = vectors[2];

  // Heights along up, and their two crowded layers.
  const heights = new Float32Array(count);
  const along = (v: Vec3, i: number) =>
    (points[i * 3] - center[0]) * v[0] + (points[i * 3 + 1] - center[1]) * v[1] + (points[i * 3 + 2] - center[2]) * v[2];
  for (let i = 0; i < count; i++) heights[i] = along(up, i);
  let low = quantile(heights, 0.01);
  let high = quantile(heights, 0.99);
  // More stands on the floor than hangs from the ceiling: the bottom half holds more of the points.
  let below = 0;
  const middle = (low + high) / 2;
  for (const h of heights) if (h < middle) below++;
  if ((below < count / 2) !== flip) {
    up = up.map((v) => -v) as Vec3;
    for (let i = 0; i < count; i++) heights[i] = -heights[i];
    [low, high] = [-high, -low];
  }
  const [floor, ceiling] = layers(heights, low, high);
  const meters = roomHeight / (ceiling - floor);

  // The walls' direction: in the slice, the turn at which the points fill the fewest rows and columns.
  const [first, second] = [vectors[0], vectors[1]].map((v) => flat(v, up));
  const slice: number[] = [];
  for (let i = 0; i < count; i++) {
    const share = (heights[i] - floor) / (ceiling - floor);
    if (share >= SLICE[0] && share <= SLICE[1]) slice.push(along(first, i), along(second, i));
  }
  const turn = wallTurn(slice, CELL / meters);
  const east = flat(add(scale(first, Math.cos(turn)), scale(second, Math.sin(turn))), up);
  const north = cross(up, east);
  return { center, east, north, up, floor, ceiling, meters };
}

/** The floor and the ceiling: the most crowded heights near the bottom and near the top. */
function layers(heights: Float32Array, low: number, high: number): [number, number] {
  const bins = 240;
  const span = high - low || 1;
  const counts = new Float64Array(bins);
  for (const h of heights) {
    const bin = Math.floor(((h - low) / span) * bins);
    if (bin >= 0 && bin < bins) counts[bin]++;
  }
  const peak = (from: number, to: number) => {
    let best = from;
    for (let b = from; b < to; b++) if (counts[b] > counts[best]) best = b;
    return low + ((best + 0.5) / bins) * span;
  };
  const floor = peak(0, Math.floor(bins * 0.4));
  const ceiling = peak(Math.ceil(bins * 0.6), bins);
  return ceiling - floor > span * 0.3 ? [floor, ceiling] : [low, high];
}

/** The turn (radians, 0 to 90°) at which points (pairs) line up in the fewest columns, both ways. */
export function wallTurn(pairs: ArrayLike<number>, bin: number): number {
  const count = pairs.length / 2;
  if (count < 50) return 0;
  const every = Math.max(1, Math.floor(count / 60_000));
  const score = (turn: number) => {
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const rows = new Map<number, number>();
    const columns = new Map<number, number>();
    for (let i = 0; i < count; i += every) {
      const a = pairs[i * 2];
      const b = pairs[i * 2 + 1];
      const x = Math.floor((a * c + b * s) / bin);
      const y = Math.floor((-a * s + b * c) / bin);
      columns.set(x, (columns.get(x) ?? 0) + 1);
      rows.set(y, (rows.get(y) ?? 0) + 1);
    }
    let sum = 0;
    for (const n of columns.values()) sum += n * n;
    for (const n of rows.values()) sum += n * n;
    return sum;
  };
  const degree = Math.PI / 180;
  let best = 0;
  let bestScore = -1;
  for (let d = 0; d < 90; d += 1) {
    const value = score(d * degree);
    if (value > bestScore) [best, bestScore] = [d * degree, value];
  }
  for (let d = -1; d <= 1; d += 0.125) {
    const value = score(best + d * degree);
    if (value > bestScore) [best, bestScore] = [best + d * degree, value];
  }
  return best;
}

/** Where a point of the scan is: meters along east and north, and above the floor. */
export function place(frame: Frame, x: number, y: number, z: number): Vec3 {
  const d: Vec3 = [x - frame.center[0], y - frame.center[1], z - frame.center[2]];
  const dot = (v: Vec3) => d[0] * v[0] + d[1] * v[1] + d[2] * v[2];
  return [dot(frame.east) * frame.meters, dot(frame.north) * frame.meters, (dot(frame.up) - frame.floor) * frame.meters];
}

function planOf(points: Float32Array, frame: Frame, cell: number, faint: number): FloorPlan {
  const count = points.length / 3;
  const roomHeight = (frame.ceiling - frame.floor) * frame.meters;
  const spots = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) spots.set(place(frame, points[i * 3], points[i * 3 + 1], points[i * 3 + 2]), i * 3);

  // The plan's edges: where nearly all the slice's points are, so that a few stray splats don't make it huge.
  const xs: number[] = [];
  const ys: number[] = [];
  const inSlice = (h: number) => h >= SLICE[0] * roomHeight && h <= SLICE[1] * roomHeight;
  const onFloor = (h: number) => h >= -0.06 * roomHeight && h <= 0.1 * roomHeight;
  for (let i = 0; i < count; i++) {
    const h = spots[i * 3 + 2];
    if (inSlice(h) || onFloor(h)) {
      xs.push(spots[i * 3]);
      ys.push(spots[i * 3 + 1]);
    }
  }
  if (xs.length < 100) throw new Error("No walls or floor were found in the scan.");
  const margin = 0.3;
  const west = quantile(xs, 0.003) - margin;
  const east = quantile(xs, 0.997) + margin;
  const south = quantile(ys, 0.003) - margin;
  const northEdge = quantile(ys, 0.997) + margin;
  cell = Math.max(cell, (east - west) / MOST_CELLS, (northEdge - south) / MOST_CELLS);
  const width = Math.ceil((east - west) / cell);
  const height = Math.ceil((northEdge - south) / cell);

  const wallCounts = new Uint32Array(width * height);
  const floorCounts = new Uint32Array(width * height);
  let used = 0;
  for (let i = 0; i < count; i++) {
    const column = Math.floor((spots[i * 3] - west) / cell);
    const row = Math.floor((northEdge - spots[i * 3 + 1]) / cell);
    if (column < 0 || row < 0 || column >= width || row >= height) continue;
    const h = spots[i * 3 + 2];
    if (inSlice(h)) wallCounts[row * width + column]++;
    else if (onFloor(h)) floorCounts[row * width + column]++;
    else continue;
    used++;
  }

  // Crowded cells are wall: a wall's cells are much fuller than ones that a few splats float through.
  const full = quantile(Array.from(wallCounts).filter((n) => n > 0), 0.9);
  const enough = Math.max(2, full * 0.15);
  let walls = Uint8Array.from(wallCounts, (n) => (n >= enough ? 1 : 0));
  walls = alone(walls, width, height);
  walls = shrink(grow(walls, width, height, 1), width, height, 1);

  let floor = Uint8Array.from(floorCounts, (n) => (n > 0 ? 1 : 0));
  floor = shrink(grow(floor, width, height, 3), width, height, 3);
  for (let i = 0; i < floor.length; i++) if (walls[i]) floor[i] = 0;

  return { frame, cell, width, height, west, northEdge, walls, floor, used, faint };
}

/** Cells that are on with fewer than two neighbours that are on go off: specks, not walls. */
function alone(mask: Uint8Array, width: number, height: number) {
  const out = new Uint8Array(mask);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      let near = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy];
          if ((dx || dy) && nx >= 0 && ny >= 0 && nx < width && ny < height) near += mask[ny * width + nx];
        }
      if (near < 2) out[y * width + x] = 0;
    }
  return out;
}

/** Each on cell turns on the cells within `by` of it (a square). */
function grow(mask: Uint8Array, width: number, height: number, by: number) {
  return sweep(mask, width, height, by, 1);
}

/** Each off cell turns off the cells within `by` of it. */
function shrink(mask: Uint8Array, width: number, height: number, by: number) {
  return sweep(mask, width, height, by, 0);
}

function sweep(mask: Uint8Array, width: number, height: number, by: number, value: 0 | 1) {
  // Rows, then columns: a square in two passes.
  const rows = new Uint8Array(mask);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] !== value) continue;
      for (let d = Math.max(0, x - by); d <= Math.min(width - 1, x + by); d++) rows[y * width + d] = value;
    }
  const out = new Uint8Array(rows);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (rows[y * width + x] !== value) continue;
      for (let d = Math.max(0, y - by); d <= Math.min(height - 1, y + by); d++) out[d * width + x] = value;
    }
  return out;
}

/** The floor's area in square meters. */
export function floorArea(plan: FloorPlan): number {
  let cells = 0;
  for (let i = 0; i < plan.floor.length; i++) cells += plan.floor[i] | plan.walls[i];
  return cells * plan.cell ** 2;
}

// ---- Small sums ------------------------------------------------------------------------------------------------------

export function quantile(values: ArrayLike<number>, share: number): number {
  const sorted = Float64Array.from(values as ArrayLike<number>).sort();
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(share * (sorted.length - 1))))];
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, by: number): Vec3 => [a[0] * by, a[1] * by, a[2] * by];
const dotOf = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(...a) || 1));
/** `v` laid flat on the floor, one long. */
const flat = (v: Vec3, up: Vec3) => unit(add(v, scale(up, -dotOf(v, up))));

/** The eigenvectors of a symmetric 3×3 matrix (row after row), largest eigenvalue first (Jacobi's method). */
export function eigen(matrix: number[]): { values: number[]; vectors: Vec3[] } {
  const a = [0, 1, 2].map((r) => [0, 1, 2].map((c) => matrix[r * 3 + c]));
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweepCount = 0; sweepCount < 50; sweepCount++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] ** 2;
    if (off < 1e-18) break;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-30) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const [akp, akq] = [a[k][p], a[k][q]];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const [apk, aqk] = [a[p][k], a[q][k]];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const [vkp, vkq] = [v[k][p], v[k][q]];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  const order = [0, 1, 2].sort((i, j) => a[j][j] - a[i][i]);
  return { values: order.map((i) => a[i][i]), vectors: order.map((i) => unit([v[0][i], v[1][i], v[2][i]])) };
}
