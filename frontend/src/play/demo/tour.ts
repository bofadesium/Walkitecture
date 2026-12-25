import { layLot } from "../../viewer/outdoors/lot.ts";
import type { Point, RoomSize } from "../../viewer/roomSizes.ts";
import type { SceneResponse } from "../../viewer/types";
import type { Floor } from "../floor.ts";
import { lengthOf, type Walkways } from "../paths.ts";
import { add, distance, sub } from "../plans/geometry.ts";

/*
 * A tour that walks itself: from straight above the plan down to the front garden, while the roof closes the house, then
 * through the front door and from room to room. In each room it stops where there is most to see, and looks around.
 * Worked out before it starts, as a film of where the walker is and looks every thirtieth of a second, so that it can
 * be paused and always runs the same.
 */

/** Where the camera is and looks at a moment of the tour. */
export interface Shot {
  x: number;
  /** Eye height above the floor (m). */
  y: number;
  z: number;
  /** Clockwise from +z, as seen from above (radians). */
  yaw: number;
  /** Down from straight ahead (radians). */
  pitch: number;
}

const TICK = 1 / 30; // s
const STEP = 0.1; // m between the points of a route
const WALK = { speed: 1.45, gain: 1.6 }; // m/s, m/s²
const AHEAD = 1.5; // m: where someone who walks looks
const HEAD = { stiff: 3, fastest: 1.25 }; // rad/s
/** Turned farther than this from the way ahead (radians), one slows down, and stands still at `stand`. */
const ASIDE = { slow: 0.9, stand: 1.7 };
const PITCH = { walking: 0.05, least: 0.08, most: 0.28 };
const LOOK = { speed: 0.42, wait: 1.1, rest: 0.5, least: 0.08, widest: 0.8, still: 0.62 }; // rad/s, s, s, radians, radians, share
const INTO = { least: 0.8, most: 3.2, every: 3 }; // m, m, STEPs: where on its way into a room it may stop
/** What a spot of the floor, a piece of furniture and a window are worth looking at. */
const WORTH = { floor: 1, piece: 10, window: 8 };
const VIEW = { half: 0.72, near: 0.7, directions: 48 }; // radians, m
const MOST_ROOMS = 6;
/** Walking through a room that hasn't been shown yet counts as this much farther (m): it is shown first. */
const PASSED_BY = 12;
const LEAST_ROOM = 2.2; // m²
const GATE = 1.1; // m from the front fence, inside it, to where the walk begins
/** It waits above the plan, then flies until it stands `off` in front of what it looks at (s, s, m). */
const FLIGHT = { wait: 1.1, seconds: 5.4, off: 4.6 };
/** When the roof comes down (shares of the flight), and from how far above where the flight began (m). */
const ROOF = { from: 0.4, to: 0.8, above: 4 };
const DOWN = Math.PI / 2 - 0.001; // radians: straight down, but it still knows which way is up
/** A door opens this long before the walker gets to it and closes this long after (s). */
const DOOR = { before: 1.7, after: 1, reach: 0.55 };

export interface Tour {
  seconds: number;
  /** From here on it is on the ground (s). */
  landed: number;
  /** How far the roof is above the walls at a moment (m). */
  roof(at: number): number;
  /** When it looks around in which room. */
  visits: { room: RoomSize; from: number; to: number }[];
  shot(at: number): Shot;
  /** The doors that are open at a moment. */
  openDoors(at: number): Set<string>;
}

interface Options {
  /** Where someone already stands, for a tour that goes on from there; without it, it begins in the front garden. */
  from?: { x: number; z: number; yaw: number };
  /** From where above the plan it comes down to the front garden, if it does. */
  above?: { x: number; y: number; z: number };
  /** Eye height (m). */
  eye: number;
  /** Rooms to leave out: they have been seen. */
  seen?: ReadonlySet<string>;
}

