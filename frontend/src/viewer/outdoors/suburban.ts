import { picketFence, privacyFence } from "./fences";
import { randomFrom, tint } from "./geometry";
import { house } from "./houses";
import type { Rect } from "./lot";
import type { Palette } from "./materials";
import { LAWN_Y, type Site } from "./site";
import { GREENS, plant } from "./trees";

export const SUBURBAN: Palette = {
  lush: tint("#6c8c38"),
  dry: tint("#a89f5c"),
  far: tint("#7f9a4c"),
  haze: tint("#c3d3de"),
};

const LAWN = 0.09; // m, mown a week ago
const EDGE = 0.2; // m along the fences, where the mower doesn't reach
const CONCRETE = tint("#b5b1a7");
const ASPHALT = tint("#6a6a6b");
const ROAD_Y = LAWN_Y - 0.13;
const WALK_WIDTH = 1.2;
const DRIVE_WIDTH = 3;

/** Distances from the front property line toward the street (m). */
const STREET = { sidewalk: [0.4, 1.9], curb: [3.9, 4.05], gutter: 0.4, road: 8.4 } as const;

/** A quiet street: the lot in a row of neighbors, more houses across the road and behind the back fence. */
export function suburban(site: Site): void {
  const { lot, map, builder } = site;
  const { front, back, side } = site;
  const random = randomFrom(2026);
  const everywhere: Rect = { x0: -map.size, x1: map.size, z0: -map.size, z1: map.size };
  map.lawn(everywhere, LAWN, 0.2);

  // Neighboring lots in rows; every owner's lawn is a little different.
  const plot = Math.min(26, Math.max(18, lot.width));
  const nearCurb = front - STREET.curb[1];
  const farCurb = nearCurb - STREET.road;
  const across = farCurb - (STREET.curb[1] - STREET.curb[0]) - STREET.curb[0];
  const rows: { z0: number; z1: number; first: number; count: number; houseZ: number; yaw: number }[] = [
    { z0: front, z1: back, first: side, count: 4, houseZ: front + 6.5, yaw: 0 },
    { z0: front, z1: back, first: -side - 4 * plot, count: 4, houseZ: front + 6.5, yaw: 0 },
    { z0: across - 28, z1: across, first: -4.4 * plot, count: 9, houseZ: across - 6.5, yaw: Math.PI },
    { z0: back, z1: back + 28, first: -3.6 * plot, count: 8, houseZ: back + 20, yaw: Math.PI },
  ];
  let seed = 11;
  for (const row of rows) {
    for (let i = 0; i < row.count; i++) {
      const [x0, x1] = [row.first + i * plot, row.first + (i + 1) * plot];
      const x = (x0 + x1) / 2;
      map.lawn({ x0, x1, z0: row.z0, z1: row.z1 }, LAWN * (0.8 + random() * 0.6), random() * 0.55);
      const distance = Math.hypot(x, row.houseZ);
      house(site, { x, z: row.houseZ, yaw: row.yaw, seed: seed++, simple: distance > 45 || row.z0 === back, noGarage: plot < 19 });
      // Trees in the front and back yards.
      const outward = Math.cos(row.yaw);
      for (const [dx, dz, chance] of [[-0.32, -4.5, 0.55], [0.34, 13.5, 0.8], [-0.2, 15.5, 0.5]]) {
        if (random() > chance) continue;
        const z = row.houseZ + dz * outward;
        if (z < row.z0 + 1.5 || z > row.z1 - 1.5) continue;
        const kind = random() < 0.2 ? "conifer" : "broadleaf";
        plant(site, { x: x + dx * plot, z, height: 6.5 + random() * 4, seed: seed * 5 + Math.round(dz), kind, detail: distance > 40 ? 0.2 : 0.42, leaves: kind === "conifer" ? undefined : GREENS[Math.floor(random() * GREENS.length)] });
      }
    }
  }

  // The lot itself: a striped lawn, longer along the fences.
  map.lawn({ x0: -side, x1: side, z0: front, z1: back }, LAWN, 0.1);
  for (let x = -side; x < side; x += 1.1) map.lawn({ x0: x, x1: Math.min(x + 0.55, side), z0: front, z1: back }, LAWN * 0.96, 0.19);
  for (const [x0, z0, x1, z1] of [[-side, front, side, front], [-side, back, side, back], [-side, front, -side, back], [side, front, side, back]]) {
    map.lawn({ x0: x0 - 0.13, x1: x1 + 0.13, z0: z0 - 0.13, z1: z1 + 0.13 }, EDGE, 0.25);
  }

  // The street, its gutters, sidewalks and curbs.
  const far = 600;
  const driveSide = lot.entrance && lot.entrance.x > 0 ? -1 : 1;
  const driveX = driveSide * (side - 3);
  const drive: Rect = { x0: driveX - DRIVE_WIDTH / 2, x1: driveX + DRIVE_WIDTH / 2, z0: nearCurb, z1: Math.min(lot.house.z0 + 1.5, 0) };
  const walkX = lot.entrance?.x ?? null;
  site.pave({ x0: -far, x1: far, z0: farCurb, z1: nearCurb }, "asphalt", ASPHALT, ROAD_Y);
  for (const z0 of [farCurb, nearCurb - STREET.gutter]) {
    site.pave({ x0: -far, x1: far, z0, z1: z0 + STREET.gutter }, "concrete", CONCRETE, ROAD_Y);
  }
  const [near, wide] = STREET.sidewalk;
  site.pave({ x0: -far, x1: far, z0: front - wide, z1: front - near }, "concrete", CONCRETE);
  site.pave({ x0: -far, x1: far, z0: across + near, z1: across + wide }, "concrete", CONCRETE);
  const openings: { x0: number; x1: number; at: number }[] = [{ x0: drive.x0, x1: drive.x1, at: nearCurb }];
  site.pave(drive, "concrete", tint("#bcb8ae"));
  for (const { x, z, width, toward } of site.drives) {
    if (Math.abs(x) > 70) continue; // too far down the street to see
    const street = toward < 0 ? (z > back ? null : nearCurb) : z < front ? farCurb : null;
    if (street === null) {
      site.pave({ x0: x - width / 2, x1: x + width / 2, z0: z, z1: z + 8 }, "concrete", CONCRETE);
      continue;
    }
    site.pave({ x0: x - width / 2, x1: x + width / 2, z0: Math.min(z, street), z1: Math.max(z, street) }, "concrete", CONCRETE);
    openings.push({ x0: x - width / 2, x1: x + width / 2, at: street });
  }
  if (walkX !== null) {
    site.pave({ x0: walkX - WALK_WIDTH / 2, x1: walkX + WALK_WIDTH / 2, z0: front - near, z1: lot.house.z0 }, "concrete", CONCRETE);
  }
  for (const door of lot.doors) {
    // A slab to step out on at every outside door.
    const [dx, dz] = door.out;
    const [cx, cz] = [door.x + dx * 0.7, door.z + dz * 0.7];
    const [w, d] = dx ? [0.7, 0.9] : [0.9, 0.7];
    site.pave({ x0: cx - w, x1: cx + w, z0: cz - d, z1: cz + d }, "concrete", CONCRETE);
  }
  for (const at of [farCurb, nearCurb]) {
    const outward = at === nearCurb ? 1 : -1;
    const gaps = openings.filter((o) => o.at === at).sort((a, b) => a.x0 - b.x0);
    let x = -150;
    builder.at({ x: 0, z: at });
    const curb = (from: number, to: number) => {
      for (let a = from; a < to - 0.01; a += 30) {
        const b = Math.min(a + 30, to);
        builder.box("concrete", [(a + b) / 2, ROAD_Y - 0.05, outward * 0.075], [b - a, 0.05 - ROAD_Y + LAWN_Y + 0.01, 0.15], CONCRETE);
      }
    };
    for (const { x0, x1 } of gaps) {
      curb(x, x0);
      // A ramp where a drive meets the street.
      const [low, high] = [at - outward * 0.35, at];
      const corners: [number, number, number][] = [[x0, ROAD_Y + 0.005, low - at], [x1, ROAD_Y + 0.005, low - at], [x1, LAWN_Y + 0.005, high - at], [x0, LAWN_Y + 0.005, high - at]];
      builder.face("concrete", outward > 0 ? corners : corners.reverse(), CONCRETE);
      x = x1;
    }
    curb(x, 150);
  }

  // The property line: a picket fence to the street, a privacy fence around the back.
  const gates = [{ at: driveX + side, width: DRIVE_WIDTH + 0.2 }];
  if (walkX !== null) gates.push({ at: walkX + side, width: WALK_WIDTH + 0.1 });
  else gates.push({ at: side, width: WALK_WIDTH });
  const setback = Math.min(lot.house.z0 + 0.4, back - 4);
  picketFence(site, [-side, front], [side, front], { gates });
  picketFence(site, [side, front], [side, setback], { seed: 5 });
  picketFence(site, [-side, setback], [-side, front], { seed: 6 });
  privacyFence(site, [side, setback], [side, back], { seed: 7 });
  privacyFence(site, [side, back], [-side, back], { seed: 8 });
  privacyFence(site, [-side, back], [-side, setback], { seed: 9 });
  // The neighbors' back yards.
  for (const direction of [1, -1]) {
    for (let i = 0; i < 4; i++) {
      const [a, b] = [side + i * plot, side + (i + 1) * plot];
      privacyFence(site, [direction * (direction > 0 ? b : a), back], [direction * (direction > 0 ? a : b), back], { simple: true, seed: 20 + i });
      privacyFence(site, [direction * b, front + 13], [direction * b, back], { simple: true, seed: 30 + i });
    }
  }
  for (let i = 0; i <= 8; i++) {
    const x = (i - 3.6) * plot;
    privacyFence(site, [x, back], [x, back + 13], { simple: true, seed: 40 + i });
  }

  // Trees along the street, clear of gates and drives.
  const taken = openings.map(({ x0, x1 }) => [x0 - 1.4, x1 + 1.4]);
  if (walkX !== null) taken.push([walkX - 2.2, walkX + 2.2]);
  for (const z of [front - 2.9, across + 2.9]) {
    for (let x = -78; x <= 78; x += 13) {
      const at = x + (random() - 0.5) * 3 + (z < farCurb ? 6 : 0);
      if (taken.some(([a, b]) => at > a && at < b)) continue;
      plant(site, { x: at, z, height: 7.5 + random() * 2.5, seed: Math.round(at * 3 + z), detail: Math.abs(at) < 22 ? 0.7 : 0.25, leaves: GREENS[1] });
    }
  }
  // Woods beyond the last houses, up to the photo's own horizon.
  for (let i = 0; i < 80; i++) {
    const angle = (i / 80) * Math.PI * 2 + random() * 0.05;
    const distance = 98 + random() * 45;
    const [x, z] = [Math.sin(angle) * distance, Math.cos(angle) * distance];
    if (Math.abs(z - (nearCurb + farCurb) / 2) < 8 && distance < 125) continue;
    plant(site, { x, z, height: 9 + random() * 6, seed: 500 + i, kind: random() < 0.25 ? "conifer" : "broadleaf", detail: 0.13, leaves: random() < 0.75 ? GREENS[i % GREENS.length] : undefined });
  }

  // The lot's own trees and shrubs, in the corners, away from the drive.
  const own = [
    { x: -driveSide * (side - 1.9), z: back - 2.1, height: 7.4 },
    { x: driveSide * (side - 1.8), z: back - 1.9, height: 6.6 },
    { x: -driveSide * (side - 1.8), z: front + 2, height: 6.4 },
  ].filter(({ x, z }) => walkX === null || z > lot.house.z0 || Math.abs(x - walkX) > 2);
  own.forEach((tree, i) => {
    plant(site, { ...tree, seed: 90 + i, leaves: GREENS[(i * 2 + 1) % GREENS.length] });
    site.trunks.push({ x: tree.x, z: tree.z, radius: 0.2 });
  });
  for (let i = 0; i < 6; i++) {
    const x = (i / 5 - 0.5) * (lot.width - 9) + (random() - 0.5);
    const height = 0.8 + random() * 0.5;
    plant(site, { x, z: back - 0.85, height, seed: 120 + i, kind: "shrub", leaves: GREENS[i % GREENS.length] });
    site.trunks.push({ x, z: back - 0.85, radius: height * 0.35 });
  }

  // Mailboxes at the curb and street lamps.
  const mailbox = (x: number, z: number, yaw: number) => {
    builder.at({ x, z, yaw });
    builder.beam("boards", [0, -0.05, 0], [0, 1.05, 0], 0.09, 0.09, tint("#d9d6cf"));
    builder.box("metal", [0, 1.05, -0.08], [0.2, 0.17, 0.48], tint("#30363b"), { bottom: true });
    builder.limb("metal", [[0, 1.22, -0.32], [0, 1.22, 0.16]], [0.1, 0.1], 10, tint("#30363b"));
    builder.box("plain", [0.115, 1.2, 0.02], [0.012, 0.13, 0.04], tint("#b3261e"), { bottom: true });
    site.boxShadow({ x0: x - 0.1, x1: x + 0.1, z0: z - 0.2, z1: z + 0.2 }, 1.25, 1);
  };
  mailbox(driveX - driveSide * (DRIVE_WIDTH / 2 + 0.6), nearCurb + 0.55, 0);
  for (const { x, z, width, toward } of site.drives) {
    if (z < back && Math.abs(x) < 60) mailbox(x + width / 2 + 0.6, toward < 0 ? nearCurb + 0.55 : farCurb - 0.55, toward < 0 ? 0 : Math.PI);
  }
  for (const x of [-38, 4 + side, 52]) {
    builder.at({ x, z: farCurb - 0.6, yaw: Math.PI });
    const iron = tint("#2f3335");
    builder.limb("metal", [[0, -0.1, 0], [0, 0.6, 0], [0, 4.4, 0]], [0.1, 0.06, 0.045], 8, iron);
    builder.limb("metal", [[0, 4.4, 0], [0, 4.75, -0.25], [0, 4.8, -0.9]], [0.045, 0.04, 0.035], 6, iron);
    builder.box("metal", [0, 4.68, -1.05], [0.24, 0.12, 0.5], iron, { bottom: true });
  }
}
