// The building's outline, roof and floor dividers, without a browser: npm test
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { sceneOf } from "../src/play/plans/build.ts";
import { cutAt, MODEL_WALLS } from "../src/viewer/cut.ts";
import { roomDividers } from "../src/viewer/dividers.ts";
import { Footprint } from "../src/viewer/footprint.ts";
import { buildRoof, gables } from "../src/viewer/roof.ts";

const folder = new URL("../../contracts/fixtures/", import.meta.url);
const fixtures = readdirSync(folder).filter((file) => file.endsWith(".scene.json"));
const fixture = (file) => JSON.parse(readFileSync(new URL(file, folder)));
const near = (actual, expected, by, message) => assert.ok(Math.abs(actual - expected) <= by, `${message}: ${actual}, not ${expected}`);

/** A plan from a list of wall corners [x1, z1, x2, z2] (0.2 m thick) turned by `turn`, and rooms [name, x, z, outline?]. */
function plan(walls, rooms = [], { turn = 0 } = {}) {
  const at = ([x, z]) => [x * Math.cos(turn) - z * Math.sin(turn), x * Math.sin(turn) + z * Math.cos(turn)];
  const ends = walls.map(([a, b, c, d]) => [at([a, b]), at([c, d])]);
  const [xs, zs] = [0, 1].map((i) => ends.flat().map((p) => p[i]));
  return {
    model: { rooms: rooms.map(([name, , , outline], i) => ({ id: `r${i}`, name, polygon: outline?.map(at) ?? null })) },
    babylon: {
      wallHeight: 3,
      bounds: { min: [Math.min(...xs) - 0.1, 0, Math.min(...zs) - 0.1], max: [Math.max(...xs) + 0.1, 3, Math.max(...zs) + 0.1] },
      meshes: ends.map(([a, b], i) => ({
        id: `w${i}`, kind: "wall", wallId: `w${i}`,
        position: [(a[0] + b[0]) / 2, 1.5, (a[1] + b[1]) / 2],
        size: [Math.hypot(b[0] - a[0], b[1] - a[1]) + 0.2, 3, 0.2],
        rotationY: -Math.atan2(b[1] - a[1], b[0] - a[0]),
      })),
      openings: [],
      rooms: rooms.map(([name, x, z], i) => ({ id: `r${i}`, name, position: [at([x, z])[0], 1.7, at([x, z])[1]] })),
    },
  };
}
const loop = (...points) => points.map((p, i) => [...p, ...points[(i + 1) % points.length]]);
const BOX = loop([0, 0], [8, 0], [8, 4], [0, 4]);
const L = loop([0, 0], [12, 0], [12, 6], [5, 6], [5, 11], [0, 11]);
const area = (footprint, mask) => mask.reduce((sum, cell) => sum + cell, 0) * footprint.grid.cell ** 2;

test("the footprint leaves out the notch of an L, at any angle", () => {
  for (const turn of [0, 0.4]) {
    const spec = plan(L, [], { turn }).babylon;
    const footprint = new Footprint(spec);
    near(area(footprint, footprint.inside), 12.2 * 6.2 + 5.2 * 5, 2, `turned ${turn}`);
    const world = (x, z) => [x * Math.cos(turn) - z * Math.sin(turn), x * Math.sin(turn) + z * Math.cos(turn)];
    assert.deepEqual([[2, 9], [9, 9], [5, 8]].map(([x, z]) => footprint.at(...world(x, z))), ["room", "outdoors", "wall"]);
  }
});

test("a missing piece of outer wall doesn't open the building up", () => {
  const gap = [[0, 0, 3, 0], [4.5, 0, 8, 0], ...BOX.slice(1)];
  const footprint = new Footprint(plan(gap, [["Hall", 4, 2]]).babylon);
  near(area(footprint, footprint.covered), 8.2 * 4.2, 1.5, "area");
});

test("a hallway is indoors, also where the drawing shows an entrance without a door", () => {
  // Seven rooms along a hallway with an entrance 1.4 m wide, and in the notch of the L a terrace with a wall around it.
  const walls = [
    [0, 0, 5, 0], [6.4, 0, 14, 0], [14, 0, 14, 6], [14, 6, 6, 6], [6, 6, 6, 9], [6, 9, 0, 9], [0, 9, 0, 0], [0, 2, 14, 2],
    [2, 2, 2, 9], [4, 2, 4, 9], [6, 2, 6, 6], [8, 2, 8, 6], [10, 2, 10, 6], [12, 2, 12, 6], [14, 6, 14, 9], [14, 9, 11, 9], [9, 9, 6, 9],
  ];
  const rooms = [...[1, 3, 5, 7, 9, 11, 13].map((x, i) => [`Office ${i + 1}`, x, 4]), ["Pasillo", 7, 1]];
  for (const outside of ["TERRAZA", "Balcony"]) {
    const footprint = new Footprint(plan(walls, [...rooms, [outside, 10, 7.5]]).babylon);
    for (const [name, x, z] of rooms) assert.equal(footprint.at(x, z), "room", name);
    assert.deepEqual([footprint.at(5.7, 1.5), footprint.at(5.7, -0.5), footprint.at(10, 7.5)], ["room", "outdoors", "outdoors"]);
    near(area(footprint, footprint.inside), 14.2 * 6.2 + 6.2 * 3 + 9 * 0.2, 2, "area");
  }
});

