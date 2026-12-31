// The clear floor doors need, and when they open for someone who walks. Run with `npm test`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fitFurniture, fitOpening, NEEDED, wallTrouble } from "../src/play/creative/fit.ts";
import { withFurniture, withOpening, withSwing, withWall, withWallMoved } from "../src/play/creative/edit.ts";
import { doorsOf, pickUp, placementOf, shownWhile, take } from "../src/play/creative/hands.ts";
import { footprint, planOf, wallBox } from "../src/play/plans/build.ts";
import { HOLES } from "../src/play/plans/catalogue.ts";
import { changed, FLAT, HOUSE, OFFICE } from "../src/play/plans/changed.ts";
import { checkedZones, crowds, doorZones } from "../src/play/plans/doors.ts";
import { cabin, emptyRoom } from "../src/play/plans/drawn.ts";
import { put } from "../src/play/plans/furnish.ts";
import { headsFor, inZone, zoneDepth, zonesOf } from "../src/viewer/doorZones.ts";
import { library } from "./drafting.mjs";

const fixtures = new URL("../../contracts/fixtures/", import.meta.url);
const read = (path, from) => JSON.parse(readFileSync(new URL(path, from)));
/** A drawing as the server reads it, and a plan that the game is played on. */
const scene = (name) => read(`${name}.scene.json`, fixtures);
const sample = (name) => read(`../src/play/plans/samples/${name}.json`, import.meta.url);
const close = (a, b, within = 1e-6) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= within), `${a} instead of ${b}`);
const at = ({ footprintCenter: [x, , z] }) => [x, z];
const flat = { turned: 0 };
/** What stands in the clear floor of a plan's doors, walls aside: those are the drawing's. */
const inFrontOfDoors = (plan) => checkedZones(plan).filter(({ by }) => by && by !== "a wall").map(({ id, by }) => `${by} at ${id}`);
/** An aim from above. */
const above = (x, z) => ({ spot: [x, z], onWalls: [x, z], above: true });

// A doorway 0.9 m wide in a wall of 0.2 m that runs along x: people walk through it along z.
const DOORWAY = { x: 2, z: 1, length: 0.9, thickness: 0.2, angle: 0 };

test("a door needs as much floor on both sides as its leaf reaches over, a double door 80 cm", () => {
  const [left, right] = zonesOf(DOORWAY);
  close([left.x, left.z, left.length, left.thickness], [2, 1.55, 0.9, 0.9]);
  close([right.x, right.z], [2, 0.45]);
  assert.deepEqual([0.7, 1.2, 1.6].map(zoneDepth), [0.7, 1.2, 0.8]);
  // It turns with its wall.
  const [turned] = zonesOf({ ...DOORWAY, angle: Math.PI / 2 });
  close([turned.x, turned.z], [1.45, 1]);
  assert.ok(inZone(DOORWAY, [2.4, 1.9]) && !inZone(DOORWAY, [2.5, 1.9]) && inZone(DOORWAY, [2.5, 1.9], 0.1));
});

test("a door opens for whoever walks through it, not for whoever walks past or away", () => {
  assert.ok(headsFor(DOORWAY, [2, 0.2], [0, 1.4]));
  assert.ok(headsFor(DOORWAY, [2, 1.8], [0, -1.4]), "from the other side");
  assert.ok(headsFor(DOORWAY, [1.4, 0.3], [1, 1]), "at a slant");
  assert.ok(!headsFor(DOORWAY, [2, 0.2], [0, 0]), "someone stands there");
  assert.ok(!headsFor(DOORWAY, [2, 0.2], [0, -1.4]), "away from it");
  assert.ok(!headsFor(DOORWAY, [1, 0.5], [1.4, 0]), "along the wall");
  assert.ok(!headsFor(DOORWAY, [2, 0.5], [1.4, 0.2]), "past it, a little towards it");
  assert.ok(!headsFor(DOORWAY, [0.5, 0.3], [0, 1.4]), "into the wall beside it");
  assert.ok(!headsFor(DOORWAY, [2, -1.2], [0, 1.4]), "still far away");
  assert.ok(headsFor(DOORWAY, [2, -1.2], [0, 7]), "but it opens earlier for whoever runs");
  assert.ok(headsFor(DOORWAY, [2, 0.65], [0.1, 1]), "right at the shut door");
});

test("the plans people begin with have nothing in front of their doors, nor does any plan from the server", () => {
  const starts = {
    room: emptyRoom(), cabin: cabin(library),
    flat: changed(sample("flat"), FLAT, library),
    house: changed(sample("house"), HOUSE, library),
    office: changed(sample("office"), OFFICE, library),
  };
  for (const [name, plan] of Object.entries(starts)) assert.deepEqual(inFrontOfDoors(plan), [], name);
  for (const file of readdirSync(fixtures).filter((name) => name.endsWith(".scene.json") && !name.startsWith("furniture-library"))) {
    assert.deepEqual(inFrontOfDoors(planOf(scene(file.replace(".scene.json", "")))), [], file);
  }
});

