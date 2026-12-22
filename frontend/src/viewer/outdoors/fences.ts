import { oneBoard, type Point, randomFrom, scaled, tint, type Tint } from "./geometry";
import type { Site } from "./site";

type OnGround = [number, number];
/** A gate in a fence: its middle, as a distance from the fence's start, and its width (m). */
export interface Gate {
  at: number;
  width: number;
}
export interface FenceOptions {
  gates?: Gate[];
  seed?: number;
  /** Whole panels instead of single boards, for fences that stay far away. */
  simple?: boolean;
}

const POST_EVERY = 2.4; // m between posts, about 8 ft
const CEDAR = tint("#a68a68");
const WHITE = tint("#ecebe6");
const WEATHERED = tint("#93836f");

/** Stretches between the gates, as [start, end] distances along a fence of this length. */
function stretches(length: number, gates: Gate[]): [number, number][] {
  const parts: [number, number][] = [];
  let from = 0;
  for (const { at, width } of [...gates].sort((a, b) => a.at - b.at)) {
    if (at - width / 2 > from) parts.push([from, at - width / 2]);
    from = at + width / 2;
  }
  if (length > from) parts.push([from, length]);
  return parts;
}

/**
 * Starts a fence from one point to another: the builder's x now runs along it and +z points to the side the rails are
 * on (the left-hand side of the way there). Returns its length and a way to paint its shadow.
 */
function start(site: Site, from: OnGround, to: OnGround) {
  const [dx, dz] = [to[0] - from[0], to[1] - from[1]];
  const length = Math.hypot(dx, dz);
  const spot = { x: from[0], z: from[1], yaw: Math.atan2(-dz, dx) };
  site.builder.at(spot);
  const shadow = (x0: number, x1: number, y0: number, y1: number, strength: number, thick = 0.03) =>
    site.map.shadow(
      [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [-thick, thick].map((z) => site.builder.place([x, y, z])))),
      strength,
    );
  const contact = (x0: number, x1: number) => {
    const [a, b] = [site.builder.place([x0, 0, 0]), site.builder.place([x1, 0, 0.02])];
    site.map.contact([[a[0], a[2]], [b[0], b[2]]], 0.35);
  };
  return { length, shadow, contact };
}

/** One upright board with a cut top: seen from both sides, its picture taken from one board of the photo. */
function picket(site: Site, x: number, width: number, bottom: number, height: number, z: number, thick: number, cut: Point[], finish: "boards" | "plain", color: Tint, random: () => number): void {
  const top = bottom + height;
  const [left, right] = oneBoard(Math.floor(random() * 9));
  const shift = random();
  // `cut`: the outline's top corners from right to left, as [share of the width, distance below the top].
  const outline: OnGround[] = [[x - width / 2, bottom], [x + width / 2, bottom], ...cut.map(([share, down]): OnGround => [x + share * width, top - down])];
  const uv = outline.map(([px, y]): [number, number] => [left + (right - left) * ((px - x) / width + 0.5), y + shift]);
  const open = outline.map(([, y]) => (y < bottom + 0.05 ? 0.72 : 1));
  const { builder } = site;
  builder.face(finish, outline.map(([px, y]) => [px, y, z - thick / 2]), color, { uv, open });
  builder.face(finish, [...outline].reverse().map(([px, y]) => [px, y, z + thick / 2]), color, { uv: [...uv].reverse(), open: [...open].reverse() });
  // The edges, seen through the gaps.
  for (let i = 1; i < outline.length; i++) {
    const [a, b] = [outline[i], outline[(i + 1) % outline.length]];
    const corners: Point[] = [[a[0], a[1], z - thick / 2], [a[0], a[1], z + thick / 2], [b[0], b[1], z + thick / 2], [b[0], b[1], z - thick / 2]];
    builder.face(finish, corners, color, { uv: [uv[i], uv[i], uv[(i + 1) % uv.length], uv[(i + 1) % uv.length]], open: 0.8 });
  }
}

const DOG_EAR: Point[] = [[0.5, 0.03, 0], [0.32, 0, 0], [-0.32, 0, 0], [-0.5, 0.03, 0]];
const POINTED: Point[] = [[0.5, 0.05, 0], [0, 0, 0], [-0.5, 0.05, 0]];

