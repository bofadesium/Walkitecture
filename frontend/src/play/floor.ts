import { corners, FloorGrid, measureRooms, type Point, type RoomSize, type Strip, wallStrips } from "../viewer/roomSizes.ts";
import type { SceneResponse } from "../viewer/types";
import { NARROWEST_DOOR } from "./paths.ts";
import { footprint } from "./plans/build.ts";
import { pieceOf } from "./plans/catalogue.ts";
import { pieceSymbol, type Symbol } from "./plans/symbols.ts";

const CELL = 0.05; // m
/** A room its walls don't close in still counts as entered this close to its name (m). */
const NEAR_NAME = 1.5;
/** A closed-in piece of floor without a name counts as a space (a hallway) from this size (m²) and width (cells to both sides). */
const LEAST_SPACE = 0.5;
const LEAST_REACH = 3;
const SPOTS_EVERY = 0.25; // m
const DOORSTEP = 1.3; // m from the middle of a door to a spot in front of it

/** A door or a window as a plan shows it. */
export interface PlanOpening {
  id: string;
  type: "door" | "window";
  strip: Strip;
  /** The open leaf of a hinged door: hinge, end when closed, end when open. */
  leaf: { hinge: Point; closed: Point; open: Point; clockwise: boolean } | null;
}

/** A piece of furniture as a plan shows it, in the map's coordinates. */
export interface PlanPiece {
  id: string;
  symbol: Symbol;
  at: Point;
  /** Turned clockwise, from its front being down. */
  degrees: number;
}

/** The plan as line work. */
export interface PlanLines {
  readonly bounds: { x0: number; z0: number; x1: number; z1: number };
  readonly walls: Point[][];
  readonly openings: PlanOpening[];
  readonly furniture: PlanPiece[];
}

export function linesOf({ babylon: spec }: Pick<SceneResponse, "babylon">): PlanLines {
  const strips = wallStrips(spec);
  const walls = strips.length - spec.openings.length;
  return {
    bounds: { x0: spec.bounds.min[0], z0: spec.bounds.min[2], x1: spec.bounds.max[0], z1: spec.bounds.max[2] },
    walls: strips.slice(0, walls).map(ring),
    openings: spec.openings.map((opening, i) => ({
      id: opening.id,
      type: opening.type as "door" | "window",
      strip: strips[walls + i],
      leaf: opening.leaf ? leafOf(opening.leaf) : null,
    })),
    furniture: spec.furniture.map(({ id, model, footprintCenter: [x, , z], footprint: [width, depth], facing }) => {
      const piece = pieceOf({ model });
      const front = piece?.corner ? [-facing[0], -facing[1]] : facing;
      return { id, symbol: pieceSymbol(piece?.id, width, depth), at: toMap([x, z]), degrees: (Math.atan2(-front[0], -front[1]) * 180) / Math.PI };
    }),
  };
}

/** Which room every spot of the floor belongs to, and the plan as line work, for the map that fills in as you walk. */
export class Floor implements PlanLines {
  /** Rooms with a name of their own (a name written twice in one space counts once). */
  readonly rooms: RoomSize[];
  /** Everything there is to walk into: the rooms' ids, then those of hallways and the like without a name. */
  readonly spaces: string[];
  readonly bounds: PlanLines["bounds"];
  readonly walls: PlanLines["walls"];
  readonly openings: PlanLines["openings"];
  readonly furniture: PlanLines["furniture"];
  private readonly grid: FloorGrid;
  /** Per cell: the space's place in `spaces` plus one, or 0. */
  private readonly owner: Uint8Array;
  /** Per cell: 1 where the open ground around the building reaches. */
  private readonly outdoors: Uint8Array;
  /** Per cell: 1 where furniture stands. */
  private readonly covered: Uint8Array;
  private readonly shapes = new Map<string, string>();

  constructor({ model, babylon: spec }: SceneResponse, rooms = measureRooms({ model, babylon: spec } as SceneResponse)) {
    this.rooms = rooms.filter((room) => !room.repeated);
    this.grid = new FloorGrid(wallStrips(spec), spec.bounds, CELL);
    this.spaces = this.rooms.map((room) => room.id);
    this.owner = this.share(model);
    this.outdoors = new Uint8Array(this.owner.length);
    this.findHallways();
    this.covered = new FloorGrid(spec.furniture.map(footprint), spec.bounds, CELL).solid;
    ({ bounds: this.bounds, walls: this.walls, openings: this.openings, furniture: this.furniture } = linesOf({ babylon: spec }));
  }

