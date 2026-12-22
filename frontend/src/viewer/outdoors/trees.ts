import { type Point, plus, randomFrom, scaled, tint, type Tint, unit, cross, dot } from "./geometry";
import type { Site } from "./site";

export interface TreeOptions {
  x: number;
  z: number;
  /** Total height (m). */
  height: number;
  seed: number;
  kind?: "broadleaf" | "conifer" | "shrub";
  leaves?: Tint;
  /** Share of the twigs to draw, larger ones the fewer there are: 1 beside the lot, less for trees that stay far away. */
  detail?: number;
}

const BARK = tint("#7d6f60");
export const GREENS = ["#586c31", "#617936", "#4b6331", "#6c7f3c", "#516c3a"].map(tint);
const CONIFER = tint("#425e3e");

/** Puts one twig card (a picture of a leafy branch end) with its cut end at `base`, growing along `up`. */
function twig(site: Site, base: Point, up: Point, flat: Point, size: number, picture: number, color: Tint, open: number, normal: Point): void {
  const right = unit(cross(up, flat));
  const half = size / 2;
  const tip = plus(base, up, size);
  // A little inside the picture's cell, or the neighboring twigs would show as lines along the card's edge.
  const inset = 0.008;
  const [u, v] = [(picture % 2) / 2 + inset, (picture < 2 ? 0.5 : 0) + inset];
  const [u2, v2] = [u + 0.5 - 2 * inset, v + 0.5 - 2 * inset];
  const [low, high] = [open * 0.8, Math.min(1, open * 1.08)];
  site.builder.face("leaves", [plus(base, right, -half), plus(base, right, half), plus(tip, right, half), plus(tip, right, -half)], color, {
    uv: [[u, v], [u2, v], [u2, v2], [u, v2]],
    open: [low, low, high, high],
    normals: [normal, normal, normal, normal],
  });
}

function onSphere(random: () => number): Point {
  const y = random() * 2 - 1;
  const angle = random() * Math.PI * 2;
  const r = Math.sqrt(1 - y * y);
  return [Math.cos(angle) * r, y, Math.sin(angle) * r];
}

/** A maple- or oak-like tree: limbs carry rounded masses of leaves around a common crown. */
function broadleaf(site: Site, { height, leaves = GREENS[0], detail = 1 }: TreeOptions, random: () => number): void {
  const { builder } = site;
  const wide = height * (0.3 + random() * 0.07);
  const tall = height * 0.36;
  const middle: Point = [0, height - tall * 1.02, 0];
  const trunk = height * 0.021 + 0.03;
  const fork: Point = [(random() - 0.5) * 0.3, height * (0.24 + random() * 0.06), (random() - 0.5) * 0.3];
  const sides = detail > 0.5 ? 9 : 5;
  const top: Point = [fork[0] * 1.5, middle[1], fork[2] * 1.5];
  builder.limb("bark", [[0, -0.1, 0], [0, 0.25, 0], fork, top], [trunk * 1.55, trunk * 1.08, trunk * 0.85, trunk * 0.3], sides, BARK, [0.7, 0.85, 0.7, 0.35]);

  const masses: { at: Point; radius: number }[] = [{ at: middle, radius: wide * 0.55 }];
  const count = Math.round(11 + random() * 4);
  const spin = random() * 6.28;
  for (let i = 0; i < count; i++) {
    const y = 0.95 - (1.5 * (i + 0.5)) / count; // from the top down to well below the crown's middle
    const angle = spin + i * 2.399963;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const out = 0.58 * (0.88 + random() * 0.28);
    masses.push({
      at: [Math.cos(angle) * r * wide * out, middle[1] + y * tall * out * 1.05, Math.sin(angle) * r * wide * out],
      radius: wide * (0.36 + random() * 0.14),
    });
  }
  const perMass = Math.max(5, Math.round(46 * detail));
  const size = (0.095 * height + 0.32) * Math.min(2.1, 0.72 / Math.sqrt(detail) + 0.28);
  for (const { at, radius } of masses) {
    if (at !== middle && detail > 0.3) {
      const start: Point = [fork[0], fork[1] + random() * height * 0.12, fork[2]];
      const bend: Point = [start[0] + (at[0] - start[0]) * 0.5, start[1] + (at[1] - start[1]) * 0.38, start[2] + (at[2] - start[2]) * 0.5];
      builder.limb("bark", [start, bend, at], [trunk * 0.5, trunk * 0.32, trunk * 0.08], 5, BARK, [0.55, 0.45, 0.35]);
    }
    for (let i = 0; i < perMass; i++) {
      const out = onSphere(random);
      const fromMiddle = unit([at[0] / wide + out[0] * 0.4, (at[1] - middle[1]) / tall + out[1] * 0.4, at[2] / wide + out[2] * 0.4]);
      if (dot(out, fromMiddle) < -0.35 && detail > 0.3) continue; // hidden inside the crown
      const base = plus(at, out, radius * (0.35 + random() * 0.45));
      const up = unit(plus(plus(out, onSphere(random), 0.55), [0, 1, 0], 0.15));
      const tip = plus(base, up, size * 0.7);
      const depth = Math.hypot(tip[0] / wide, (tip[1] - middle[1]) / tall, tip[2] / wide);
      const open = (0.3 + 0.7 * Math.min(1, Math.max(0, (depth - 0.35) / 0.65))) * (0.78 + 0.22 * Math.min(1, Math.max(0, (tip[1] - middle[1]) / tall + 0.6)));
      const normal = unit(plus(plus(fromMiddle, out, 0.8), [0, 1, 0], 0.15));
      const color = scaled(leaves, 0.85 + random() * 0.3);
      twig(site, base, up, onSphere(random), size * (0.8 + random() * 0.45), Math.floor(random() * 3), color, open, normal);
    }
    const [x, y, z] = builder.place(at);
    for (let i = 0; i < (detail > 0.5 ? 26 : 1); i++) {
      // Near trees throw dappled shade, far ones a plain one.
      const [ox, oy, oz] = detail > 0.5 ? onSphere(random).map((c) => c * radius * 0.95) : [0, 0, 0];
      site.map.blob([x + ox, y + oy, z + oz], detail > 0.5 ? radius * (0.16 + random() * 0.2) : radius * 1.15, detail > 0.5 ? 0.62 : 0.8);
    }
  }
}