test("furniture goes aside for a door when that is a short way, and otherwise can't stand there", () => {
  const plan = emptyRoom(); // its door: 1 to 1.9 m along the south wall, which is 0.2 m thick
  const zones = doorZones(plan);
  assert.equal(zones.length, 2);
  // A nightstand by the edge of the clear floor moves over; it stays at its wall.
  const stand = library.get("night_stand");
  const { item, trouble } = fitFurniture(stand, [1.95, 0.4], flat, plan);
  assert.equal(trouble, null);
  assert.ok(zones.every((zone) => !crowds(footprint(item), zone)));
  close(at(item), [1.9 + stand.footprint[0] / 2, 0.1 + 0.02 + stand.footprint[1] / 2], 1e-6);
  // A sofa across the whole door would have to go too far.
  const sofa = fitFurniture(library.get("couch_medium"), [1.4, 0.6], flat, plan);
  assert.equal(sofa.trouble, NEEDED);
  // Beyond the clear floor it may stand, and outside in front of the door it may not.
  assert.equal(fitFurniture(library.get("coffee_table"), [1.45, 1.5], flat, plan).trouble, null);
  assert.equal(fitFurniture(library.get("couch_medium"), [1.45, -0.6], flat, plan).trouble, NEEDED);
});

test("a door goes where people can walk up to it", () => {
  const [door] = HOLES;
  const hole = { ...door, id: "new" };
  // A sofa stands along the east wall, from 1.5 to 3.5 m.
  let plan = withFurniture(emptyRoom(), { ...put(library.get("couch_medium"), [5.43, 2.5], [-1, 0]), id: "sofa" });
  const { wall, opening, trouble } = fitOpening(hole, [6, 3.1], plan);
  assert.deepEqual([wall.id, trouble], ["wall_2", null]);
  assert.ok(opening.offset > 3.4, `at ${opening.offset}, behind the sofa`);
  assert.deepEqual(checkedZones(withOpening(plan, wall.id, opening)).filter(({ by }) => by), []);
  // Windows don't mind.
  const window = HOLES.find(({ type }) => type === "window");
  assert.ok(Math.abs(fitOpening({ ...window, id: "new" }, [6, 2.5], plan).opening.offset - (2.5 - window.width / 2)) < 0.16);
  // With another one next to it, and one across the corner, there is no room left.
  for (const z of [0.6, 4.4]) plan = withFurniture(plan, { ...put(library.get("couch_medium"), [5.3, z], [0, 1]), id: `sofa_${z}` });
  assert.match(fitOpening(hole, [6, 2.5], plan).trouble, /stands where people would walk/);
});

test("walls can't be put up in front of a door, nor moved there, and a moved door takes its clear floor along", () => {
  const plan = emptyRoom();
  assert.equal(wallTrouble([0, 0.75], [3, 0.75], plan, 0.2), NEEDED);
  assert.equal(wallTrouble([0, 1.5], [3, 1.5], plan, 0.2), null);
  const hall = withWall(plan, [0, 1.5], [6, 1.5]);
  assert.equal(withWallMoved(hall, "wall_5", -0.25).trouble, null);
  assert.equal(withWallMoved(hall, "wall_5", -0.5).trouble, NEEDED);
  // The wall with the door moves in: a table 1.2 m in front of it is pushed on, and stays as far away as the door needs.
  const table = { ...put(library.get("coffee_table"), [1.45, 1.6], [0, 1]), id: "table" };
  const { plan: smaller, trouble } = withWallMoved(withFurniture(plan, table), "wall_1", 1);
  assert.equal(trouble, null);
  assert.deepEqual(inFrontOfDoors(smaller), []);
  assert.ok(at(smaller.furniture[0])[1] > 1.6 + 0.5);
});

test("a door that finds its own way to open doesn't stand in front of the next one", () => {
  // Two doors around a corner, close to it: each could open onto the other's clear floor.
  const [door] = HOLES;
  let plan = emptyRoom();
  plan = withOpening(plan, "wall_4", { ...door, id: "west", offset: 5 - 1.6 });
  for (const { id, leaf } of doorsOf(plan)) {
    const angle = -(leaf.rotationY + leaf.swing);
    const [width] = leaf.size;
    const open = { x: leaf.hinge[0] + (Math.cos(angle) * width) / 2, z: leaf.hinge[2] + (Math.sin(angle) * width) / 2, length: width, thickness: 0.045, angle };
    for (const zone of doorZones(plan)) assert.ok(zone.id === id || !crowds(open, zone), `${id} stands in front of ${zone.id}`);
  }
});

test("whoever holds something sees the floor that doors need, in red where it would stand", () => {
  const plan = emptyRoom();
  const zones = (held, aim, rest = plan) => placementOf(held, aim, rest, 0.25).zones;
  const bed = take("bed_king", plan, library);
  assert.deepEqual(zones(bed, above(4, 3)).map(({ crowded }) => crowded), [false, false]);
  assert.deepEqual(zones(bed, above(1.45, 1)).filter(({ crowded }) => crowded).length, 1);
  // A door brings its own along, a window needs none.
  assert.equal(zones(take("door", plan, library), above(6, 2.5)).length, 4);
  assert.deepEqual(zones(take("window", plan, library), above(6, 2.5)), []);
  const { id } = plan.walls[0].openings[0];
  const held = pickUp(id, above(1.4, 0), plan);
  assert.equal(zones(held, above(4.6, 0), shownWhile(held, plan)).length, 2);
  // A plan from before this rule keeps its wardrobe, and says what is in the way.
  const old = withFurniture(withSwing(plan, id, { atStart: true, side: -1 }), { ...put(library.get("closet"), [1.45, 0.5], [0, 1]), id: "closet" });
  assert.deepEqual(checkedZones(old).map(({ by }) => by), ["the wardrobe", null]);
  assert.ok(old.walls.map(wallBox).length === 4);
});