/** Plans a tour. Every room takes a while (up to 0.1 s): `pause` is awaited in between. */
export async function planTour(scene: SceneResponse, floor: Floor, ways: Walkways, { from, above, eye, seen }: Options, pause = () => Promise.resolve()): Promise<Tour> {
  const front = frontOf(scene);
  const rooms = worthSeeing(scene, floor).filter(({ id }) => !seen?.has(id));
  const start: Point = from ? [from.x, from.z] : front.gate;
  const stops: { room: RoomSize; from: (at: Point) => Point[] | null }[] = [];
  for (const room of rooms) {
    await pause();
    const way = ways.toward(floor.clearing(room).spot as Point);
    if (way?.from(start)) stops.push({ room, from: way.from });
  }
  const order = shortest(stops.length, (a, b) => {
    const route = stops[b].from(a < 0 ? start : (floor.clearing(stops[a].room).spot as Point)) ?? [];
    const passed = new Set(route.filter((_, i) => i % 3 === 0).map(([x, z]) => floor.spaceAt(x, z)));
    return { meters: route.length ? lengthOf(route) : 1000, through: stops.flatMap(({ room }, i) => (i !== b && passed.has(room.id) ? i : [])) };
  });

  const film = new Film(floor);
  const walker = new Walker(film, eye, { x: start[0], z: start[1], yaw: from?.yaw ?? front.yaw });
  if (above) walker.fly(above, scene.babylon.wallHeight);
  const landed = film.seconds;
  const visits: Tour["visits"] = [];
  for (const { room, from: way } of order.slice(0, MOST_ROOMS).map((i) => stops[i])) {
    const route = way(walker.at);
    if (!route) continue;
    const view = bestView(floor, room, route);
    walker.walk(route.slice(0, view.stop + 1), view.yaws[0], view.pitch);
    const began = film.seconds;
    walker.look(view.yaws, view.pitch);
    visits.push({ room, from: began, to: film.seconds });
  }
  if (!visits.length) walker.look([walker.yaw, walker.yaw], 0);
  const roof = (at: number) => (above ? (above.y + ROOF.above) * (1 - ease(at, FLIGHT.wait + ROOF.from * FLIGHT.seconds, FLIGHT.wait + ROOF.to * FLIGHT.seconds)) : 0);
  return { seconds: film.seconds, landed, roof, visits, shot: (at) => film.shot(at), openDoors: film.doors(landed) };
}

