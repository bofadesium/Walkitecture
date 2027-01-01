// A floor plan from a scanned home, without a browser: npm test
import assert from "node:assert/strict";
import test from "node:test";
import { meshCloud, splatCloud } from "../src/scan/clouds.ts";
import { eigen, floorArea, floorPlan } from "../src/scan/floorPlan.ts";

const near = (actual, expected, by, message) => assert.ok(Math.abs(actual - expected) <= by, `${message}: ${actual}, not ${expected}`);

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

/**
 * A scanned two-room house, 10 × 7 m and 2.5 m high, as RealityScan and a splat trainer leave it: in a unit of 0.37 m, turned 23°
 * and lying with its up along −y. A wall at x = 6 parts the rooms, with a 0.9 m door from y = 2 to 2.9; a table stands in the big
 * room.
 */
function house({ turn = (23 * Math.PI) / 180, unit = 0.37, noise = 0.015 } = {}) {
  const spots = [];
  const wall = (x1, y1, x2, y2, gaps = []) => {
    const length = Math.hypot(x2 - x1, y2 - y1);
    for (let n = 0; n < length * 2.5 * 900; n++) {
      const t = random();
      const h = random() * 2.5;
      const along = t * length;
      if (gaps.some(([from, to]) => along >= from && along <= to && h < 2.05)) continue;
      spots.push([x1 + t * (x2 - x1), y1 + t * (y2 - y1), h]);
    }
  };
  wall(0, 0, 10, 0);
  wall(10, 0, 10, 7);
  wall(10, 7, 0, 7);
  wall(0, 7, 0, 0);
  wall(6, 0, 6, 7, [[2, 2.9]]);
  for (let n = 0; n < 70 * 700; n++) spots.push([random() * 10, random() * 7, 0]); // floor
  for (let n = 0; n < 70 * 250; n++) spots.push([random() * 10, random() * 7, 2.5]); // ceiling, seen less
  for (let n = 0; n < 4000; n++) spots.push([2 + random() * 1.5, 3 + random() * 0.8, random() * 0.75]); // the table
  for (let n = 0; n < 300; n++) spots.push([random() * 60 - 25, random() * 60 - 25, random() * 20 - 10]); // floaters

  const points = new Float32Array(spots.length * 3);
  spots.forEach(([x, y, h], i) => {
    const [jx, jy, jh] = [x, y, h].map((v) => v + (random() - 0.5) * noise);
    const e = jx * Math.cos(turn) - jy * Math.sin(turn);
    const n = jx * Math.sin(turn) + jy * Math.cos(turn);
    points.set([e / unit + 4, -jh / unit + 1, n / unit - 2], i * 3);
  });
  return { points };
}

/** The walls' outline in the plan: the first and last rows and columns with wall in them. */
function outline(plan) {
  let [left, right, top, bottom] = [Infinity, -1, Infinity, -1];
  for (let row = 0; row < plan.height; row++)
    for (let column = 0; column < plan.width; column++)
      if (plan.walls[row * plan.width + column]) {
        [left, right] = [Math.min(left, column), Math.max(right, column)];
        [top, bottom] = [Math.min(top, row), Math.max(bottom, row)];
      }
  return { left, right, top, bottom };
}

/**
 * Where the house's meters are in the plan. The plan may show it turned by quarter turns or mirrored: of those eight ways, the
 * one that puts the most of its known walls on wall.
 */
function housePlaced(plan) {
  const { left, right, top, bottom } = outline(plan);
  const ways = [];
  for (const swap of [false, true])
    for (const flipX of [false, true])
      for (const flipY of [false, true])
        ways.push((x, y) => {
          let [u, v] = swap ? [y / 7, x / 10] : [x / 10, y / 7];
          if (flipX) u = 1 - u;
          if (flipY) v = 1 - v;
          return [Math.round(left + u * (right - left)), Math.round(top + v * (bottom - top))];
        });
  const wallAt = (way) => (x, y) => {
    const [column, row] = way(x, y);
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) if (plan.walls[(row + dy) * plan.width + column + dx]) return true;
    return false;
  };
  const known = [];
  for (let t = 0; t <= 1; t += 0.05) known.push([t * 10, 0], [t * 10, 7], [0, t * 7], [10, t * 7]);
  for (let t = 0; t <= 1; t += 0.05) if (t * 7 < 1.7 || t * 7 > 3.2) known.push([6, t * 7]); // not the door
  const hits = (way) => known.filter(([x, y]) => wallAt(way)(x, y)).length;
  const best = ways.reduce((a, b) => (hits(b) > hits(a) ? b : a));
  return wallAt(best);
}

