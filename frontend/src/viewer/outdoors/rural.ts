import { railFence } from "./fences";
import { type Point, randomFrom, scaled, tint } from "./geometry";
import { barn, house } from "./houses";
import type { Rect } from "./lot";
import type { Palette } from "./materials";
import { LAWN_Y, type Site } from "./site";
import { GREENS, plant } from "./trees";

export const RURAL: Palette = {
  lush: tint("#6f8638"),
  dry: tint("#b5a368"),
  far: tint("#7e8049"),
  haze: tint("#bccbd8"),
};

const YARD = 0.12; // m, mown now and then
const PASTURE = 0.4;
const GRAVEL = tint("#a89c88");
const STRAW = tint("#c2a765");
const ROAD: [number, number] = [5, 10.5]; // m from the front property line

/** A farmhouse lot in open country: pasture and hay fields up to the hills, a barn, and a gravel road past the gate. */
export function rural(site: Site): void {
  const { lot, map, builder } = site;
  const { front, back, side } = site;
  const random = randomFrom(1862);
  const half = map.size / 2;
  map.lawn({ x0: -half, x1: half, z0: -half, z1: half }, PASTURE, 0.42);
  // Uneven patches, so the pasture isn't one color.
  for (let i = 0; i < 90; i++) {
    const [x, z] = [(random() - 0.5) * map.size, (random() - 0.5) * map.size];
    const [w, d] = [4 + random() * 14, 3 + random() * 8];
    map.lawn({ x0: x, x1: x + w, z0: z, z1: z + d }, PASTURE * (0.75 + random() * 0.4), 0.3 + random() * 0.3);
  }
  // Fields: mown hay behind the lot, ripe grain to one side.
  const hay: Rect = { x0: -half, x1: half, z0: back + 22, z1: half };
  map.lawn(hay, 0.07, 0.85);
  for (let x = -half; x < half; x += 4) map.lawn({ x0: x, x1: x + 2, z0: hay.z0, z1: hay.z1 }, 0.09, 0.72);
  map.lawn({ x0: -half, x1: -side - 24, z0: front - 2, z1: back + 20 }, 0.62, 0.95);
  map.lawn({ x0: -half, x1: half, z0: front - ROAD[1] - 3.5, z1: front - 0.5 }, 0.16, 0.32); // verges

  map.lawn({ x0: -side, x1: side, z0: front, z1: back }, YARD, 0.22);
  for (const [x0, z0, x1, z1] of [[-side, front, side, front], [-side, back, side, back], [-side, front, -side, back], [side, front, side, back]]) {
    map.lawn({ x0: x0 - 0.18, x1: x1 + 0.18, z0: z0 - 0.18, z1: z1 + 0.18 }, 0.3, 0.4);
  }

  const driveSide = lot.entrance && lot.entrance.x > 0 ? -1 : 1;
  const driveX = driveSide * (side - 3);
  const [roadNear, roadFar] = [front - ROAD[0], front - ROAD[1]];
  const pebbles = (area: Rect, shade = 1) => site.pave(area, "gravel", scaled(GRAVEL, shade));
  pebbles({ x0: -600, x1: 600, z0: roadFar, z1: roadNear });
  // Two wheel tracks, packed darker, on the road and the drive.
  for (const z of [roadFar + 1, roadFar + 3.3]) pebbles({ x0: -600, x1: 600, z0: z, z1: z + 1 }, 0.84);
  const driveEnd = Math.min(lot.house.z0 + 4, back - 5);
  pebbles({ x0: driveX - 1.6, x1: driveX + 1.6, z0: roadNear, z1: driveEnd });
  for (const x of [driveX - 1.15, driveX + 0.5]) pebbles({ x0: x, x1: x + 0.65, z0: roadNear, z1: driveEnd }, 0.84);
  const walkX = lot.entrance?.x ?? null;
  if (walkX !== null) {
    // Stepping stones from the front door to the gate.
    for (let z = lot.house.z0 - 0.75; z > front + 0.3; z -= 0.78) {
      site.pave({ x0: walkX - 0.42, x1: walkX + 0.42, z0: z, z1: z + 0.58 }, "concrete", tint("#a5a197"));
    }
  }
  for (const door of lot.doors) {
    const [dx, dz] = door.out;
    const [cx, cz] = [door.x + dx * 0.65, door.z + dz * 0.65];
    const [w, d] = dx ? [0.65, 0.9] : [0.9, 0.65];
    site.pave({ x0: cx - w, x1: cx + w, z0: cz - d, z1: cz + d }, "concrete", tint("#a5a197"));
  }

  // The property line, and the pastures' own fences beyond it.
  const gates = [{ at: driveX + side, width: 3.5 }];
  gates.push({ at: (walkX ?? 0) + side, width: 1.2 });
  railFence(site, [-side, front], [side, front], { gates });
  railFence(site, [side, front], [side, back], { seed: 5 });
  railFence(site, [side, back], [-side, back], { seed: 6 });
  railFence(site, [-side, back], [-side, front], { seed: 7 });
  for (const [from, to] of [
    [[side, front], [95, front]],
    [[-95, front], [-side, front]],
    [[95, roadFar - 2.5], [-95, roadFar - 2.5]],
    [[side + 24, front], [side + 24, back + 20]],
    [[95, back + 20], [-95, back + 20]],
  ] as [[number, number], [number, number]][]) {
    railFence(site, from, to, { simple: true, seed: Math.round(from[0]) });
  }

  // The neighbors: a barn past the pasture, a farmhouse across the road.
  barn(site, { x: side + 40, z: back + 30, yaw: 0.35 });
  house(site, { x: -34, z: roadFar - 30, yaw: Math.PI, seed: 8 });
  house(site, { x: -side - 62, z: back + 34, yaw: 0.4, seed: 5, noGarage: true });
  for (const [x, z, height] of [[-46, roadFar - 24, 11], [-20, roadFar - 38, 12], [-28, roadFar - 44, 10], [-side - 50, back + 30, 11], [side + 27, back + 38, 12], [side + 60, back + 34, 10]]) {
    plant(site, { x, z, height, seed: Math.round(x), detail: 0.3, leaves: GREENS[2] });
  }
  // Round bales in the hay field.
  for (let i = 0; i < 16; i++) {
    const [x, z] = [-58 + (i % 6) * 19 + random() * 8, back + 30 + Math.floor(i / 6) * 17 + random() * 7];
    if (Math.abs(x - side - 40) < 18) continue;
    builder.at({ x, z, yaw: random() * 3 });
    const r = 0.75;
    builder.limb("bark", [[-0.65, r, 0], [0.65, r, 0]], [r, r], 18, STRAW, 0.95);
    for (const end of [-1, 1]) {
      const ring = Array.from({ length: 18 }, (_, k): Point => [end * 0.65, r + Math.sin((k / 9) * Math.PI) * r, Math.cos((k / 9) * Math.PI) * r]);
      builder.face("bark", end > 0 ? ring.reverse() : ring, scaled(STRAW, 0.85));
    }
    map.blob([x, r, z], r * 1.05, 0.95);
    map.contact([[x - 0.6, z - 0.4], [x + 0.6, z - 0.4], [x + 0.6, z + 0.4], [x - 0.6, z + 0.4]], 0.8);
  }

  // Power poles along the road, with sagging wires.
  const wood = tint("#75695b");
  const poleZ = roadFar - 1.4;
  const poles = [-128, -86, -44, -2, 40, 82, 124].map((x) => x + 7);
  poles.forEach((x, i) => {
    builder.at({ x, z: poleZ });
    builder.limb("bark", [[0, -0.1, 0], [0, 9.2, 0]], [0.16, 0.11], 9, wood);
    builder.beam("boards", [0.13, 8.56, -1.15], [0.13, 8.56, 1.15], 0.1, 0.12, wood);
    for (const z of [-1, 0.35, 1]) builder.box("plain", [0.13, 8.62, z], [0.07, 0.14, 0.07], tint("#8f9a98"));
    map.shadow([[x - 0.12, 0, poleZ], [x + 0.12, 0, poleZ], [x - 0.1, 9.2, poleZ], [x + 0.1, 9.2, poleZ]]);
    if (i === poles.length - 1) return;
    const span = poles[i + 1] - x;
    for (const z of [-1, 0.35, 1]) {
      for (let k = 0; k < 10; k++) {
        const wire = (t: number): Point => [0.13 + t * span, 8.76 - 4 * 0.75 * t * (1 - t), z];
        builder.beam("plain", wire(k / 10), wire((k + 1) / 10), 0.016, 0.016, tint("#2b2c2d"));
      }
    }
  });

  // Hedgerows between the fields and a few old trees; the hills are the photo's.
  for (let i = 0; i < 46; i++) {
    const t = i / 45;
    const row = i % 3;
    const [x, z] = row === 0 ? [-half - 6 + random() * 6, front - 60 + t * 190] : row === 1 ? [-90 + t * 230, back + 86 + random() * 8] : [half + 6 + random() * 8, front - 80 + t * 170];
    plant(site, { x, z, height: 6 + random() * 6, seed: 700 + i, detail: 0.15, leaves: GREENS[i % GREENS.length] });
  }
  for (const [x, z, height, detail] of [[side + 13, back + 9, 10.5, 0.55], [-side - 15, front + 5, 9.5, 0.55], [12, roadFar - 13, 9, 0.4]]) {
    plant(site, { x, z, height, seed: Math.round(height * 10), detail, leaves: GREENS[0] });
  }
  const own = [
    { x: -driveSide * (side - 2.1), z: back - 2.3, height: 7.6 },
    { x: -driveSide * (side - 1.9), z: front + 2.2, height: 6.6 },
  ].filter(({ x, z }) => walkX === null || z > lot.house.z0 || Math.abs(x - walkX) > 2);
  own.forEach((tree, i) => {
    plant(site, { ...tree, seed: 95 + i, leaves: GREENS[(i + 2) % GREENS.length] });
    site.trunks.push({ x: tree.x, z: tree.z, radius: 0.22 });
  });

  // A mailbox by the drive.
  const boxX = driveX - driveSide * 2.3;
  builder.at({ x: boxX, z: roadNear + 0.7 });
  builder.beam("boards", [0, -0.05, 0], [0, 1.05, 0], 0.1, 0.1, scaled(wood, 1.2));
  builder.box("metal", [0, 1.05, -0.08], [0.2, 0.17, 0.48], tint("#9ba1a3"), { bottom: true });
  builder.limb("metal", [[0, 1.22, -0.32], [0, 1.22, 0.16]], [0.1, 0.1], 10, tint("#9ba1a3"));
  builder.box("plain", [0.115, 1.2, 0.02], [0.012, 0.13, 0.04], tint("#b3261e"), { bottom: true });
  site.boxShadow({ x0: boxX - 0.1, x1: boxX + 0.1, z0: roadNear + 0.4, z1: roadNear + 0.9 }, LAWN_Y + 1.3, 1);
}