test("a rectangle gets one gable along its long side, an L two that meet", () => {
  const [only, ...none] = gables(new Footprint(plan(BOX).babylon));
  assert.equal(none.length, 0);
  assert.equal(only.ridge, "u");
  const [main, wing, ...rest] = gables(new Footprint(plan(L).babylon));
  assert.equal(rest.length, 0);
  assert.deepEqual([main.ridge, wing.ridge], ["u", "v"]);
  assert.ok(wing.rise < main.rise, "the wing is lower");
  assert.deepEqual([wing.joined, main.joined], [[true, false], [false, false]]);
  assert.ok(wing.v0 < main.v1 - 1, "the wing runs into the main roof");
});

test("roofs cover every sample plan and never hang into it", () => {
  for (const file of fixtures) {
    const spec = fixture(file).babylon;
    const footprint = new Footprint(spec);
    for (const kind of ["gabled", "flat"]) {
      const { faces, solids } = buildRoof(footprint, kind, spec.wallHeight);
      const ys = faces.flatMap((face) => face.corners.map((corner) => corner[1]));
      assert.ok(Math.min(...ys) > spec.wallHeight, `${file} ${kind}: below the wall tops`);
      assert.ok(Math.max(...ys) < spec.wallHeight + 4, `${file} ${kind}: too tall`);
      assert.ok(faces.length < 400 && solids.length, `${file} ${kind}: ${faces.length} faces`);
      assert.ok(faces.flatMap((face) => face.corners.flat()).every(Number.isFinite));
    }
    for (const { position } of spec.rooms) assert.notEqual(footprint.at(position[0], position[2]), "outdoors", `${file}: a room without a roof`);
  }
});

const length = ({ from, to }) => Math.hypot(to[0] - from[0], to[1] - from[1]);

test("two names in one plain room are divided halfway between them, across the room", () => {
  for (const turn of [0, 0.4]) {
    const [divider, ...rest] = roomDividers(plan(BOX, [["Kitchen", 1.5, 2], ["Living", 5.5, 2]], { turn }));
    assert.equal(rest.length, 0);
    near(length(divider), 3.8, 0.12, "length");
    const x = (p) => p[0] * Math.cos(turn) + p[1] * Math.sin(turn);
    near(x(divider.from), 3.5, 0.1, "place");
  }
});

test("a narrowing between two rooms is where the divider goes", () => {
  const stubs = [...BOX, [5, 0, 5, 1.2], [5, 2.8, 5, 4]];
  const [divider, ...rest] = roomDividers(plan(stubs, [["Kitchen", 6.5, 2], ["Living", 1.5, 2]]));
  assert.equal(rest.length, 0);
  near(length(divider), 1.4, 0.12, "length");
  near(divider.from[0], 5, 0.15, "place");
});

test("drawn room outlines decide where the divider goes", () => {
  const left = [[0, 0], [2.5, 0], [2.5, 4], [0, 4]];
  const right = [[2.5, 0], [8, 0], [8, 4], [2.5, 4]];
  const [divider, ...rest] = roomDividers(plan(BOX, [["Kitchen", 1, 2, left], ["Living", 6, 2, right]]));
  assert.equal(rest.length, 0);
  near(divider.from[0], 2.5, 0.06, "place");
});

test("no divider between rooms with a wall between them, or for one name written twice", () => {
  assert.deepEqual(roomDividers(plan([...BOX, [4, 0, 4, 4]], [["Kitchen", 2, 2], ["Living", 6, 2]])), []);
  assert.deepEqual(roomDividers(plan(BOX, [["Reception", 2, 2], ["Reception", 6, 2]])), []);
  for (const name of ["call-center-offices", "apartments-140202"]) assert.deepEqual(roomDividers(fixture(`${name}.scene.json`)), []);
});

test("three rooms in one space get two dividers", () => {
  const dividers = roomDividers(plan(loop([0, 0], [12, 0], [12, 4], [0, 4]), [["A", 2, 2], ["B", 6, 2], ["C", 10, 2]]));
  assert.equal(dividers.length, 2);
});

test("names in a row, evenly spaced and in any order, are divided halfway", () => {
  for (const [w, d, aside] of [[8.79, 3.42, 0.03], [12, 4, 0], [12, 4, 0.02], [9, 3.6, 0.04]]) {
    const at = [1, 3, 5].map((sixths) => (w * sixths) / 6 + aside);
    // The one in the middle is just as far from both others: a line between those two must not go through it.
    for (const order of [[0, 1, 2], [1, 0, 2], [2, 1, 0]]) {
      for (const upright of [false, true]) {
        const place = (x, z) => (upright ? [z, x] : [x, z]);
        const walls = loop(...[[0, 0], [w, 0], [w, d], [0, d]].map(([x, z]) => place(x, z)));
        const dividers = roomDividers(plan(walls, order.map((i) => ["ABC"[i], ...place(at[i], d / 2)])));
        const found = dividers.map(({ rooms, from }) => [[...rooms].sort().join(""), from[upright ? 1 : 0]]).sort();
        assert.deepEqual(found.map(([rooms]) => rooms), ["AB", "BC"], `${w} x ${d}, ${order}`);
        found.forEach(([, x], i) => near(x, (w * (i + 1)) / 3, 0.12, "place"));
      }
    }
  }
});

