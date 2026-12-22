import { type Material, Mesh, type Scene, type TransformNode, VertexData } from "@babylonjs/core";

export type Point = [number, number, number];
/** A color in linear light (1 = white paper). */
export type Tint = [number, number, number];

/** The materials of outdoors/materials.ts that solid things are made of. */
export type Finish = "plain" | "boards" | "siding" | "metal" | "shingles" | "concrete" | "bark" | "leaves" | "glass";

/** Meters one repeat of a material's picture covers. */
const TILE: Record<Finish, number> = {
  plain: 1,
  boards: 1,
  siding: 1.2,
  metal: 2,
  shingles: 2.4,
  concrete: 2.5,
  bark: 1.2,
  leaves: 1,
  glass: 1,
};

/** Where the gaps between the boards are across the picture of boards. */
const BOARD_GAPS = [0.002, 0.123, 0.242, 0.349, 0.458, 0.56, 0.663, 0.775, 0.883, 0.999];

/** Where one of its boards starts and ends across that picture, for `which` from 0 up. */
export function oneBoard(which: number): [number, number] {
  const i = which % (BOARD_GAPS.length - 1);
  return [BOARD_GAPS[i] + 0.01, BOARD_GAPS[i + 1] - 0.01];
}

/** Where a thing stands on the lot and around it: its own axes turned by `yaw`, its origin at (x, y, z). */
export interface Spot {
  x: number;
  z: number;
  y?: number;
  yaw?: number;
}

export interface FaceOptions {
  /** Picture coordinates per corner; default: the picture laid on the face at its real size, upright. */
  uv?: [number, number][];
  /** How much of the sky each corner sees, 0 to 1 (under eaves, near the ground, inside a tree crown: less). */
  open?: number | number[];
  /** Normals for the lighting, instead of the face's own. */
  normals?: Point[];
}

/** Repeatable random numbers from 0 to 1 (mulberry32): the neighborhood looks the same on every visit. */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** An sRGB color such as "#8a6a4a" as a tint. */
export function tint(hex: string): Tint {
  const channel = (at: number) => (parseInt(hex.slice(at, at + 2), 16) / 255) ** 2;
  return [channel(1), channel(3), channel(5)];
}

export const scaled = (color: Tint, by: number): Tint => [color[0] * by, color[1] * by, color[2] * by];

export const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const plus = (a: Point, b: Point, times = 1): Point => [a[0] + b[0] * times, a[1] + b[1] * times, a[2] + b[2] * times];
export const cross = (a: Point, b: Point): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function unit(a: Point): Point {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}

class Batch {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];
}

/**
 * Collects the faces of everything around the house and turns them into a handful of meshes: one per material and
 * quarter of the view, so a whole neighborhood costs few draw calls and the quarters behind you are skipped.
 */
export class Builder {
  private readonly batches = new Map<string, Batch>();
  private spot: Required<Spot> = { x: 0, y: 0, z: 0, yaw: 0 };
  private cos = 1;
  private sin = 0;
  private quarter = 0;

  /** Faces are given in this thing's own coordinates from now on. */
  at(spot: Spot): this {
    this.spot = { x: spot.x, y: spot.y ?? 0, z: spot.z, yaw: spot.yaw ?? 0 };
    this.cos = Math.cos(this.spot.yaw);
    this.sin = Math.sin(this.spot.yaw);
    this.quarter = Math.floor((Math.atan2(spot.x, spot.z) / (Math.PI * 2) + 1.125) * 4) % 4;
    return this;
  }

  /** A thing's own point on the lot. */
  place([x, y, z]: Point): Point {
    return [this.spot.x + x * this.cos + z * this.sin, this.spot.y + y, this.spot.z - x * this.sin + z * this.cos];
  }

  private turn([x, y, z]: Point): Point {
    return [x * this.cos + z * this.sin, y, -x * this.sin + z * this.cos];
  }

  private batch(finish: Finish): Batch {
    const key = `${finish}:${this.quarter}`;
    let batch = this.batches.get(key);
    if (!batch) this.batches.set(key, (batch = new Batch()));
    return batch;
  }

  /** A flat convex face; corners run counterclockwise as seen from outside. */
  face(finish: Finish, corners: Point[], color: Tint, { uv, open = 1, normals }: FaceOptions = {}): void {
    const normal = unit(cross(minus(corners[2], corners[0]), minus(corners[1], corners[0])));
    // Picture axes on the face: across (level) and up (up the wall or the roof slope).
    const across: Point = Math.abs(normal[1]) > 0.98 ? [1, 0, 0] : unit(cross([0, 1, 0], normal));
    const up = cross(normal, across);
    const batch = this.batch(finish);
    const first = batch.positions.length / 3;
    corners.forEach((corner, i) => {
      batch.positions.push(...this.place(corner));
      batch.normals.push(...this.turn(normals ? normals[i] : normal));
      const [u, v] = uv ? uv[i] : [-dot(corner, across) / TILE[finish], dot(corner, up) / TILE[finish]];
      batch.uvs.push(u, v);
      batch.colors.push(...color, typeof open === "number" ? open : open[i]);
      if (i > 1) batch.indices.push(first, first + i - 1, first + i);
    });
  }

