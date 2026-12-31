import { FloorGrid, type Point, type RoomSize, type Strip, wallStrips } from "./roomSizes.ts";
import { leavesOf, type SceneResponse } from "./types.ts";

type Spec = SceneResponse["babylon"];
type Vector = readonly [number, number, number];

/** How the plan is seen: for a spot of the picture (CSS px), a point its line of sight goes through and the way it goes. */
export interface Sight {
  width: number;
  height: number;
  line(x: number, y: number): { from: Vector; along: Vector };
}

export interface NameSpot {
  /** Middle of the name in the picture (CSS px), and the spot on the floor that is seen there. */
  at: Point;
  floor: Point;
  /** How much of the name lies on furniture, doors and walls: 0 (free floor) to 1. */
  covers: number;
}

const CELL = 0.1; // m
/** The picture is looked at in squares of this size (CSS px), larger ones on very large screens. */
const SQUARE = 6;
const MOST_SQUARES = 30_000;
/** How bad it is to cover something, against free floor. */
const BAD = { furniture: 1, swing: 0.9, wall: 0.7, elsewhere: 4 };
/** The floor in front of a door is no place for a name either: there it reads as the door's. m from the doorway and
 * beside it, and px as DETOUR. */
const DOORSTEP = { reach: 1.1, beside: 0.5, detour: 2 };
/** A name goes this much farther (px) from where it would like to be, for each hundredth of it that covers something. */
const DETOUR = 14;
const SEEN_AT = 0.6; // m: about how high furniture is
const NO_WALLS = 1.5; // m around the name of a room that no walls close in
const NEAR_NAME = 0.9; // m from where the drawing has it: names in one space without walls between them

/** Where the rooms' names go on the plan seen from above: on free floor, so that the furniture and the doors stay visible. */
export class NameSpots {
  private readonly rooms: readonly RoomSize[];
  private readonly floor: FloorGrid;
  private readonly walls: Uint8Array;
  private readonly furniture: Uint8Array;
  private readonly swings: Uint8Array;
  private readonly doorsteps: Uint8Array;
  /** Per cell of the floor: the room's place in `rooms` plus one, or 0. */
  private readonly owner: Uint16Array;
  private readonly wallHeight: number;

  constructor(rooms: readonly RoomSize[], spec: Spec) {
    this.rooms = rooms;
    const strips = wallStrips(spec);
    const grid = new FloorGrid(strips, spec.bounds, CELL);
    this.floor = grid;
    this.wallHeight = spec.wallHeight;
    // Doors and windows end below the wall tops: from above, only walls are solid.
    this.walls = new FloorGrid(strips.slice(0, strips.length - spec.openings.length), spec.bounds, CELL).solid;
    this.furniture = new FloorGrid(spec.furniture.map(standsOn), spec.bounds, CELL).solid;
    const leaves = spec.openings.flatMap(leavesOf);
    this.swings = Uint8Array.from(grid.solid, (_, cell) => (isSwept(grid.at(cell), leaves) ? 1 : 0));
    this.doorsteps = new FloorGrid(spec.openings.filter(({ type }) => type === "door").map(inFrontOf), spec.bounds, CELL).solid;
    this.owner = new Uint16Array(grid.solid.length);
    // Rooms that end where the drawing says come last: what is open to them isn't theirs, but what is in them is.
    for (const room of [...rooms].sort((a, b) => Number(!!a.outline) - Number(!!b.outline))) {
      if (room.repeated) continue;
      const own = rooms.indexOf(room) + 1;
      const start = grid.floorNear(room.spot, room.outline);
      const cells = (start !== null && (room.outline ? grid.fill(start, room.outline) : grid.space(start))) || grid.around(room.spot, NO_WALLS);
      for (const cell of cells) {
        if (room.outline || !room.openTo.length || !this.owner[cell]) this.owner[cell] = own;
        else if (nearer(room, rooms[this.owner[cell] - 1], grid.at(cell))) this.owner[cell] = own;
      }
    }
  }

  /** Looks at the plan the way it is seen now: `find` works on that until the next look. */
  look({ width, height, line }: Sight): Picture {
    const size = Math.max(SQUARE, Math.sqrt((width * height) / MOST_SQUARES));
    const [columns, rows] = [Math.floor(width / size), Math.floor(height / size)];
    const owner = new Uint16Array(columns * rows);
    const bad = new Float32Array(columns * rows);
    const steps = new Uint8Array(columns * rows);
    const { floor, walls, furniture, swings, doorsteps } = this;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const { from, along } = line((c + 0.5) * size, (r + 0.5) * size);
        const cellAt = (up: number) => floor.cellAt(from[0] + (along[0] * (up - from[1])) / along[1], from[2] + (along[2] * (up - from[1])) / along[1]);
        const [below, middle, top] = [cellAt(0), cellAt(SEEN_AT), cellAt(this.wallHeight)];
        const square = r * columns + c;
        // Between the walls one sees the room that is under the wall tops there: its floor, or the inside of its walls.
        const room = top === null ? 0 : this.owner[top];
        const inRoom = (cell: number | null): cell is number => cell !== null && !!room && this.owner[cell] === room;
        owner[square] = room;
        steps[square] = inRoom(below) ? doorsteps[below] : 0;
        bad[square] =
          top !== null && swings[top] ? BAD.swing
          : top !== null && walls[top] ? BAD.wall
          : inRoom(middle) && furniture[middle] ? BAD.furniture
          : 0;
      }
    }
    return new Picture(this.rooms, { width, height, line }, size, columns, rows, owner, bad, steps);
  }
}