test("a divider goes into the opening between two rooms, also when a name is written right beside the wall", () => {
  const walls = [...loop([0, 0], [6.42, 0], [6.42, 5.52], [0, 5.52]), [3.09, 5.52, 3.09, 1.77]];
  const [divider, ...rest] = roomDividers(plan(walls, [["Kitchen", 3.25, 3.8], ["Living", 1.2, 1]]));
  assert.equal(rest.length, 0);
  near(divider.from[0], 3.1, 0.2, "place");
  near(length(divider), 1.57, 0.12, "length");
});

test("a wall that stands free between two rooms leaves an opening at each end, with a divider in both", () => {
  const dividers = roomDividers(plan([...BOX, [4, 0.8, 4, 3.2]], [["Kitchen", 1.5, 2], ["Living", 6.5, 2]]));
  assert.equal(dividers.length, 2);
  for (const divider of dividers) {
    near(length(divider), 0.6, 0.12, "length");
    near(divider.from[0], 4, 0.15, "place");
  }
});

/** Rooms on both sides of a hallway, whose doors are only gaps. */
function offices(perSide, doors) {
  const [wide, w] = [4.5, 4.5 * perSide];
  const walls = loop([0, 0], [w, 0], [w, 10], [0, 10]);
  for (const [face, back] of [[4, 0], [6, 10]]) {
    for (let i = 0; i < perSide; i++) {
      if (i) walls.push([i * wide, back, i * wide, face]);
      const ends = [0, ...doors.flatMap((at) => [at, at + 0.9]), wide];
      for (let k = 0; k < ends.length; k += 2) walls.push([i * wide + ends[k], face, i * wide + ends[k + 1], face]);
    }
  }
  const names = [1.9, 8.1].flatMap((z) => Array.from({ length: perSide }, (_, i) => [`Office ${z < 5 ? "S" : "N"}${i}`, (i + 0.5) * wide, z]));
  return plan(walls, [...names, ["Hallway", w / 2, 5]]);
}

test("a plan whose doors weren't recognized is one space with many names, and doesn't keep anyone waiting", () => {
  const quickly = (name, scene) => {
    const started = performance.now();
    const dividers = roomDividers(scene);
    assert.ok(performance.now() - started < 6000, `${name} took ${((performance.now() - started) / 1000).toFixed(1)} s`);
    return dividers;
  };
  for (const [name, names, least] of [["apartments-140202", 8, 7], ["call-center-offices", 13, 5]]) {
    const scene = fixture(`${name}.scene.json`);
    assert.equal(scene.babylon.rooms.length, names);
    scene.babylon.openings = scene.babylon.openings.filter(({ type }) => type !== "door");
    assert.ok(quickly(name, scene).length >= least, name);
  }
  // Every office gets one where its door is, and the hallway isn't cut up.
  const dividers = quickly("offices", offices(9, [0.5]));
  assert.equal(dividers.length, 18);
  assert.ok(dividers.every((divider) => divider.rooms.includes("Hallway") && length(divider) < 1));
  assert.ok(quickly("offices with two doors", offices(9, [0.5, 3])).length >= 18);
  assert.deepEqual(quickly("a floor of offices", offices(30, [0.5])), []); // too many to divide
});

test("a real drawing: the living room ends at the hallway, and a crack beside a door is not an open side", () => {
  const house = JSON.parse(readFileSync(new URL("../src/play/plans/samples/house.json", import.meta.url)));
  const dividers = roomDividers(sceneOf(house));
  assert.deepEqual(dividers.map(({ rooms }) => rooms), [["SALÓN COMEDOR", "bathroom 2"]]);
  near(length(dividers[0]), 1.25, 0.1, "length");
});

test("the model on the table has low walls: headers are gone, sills and what stands on the floor stay", () => {
  for (const file of fixtures) {
    const { babylon } = fixture(file);
    const { meshes } = cutAt(babylon, MODEL_WALLS);
    const walls = meshes.filter(({ wallId }) => wallId);
    assert.ok(walls.every(({ position, size }) => position[1] + size[1] / 2 <= MODEL_WALLS + 1e-9 && size[1] > 0));
    assert.ok(!walls.some(({ kind }) => kind === "header"));
    const standing = (list) => list.filter(({ kind, wallId }) => wallId && kind !== "header" && kind !== "glass").map(({ id }) => id);
    assert.deepEqual(standing(meshes), standing(babylon.meshes));
    assert.deepEqual(meshes.filter(({ wallId }) => !wallId), babylon.meshes.filter(({ wallId }) => !wallId));
  }
});
