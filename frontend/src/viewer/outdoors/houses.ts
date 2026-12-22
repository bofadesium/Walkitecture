import { type Finish, type Point, randomFrom, scaled, type Spot, tint, type Tint } from "./geometry";
import type { Site } from "./site";
import { GREENS, plant } from "./trees";

const WHITE = tint("#eeede8");
const CONCRETE = tint("#b9b6ae");
const DARK = tint("#2c2f33");
const ROOM = tint("#39424a"); // what a window shows of the room behind it
const SIDINGS = ["#e6e2d8", "#a9b4b8", "#c9bfa9", "#8d9aa0", "#d8d3c4", "#9aa58f", "#b7a48c", "#7f8f9e"].map(tint);
const ROOFS = ["#5a5654", "#6b625a", "#4f5359", "#746659"].map(tint);
const DOORS = ["#7c2f2a", "#2f4a5c", "#3d5a45", "#5b3d2b", "#e2ddd0"].map(tint);

const STORY = 2.75; // m
const BASE = 0.35; // m of foundation
const EAVES = 0.5; // m the roof reaches past the walls

export interface HouseOptions extends Spot {
  seed: number;
  /** Fewer small parts, for houses in the back rows. */
  simple?: boolean;
  /** No garage wing, whatever the seed says. */
  noGarage?: boolean;
}

/** A spot given in another spot's own directions. */
function on(spot: Spot, x: number, z: number, yaw = 0): Spot {
  const turn = spot.yaw ?? 0;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return { x: spot.x + x * cos + z * sin, z: spot.z - x * sin + z * cos, y: spot.y, yaw: turn + yaw };
}

/** Outside walls of a block, darker at the foot and under the eaves. */
function walls(site: Site, spot: Spot, [x0, x1, z0, z1]: number[], y0: number, y1: number, color: Tint, finish: Finish = "siding"): void {
  const { builder } = site;
  builder.at(spot);
  const levels: [number, number][] = [[y0, 0.72], [y0 + 0.7, 1], [y1 - 0.8, 0.98], [y1, 0.55]];
  const sides: [number, number, number, number][] = [[x0, z0, x1, z0], [x1, z0, x1, z1], [x1, z1, x0, z1], [x0, z1, x0, z0]];
  for (const [ax, az, bx, bz] of sides) {
    for (let i = 0; i < 3; i++) {
      const [[low, a], [high, b]] = [levels[i], levels[i + 1]];
      builder.face(finish, [[ax, low, az], [bx, low, bz], [bx, high, bz], [ax, high, az]], color, { open: [a, a, b, b] });
    }
    builder.face("concrete", [[ax, -0.1, az], [bx, -0.1, bz], [bx, y0, bz], [ax, y0, az]], CONCRETE, { open: 0.7 });
  }
}

/** A gabled roof over a block with the ridge along x, `rise` high, with white boards along its edges. */
function gable(site: Site, spot: Spot, [x0, x1, z0, z1]: number[], y: number, rise: number, roof: Tint, wall: Tint, finish: Finish = "siding", cover: Finish = "shingles"): void {
  const { builder } = site;
  builder.at(spot);
  const middle = (z0 + z1) / 2;
  const slope = rise / (middle - z0);
  const [a, b] = [x0 - EAVES * 0.7, x1 + EAVES * 0.7];
  const [front, back, eave] = [z0 - EAVES, z1 + EAVES, y - EAVES * slope];
  const top = y + rise;
  const lift = 0.12;
  builder.face(cover, [[a, eave + lift, front], [b, eave + lift, front], [b, top + lift, middle], [a, top + lift, middle]], roof);
  builder.face(cover, [[b, eave + lift, back], [a, eave + lift, back], [a, top + lift, middle], [b, top + lift, middle]], roof);
  // Undersides, gable walls, and the boards along the eaves and the slopes.
  builder.face("plain", [[b, eave, front], [a, eave, front], [a, top, middle], [b, top, middle]], WHITE, { open: 0.5 });
  builder.face("plain", [[a, eave, back], [b, eave, back], [b, top, middle], [a, top, middle]], WHITE, { open: 0.5 });
  builder.face(finish, [[x0, y, z1], [x0, y, z0], [x0, top, middle]], wall, { open: [0.9, 0.9, 0.6] });
  builder.face(finish, [[x1, y, z0], [x1, y, z1], [x1, top, middle]], wall, { open: [0.9, 0.9, 0.6] });
  for (const z of [front, back]) builder.box("plain", [(a + b) / 2, eave - 0.07, z], [b - a, 0.18, 0.04], WHITE, { bottom: true });
  for (const x of [a, b]) {
    for (const z of [front, back]) builder.beam("plain", [x, eave + 0.02, z], [x, top + 0.02, middle], 0.04, 0.2, WHITE);
  }
  const corners: Point[] = [[a, eave, front], [b, eave, front], [b, eave, back], [a, eave, back], [a, top, middle], [b, top, middle]];
  site.map.shadow(corners.map((corner) => builder.place(corner)));
}

