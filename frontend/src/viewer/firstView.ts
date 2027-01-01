import { standsOn } from "./nameSpots.ts";
import { besideOpenings, FloorGrid, type Point, type Strip, wallStrips } from "./roomSizes.ts";
import type { BabylonSceneSpec, StartView } from "./types";

const CELL = 0.1; // m
const BODY = 0.35; // m from the middle of somebody to what they pass
const EVERY = 5; // CELLs between the spots that are tried
const MOST = { rooms: 8, spots: 80 }; // the largest rooms, and so many spots in each
const RAYS = 72; // in all directions
const ASIDE = 8; // RAYs that one sees to each side of where one looks: 40°
const FAR = 10; // m: what is farther away looks small
const NEAR = 0.8; // m: what stands closer than this is below the picture
/** What it is worth to see something: as much as to see so much farther in one of the RAYS (m). */
const WORTH = { piece: 6, window: 8 };
const AHEAD = 1.5; // m to walk straight on
/** Nobody looks over these. */
const TALL: readonly string[] = ["closet", "fridge", "bookshelf", "shower"];

/**
 * Where somebody stands first in a plan, and what they look at: the spot from which one sees farthest, and most of the furniture
 * and the windows, anywhere one can walk to from where the server puts them. That is the middle of a room, where half of it is
 * behind one's back, and a wall was often all there was to see. Null, if walls don't close that room in.
 */
export function firstView(spec: BabylonSceneSpec): StartView | null {
  const [walls, pieces] = [wallStrips(spec), spec.furniture.map(standsOn)];
  const grid = (strips: Strip[]) => new FloorGrid(strips, spec.bounds, CELL);
  const floor = grid(walls);
  const high = grid(pieces.filter((_, i) => TALL.includes(spec.furniture[i].category)));
  const walk = grid([...walls, ...pieces].map((strip) => ({ ...strip, length: strip.length + 2 * BODY, thickness: strip.thickness + 2 * BODY })));
  const closedIn = (on: FloorGrid) => (spot: Point) => {
    const cell = on.floorNear(spot);
    return cell === null ? null : on.space(cell);
  };
  const [roomAt, partAt] = [closedIn(floor), closedIn(walk)];

  const [x, , z] = spec.camera.position;
  const first = partAt([x, z]);
  if (!first) return null;
  /** The parts of the floor that one can walk around in, one behind the other: doors lead on. */
  const parts = new Set([first]);
  const doors = besideOpenings(spec, "door").map((sides) => sides.map(partAt));
  for (const part of parts) for (const sides of doors) if (sides.includes(part)) for (const other of sides) if (other) parts.add(other);

  const things = [
    ...spec.furniture.map(({ footprintCenter: [x, , z] }) => ({ at: [x, z] as Point, worth: WORTH.piece })),
    ...besideOpenings(spec, "window").flatMap((sides) => sides.map((at) => ({ at, worth: WORTH.window }))),
  ].map((thing) => ({ ...thing, room: roomAt(thing.at) }));
  const step = floor.cell / 2;
  /** How far it is from a spot to the first cell that stops one (m). */
  const reach = ([x, z]: Point, yaw: number, stops: (cell: number) => number) => {
    let far = step;
    while (far < FAR && !stops(floor.cellAt(x + Math.sin(yaw) * far, z + Math.cos(yaw) * far)!)) far += step;
    return far;
  };

  let best: { points: number; view: StartView } | null = null;
  for (const part of [...parts].sort((a, b) => b.length - a.length).slice(0, MOST.rooms)) {
    const spots = part.filter((cell) => (cell % floor.columns) % EVERY === 0 && Math.floor(cell / floor.columns) % EVERY === 0);
    const room = floor.space(part[0]);
    const here = things.filter((thing) => thing.room === room);
    for (let i = 0; i < spots.length; i += Math.ceil(spots.length / MOST.spots)) {
      const from = floor.at(spots[i]);
      const sight = Array.from({ length: RAYS }, (_, ray) => reach(from, yawOf(ray), (cell) => floor.solid[cell] || high.solid[cell]));
      /** What there is to see in every direction. */
      const seen = [...sight];
      for (const { at, worth } of here) {
        const [dx, dz] = [at[0] - from[0], at[1] - from[1]];
        const ray = (Math.round((Math.atan2(dx, dz) / (2 * Math.PI)) * RAYS) + RAYS) % RAYS;
        const away = Math.hypot(dx, dz);
        if (away > NEAR && away < sight[ray] + BODY) seen[ray] += worth;
      }
      for (let ray = 0; ray < RAYS; ray++) {
        let points = 0;
        // What is in the middle of the picture counts twice as much as what is at its sides.
        for (let k = -ASIDE; k <= ASIDE; k++) points += seen[(ray + k + RAYS) % RAYS] * (1 - Math.abs(k) / (2 * ASIDE));
        if (best && points <= best.points) continue;
        points *= Math.min(1, 0.5 + reach(from, yawOf(ray), (cell) => walk.solid[cell]) / (2 * AHEAD));
        if (best && points <= best.points) continue;
        best = { points, view: { from, lookAt: [from[0] + Math.sin(yawOf(ray)), from[1] + Math.cos(yawOf(ray))] } };
      }
    }
  }
  return best && best.view;
}

/** Clockwise from +z, as the walker turns. */
const yawOf = (ray: number) => (ray / RAYS) * 2 * Math.PI;