/** Posts at the ends of a stretch and about every 2.4 m between: their distances. */
function posts(from: number, to: number): number[] {
  const count = Math.max(1, Math.round((to - from) / POST_EVERY));
  return Array.from({ length: count + 1 }, (_, i) => from + ((to - from) * i) / count);
}

/** A 6 ft cedar privacy fence: dog-eared boards outside, posts and rails on the yard's side. */
export function privacyFence(site: Site, from: OnGround, to: OnGround, { seed = 1, simple = false, gates = [] }: FenceOptions = {}): void {
  const { length, shadow, contact } = start(site, from, to);
  const { builder } = site;
  const random = randomFrom(seed * 31 + 5);
  const height = 1.83;
  const own = scaled(CEDAR, 0.85 + random() * 0.3);
  for (const [a, b] of stretches(length, gates)) {
    shadow(a, b, 0, height, 1);
    contact(a, b);
    if (simple) {
      for (const [z, outward] of [[-0.02, true], [0.02, false]] as const) {
        const corners: Point[] = [[a, 0, z], [b, 0, z], [b, height, z], [a, height, z]];
        const shift = random();
        const uv: [number, number][] = [[a * 0.9, shift], [b * 0.9, shift], [b * 0.9, shift + height], [a * 0.9, shift + height]];
        const open = [0.72, 0.72, 1, 1];
        if (outward) builder.face("boards", corners, own, { uv, open });
        else builder.face("boards", corners.reverse(), own, { uv: uv.reverse(), open: open.reverse() });
      }
      continue;
    }
    for (const x of posts(a, b)) {
      const wood = scaled(own, 0.8 + random() * 0.2);
      builder.beam("boards", [x, -0.05, 0.035], [x, height + 0.04, 0.035], 0.09, 0.09, wood);
      builder.box("boards", [x, height + 0.04, 0.035], [0.12, 0.025, 0.12], wood, { bottom: true });
    }
    for (const y of [0.24, 0.92, 1.6]) builder.beam("boards", [a, y, 0.005], [b, y, 0.005], 0.038, 0.089, scaled(own, 0.86), 0.9);
    const count = Math.round((b - a) / 0.146);
    const pitch = (b - a) / count;
    for (let i = 0; i < count; i++) {
      const color = scaled(own, 0.8 + random() * 0.4);
      picket(site, a + (i + 0.5) * pitch, pitch - 0.006, 0.03, height - 0.03 + (random() - 0.5) * 0.015, -0.024, 0.016, DOG_EAR, "boards", color, random);
    }
  }
}