/** A window or door on a wall: `spot` is the middle of the wall's foot, facing -z. */
function windowOn(site: Site, spot: Spot, x: number, y: number, width: number, height: number, bars: number, shutters?: Tint): void {
  const { builder } = site;
  builder.at(spot);
  const [x0, x1, y1] = [x - width / 2, x + width / 2, y + height];
  builder.face("glass", [[x0, y, -0.02], [x1, y, -0.02], [x1, y1, -0.02], [x0, y1, -0.02]], ROOM);
  const trim = 0.09;
  builder.box("plain", [x, y1, -0.03], [width + 2 * trim, trim * 1.3, 0.07], WHITE, { bottom: true });
  builder.box("plain", [x, y - trim, -0.04], [width + 2.6 * trim, trim, 0.1], WHITE, { bottom: true });
  for (const at of [x0 - trim / 2, x1 + trim / 2]) builder.box("plain", [at, y, -0.03], [trim, height, 0.06], WHITE, { top: false });
  builder.box("plain", [x, y + height / 2 - 0.025, -0.028], [width, 0.05, 0.03], WHITE, { bottom: true });
  for (let i = 1; i <= bars; i++) builder.box("plain", [x0 + (width * i) / (bars + 1), y, -0.026], [0.03, height, 0.025], WHITE, { top: false });
  if (shutters) {
    for (const at of [x0 - trim - 0.2, x1 + trim + 0.2]) builder.box("siding", [at, y - 0.02, -0.02], [0.36, height + 0.06, 0.04], shutters);
  }
}

/** A row of windows along a wall `length` long. */
function windowRow(site: Site, spot: Spot, length: number, y: number, random: () => number, bars: number, skip?: (x: number) => boolean, shutters?: Tint): void {
  const count = Math.max(1, Math.round(length / 3.4));
  for (let i = 0; i < count; i++) {
    const x = ((i + 0.5) / count - 0.5) * length;
    if (skip?.(x) || random() < 0.12) continue;
    windowOn(site, spot, x, y, random() < 0.3 ? 1.6 : 1.05, 1.35, bars, shutters);
  }
}