  /** Gives every cell to the room whose name you reach first from there without passing a wall, a door or a window. */
  private share(model: SceneResponse["model"]): Uint8Array {
    const { grid } = this;
    const owner = new Uint8Array(grid.solid.length);
    const outlines = new Map((model.rooms ?? []).map((room) => [room.id, room.polygon as Point[] | null | undefined]));
    const queue: number[] = [];
    this.rooms.forEach((room, i) => {
      const outline = outlines.get(room.id);
      const start = grid.floorNear(room.label, outline);
      if (start === null || grid.fill(start) === null) return; // not closed in: see `roomAt`
      for (const cell of outline ? (grid.fill(start, outline) ?? []) : [start]) {
        if (owner[cell]) continue;
        owner[cell] = i + 1;
        queue.push(cell);
      }
    });
    for (let i = 0; i < queue.length; i++) {
      const cell = queue[i];
      for (const next of [cell - 1, cell + 1, cell - grid.columns, cell + grid.columns]) {
        if (owner[next] || grid.solid[next]) continue;
        owner[next] = owner[cell];
        queue.push(next);
      }
    }
    return owner;
  }

  /** Tells the open ground around the building from closed-in floor that no name belongs to: hallways, cupboards. */
  private findHallways(): void {
    const { grid, owner, outdoors, spaces } = this;
    const seen = new Uint8Array(owner.length);
    const flood = (start: number): number[] => {
      const cells = [start];
      seen[start] = 1;
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const c = cell % grid.columns;
        for (const next of [c > 0 ? cell - 1 : -1, c < grid.columns - 1 ? cell + 1 : -1, cell - grid.columns, cell + grid.columns]) {
          if (next < 0 || next >= owner.length || seen[next] || owner[next] || grid.solid[next]) continue;
          seen[next] = 1;
          cells.push(next);
        }
      }
      return cells;
    };
    // The grid's edge is open ground, all the way around.
    for (const cell of flood(0)) outdoors[cell] = 1;
    for (let start = 0; start < owner.length; start++) {
      if (seen[start] || owner[start] || grid.solid[start]) continue;
      const cells = flood(start);
      if (cells.length * grid.cell ** 2 < LEAST_SPACE) continue;
      const here = new Set(cells);
      const sides = [-LEAST_REACH, LEAST_REACH];
      if (!cells.some((cell) => sides.every((up) => sides.every((along) => here.has(cell + up * grid.columns + along))))) continue; // a crack
      spaces.push(`hallway_${spaces.length - this.rooms.length + 1}`);
      for (const cell of cells) owner[cell] = spaces.length;
    }
  }

  room(id: string): RoomSize | undefined {
    return this.rooms.find((room) => room.id === id);
  }

  /** The middle of the largest patch of free floor in a room, and its size: a name there doesn't cover any furniture. */
  clearing(room: RoomSize): Pick<RoomSize, "spot" | "space"> {
    const wanted = this.spaces.indexOf(room.id) + 1;
    const free: number[] = [];
    if (wanted) this.owner.forEach((owner, cell) => owner === wanted && !this.covered[cell] && free.push(cell));
    return free.length ? this.grid.clearing(free, room.spot, Infinity) : room;
  }

  /** Spots all over a space, SPOTS_EVERY apart. */
  spotsIn(space: string): Point[] {
    const { grid, owner } = this;
    const wanted = this.spaces.indexOf(space) + 1;
    const every = Math.round(SPOTS_EVERY / CELL);
    const spots: Point[] = [];
    for (let r = 0; wanted && r < grid.rows; r += every) {
      for (let c = 0; c < grid.columns; c += every) if (owner[r * grid.columns + c] === wanted) spots.push(grid.at(r * grid.columns + c));
    }
    return spots;
  }

  /** How much floor a space has, furniture included (m²). */
  area(space: string): number {
    const wanted = this.spaces.indexOf(space) + 1;
    return wanted ? this.owner.reduce((cells, owner) => (owner === wanted ? cells + 1 : cells), 0) * CELL ** 2 : 0;
  }

  /** Whether there is no wall, door or window between two spots. */
  sees([x, z]: Point, [tx, tz]: Point): boolean {
    const steps = Math.ceil(Math.hypot(tx - x, tz - z) / CELL);
    for (let i = 1; i < steps; i++) {
      const cell = this.grid.cellAt(x + ((tx - x) * i) / steps, z + ((tz - z) * i) / steps);
      if (cell === null || this.grid.solid[cell]) return false;
    }
    return true;
  }

  /** Some spot inside a space, or null when its walls don't close it in. */
  somewhereIn(space: string): Point | null {
    const cell = this.owner.indexOf(this.spaces.indexOf(space) + 1);
    return cell < 0 ? null : this.grid.at(cell);
  }

  /** The space (its id) at a spot of the scene, or null outdoors and in doorways. */
  spaceAt(x: number, z: number): string | null {
    const cell = this.grid.cellAt(x, z);
    if (cell !== null && this.owner[cell]) return this.spaces[this.owner[cell] - 1];
    return this.rooms.find((room) => room.length === null && Math.hypot(room.spot[0] - x, room.spot[1] - z) < NEAR_NAME)?.id ?? null;
  }

  /** The room at a spot of the scene, or null (outdoors, in a doorway, or in a hallway without a name). */
  roomAt(x: number, z: number): RoomSize | null {
    const space = this.spaceAt(x, z);
    return this.rooms.find((room) => room.id === space) ?? null;
  }

  /** Whether a spot is on the open ground around the building. */
  isOutside(x: number, z: number): boolean {
    const cell = this.grid.cellAt(x, z);
    return cell === null || !!this.outdoors[cell];
  }

  /** A space's floor as SVG path data, in the map's coordinates (see `toMap`). */
  shape(id: string): string {
    let path = this.shapes.get(id);
    if (path === undefined) {
      path = this.trace(this.spaces.indexOf(id) + 1);
      this.shapes.set(id, path);
    }
    return path;
  }

  /** The cells of one owner as rectangles: runs of cells, merged with the same run in the rows above. */
  private trace(wanted: number): string {
    const { columns, rows, x0, z0, cell } = this.grid;
    if (!wanted) return "";
    const parts: string[] = [];
    let open = new Map<number, { from: number; to: number; row: number }>();
    const close = ({ from, to, row }: { from: number; to: number; row: number }, end: number) => {
      const [x, y] = toMap([x0 + from * cell, z0 + end * cell]);
      parts.push(`M${round(x)} ${round(y)}h${round((to - from) * cell)}v${round((end - row) * cell)}h${round((from - to) * cell)}z`);
    };
    for (let row = 0; row <= rows; row++) {
      const now = new Map<number, { from: number; to: number; row: number }>();
      for (let c = 0; row < rows && c < columns; c++) {
        if (this.owner[row * columns + c] !== wanted) continue;
        const from = c;
        while (c < columns && this.owner[row * columns + c] === wanted) c++;
        const key = from * columns + c;
        now.set(key, open.get(key) ?? { from, to: c, row });
      }
      for (const [key, run] of open) if (!now.has(key)) close(run, row);
      open = now;
    }
    return parts.join("");
  }
}