  /** An upright box: `size` and the middle of its bottom, without the faces you never see. */
  box(
    finish: Finish,
    [x, y, z]: Point,
    [width, height, depth]: Point,
    color: Tint,
    { open = 1, bottom = false, top = true }: { open?: number; bottom?: boolean; top?: boolean } = {},
  ): void {
    const [x0, x1, y0, y1, z0, z1] = [x - width / 2, x + width / 2, y, y + height, z - depth / 2, z + depth / 2];
    const side = (corners: Point[]) => this.face(finish, corners, color, { open });
    side([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]]);
    side([[x1, y0, z1], [x0, y0, z1], [x0, y1, z1], [x1, y1, z1]]);
    side([[x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1]]);
    side([[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]]);
    if (top) side([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]);
    if (bottom) side([[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]]);
  }

  /** A straight beam from one point to another with a square-ish cut: posts, rails, braces, wires. */
  beam(finish: Finish, from: Point, to: Point, width: number, height: number, color: Tint, open = 1): void {
    const along = minus(to, from);
    const length = Math.hypot(...along);
    const ahead = unit(along);
    const right = unit(Math.abs(ahead[1]) > 0.98 ? [1, 0, 0] : cross([0, 1, 0], ahead));
    const up = cross(ahead, right);
    const corner = (end: Point, r: number, u: number) => plus(plus(end, right, (r * width) / 2), up, (u * height) / 2);
    const ring: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    // Wood grain runs along the beam: every side of a wooden one shows one board of the picture, each beam others.
    const some = Math.abs(Math.floor((from[0] + to[0]) * 7.3 + (from[1] + to[1]) * 31.7 + (from[2] + to[2]) * 13.1));
    const start = (some % 16) / 16;
    ring.forEach(([r, u], i) => {
      const [r2, u2] = ring[(i + 1) % 4];
      const [a, b] = finish === "boards" ? oneBoard(some + i) : [0, (i % 2 ? height : width) / TILE[finish]];
      const end = start + length / TILE[finish];
      this.face(finish, [corner(from, r2, u2), corner(from, r, u), corner(to, r, u), corner(to, r2, u2)], color, {
        uv: [[b, start], [a, start], [a, end], [b, end]],
        open,
      });
    });
    this.face(finish, ring.map(([r, u]) => corner(from, r, u)), color, { open });
    this.face(finish, [...ring].reverse().map(([r, u]) => corner(to, r, u)), color, { open });
  }

  /** A round, tapering limb through `points` (tree trunks and branches, poles), smooth-shaded. */
  limb(finish: Finish, points: Point[], radii: number[], sides: number, color: Tint, open: number | number[] = 1): void {
    const rings = points.map((point, i) => {
      const ahead = unit(minus(points[Math.min(i + 1, points.length - 1)], points[Math.max(i - 1, 0)]));
      const right = unit(cross(Math.abs(ahead[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], ahead));
      const up = cross(ahead, right);
      return Array.from({ length: sides + 1 }, (_, k) => {
        const angle = (k / sides) * Math.PI * 2;
        const out = plus([right[0] * Math.cos(angle), right[1] * Math.cos(angle), right[2] * Math.cos(angle)], up, Math.sin(angle));
        return { at: plus(point, out, radii[i]), out };
      });
    });
    let v = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const v2 = v + Math.hypot(...minus(points[i + 1], points[i])) / TILE[finish];
      const around = Math.max(1, Math.round((2 * Math.PI * radii[0]) / TILE[finish]));
      const [below, above] = typeof open === "number" ? [open, open] : [open[i], open[i + 1]];
      for (let k = 0; k < sides; k++) {
        const corners = [rings[i][k + 1], rings[i][k], rings[i + 1][k], rings[i + 1][k + 1]];
        const [u, u2] = [(k / sides) * around, ((k + 1) / sides) * around];
        this.face(finish, corners.map((corner) => corner.at), color, {
          normals: corners.map((corner) => corner.out),
          uv: [[u2, v], [u, v], [u, v2], [u2, v2]],
          open: [below, below, above, above],
        });
      }
      v = v2;
    }
  }

  /** Turns everything collected into meshes under `parent`. */
  build(scene: Scene, parent: TransformNode, materialOf: (finish: Finish) => Material): Mesh[] {
    const meshes: Mesh[] = [];
    for (const [key, batch] of this.batches) {
      const data = new VertexData();
      data.positions = new Float32Array(batch.positions);
      data.normals = new Float32Array(batch.normals);
      data.uvs = new Float32Array(batch.uvs);
      data.colors = new Float32Array(batch.colors);
      data.indices = new Uint32Array(batch.indices);
      const mesh = new Mesh(`outdoors:${key}`, scene);
      data.applyToMesh(mesh);
      mesh.material = materialOf(key.split(":")[0] as Finish);
      mesh.parent = parent;
      meshes.push(mesh);
    }
    return meshes;
  }
}
