// Demo mode: tours that walk themselves, and the model on the turntable. Run with `npm test`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bearing, between, planTour, shortest } from "../src/play/demo/tour.ts";
import { CHANGES, SECONDS, turntable } from "../src/play/demo/turntable.ts";
import { Floor } from "../src/play/floor.ts";
import { Walkways } from "../src/play/paths.ts";
import { planOf, sceneOf } from "../src/play/plans/build.ts";
import { libraryOf } from "../src/play/plans/catalogue.ts";
import { changed, HOUSE, OFFICE } from "../src/play/plans/changed.ts";
import { cabin } from "../src/play/plans/drawn.ts";
import { nameRooms } from "../src/play/plans/rooms.ts";

const sample = (name) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.scene.json`, import.meta.url)));
const library = libraryOf(sample("furniture-library"));
const EYE = 1.6;
const FRAME = 1 / 30;

const prepared = (plan) => {
  const { scene, rooms } = nameRooms(sceneOf(plan));
  const floor = new Floor(scene, rooms);
  return { scene, floor, ways: new Walkways(scene.babylon) };
};
const game = (name) => JSON.parse(readFileSync(new URL(`../src/play/plans/samples/${name}.json`, import.meta.url)));
const PLANS = {
  // The presets of demo mode, and what the server makes of the drawings.
  cabin: () => cabin(library),
  "family-house": () => changed(game("house"), HOUSE, library),
  office: () => changed(game("office"), OFFICE, library),
  "apartments-140202": () => planOf(sample("apartments-140202")),
  "call-center-offices": () => planOf(sample("call-center-offices")),
  "demo-apartment": () => planOf(sample("demo-apartment")),
};

/** Whether a spot is inside a shape (its corners). */
const within = ([x, z], ring) =>
  ring.reduce((inside, [ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    return az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax ? !inside : inside;
  }, false);
const at = ({ x, z }) => [x, z];

for (const [name, plan] of Object.entries(PLANS)) {
  test(`${name}: the tour comes down in front of the house, and walks through open doors and no walls`, async () => {
    const { scene, floor, ways } = prepared(plan());
    const { bounds } = floor;
    const above = { x: (bounds.x0 + bounds.x1) / 2, y: 18, z: (bounds.z0 + bounds.z1) / 2 };
    const tour = await planTour(scene, floor, ways, { above, eye: EYE });
    const { wallHeight } = scene.babylon;

    const first = tour.shot(0);
    assert.ok(["x", "y", "z"].every((axis) => Math.abs(first[axis] - above[axis]) < 0.03), "it doesn't begin above the drawing");
    assert.ok(first.pitch > 1.56 && Math.abs(first.yaw) < 1e-9, "it doesn't look straight down, like the drawing");
    const [spot, facade] = [tour.shot(tour.landed), scene.babylon.bounds];
    assert.ok(Math.abs(spot.y - EYE) < 0.01 && floor.isOutside(spot.x, spot.z), "it doesn't land in the garden");
    assert.equal(tour.roof(tour.landed), 0);
    for (let t = 0; t < tour.landed; t += FRAME) {
      const { x, y, z } = tour.shot(t);
      const roof = wallHeight + tour.roof(t);
      const under = x > facade.min[0] - 0.7 && x < facade.max[0] + 0.7 && z > facade.min[2] - 0.7 && z < facade.max[2] + 0.7;
      assert.ok(!under || roof > y + 0.5, `at ${t.toFixed(1)} s the roof comes down on the camera`);
      assert.ok(y > EYE - 0.01);
      assert.equal(tour.openDoors(t).size, 0, `at ${t.toFixed(1)} s a door opens by itself, below the camera`);
    }

    const doors = floor.openings.filter(({ type, leaf }) => type === "door" && leaf);
    for (let t = tour.landed; t < tour.seconds - FRAME; t += FRAME) {
      const [shot, next] = [tour.shot(t), tour.shot(t + FRAME)];
      assert.ok(Math.hypot(next.x - shot.x, next.z - shot.z) / FRAME < 1.5, `too fast at ${t.toFixed(1)} s`);
      assert.ok(Math.abs(between(shot.yaw, next.yaw)) / FRAME < 1.3, `it whips around at ${t.toFixed(1)} s`);
      assert.ok(!floor.walls.some((ring) => within(at(shot), ring)) || floor.openings.some(({ type, strip }) => type === "door" && Math.hypot(strip.x - shot.x, strip.z - shot.z) < strip.length / 2 + strip.thickness), `in a wall at ${t.toFixed(1)} s`);
      const door = doors.find(({ strip }) => Math.hypot(strip.x - shot.x, strip.z - shot.z) < 0.4);
      assert.ok(!door || tour.openDoors(t).has(door.id), `through a closed door at ${t.toFixed(1)} s`);
    }

    assert.ok(tour.visits.length >= Math.min(3, floor.rooms.length - 1), `only ${tour.visits.map(({ room }) => room.name)}`);
    assert.equal(new Set(tour.visits.map(({ room }) => room.id)).size, tour.visits.length);
    for (const { room, from, to } of tour.visits) assert.equal(floor.spaceAt(...at(tour.shot((from + to) / 2))), room.id);
    assert.ok(tour.seconds < 100, `${tour.seconds} s is long`);
  });
}

test("the points of a route are evenly apart, also where a corner is too tight to be rounded", () => {
  const { floor, ways } = prepared(PLANS["call-center-offices"]());
  const spots = floor.rooms.map((room) => floor.clearing(room).spot);
  let routes = 0;
  for (const way of spots.map((spot) => ways.toward(spot))) {
    for (const route of spots.map((spot) => way?.from(spot) ?? [])) {
      for (const [i, [x, z]] of route.slice(1).entries()) {
        const step = Math.hypot(x - route[i][0], z - route[i][1]);
        assert.ok(step < 0.101, `a step of ${step.toFixed(3)} m at ${x.toFixed(1)}, ${z.toFixed(1)}`);
      }
      routes += route.length > 1 ? 1 : 0;
    }
  }
  assert.ok(routes > 50, `only ${routes} routes`);
});

test("a tour goes on from where someone stands, to the rooms they haven't seen", async () => {
  const { scene, floor, ways } = prepared(cabin(library));
  const all = await planTour(scene, floor, ways, { eye: EYE });
  assert.equal(all.landed, 0);
  const [living, ...others] = all.visits.map(({ room }) => room);
  const from = { x: living.spot[0], z: living.spot[1], yaw: 2 };
  const rest = await planTour(scene, floor, ways, { eye: EYE, from, seen: new Set([living.id]) });
  assert.deepEqual(rest.visits.map(({ room }) => room.id).sort(), others.map(({ id }) => id).sort());
  const first = rest.shot(0);
  assert.ok(Math.hypot(first.x - from.x, first.z - from.z) < 0.3 && Math.abs(between(first.yaw, from.yaw)) < 0.2);
  const nothing = await planTour(scene, floor, ways, { eye: EYE, from, seen: new Set(floor.rooms.map(({ id }) => id)) });
  assert.equal(nothing.visits.length, 0);
});

test("the shortest way takes in every stop once, and sees a room before walking through it", () => {
  const stops = [[4, 0], [1, 0], [3, 0], [2, 0]];
  const way = (a, b) => ({ meters: Math.abs((a < 0 ? 0 : stops[a][0]) - stops[b][0]), through: [] });
  assert.deepEqual(shortest(4, way), [1, 3, 2, 0]);
  // Stop 1 is a little nearer, but the way there leads through stop 0.
  assert.deepEqual(shortest(2, (a, b) => ({ meters: a < 0 ? [5, 4][b] : 3, through: a < 0 && b === 1 ? [0] : [] })), [0, 1]);
  assert.deepEqual(shortest(0, way), []);
});

test("directions are clockwise from +z, and turns the shorter ones", () => {
  assert.equal(bearing([0, 0], [1, 0]), Math.PI / 2);
  assert.ok(Math.abs(between(3, -3) - (2 * Math.PI - 6)) < 1e-9);
});

test("the model turns smoothly, and its roof only changes high above it", () => {
  const start = turntable(0);
  assert.deepEqual([start.turned, start.tilt, start.risen, start.change], [0, 0, 0, 0]);
  let last = start;
  for (let t = FRAME; t <= SECONDS; t += FRAME) {
    const next = turntable(t);
    for (const part of ["turned", "tilt", "risen"]) assert.ok(next[part] > last[part] - 1e-9 && next[part] - last[part] < 0.04, `${part} jumps at ${t.toFixed(1)} s`);
    assert.ok(next.change - last.change <= 1);
    if (next.change !== last.change && ["roof", "roofFromAbove"].some((part) => part in CHANGES[next.change].finishes)) {
      assert.ok(next.roof > 15 && last.roof > 15, `the roof changes in plain sight at ${t.toFixed(1)} s`);
    }
    last = next;
  }
  assert.deepEqual([last.risen, last.roof, last.change], [1, 0, CHANGES.length - 1]);
});