/** A white picket fence, waist-high, with gates that have taller posts on both sides. */
export function picketFence(site: Site, from: OnGround, to: OnGround, { seed = 2, gates = [] }: FenceOptions = {}): void {
  const { length, shadow, contact } = start(site, from, to);
  const { builder } = site;
  const random = randomFrom(seed * 37 + 3);
  const post = (x: number, height: number) => {
    builder.box("plain", [x, -0.05, 0.05], [0.1, height + 0.05, 0.1], WHITE);
    builder.box("plain", [x, height, 0.05], [0.14, 0.03, 0.14], WHITE, { bottom: true });
    const [r, y] = [0.055, height + 0.03];
    const tip: Point = [x, y + 0.06, 0.05];
    const ring: Point[] = [[x - r, y, 0.05 - r], [x + r, y, 0.05 - r], [x + r, y, 0.05 + r], [x - r, y, 0.05 + r]];
    ring.forEach((corner, i) => builder.face("plain", [corner, ring[(i + 1) % 4], tip], WHITE));
    shadow(x - 0.05, x + 0.05, 0, height, 1, 0.05);
  };
  const pickets = (a: number, b: number, bottom: number, height: number) => {
    const count = Math.max(1, Math.round((b - a) / 0.135));
    const pitch = (b - a) / count;
    for (let i = 0; i < count; i++) {
      picket(site, a + (i + 0.5) * pitch, 0.07, bottom, height, -0.012, 0.019, POINTED, "plain", scaled(WHITE, 0.94 + random() * 0.08), random);
    }
    for (const y of [0.24, 0.74]) builder.beam("plain", [a, y, 0.017], [b, y, 0.017], 0.038, 0.08, WHITE, 0.92);
    shadow(a, b, bottom, bottom + height, 0.5);
    for (const y of [0.24, 0.74]) shadow(a, b, y - 0.04, y + 0.04, 0.6);
  };
  for (const [a, b] of stretches(length, gates)) {
    for (const x of posts(a, b)) post(x, 1.08);
    pickets(a, b, 0.06, 0.98);
    contact(a, b);
  }
  for (const { at, width } of gates) {
    const [a, b] = [at - width / 2, at + width / 2];
    post(a, 1.28);
    post(b, 1.28);
    // A wide gate opens in the middle.
    const wings = width > 1.8 ? [[a + 0.07, at - 0.015], [at + 0.015, b - 0.07]] : [[a + 0.07, b - 0.07]];
    wings.forEach(([p, q], i) => {
      pickets(p, q, 0.09, 0.98);
      const [low, high] = i ? [q, p] : [p, q];
      builder.beam("plain", [low, 0.26, 0.03], [high, 0.72, 0.03], 0.03, 0.07, WHITE, 0.92);
    });
    builder.box("metal", [wings.length > 1 ? at : b - 0.12, 0.78, 0.045], [0.09, 0.05, 0.03], tint("#3a3a3a"), { bottom: true });
  }
}

/** A four-board farm fence with a wooden five-bar gate. */
export function railFence(site: Site, from: OnGround, to: OnGround, { seed = 3, gates = [], simple = false }: FenceOptions = {}): void {
  const { length, shadow } = start(site, from, to);
  const { builder } = site;
  const random = randomFrom(seed * 41 + 11);
  const rails = [0.28, 0.58, 0.88, 1.18];
  const post = (x: number, height: number, size: number) => {
    const color = scaled(WEATHERED, 0.75 + random() * 0.35);
    builder.beam("boards", [x, -0.05, -0.02 - size / 2], [x, height, -0.02 - size / 2], size, size, color);
    shadow(x - size / 2, x + size / 2, 0, height, 0.95, size / 2);
    const [ax, , az] = builder.place([x, 0, -0.02 - size / 2]);
    if (!simple) site.map.contact([[ax - 0.05, az], [ax + 0.05, az], [ax, az + 0.05]], 0.3);
  };
  for (const [a, b] of stretches(length, gates)) {
    const at = posts(a, b);
    for (const x of at) post(x, 1.34 + random() * 0.05, 0.13);
    for (const y of rails) {
      for (let i = 0; i < at.length - 1; i++) {
        const [y0, y1] = [y + (random() - 0.5) * 0.03, y + (random() - 0.5) * 0.03];
        const color = scaled(WEATHERED, 0.72 + random() * 0.5);
        builder.beam("boards", [at[i] - 0.05, y0, 0], [at[i + 1] + 0.05, y1, 0], 0.032, 0.14, color, 0.95);
      }
      shadow(a, b, y - 0.07, y + 0.07, 0.9);
    }
  }
  for (const { at, width } of gates) {
    const [a, b] = [at - width / 2, at + width / 2];
    post(a, 1.55, 0.18);
    post(b, 1.55, 0.18);
    const [p, q] = [a + 0.14, b - 0.14];
    const color = scaled(WEATHERED, 1.15);
    for (const y of [0.22, 0.44, 0.67, 0.9, 1.15]) {
      builder.beam("boards", [p, y, 0], [q, y, 0], 0.03, 0.085, scaled(color, 0.85 + random() * 0.25), 0.95);
      shadow(p, q, y - 0.04, y + 0.04, 0.8);
    }
    for (const x of [p + 0.04, q - 0.04]) builder.beam("boards", [x, 0.14, 0.02], [x, 1.23, 0.02], 0.09, 0.035, color);
    builder.beam("boards", [p + 0.05, 0.2, 0.035], [q - 0.05, 1.14, 0.035], 0.025, 0.085, scaled(color, 0.9), 0.95);
  }
}
