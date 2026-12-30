import type { Point, Strip } from "../../viewer/roomSizes.ts";
import type { FurnitureSpec } from "../../viewer/types";
import { doorsteps, Floor, sidesOf } from "../floor.ts";
import { lengthOf, NARROWEST_DOOR, Walkways } from "../paths.ts";
import { type Plan, sceneOf } from "../plans/build.ts";
import { pieceOf } from "../plans/catalogue.ts";
import { add, left } from "../plans/geometry.ts";
import { nameRooms } from "../plans/rooms.ts";

/* What someone finds out who walks through a plan with a tape measure. What a client wants to know is in check.ts. */

const STREET = "street";
const BESIDE = 0.25; // m from the face of a wall to a spot beside a door or a window
const IN_FRONT = 0.32; // m from the edge of a piece to someone who stands at it

/** One closed-in space of a plan, or what is left of a room whose walls have a gap. */
export interface SurveyedRoom {
  id: string;
  name: string;
  /** Whether walls, doors and windows go all the way around it. If they don't, it has no floor and nothing stands in it. */
  closed: boolean;
  /** What stands in it: ids of the catalogue. */
  things: string[];
  /** m² of floor, and its shorter side (m). */
  area: number;
  width: number;
  /** m² of window to the outdoors. */
  glass: number;
  /** Whether someone who comes from the street can step into it. */
  open: boolean;
  /** The bedroom or bathroom that the way there goes through, when it can't be avoided. */
  through: string | null;
}

export class Survey {
  readonly rooms: SurveyedRoom[];
  /** What doesn't stand in any closed room: ids of the catalogue. */
  readonly inTheOpen: string[];
  private readonly floor: Floor;
  private readonly ways: Walkways;
  private readonly furniture: { id: string; item: FurnitureSpec; space: string | null }[];

  constructor(plan: Plan) {
    const { scene, rooms } = nameRooms(sceneOf(plan));
    this.floor = new Floor(scene, rooms);
    this.ways = new Walkways(scene.babylon);
    const { floor, ways } = this;
    const closed = new Set(floor.spaces.filter((space) => floor.area(space) > 0));
    this.furniture = scene.babylon.furniture.flatMap((item) => {
      const id = pieceOf(item)?.id;
      const space = floor.spaceAt(item.footprintCenter[0], item.footprintCenter[2]);
      return id ? [{ id, item, space: space && closed.has(space) ? space : null }] : [];
    });
    this.inTheOpen = this.furniture.filter(({ space }) => !space).map(({ id }) => id);
    const street = doorsteps(floor).map((spot) => ways.toward(spot)).find((way) => way);
    const through = this.passages();
    const heights = new Map(scene.babylon.openings.map(({ id, height }) => [id, height]));
    this.rooms = floor.rooms.map((room) => ({
      id: room.id,
      name: room.name,
      closed: closed.has(room.id),
      things: this.furniture.filter(({ space }) => space === room.id).map(({ id }) => id),
      area: floor.area(room.id),
      width: room.width ?? 0,
      glass: this.windowsOf(room.id).reduce((sum, { id, strip }) => sum + strip.length * heights.get(id)!, 0),
      open: !!street && [floor.clearing(room).spot, ...floor.spotsIn(room.id)].some((spot) => street.reaches(spot)),
      through: through.get(room.id) ?? null,
    }));
  }

  /** m² of floor indoors. */
  get area(): number {
    return this.rooms.reduce((sum, { area }) => sum + area, 0);
  }

  /** The shortest walk from one of some things to one of others (m), or null when there is no way. */
  walk(from: readonly string[], to: readonly string[]): number | null {
    const { floor, ways } = this;
    const these = (ids: readonly string[]) => this.furniture.filter(({ id, space }) => space && ids.includes(id));
    let shortest: number | null = null;
    for (const { item, space } of these(to)) {
      // The nearest free spot may be behind a wall: that one doesn't count.
      const there = around(item).map((spot) => ways.toward(spot)).find((way) => way && floor.spaceAt(...way.at) === space);
      if (!there) continue;
      for (const start of these(from)) {
        for (const spot of around(start.item)) {
          const way = there.from(spot);
          if (!way || floor.spaceAt(...way[0]) !== start.space) continue;
          shortest = Math.min(shortest ?? Infinity, lengthOf(way));
        }
      }
    }
    return shortest;
  }

  /** How near one of some things is to a window of its room (m), or null without any. */
  toWindow(id: string): number | null {
    const distances = this.furniture.flatMap(({ id: one, item: { footprintCenter: [x, , z] }, space }) =>
      one === id && space ? this.windowsOf(space).map(({ strip }) => fromStrip([x, z], strip)) : [],
    );
    return distances.length ? Math.min(...distances) : null;
  }

  private windowsOf(space: string): Floor["openings"] {
    const { floor } = this;
    return floor.openings.filter((opening) => {
      if (opening.type !== "window") return false;
      const [a, b] = sidesOf(opening, opening.strip.thickness / 2 + BESIDE);
      return [[a, b], [b, a]].some(([inside, outside]) => floor.spaceAt(...inside) === space && floor.isOutside(...outside));
    });
  }

  /** The bedroom or bathroom that can't be avoided on the way from the street, for every space that has one. */
  private passages(): Map<string, string | null> {
    const { floor } = this;
    const doors = new Map<string, string[]>();
    for (const opening of floor.openings) {
      if (opening.type !== "door" || opening.strip.length < NARROWEST_DOOR) continue;
      const [a, b] = sidesOf(opening, opening.strip.thickness / 2 + BESIDE).map((spot) => floor.spaceAt(...spot) ?? (floor.isOutside(...spot) ? STREET : null));
      if (!a || !b) continue; // opens onto a wall
      doors.set(a, [...(doors.get(a) ?? []), b]);
      doors.set(b, [...(doors.get(b) ?? []), a]);
    }
    const names = new Map(floor.rooms.map(({ id, name }) => [id, name]));
    const found = new Map<string, { passed: number; through: string | null }>([[STREET, { passed: 0, through: null }]]);
    const queue = [STREET];
    for (const space of queue) {
      const here = found.get(space)!;
      const name = names.get(space) ?? "";
      const next = /^(bed|bath)room/i.test(name) ? { passed: here.passed + 1, through: name } : here;
      for (const beyond of doors.get(space) ?? []) {
        if ((found.get(beyond)?.passed ?? Infinity) <= next.passed) continue;
        found.set(beyond, next);
        queue.push(beyond);
      }
    }
    return new Map([...found].map(([space, { through }]) => [space, through]));
  }
}

/** How far it is from a spot to the nearest point along the middle of a strip (m). */
function fromStrip([x, z]: Point, strip: Strip): number {
  const [cos, sin] = [Math.cos(strip.angle), Math.sin(strip.angle)];
  const [dx, dz] = [x - strip.x, z - strip.z];
  return Math.hypot(Math.max(0, Math.abs(dx * cos + dz * sin) - strip.length / 2), dz * cos - dx * sin);
}

/** Where someone stands at a piece of furniture: in front of it, at its sides, behind it. */
function around({ footprintCenter: [x, , z], footprint: [width, depth], facing }: FurnitureSpec): Point[] {
  const front = facing as Point;
  const side = left(front);
  return [
    add([x, z], front, depth / 2 + IN_FRONT),
    add([x, z], side, width / 2 + IN_FRONT),
    add([x, z], side, -width / 2 - IN_FRONT),
    add([x, z], front, -depth / 2 - IN_FRONT),
  ];
}