/** A spruce-like tree: whorls of drooping branches, shorter toward the top. */
function conifer(site: Site, { height, leaves = CONIFER, detail = 1 }: TreeOptions, random: () => number): void {
  const { builder, map } = site;
  const wide = height * (0.2 + random() * 0.04);
  builder.limb("bark", [[0, -0.1, 0], [0, height * 0.5, 0], [0, height * 0.97, 0]], [height * 0.018 + 0.04, height * 0.011, 0.01], detail > 0.5 ? 7 : 5, BARK, [0.7, 0.35, 0.8]);
  const step = (0.028 * height + 0.12) / Math.sqrt(detail);
  for (let y = height * 0.07; y < height * 0.97; y += step) {
    const up = y / height;
    const length = wide * (1 - up) ** 0.85 * (0.85 + random() * 0.3) + 0.25;
    const branches = Math.max(4, Math.round((5 + 4 * (1 - up)) * Math.sqrt(detail)));
    const spin = random() * 6.28;
    for (let i = 0; i < branches; i++) {
      const angle = spin + ((i + random() * 0.5) / branches) * Math.PI * 2;
      const droop = -0.12 - 0.3 * (1 - up) + random() * 0.15 + up * 0.35;
      const ahead = unit([Math.cos(angle), droop, Math.sin(angle)]);
      const roll = (random() - 0.5) * 1.5;
      const level = unit(cross([0, 1, 0], ahead));
      const flat = unit(plus(cross(ahead, level), level, Math.tan(roll)));
      const base: Point = [ahead[0] * length * 0.08, y, ahead[2] * length * 0.08];
      const open = 0.5 + 0.5 * up + random() * 0.1;
      twig(site, base, ahead, flat, length * (1.05 / Math.sqrt(Math.sqrt(detail))), 3, scaled(leaves, 0.85 + random() * 0.3), Math.min(1, open), unit([ahead[0], 0.55, ahead[2]]));
    }
    const [x, , z] = builder.place([0, 0, 0]);
    map.blob([x, y, z], length * 0.8, 0.55);
  }
}

/** A round garden shrub. */
function shrub(site: Site, { height, leaves = GREENS[2], detail = 1 }: TreeOptions, random: () => number): void {
  const count = Math.round(90 * detail);
  for (let i = 0; i < count; i++) {
    const out = onSphere(random);
    out[1] = Math.abs(out[1]);
    const base: Point = [out[0] * height * 0.36, 0.05 + out[1] * height * 0.42, out[2] * height * 0.36];
    const up = unit(plus(out, onSphere(random), 0.5));
    const open = 0.45 + 0.55 * out[1];
    twig(site, base, up, onSphere(random), height * (0.34 + random() * 0.14), Math.floor(random() * 3), scaled(leaves, 0.8 + random() * 0.4), open, unit(plus(out, [0, 1, 0], 0.3)));
  }
  site.map.blob(site.builder.place([0, height * 0.45, 0]), height * 0.6, 0.85);
}

export function plant(site: Site, options: TreeOptions): void {
  const random = randomFrom(options.seed * 7919 + 17);
  site.builder.at({ x: options.x, z: options.z, yaw: random() * Math.PI * 2 });
  ({ broadleaf, conifer, shrub })[options.kind ?? "broadleaf"](site, options, random);
  if (options.kind !== "shrub") {
    const r = options.height * 0.03 + 0.05;
    site.map.contact([[options.x - r, options.z - r], [options.x + r, options.z - r], [options.x + r, options.z + r], [options.x - r, options.z + r]], 0.5);
  }
}
