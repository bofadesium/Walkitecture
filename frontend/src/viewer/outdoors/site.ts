import { type Material, Mesh, type Scene, type TransformNode, VertexData } from "@babylonjs/core";
import { Builder, type Point, type Tint } from "./geometry";
import type { GroundMap } from "./groundMap";
import type { Lot, Rect } from "./lot";
import type { Surface } from "./materials";

/** The lawn's height in the scene (m): just under the house's floors (top at 0), so those always win. */
export const LAWN_Y = -0.02;
/** The ground reaches this far from the middle of the lot (m); the photo takes over there. */
const FAR = 600;
/** Edges of paving less than this apart (m) become one: a sliver of ground between them can't be drawn cleanly far away. */
const THINNEST = 0.12;
/** Meters one repeat of a surface's picture covers. */
const TILE: Record<Surface, number> = { turf: 2.1, asphalt: 3, concrete: 2.5, gravel: 2 };

interface Paved {
  area: Rect;
  surface: Surface;
  y: number;
  tint: Tint;
}

/** Everything that is being put on and around a lot: solid things, the ground's surfaces, shadows and trunks. */
export class Site {
  readonly builder = new Builder();
  /** Tree trunks on the lot itself, which the walker bumps into. */
  readonly trunks: { x: number; z: number; radius: number }[] = [];
  /** Where the neighbors' garages open, and which way along z their drives run to the street. */
  readonly drives: { x: number; z: number; width: number; toward: 1 | -1 }[] = [];
  private readonly paved: Paved[] = [];

  constructor(
    readonly lot: Lot,
    readonly map: GroundMap,
  ) {}

  /** Front and back property lines (z) and the half width, for laying things out. */
  get front(): number {
    return -this.lot.depth / 2;
  }

  get back(): number {
    return this.lot.depth / 2;
  }

  get side(): number {
    return this.lot.width / 2;
  }

  /** Covers an area with something other than grass. Later areas win over earlier ones. */
  pave(area: Rect, surface: Surface, tint: Tint, y = LAWN_Y): void {
    this.paved.push({ area, surface, y, tint });
    this.map.lawn(area, 0);
  }

  /** Areas without grass, for skipping patches of blades. */
  get bare(): Rect[] {
    return [this.lot.house, ...this.paved.map(({ area }) => area)];
  }

  /**
   * The ground as flat pieces that share their corners: every edge of a paved area cuts it, so surfaces meet in sharp
   * lines without overlapping (which would flicker) or gaps.
   */
  buildGround(scene: Scene, parent: TransformNode, materialOf: (surface: Surface) => Material): Mesh[] {
    const away = ({ area: a }: Paved) => Math.hypot(Math.max(a.x0, -a.x1, 0), Math.max(a.z0, -a.z1, 0));
    const nearestFirst = [...this.paved].sort((a, b) => away(a) - away(b));
    const cuts = (lines: number[]) => {
      // What lies nearest to the house keeps its exact place; edges farther away give way.
      const kept = [-FAR, FAR];
      for (const line of lines) if (Math.abs(line) < FAR && kept.every((other) => Math.abs(other - line) >= THINNEST)) kept.push(line);
      return kept.sort((a, b) => a - b);
    };
    const xs = cuts(nearestFirst.flatMap(({ area }) => [area.x0, area.x1]));
    const zs = cuts(nearestFirst.flatMap(({ area }) => [area.z0, area.z1]));
    const pieces = new Map<Surface, { positions: number[]; uvs: number[]; colors: number[]; indices: number[] }>();
    const turf: Paved = { area: { x0: 0, x1: 0, z0: 0, z1: 0 }, surface: "turf", y: LAWN_Y, tint: [1, 1, 1] };
    const latestFirst = [...this.paved].reverse();
    for (let i = 0; i < xs.length - 1; i++) {
      for (let j = 0; j < zs.length - 1; j++) {
        const [x0, x1, z0, z1] = [xs[i], xs[i + 1], zs[j], zs[j + 1]];
        const [x, z] = [(x0 + x1) / 2, (z0 + z1) / 2];
        const on = latestFirst.find(({ area: a }) => x > a.x0 && x < a.x1 && z > a.z0 && z < a.z1) ?? turf;
        let piece = pieces.get(on.surface);
        if (!piece) pieces.set(on.surface, (piece = { positions: [], uvs: [], colors: [], indices: [] }));
        const first = piece.positions.length / 3;
        for (const [px, pz] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) {
          piece.positions.push(px, on.y, pz);
          // Paving starts at its own corner, so the joints between its slabs do too.
          const [u, v] = [px - on.area.x0, pz - on.area.z0];
          piece.uvs.push(u / TILE[on.surface], v / TILE[on.surface]);
          piece.colors.push(...on.tint, 1);
        }
        piece.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
      }
    }
    return [...pieces].map(([surface, piece]) => {
      const data = new VertexData();
      data.positions = new Float32Array(piece.positions);
      data.uvs = new Float32Array(piece.uvs);
      data.colors = new Float32Array(piece.colors);
      data.indices = new Uint32Array(piece.indices);
      const mesh = new Mesh(`outdoors:ground:${surface}`, scene);
      data.applyToMesh(mesh);
      mesh.parent = parent;
      mesh.material = materialOf(surface);
      return mesh;
    });
  }

  /** The shadow and the soft darkening at the foot of an upright box on the ground. */
  boxShadow(area: Rect, height: number, y = 0): void {
    const corners: [number, number][] = [[area.x0, area.z0], [area.x1, area.z0], [area.x1, area.z1], [area.x0, area.z1]];
    this.map.shadow(corners.flatMap(([x, z]): Point[] => [[x, y, z], [x, height, z]]));
    if (y === 0) this.map.contact(corners);
  }
}