/** A family house, about 11 to 14 m wide, its front (at -z) toward the street: every seed gives another one. */
export function house(site: Site, { seed, simple = false, noGarage = false, ...spot }: HouseOptions): void {
  const random = randomFrom(seed * 104729 + 1);
  const { builder } = site;
  const width = 9.5 + random() * 2;
  const depth = 8 + random() * 1.5;
  const floors = random() < 0.5 ? 1 : 2;
  const color = SIDINGS[Math.floor(random() * SIDINGS.length)];
  const roof = ROOFS[Math.floor(random() * ROOFS.length)];
  const door = DOORS[Math.floor(random() * DOORS.length)];
  const shutters = random() < 0.4 && !simple ? scaled(door, 0.8) : undefined;
  const wing = random() < 0.5 ? 1 : -1;
  const garage = noGarage ? 0 : 5.6;
  // The house and its garage wing together are centered on the spot.
  const [x0, x1] = [-width / 2 - (wing * garage) / 2, width / 2 - (wing * garage) / 2];
  const middle = (x0 + x1) / 2;
  const top = BASE + STORY * floors;
  const body = [x0, x1, 0, depth];
  const bars = simple ? 0 : 1;
  walls(site, spot, body, BASE, top, color);
  gable(site, spot, body, top, (depth / 2) * (0.55 + random() * 0.15), roof, color);
  const footprint = (rect: number[]) => {
    builder.at(spot);
    const corners = [[rect[0], rect[2]], [rect[1], rect[2]], [rect[1], rect[3]], [rect[0], rect[3]]].map(([x, z]) => builder.place([x, 0, z]));
    site.map.contact(corners.map(([x, , z]) => [x, z]), 1.1);
    const [xs, zs] = [corners.map((c) => c[0]), corners.map((c) => c[2])];
    site.map.lawn({ x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) }, 0);
  };
  footprint(body);

  const doorX = middle + wing * width * 0.12;
  for (let floor = 0; floor < floors; floor++) {
    const y = BASE + floor * STORY + 0.85;
    windowRow(site, on(spot, middle, 0), width - 1, y, random, bars, (x) => floor === 0 && Math.abs(x + middle - doorX) < 1.7, shutters);
    windowRow(site, on(spot, middle, depth, Math.PI), width - 1, y, random, bars);
    windowRow(site, on(spot, x0, depth / 2, Math.PI / 2), depth - 2, y, random, bars, (x) => garage > 0 && wing < 0 && floor === 0 && Math.abs(x) < 9);
    windowRow(site, on(spot, x1, depth / 2, -Math.PI / 2), depth - 2, y, random, bars, (x) => garage > 0 && wing > 0 && floor === 0 && Math.abs(x) < 9);
  }

  // The front door under a small porch roof, with a step.
  builder.at(spot);
  builder.box("concrete", [doorX, -0.02, -0.75], [2.6, BASE, 1.5], CONCRETE);
  builder.box("concrete", [doorX, -0.02, -1.65], [1.6, BASE / 2, 0.35], CONCRETE);
  builder.box("plain", [doorX, BASE, -0.03], [0.95, 2.08, 0.05], door);
  builder.box("plain", [doorX, BASE + 1.1, -0.05], [0.62, 0.72, 0.04], scaled(door, 1.25));
  builder.box("plain", [doorX, BASE + 2.08, -0.04], [1.2, 0.12, 0.08], WHITE, { bottom: true });
  for (const side of [-1, 1]) {
    builder.box("plain", [doorX + side * 0.54, BASE, -0.04], [0.12, 2.08, 0.07], WHITE);
    builder.box("plain", [doorX + side * 1.15, BASE, -1.35], [0.13, 2.3, 0.13], WHITE);
  }
  const [ya, yb] = [BASE + 2.3, BASE + 2.85];
  builder.face("shingles", [[doorX - 1.5, ya + 0.1, -1.75], [doorX + 1.5, ya + 0.1, -1.75], [doorX + 1.5, yb, 0], [doorX - 1.5, yb, 0]], roof);
  builder.face("plain", [[doorX + 1.5, ya, -1.75], [doorX - 1.5, ya, -1.75], [doorX - 1.5, ya, 0], [doorX + 1.5, ya, 0]], WHITE, { open: 0.45 });
  builder.box("plain", [doorX, ya - 0.05, -1.75], [3, 0.16, 0.05], WHITE, { bottom: true });
  for (const side of [-1, 1]) {
    const x = doorX + side * 1.47;
    const cheek: Point[] = [[x, ya, -1.72], [x, ya, 0], [x, yb, 0]];
    builder.face("plain", side > 0 ? cheek : [cheek[1], cheek[0], cheek[2]], WHITE, { open: 0.8 });
  }

  if (garage) {
    const [g0, g1] = wing > 0 ? [x1, x1 + garage] : [x0 - garage, x0];
    const [z0, z1] = [-1.4, 5.4];
    walls(site, spot, [g0, g1, z0, z1], BASE * 0.3, BASE + STORY - 0.1, color);
    footprint([g0, g1, z0, z1]);
    // Its gable faces the street: the same roof, turned by a quarter.
    const turned = on(spot, (g0 + g1) / 2, (z0 + z1) / 2, Math.PI / 2);
    gable(site, turned, [-(z1 - z0) / 2, (z1 - z0) / 2, -garage / 2, garage / 2], BASE + STORY - 0.1, garage * 0.3, roof, color);
    const middleDoor = on(spot, (g0 + g1) / 2, z0);
    builder.at(middleDoor);
    builder.box("plain", [0, 0, -0.02], [4.75, 2.25, 0.05], scaled(DARK, 1.5));
    for (let i = 0; i < 4; i++) builder.box("plain", [0, 0.03 + i * 0.55, -0.05], [4.7, 0.52, 0.03], scaled(WHITE, 0.92));
    builder.box("plain", [0, 2.25, -0.05], [5, 0.13, 0.08], WHITE, { bottom: true });
    for (const side of [-1, 1]) builder.box("plain", [side * 2.44, 0, -0.05], [0.13, 2.25, 0.08], WHITE);
    // The drive, from the garage to the street.
    const foot = builder.place([0, 0, 0]);
    site.drives.push({ x: foot[0], z: foot[2], width: 4.9, toward: Math.cos(spot.yaw ?? 0) > 0 ? -1 : 1 });
  }
  if (random() < 0.5) {
    builder.at(spot);
    const x = middle - wing * width * 0.3;
    builder.box("siding", [x, top, depth * 0.62], [0.9, 3.1, 0.65], tint("#8a5a4a"));
    builder.box("concrete", [x, top + 3.1, depth * 0.62], [1, 0.12, 0.75], CONCRETE, { bottom: true });
  }
  if (!simple) {
    for (let i = 0; i < 5; i++) {
      const x = x0 + 0.8 + ((width - 1.6) * i) / 4;
      if (Math.abs(x - doorX) < 1.9) continue;
      const [px, , pz] = ((builder.at(spot), builder.place([x, 0, -0.85])));
      plant(site, { x: px, z: pz, height: 0.8 + random() * 0.4, seed: seed * 13 + i, kind: "shrub", detail: 0.45, leaves: GREENS[(seed + i) % GREENS.length] });
    }
  }
}