/** The plan as it is seen, in squares: which room each one shows, and how bad it is to write over it. */
class Picture {
  private readonly sight: Sight;
  private readonly size: number;
  private readonly areas = new Map<string, { c0: number; r0: number; columns: number; rows: number; cost: Sums; steps: Sums }>();

  constructor(rooms: readonly RoomSize[], sight: Sight, size: number, columns: number, rows: number, owner: Uint16Array, bad: Float32Array, steps: Uint8Array) {
    this.sight = sight;
    this.size = size;
    const boxes = rooms.map(() => [Infinity, Infinity, -1, -1]);
    owner.forEach((room, square) => {
      if (!room) return;
      const box = boxes[room - 1];
      const c = square % columns;
      const r = (square - c) / columns;
      [box[0], box[1], box[2], box[3]] = [Math.min(box[0], c), Math.min(box[1], r), Math.max(box[2], c), Math.max(box[3], r)];
    });
    boxes.forEach(([c0, r0, c1, r1], i) => {
      if (c1 < 0) return;
      // Names may reach over the walls around their room, if there is no better place.
      [c0, r0, c1, r1] = [Math.max(0, c0 - 6), Math.max(0, r0 - 3), Math.min(columns - 1, c1 + 6), Math.min(rows - 1, r1 + 3)];
      const [w, h] = [c1 - c0 + 1, r1 - r0 + 1];
      const squareAt = (c: number, r: number) => (r0 + r) * columns + c0 + c;
      const cost = new Sums(w, h, (c, r) => bad[squareAt(c, r)] || (owner[squareAt(c, r)] === i + 1 ? 0 : BAD.elsewhere));
      this.areas.set(rooms[i].id, { c0, r0, columns: w, rows: h, cost, steps: new Sums(w, h, (c, r) => steps[squareAt(c, r)]) });
    });
  }

  /** The best place for a name of `width` × `height` (px) in a room, near a spot of the picture; null: the room isn't in it. */
  find(id: string, width: number, height: number, [x, y]: Point, reach = Infinity): NameSpot | null {
    const area = this.areas.get(id);
    if (!area) return null;
    const { size } = this;
    const [w, h] = [Math.ceil(width / size), Math.ceil(height / size)];
    let best: { at: Point; covers: number; cost: number } | null = null;
    for (let r = 0; r + h <= area.rows; r++) {
      for (let c = 0; c + w <= area.columns; c++) {
        const at: Point = [(area.c0 + c + w / 2) * size, (area.r0 + r + h / 2) * size];
        const away = Math.hypot(at[0] - x, at[1] - y);
        if (away > reach || (best && away >= best.cost)) continue;
        const covers = area.cost.mean(c, r, w, h);
        const cost = away + covers * 100 * DETOUR + area.steps.mean(c, r, w, h) * 100 * DOORSTEP.detour;
        if (!best || cost < best.cost) best = { at, covers, cost };
      }
    }
    if (!best) return null;
    const { from, along } = this.sight.line(...best.at);
    return { at: best.at, covers: best.covers, floor: [from[0] - (along[0] * from[1]) / along[1], from[2] - (along[2] * from[1]) / along[1]] };
  }
}

/** Sums over all squares above and to the left of a corner: those of any rectangle follow from four of them. */
class Sums {
  private readonly sums: Float64Array;
  private readonly wide: number;

  constructor(columns: number, rows: number, value: (c: number, r: number) => number) {
    const wide = columns + 1;
    this.wide = wide;
    this.sums = new Float64Array(wide * (rows + 1));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const at = (r + 1) * wide + c + 1;
        this.sums[at] = value(c, r) + this.sums[at - 1] + this.sums[at - wide] - this.sums[at - wide - 1];
      }
    }
  }

  /** The mean of a rectangle of `w` × `h` squares. */
  mean(c: number, r: number, w: number, h: number): number {
    const { sums, wide } = this;
    return (sums[(r + h) * wide + c + w] - sums[r * wide + c + w] - sums[(r + h) * wide + c] + sums[r * wide + c]) / (w * h);
  }
}

/** How far a name may go from where the drawing has it (m). */
export const reachOf = (room: RoomSize) => (room.openTo.length ? NEAR_NAME : Infinity);

const nearer = (a: RoomSize, b: RoomSize, [x, z]: Point) => Math.hypot(a.spot[0] - x, a.spot[1] - z) < Math.hypot(b.spot[0] - x, b.spot[1] - z);

/** The floor a piece of furniture stands on. */
export function standsOn({ footprintCenter: [x, , z], footprint: [length, thickness], facing }: Spec["furniture"][number]): Strip {
  return { x, z, length, thickness, angle: Math.atan2(facing[1], facing[0]) - Math.PI / 2 };
}

/** The floor on both sides of a doorway. */
function inFrontOf({ position: [x, , z], width, rotationY }: Spec["openings"][number]): Strip {
  return { x, z, length: width + 2 * DOORSTEP.beside, thickness: 2 * DOORSTEP.reach, angle: -rotationY };
}

/** Whether a door swings over a spot. */
function isSwept([x, z]: Point, leaves: NonNullable<Spec["openings"][number]["leaf"]>[]): boolean {
  return leaves.some(({ hinge, rotationY, swing, size }) => {
    const [dx, dz] = [x - hinge[0], z - hinge[2]];
    if (Math.hypot(dx, dz) > size[0] + CELL / 2) return false;
    // From the shut leaf, the way it opens.
    const turned = (-(Math.atan2(dz, dx) + rotationY) * Math.sign(swing)) % (2 * Math.PI);
    return (turned + 2 * Math.PI) % (2 * Math.PI) <= Math.abs(swing);
  });
}