/** The spots on both sides of an opening, `away` from its middle (m). */
export function sidesOf({ strip: { x, z, angle } }: PlanOpening, away: number): [Point, Point] {
  const [nx, nz] = [-Math.sin(angle) * away, Math.cos(angle) * away];
  return [[x + nx, z + nz], [x - nx, z - nz]];
}

/** The spots right outside the building's doors. */
export function doorsteps(floor: Floor): Point[] {
  return floor.openings.flatMap((opening) => {
    if (opening.type !== "door" || opening.strip.length < NARROWEST_DOOR) return [];
    const [a, b] = sidesOf(opening, DOORSTEP);
    const [outA, outB] = [floor.isOutside(...a), floor.isOutside(...b)];
    return outA === outB ? [] : [outA ? a : b];
  });
}

/** Scene (x, z) to the map's coordinates: meters, with north (+z) up as in the view from above. */
export function toMap([x, z]: Point): Point {
  return [x, -z];
}

/** Points as SVG path data in the map's coordinates. */
export function mapPath(points: Point[], closed = false): string {
  return points.map((point, i) => `${i ? "L" : "M"}${toMap(point).map(round).join(" ")}`).join("") + (closed ? "Z" : "");
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** A strip's corners in order around it. */
export function ring(strip: Strip): Point[] {
  const [a, b, c, d] = corners(strip);
  return [a, b, d, c];
}

type Leaf = NonNullable<SceneResponse["babylon"]["openings"][number]["leaf"]>;

function leafOf({ hinge, rotationY, swing, size }: Leaf): PlanOpening["leaf"] {
  const [x, , z] = hinge;
  // Babylon's rotation.y turns local +x to (cos, -sin) in (x, z).
  const end = (turn: number): Point => [x + Math.cos(turn) * size[0], z - Math.sin(turn) * size[0]];
  return { hinge: [x, z], closed: end(rotationY), open: end(rotationY + swing), clockwise: swing > 0 };
}