test("the scan is set straight: up, the scale and the walls' direction", () => {
  const plan = floorPlan(house());
  const { frame } = plan;
  near(Math.abs(frame.up[1]), 1, 0.01, "up is along y");
  assert.ok(frame.up[1] < 0, "the floor is not taken for the ceiling");
  near(frame.meters, 0.37, 0.01, "meters in the scan's unit");
  // The walls run along the plan's sides: the plan is as big as the house, not as the house turned.
  const sides = [plan.width, plan.height].map((cells) => cells * plan.cell - 0.6).sort((a, b) => a - b);
  near(sides[0], 7, 0.3, "the short side");
  near(sides[1], 10, 0.3, "the long side");
});

test("the plan has the walls, the door and the rooms' floor", () => {
  const scan = house();
  const plan = floorPlan(scan);
  const walls = housePlaced(plan);
  for (const [x, y] of [[0, 3.5], [10, 3.5], [5, 0], [5, 7], [6, 5], [6, 1]]) assert.ok(walls(x, y), `wall at ${x}, ${y}`);
  assert.ok(!walls(6, 2.45), "the door between the rooms is open");
  assert.ok(!walls(3, 5), "nothing in the middle of the big room");
  assert.ok(!walls(2.7, 3.4), "the table is below the slice");
  near(floorArea(plan), 70, 6, "floor area (m²)");
});

test("a room that isn't 2.5 m high scales the plan", () => {
  const plan = floorPlan(house(), { roomHeight: 3 });
  near(plan.frame.meters, 0.37 * 1.2, 0.012, "meters in the scan's unit");
});

test("flip turns the scan upside down", () => {
  const plan = floorPlan(house(), { flip: true });
  assert.ok(plan.frame.up[1] > 0);
});

test("faint splats are left out", () => {
  const { points } = house();
  const count = points.length / 3;
  const data = new ArrayBuffer(count * 32);
  const floats = new Float32Array(data);
  const bytes = new Uint8Array(data);
  for (let i = 0; i < count; i++) {
    floats.set(points.subarray(i * 3, i * 3 + 3), i * 8);
    bytes[i * 32 + 27] = i % 10 === 0 ? 10 : 255;
  }
  const cloud = splatCloud(data);
  assert.equal(cloud.points.length, count * 3);
  const plan = floorPlan(cloud);
  near(plan.faint, count / 10, 1, "faint splats");
  near(plan.frame.meters, 0.37, 0.01, "meters in the scan's unit");
});

test("a scanned mesh is read evenly over its surface", () => {
  // One square meter in two triangles, and a 1 × 0.01 m sliver in a hundred: the points follow the area.
  const square = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], indices: [0, 1, 2, 0, 2, 3] };
  const sliver = { positions: [], indices: [] };
  for (let i = 0; i < 100; i++) {
    const at = sliver.positions.length / 3;
    sliver.positions.push(5 + i / 100, 0, 0, 5 + (i + 1) / 100, 0, 0, 5 + i / 100, 0.01, 0);
    sliver.indices.push(at, at + 1, at + 2);
  }
  const { points } = meshCloud([square, sliver], 10_000);
  let onSquare = 0;
  for (let i = 0; i < points.length; i += 3) if (points[i] <= 1) onSquare++;
  near(onSquare / (points.length / 3), 0.98, 0.04, "share of points on the big square");
});

test("eigenvectors of a spread", () => {
  const { vectors, values } = eigen([4, 0, 0, 0, 9, 0, 0, 0, 1]);
  assert.deepEqual(values.map(Math.round), [9, 4, 1]);
  near(Math.abs(vectors[2][2]), 1, 1e-9, "least spread along z");
});

test("a YouTube link gives its video's id, and a channel's link none", async () => {
  const { videoId } = await import("../src/landing/youtube.ts");
  for (const link of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ?si=abc", "https://www.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"])
    assert.equal(videoId(link), "dQw4w9WgXcQ", link);
  for (const link of ["https://youtube.com/bofadesium", "https://www.youtube.com/@bofadesium", ""]) assert.equal(videoId(link), null, link);
});

test("the front page has a video", async () => {
  const { VIDEO_ID, videoId } = await import("../src/landing/youtube.ts");
  assert.equal(videoId(VIDEO_ID), "jf48NZezYP8");
});