/** A red barn with a hipped-gable (gambrel) metal roof and its silo. */
export function barn(site: Site, spot: Spot): void {
  const { builder } = site;
  const [half, depth, wall] = [5.6, 17, 4.4];
  const red = tint("#8e3129");
  const metal = tint("#a3a8aa");
  walls(site, spot, [-half, half, 0, depth], 0.3, wall, red, "metal");
  builder.at(spot);
  // The roof's outline from the left eave over the ridge to the right one.
  const line: [number, number][] = [[-half - 0.5, wall - 0.35], [-half * 0.66, wall + 2.7], [0, wall + 4.2], [half * 0.66, wall + 2.7], [half + 0.5, wall - 0.35]];
  const [front, back] = [-0.6, depth + 0.6];
  for (let i = 0; i < 4; i++) {
    const [[ax, ay], [bx, by]] = [line[i], line[i + 1]];
    builder.face("metal", [[ax, ay + 0.1, back], [ax, ay + 0.1, front], [bx, by + 0.1, front], [bx, by + 0.1, back]].map((p) => p as Point), metal);
    builder.face("plain", [[ax, ay, front], [ax, ay, back], [bx, by, back], [bx, by, front]].map((p) => p as Point), WHITE, { open: 0.45 });
    for (const z of [front, back]) builder.beam("plain", [ax, ay, z], [bx, by, z], 0.05, 0.28, WHITE);
  }
  const face: [number, number][] = [[-half, wall], [half, wall], [half * 0.66, wall + 2.65], [0, wall + 4.1], [-half * 0.66, wall + 2.65]];
  builder.face("metal", face.map(([x, y]): Point => [x, y, 0]), red);
  builder.face("metal", face.map(([x, y]): Point => [-x, y, depth]), red);
  // Big sliding doors with crossed braces, and the hayloft's door above.
  const leaf = (x: number, y: number, width: number, height: number) => {
    builder.box("metal", [x, y, -0.05], [width, height, 0.08], scaled(red, 0.8), { bottom: true });
    const [a, b, c, d] = [x - width / 2, x + width / 2, y, y + height];
    for (const [p, q] of [[[a, c], [b, c]], [[a, d], [b, d]], [[a, c], [a, d]], [[b, c], [b, d]], [[a, c], [b, d]], [[a, d], [b, c]]]) {
      builder.beam("plain", [p[0], p[1], -0.11], [q[0], q[1], -0.11], 0.04, 0.16, WHITE);
    }
  };
  leaf(-1.3, 0.15, 2.5, 3.4);
  leaf(1.3, 0.15, 2.5, 3.4);
  leaf(0, wall + 0.7, 1.7, 1.8);
  windowRow(site, on(spot, -half, depth / 2, Math.PI / 2), depth - 3, 1.5, () => 0.5, 1);
  windowRow(site, on(spot, half, depth / 2, -Math.PI / 2), depth - 3, 1.5, () => 0.5, 1);
  builder.at(spot);
  const solid = line.flatMap(([x, y]): Point[] => [[x, y, front], [x, y, back]]);
  site.map.shadow([...solid, [-half, 0, 0], [half, 0, 0], [half, 0, depth], [-half, 0, depth]].map((p) => builder.place(p as Point)));
  const feet = ([[-half, 0, 0], [half, 0, 0], [half, 0, depth], [-half, 0, depth]] as Point[]).map((p) => builder.place(p));
  site.map.contact(feet.map(([x, , z]) => [x, z]), 1.4);

  const silo = on(spot, half + 3.6, depth * 0.55);
  builder.at(silo);
  const steps = Array.from({ length: 6 }, (_, i) => (i / 5) * (Math.PI / 2));
  builder.limb("concrete", [[0, -0.1, 0], [0, 11, 0]], [2.3, 2.3], 24, tint("#cfccc4"), [0.8, 1]);
  builder.limb("metal", steps.map((a): Point => [0, 11 + Math.sin(a) * 1.9, 0]), steps.map((a) => Math.max(0.02, Math.cos(a) * 2.36)), 24, metal);
  const [sx, , sz] = builder.place([0, 0, 0]);
  const round = Array.from({ length: 12 }, (_, i): [number, number] => [sx + Math.cos((i / 6) * Math.PI) * 2.3, sz + Math.sin((i / 6) * Math.PI) * 2.3]);
  site.map.shadow(round.flatMap(([x, z]): Point[] => [[x, 0, z], [x, 11.5, z]]));
  site.map.contact(round, 1.2);
}