/** From 0 to 1 between two moments, starting and ending gently. */
export function ease(at: number, from: number, to: number): number {
  const t = Math.max(0, Math.min(1, (at - from) / (to - from)));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/* ---- Where to go ------------------------------------------------------------------------------------------- */

interface Front {
  /** Just inside the gate, on the walk to the house. */
  gate: Point;
  /** Looking at the house from there. */
  yaw: number;
}

/** The way up to the house, as the yard around it is laid out. */
export function frontOf(scene: SceneResponse): Front {
  const lot = layLot(scene.babylon, []);
  const [cos, sin] = [Math.round(Math.cos(lot.yaw)), Math.round(Math.sin(lot.yaw))];
  const toScene = (x: number, z: number): Point => [lot.center.x + x * cos + z * sin, lot.center.z - x * sin + z * cos];
  const x = lot.entrance?.x ?? 0;
  const gate = toScene(x, -lot.depth / 2 + GATE);
  return { gate, yaw: bearing(gate, toScene(x, 0)) };
}

/** The rooms, the best ones first: furnished ones, large ones, and one of each kind before a second. */
function worthSeeing(scene: SceneResponse, floor: Floor): RoomSize[] {
  const things = new Map<string | null, number>();
  for (const { footprintCenter: [x, , z] } of scene.babylon.furniture) {
    const space = floor.spaceAt(x, z);
    things.set(space, (things.get(space) ?? 0) + 1);
  }
  const names = new Set<string>();
  const rated = floor.rooms
    .filter(({ name, length, width }) => length && width && length * width >= LEAST_ROOM && !/^(hallway|light well)/i.test(name))
    .map((room) => ({ room, points: Math.min(4, things.get(room.id) ?? 0) + Math.min(6, (room.length! * room.width!) / 8) }))
    .sort((a, b) => b.points - a.points);
  const first = rated.filter(({ room }) => !names.has(room.name) && names.add(room.name));
  return [...first, ...rated.filter((one) => !first.includes(one))].slice(0, MOST_ROOMS).map(({ room }) => room);
}

export interface Way {
  meters: number;
  /** Other stops it goes through. */
  through: number[];
}

/** The order of `count` stops that makes the shortest way through all of them. `way(-1, b)` is the way from the start. */
export function shortest(count: number, way: (a: number, b: number) => Way): number[] {
  const known = new Map<string, Way>();
  const between = (a: number, b: number) => {
    const key = `${a} ${b}`;
    if (!known.has(key)) known.set(key, way(a, b));
    return known.get(key)!;
  };
  let best: { order: number[]; total: number } = { order: [], total: Infinity };
  const go = (order: number[], total: number) => {
    if (total >= best.total) return;
    if (order.length === count) best = { order, total };
    for (let next = 0; next < count; next++) {
      if (order.includes(next)) continue;
      const { meters, through } = between(order.at(-1) ?? -1, next);
      go([...order, next], total + meters + PASSED_BY * through.filter((stop) => !order.includes(stop)).length);
    }
  };
  go([], 0);
  return best.order;
}

interface View {
  /** Where on the route it is (its index). */
  stop: number;
  /** From which direction to which it looks, the nearer one to the way in first. */
  yaws: [number, number];
  pitch: number;
}

/** Where on its way into a room someone sees most of it, its furniture above all, and where they look there. */
function bestView(floor: Floor, room: RoomSize, route: Point[]): View {
  const things = thingsIn(floor, room);
  let entered = route.length - 1;
  while (entered > 0 && floor.spaceAt(...route[entered - 1]) === room.id) entered--;
  const [first, last] = [entered + INTO.least / STEP, Math.min(route.length - 1, entered + INTO.most / STEP)];
  let best: { points: number; view: View } | null = null;
  for (let stop = Math.min(last, Math.round(first)); stop <= last; stop += INTO.every) {
    const at = route[stop];
    const coming = bearing(route[Math.max(0, stop - 8)], at);
    const seen = things
      .map(({ spot, worth }) => ({ away: distance(at, spot), yaw: bearing(at, spot), worth, spot }))
      .filter(({ away, spot }) => away > VIEW.near && floor.sees(at, spot));
    // Turning around for a view makes it a little less worth it.
    const views = Array.from({ length: VIEW.directions }, (_, i) => {
      const yaw = (i / VIEW.directions) * 2 * Math.PI;
      const inView = seen.filter((thing) => Math.abs(between(yaw, thing.yaw)) < VIEW.half);
      return { yaw, points: inView.reduce((sum, { worth }) => sum + worth, 0) * (1 + 0.15 * Math.cos(between(coming, yaw))) };
    });
    const top = views.reduce((a, b) => (b.points > a.points ? b : a));
    // The more of the rest one sees by looking around, the better, and one doesn't walk far for a little more.
    const points = top.points + 0.4 * seen.reduce((sum, { worth }) => sum + worth, 0) - 0.4 * (stop - first);
    if (best && points <= best.points) continue;
    // It looks around as far as there is still about as much to see.
    const ends = [-1, 1].map((side) => {
      let turn = 0;
      const step = (2 * Math.PI) / VIEW.directions;
      const worth = (by: number) => views[(Math.round((top.yaw + side * by) / step) + 2 * VIEW.directions) % VIEW.directions].points;
      while (turn < LOOK.widest && worth(turn + step) > top.points * LOOK.still) turn += step;
      return top.yaw + side * Math.max(turn, LOOK.least);
    });
    if (Math.abs(between(coming, ends[1])) < Math.abs(between(coming, ends[0]))) ends.reverse();
    const ahead = seen.filter(({ yaw }) => Math.abs(between(top.yaw, yaw)) < VIEW.half);
    const away = ahead.reduce((sum, one) => sum + one.away, 0) / Math.max(1, ahead.length);
    const pitch = Math.max(PITCH.least, Math.min(PITCH.most, Math.atan2(0.55, away)));
    best = { points, view: { stop, yaws: [ends[0], ends[1]], pitch } };
  }
  const end = route.length - 1;
  const straight = bearing(route[Math.max(0, end - 8)], route[end]);
  return best?.view ?? { stop: end, yaws: [straight, straight], pitch: PITCH.least };
}

/** What there is to see in a room, and how much it is worth. */
function thingsIn(floor: Floor, room: RoomSize): { spot: Point; worth: number }[] {
  const pieces = floor.furniture.map(({ at: [x, y] }): Point => [x, -y]);
  const windows = floor.openings.flatMap(({ type, strip: { x, z, angle, thickness } }): Point[] => {
    if (type !== "window") return [];
    const [nx, nz] = [-Math.sin(angle) * (thickness / 2 + 0.1), Math.cos(angle) * (thickness / 2 + 0.1)];
    return [[x + nx, z + nz], [x - nx, z - nz]];
  });
  const inside = (spots: Point[], worth: number) => spots.filter((spot) => floor.spaceAt(...spot) === room.id).map((spot) => ({ spot, worth }));
  return [...inside(floor.spotsIn(room.id), WORTH.floor), ...inside(pieces, WORTH.piece), ...inside(windows, WORTH.window)];
}

/* ---- The film ---------------------------------------------------------------------------------------------- */

const EACH = 5; // numbers per picture

/** What was planned, picture by picture. */
class Film {
  private readonly pictures: number[] = [];
  private readonly floor: Floor;

  constructor(floor: Floor) {
    this.floor = floor;
  }

  get seconds(): number {
    return Math.max(0, this.pictures.length / EACH - 1) * TICK;
  }

  take({ x, y, z, yaw, pitch }: Shot): void {
    this.pictures.push(x, y, z, yaw, pitch);
  }

  shot(at: number): Shot {
    const last = this.pictures.length / EACH - 1;
    const exact = Math.max(0, Math.min(last, at / TICK));
    const i = Math.min(last, Math.floor(exact));
    const next = Math.min(last, i + 1);
    const [x, y, z, yaw, pitch] = Array.from({ length: EACH }, (_, k) => {
      const [a, b] = [this.pictures[i * EACH + k], this.pictures[next * EACH + k]];
      return a + (b - a) * (exact - i);
    });
    return { x, y, z, yaw, pitch };
  }

  /** Works out when each door is open. Flying over a door, before it has landed, doesn't open it. */
  doors(landed: number): (at: number) => Set<string> {
    const doors = this.floor.openings.filter(({ type, leaf }) => type === "door" && leaf);
    const open = doors.map(({ id, strip }) => {
      const times: [number, number][] = [];
      for (let i = Math.round(landed / TICK); i * EACH < this.pictures.length; i++) {
        const [x, , z] = this.pictures.slice(i * EACH, i * EACH + 3);
        if (Math.hypot(x - strip.x, z - strip.z) > DOOR.reach) continue;
        const [from, to] = [i * TICK - DOOR.before, i * TICK + DOOR.after];
        const last = times.at(-1);
        if (last && from <= last[1]) last[1] = to;
        else times.push([from, to]);
      }
      return { id, times };
    });
    return (at) => new Set(open.filter(({ times }) => times.some(([from, to]) => at >= from && at <= to)).map(({ id }) => id));
  }
}

/** Whoever walks the tour: they don't start, stop or turn their head all at once. */
class Walker {
  yaw: number;
  private x: number;
  private z: number;
  private pitch = 0;
  private turning = 0;
  private speed = 0;
  private readonly film: Film;
  private readonly eye: number;

  constructor(film: Film, eye: number, from: { x: number; z: number; yaw: number }) {
    this.film = film;
    this.eye = eye;
    this.x = from.x;
    this.z = from.z;
    this.yaw = from.yaw;
  }

  get at(): Point {
    return [this.x, this.z];
  }

  private take(): void {
    this.film.take({ x: this.x, y: this.eye, z: this.z, yaw: this.yaw, pitch: this.pitch });
  }

  private turnTo(yaw: number, pitch: number): void {
    const pull = HEAD.stiff ** 2 * between(this.yaw, yaw) - 2 * HEAD.stiff * this.turning;
    this.turning = Math.max(-HEAD.fastest, Math.min(HEAD.fastest, this.turning + pull * TICK));
    this.yaw += this.turning * TICK;
    this.pitch += (pitch - this.pitch) * (1 - Math.exp(-HEAD.stiff * 0.6 * TICK));
  }

  /** From straight above the plan down to where they stand, with the house ahead all the way. */
  fly(above: { x: number; y: number; z: number }, top: number): void {
    const { off, wait, seconds } = FLIGHT;
    // What it looks at (first the plan's wall tops, then the front of the house) and from how far.
    const [from, to] = [[above.x, top, above.z, above.y - top], [this.x + Math.sin(this.yaw) * off, this.eye, this.z + Math.cos(this.yaw) * off, off]];
    const turn = between(0, this.yaw);
    for (let t = 0; t < wait + seconds; t += TICK) {
      const u = ease(t, wait, wait + seconds);
      const [x, y, z, away] = from.map((value, i) => value + (to[i] - value) * u);
      const pitch = DOWN * (1 - u);
      const yaw = this.yaw + turn * (ease(t, wait, wait + seconds * 0.7) - 1);
      const back = Math.cos(pitch) * away;
      this.film.take({ x: x - Math.sin(yaw) * back, y: y + Math.sin(pitch) * away, z: z - Math.cos(yaw) * back, yaw, pitch });
    }
  }

  /** Along a path, and at its end already turning to `yaw`. */
  walk(path: Point[], yaw: number, pitch: number): void {
    const last = path.length - 1;
    const length = last * STEP;
    const at = (meters: number): Point => {
      const exact = Math.min(last, meters / STEP);
      const i = Math.min(last, Math.floor(exact));
      const next = path[Math.min(last, i + 1)];
      return add(path[i], sub(next, path[i]), exact - i);
    };
    for (let s = 0, ticks = 0; s < length - 0.005 && ticks < 60 / TICK; ticks++) {
      const left = length - s;
      const way = bearing(this.at, at(Math.min(length, s + 0.5)));
      const toward = left > AHEAD * 0.6 ? bearing(this.at, at(s + AHEAD)) : yaw;
      this.turnTo(toward, left > AHEAD ? PITCH.walking : pitch);
      const off = Math.abs(between(this.yaw, way));
      const willing = Math.max(left < AHEAD ? 0.3 : 0, Math.min(1, (ASIDE.stand - off) / (ASIDE.stand - ASIDE.slow)));
      const wanted = Math.min(WALK.speed * willing, Math.sqrt(2 * WALK.gain * left));
      this.speed += Math.max(-2 * WALK.gain * TICK, Math.min(WALK.gain * TICK, wanted - this.speed));
      s += Math.max(this.speed, ticks > 5 / TICK ? 0.1 : 0) * TICK;
      [this.x, this.z] = at(s);
      this.take();
    }
    this.speed = 0;
  }

  /** Stands and looks from one direction to the other. */
  look([a, b]: [number, number], pitch: number): void {
    const [from, turn] = [near(a, this.yaw), between(a, b)];
    const seconds = LOOK.wait + Math.abs(turn) / LOOK.speed;
    for (let t = 0; t < seconds + LOOK.rest; t += TICK) {
      const u = Math.max(0, Math.min(1, (t - LOOK.wait / 2) / (seconds - LOOK.wait / 2)));
      this.turnTo(from + turn * u * u * (3 - 2 * u), pitch);
      this.take();
    }
  }
}

/** The direction from one spot to another (radians, clockwise from +z). */
export function bearing(from: Point, to: Point): number {
  return Math.atan2(to[0] - from[0], to[1] - from[1]);
}

/** The shorter turn from one direction to another (radians). */
export function between(from: number, to: number): number {
  const turn = (to - from) % (2 * Math.PI);
  return turn > Math.PI ? turn - 2 * Math.PI : turn < -Math.PI ? turn + 2 * Math.PI : turn;
}

/** The same direction, less than half a turn away from another one. */
const near = (yaw: number, other: number) => other + between(other, yaw);
