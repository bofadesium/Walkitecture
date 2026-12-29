// Creative mode's rules: where things go, what rooms are called, and what undo brings back. Run with `npm test`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addressWith, broughtAlong } from "../src/play/creative/address.ts";
import { changedIds, usualThickness, without, withFurniture, withOpening, withSwing, withWall, withWallMoved } from "../src/play/creative/edit.ts";
import { fitFurniture, fitOpening, freeWall, gripOf, wallEnd, wallStart, wallTrouble } from "../src/play/creative/fit.ts";
import { doorsOf, pickUp, placementOf, shownWhile, swingAt, swungOn, take, takeLeaf, thingAt, turned } from "../src/play/creative/hands.ts";
import * as history from "../src/play/creative/history.ts";
import { footprint, lengthOfWall, planOf, sceneOf, wallBox } from "../src/play/plans/build.ts";
import { HOLES, libraryOf, PIECES } from "../src/play/plans/catalogue.ts";
import { cabin, emptyRoom } from "../src/play/plans/drawn.ts";
import { swingOf } from "../src/play/plans/doors.ts";
import { put } from "../src/play/plans/furnish.ts";
import { overlap } from "../src/play/plans/geometry.ts";
import { kindOf, nameRooms } from "../src/play/plans/rooms.ts";

const sample = (name) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.scene.json`, import.meta.url)));
const library = libraryOf(sample("furniture-library"));
const flat = { turned: 0 };
const close = (a, b, within = 1e-6) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= within), `${a} instead of ${b}`);
const add = (plan, id, at, grip = { turned: 0 }) => {
  const { item, trouble } = fitFurniture({ ...library.get(id), id: `${id}_${plan.furniture.length}` }, at, grip, plan);
  assert.equal(trouble, null, id);
  return withFurniture(plan, item);
};
const names = (plan) => nameRooms(sceneOf(plan)).rooms.map((room) => room.name);

test("every piece of furniture has a place on the template, and a model", () => {
  assert.equal(library.size, sample("furniture-library").babylon.furniture.length);
  assert.deepEqual(PIECES.filter(({ id }) => !library.has(id)), []);
});

test("a piece moves and turns in one: going round in a circle brings it back", () => {
  for (const item of library.values()) {
    const there = put(put(put(item, [1, 2], [1, 0]), [-3, 7], [-0.6, 0.8]), [item.footprintCenter[0], item.footprintCenter[2]], item.facing);
    close(there.position, item.position);
    close([Math.sin(there.rotationY), Math.cos(there.rotationY)], [Math.sin(item.rotationY), Math.cos(item.rotationY)]);
  }
});

test("furniture stands with its back to the wall nearest to the pointer, not in it", () => {
  const plan = emptyRoom(); // 6 × 5 m, walls 0.2 m
  const sofa = library.get("couch_medium");
  for (const [at, facing, center] of [
    [[3, 4.4], [0, -1], [3, 4.9 - 0.02 - 0.45]],
    [[5.3, 2.5], [-1, 0], [5.9 - 0.02 - 0.45, 2.5]],
    [[0.4, 2.5], [1, 0], [0.1 + 0.02 + 0.45, 2.5]],
  ]) {
    const { item, trouble } = fitFurniture(sofa, at, flat, plan);
    assert.equal(trouble, null);
    close(item.facing, facing);
    close([item.footprintCenter[0], item.footprintCenter[2]], center);
  }
  // Into a corner, against both walls.
  const { item } = fitFurniture(sofa, [5.0, 4.5], flat, plan);
  close([item.footprintCenter[0], item.footprintCenter[2]], [5.9 - 0.02 - 1, 4.9 - 0.02 - 0.45]);
  // In the middle of the room it stays where it is put.
  close([fitFurniture(sofa, [3, 2.4], flat, plan).item.footprintCenter[0]], [3]);
});

test("an L-shaped sofa goes into a corner with both its backs to the walls", () => {
  const plan = emptyRoom();
  for (const [corner, backs] of [[[1.2, 3.8], [[0, 1], [-1, 0]]], [[4.8, 3.8], [[0, 1], [1, 0]]]]) {
    const { item, trouble } = fitFurniture(library.get("lounge_sofa_corner"), corner, flat, plan);
    assert.equal(trouble, null);
    // The model's backs are the way it faces and to the right of that.
    const [fx, fz] = item.facing;
    for (const [bx, bz] of [[fx, fz], [fz, -fx]]) assert.ok(backs.some(([x, z]) => Math.hypot(x - bx, z - bz) < 1e-6), `${corner}: ${bx},${bz}`);
  }
});

test("a piece that is picked up keeps the way it stands", () => {
  const plan = cabin(library);
  for (const item of plan.furniture) {
    const { item: again } = fitFurniture(item, [item.footprintCenter[0], item.footprintCenter[2]], gripOf(item, plan), plan);
    close(again.facing, item.facing, 1e-6);
    close(again.footprintCenter, item.footprintCenter, 0.16);
  }
});

test("cupboards line up, chairs go to their table, and doors stay free", () => {
  let plan = add(emptyRoom(), "kitchen_cabinet", [5.8, 3]);
  const first = plan.furniture[0];
  plan = add(plan, "kitchen_sink", [5.7, 3.72]);
  assert.ok(Math.abs(plan.furniture[1].footprintCenter[2] - first.footprintCenter[2] - 0.6) < 1e-6);
  assert.match(fitFurniture(library.get("kitchen_sink"), [5.7, 3.1], flat, plan).trouble ?? "", /already/);
  plan = add(plan, "table_by_kenney", [2.5, 3]);
  const chair = fitFurniture(library.get("chair"), [2.3, 2.2], flat, plan);
  assert.equal(chair.trouble, null);
  close(chair.item.facing, [0, 1]);
  assert.ok(overlap(footprint(chair.item), footprint(plan.furniture[2])) > 0.1); // drawn up under the table
  assert.match(fitFurniture(library.get("closet"), [1.4, 0.4], flat, plan).trouble, /door/);
});

test("doors and windows keep clear of each other, of corners and of walls that end there", () => {
  let plan = emptyRoom();
  const [door, , window] = HOLES;
  const { wall, opening } = fitOpening({ ...door, id: "new" }, [1.2, 0.3], plan);
  assert.equal(wall.id, "wall_1");
  assert.ok(opening.offset >= 1.9 + 0.06 - 1e-9 && opening.offset + 0.9 <= 3.4, `at ${opening.offset}`);
  assert.equal(fitOpening({ ...door, id: "new" }, [3, 2.5], plan), null);
  plan = withWall(plan, [6, 2.5], [3, 2.5]);
  const east = plan.walls[1];
  assert.equal(freeWall(east, plan).length, 2);
  const beside = fitOpening({ ...window, id: "new" }, [5.9, 2.6], plan);
  assert.ok(beside.opening.offset > 2.5 + 0.1 || beside.opening.offset + 1.2 < 2.5 - 0.1);
  plan = withOpening(plan, east.id, beside.opening);
  assert.equal(plan.walls[1].openings.length, 1);
  // Moved to another wall, it leaves the first.
  plan = withOpening(plan, "wall_4", beside.opening);
  assert.deepEqual([plan.walls[1].openings.length, plan.walls[3].openings.length], [0, 1]);
});

test("walls start and end on other walls, straight, on the grid, and in line with other corners", () => {
  const plan = emptyRoom();
  close(wallStart([0.2, 4.8], plan, 0.25), [0, 5]); // a corner
  close(wallStart([3.1, 0.2], plan, 0.25), [3, 0]); // a wall's middle line
  close(wallEnd([3, 0], [3.2, 4.8], plan, 0.25), [3, 5]); // straight across, onto the wall opposite
  close(wallEnd([8, 1], [8.1, 3.07], plan, 0.25), [8, 3]);
  close(wallEnd([8, 1], [8.1, 4.93], plan, 0.25), [8, 5]); // in line with the north wall
  close(wallEnd([8, 1], [9.1, 2.0], plan, 0.25), [8 + Math.SQRT1_2 * 1.5, 1 + Math.SQRT1_2 * 1.5]);
  assert.equal(wallTrouble([3, 0], [3, 5], plan, 0.2), "That would wall up a door or a window."); // the wide window
  assert.equal(wallTrouble([2.5, 0], [2.5, 1], plan, 0.2), null);
  assert.match(wallTrouble([0, 0], [3, 0], plan, 0.2), /already/);
  assert.equal(usualThickness(plan), 0.2);
});

test("moving a wall takes the walls that end on it and the furniture in its way along", () => {
  let plan = add(emptyRoom(), "couch_medium", [3, 4.6]);
  const before = plan.furniture[0].footprintCenter[2];
  const { plan: smaller, trouble } = withWallMoved(plan, "wall_3", 1); // to its left: into the room
  assert.equal(trouble, null);
  close(smaller.walls[2].start, [6, 4]);
  close(smaller.walls[1].end, [6, 4]);
  close(smaller.walls[3].start, [0, 4]);
  assert.ok(Math.abs(before - smaller.furniture[0].footprintCenter[2] - 1) < 0.03);
  const { rooms } = nameRooms(sceneOf(smaller));
  assert.ok(Math.abs(rooms[0].width - 3.8) < 1e-3 && Math.abs(rooms[0].length - 5.8) < 1e-3);
  // Doors in the walls that stretch stay where they are.
  const wider = withWallMoved(plan, "wall_4", 1.5).plan; // west wall, outwards or inwards
  const [door, moved] = [plan, wider].map(({ walls: [south] }) => south.start[0] + south.openings[0].offset);
  assert.ok(Math.abs(door - moved) < 1e-9);
  assert.notEqual(withWallMoved(plan, "wall_3", 4.8).trouble, null);
  plan = withWall(plan, [2.5, 0], [2.5, 5]);
  assert.match(withWallMoved(plan, "wall_4", -2.5).trouble ?? withWallMoved(plan, "wall_4", 2.5).trouble, /door|wall/);
});

test("rooms are called what they are used for", () => {
  let plan = emptyRoom();
  assert.deepEqual(names(plan), ["Room 1"]);
  plan = add(plan, "bed_king", [4.5, 4]);
  assert.deepEqual(names(plan), ["Bedroom"]);
  assert.deepEqual(names(without(plan, plan.furniture[0].id)), ["Room 1"]);
  plan = add(plan, "kitchen_sink", [0.4, 2]);
  assert.deepEqual(names(plan), ["Bedroom"]); // more about that in names.test.mjs
  assert.equal(kindOf(["desk_by_kenney.glb", "desk_by_kenney.glb"]), "Office");
  assert.equal(kindOf(["couch_medium.glb", "table_round.glb", "bookcase_wide.glb"]), "Living room");
  assert.equal(kindOf([]), null);
  // The drawing's own names stay, until the furniture says otherwise.
  const drawn = planOf(sample("demo-apartment"));
  assert.deepEqual(names(drawn), ["Living room", "Bedroom 1", "Bedroom 2"]);
  assert.deepEqual(names(add(drawn, "toilet", [9.5, 2])), ["Living room", "Bathroom", "Bedroom 2"]);
  assert.deepEqual(names(add(drawn, "bed_single", [3, 1])), ["Bedroom 3", "Bedroom 1", "Bedroom 2"]);
});

test("the cabin is finished: every room has its name, and nothing stands in the way", () => {
  const plan = cabin(library);
  assert.deepEqual(names(plan).sort(), ["Bathroom", "Bedroom", "Living room and kitchen"]);
  for (const item of plan.furniture) {
    const { trouble } = fitFurniture(item, [item.footprintCenter[0], item.footprintCenter[2]], gripOf(item, plan), plan);
    assert.ok(trouble === null, `${item.id} ${item.model}: ${trouble}`);
    for (const wall of plan.walls) assert.ok(overlap(footprint(item), wallBox(wall)) < 1e-3, `${item.id} ${item.model} is in ${wall.id}`);
  }
  for (const { id, leaf, type } of sceneOf(plan).babylon.openings) assert.equal(!!leaf, type === "door", id);
});

test("only what changed is drawn again, and undo goes back step by step", () => {
  const plan = cabin(library);
  const less = without(plan, "cabin_7");
  assert.deepEqual(changedIds(sceneOf(plan), sceneOf(less)), ["cabin_7"]);
  assert.deepEqual(changedIds(sceneOf(plan), sceneOf(plan)), []);
  const wider = withWallMoved(plan, "wall_6", 0.25).plan;
  assert.ok(changedIds(sceneOf(plan), sceneOf(wider)).includes("wall_6"));
  let steps = history.change(history.change(history.begin(1), 2), 3);
  steps = history.undo(history.undo(history.undo(steps)));
  assert.equal(steps.now, 1);
  assert.equal(history.redo(steps).now, 2);
  assert.deepEqual(history.change(history.redo(steps), 9).future, []);
  assert.ok(lengthOfWall(plan.walls[0]) === 9);
});

test("walls are drawn one after the other until one closes the room", () => {
  let plan = { ...emptyRoom() };
  let held = take("wall", plan, library);
  const click = (x, z) => {
    const placement = placementOf(held, { spot: [x, z], onWalls: [x, z] }, plan, 0.25);
    assert.equal(placement.trouble, null, `${x}, ${z}`);
    plan = placement.plan ?? plan;
    held = placement.next;
    return placement;
  };
  click(5.9, 1); // on the east wall
  assert.deepEqual(held.start, [6, 1]);
  assert.ok(Math.abs(click(9.1, 1.1).meters - 3) < 1e-9);
  click(9, 4);
  click(6.1, 4.1); // back on the east wall
  assert.equal(held.start, null);
  assert.equal(plan.walls.length, 7);
  assert.equal(names(plan).length, 2);
  assert.deepEqual(plan.walls[6].end, [6, 4]);
});

test("a piece that is picked up is out of the plan until it is put down, and turns by eighths", () => {
  const plan = cabin(library);
  const sofa = plan.furniture.find(({ model }) => model.startsWith("couch_medium"));
  const [x, , z] = sofa.footprintCenter;
  let held = pickUp(sofa.id, { spot: [x + 0.2, z], onWalls: [x, z] }, plan);
  const rest = shownWhile(held, plan);
  assert.equal(rest.furniture.length, plan.furniture.length - 1);
  // Held where it is, it stays there.
  close(placementOf(held, { spot: [x + 0.2, z], onWalls: [x, z] }, rest, 0.25).preview.item.footprintCenter, sofa.footprintCenter, 1e-6);
  held = turned(turned(held));
  close(placementOf(held, { spot: [x, z], onWalls: [x, z] }, rest, 0.25).preview.item.facing, [0, 1], 1e-6); // from west to north
});

test("doors, doorways and windows can be pointed at from above", () => {
  const plan = cabin(library);
  const door = plan.walls[0].openings[1];
  assert.equal(thingAt({ spot: [4.3, 0.4], onWalls: [4.3, 0.05] }, null, plan), door.id);
  assert.equal(thingAt({ spot: [3, 3], onWalls: [3, 3] }, null, plan), null);
  const held = pickUp(door.id, { spot: [4.3, 0], onWalls: [4.3, 0] }, plan);
  assert.equal(held.name, "Door");
  assert.equal(shownWhile(held, plan).walls[0].openings.length, 2);
  assert.equal(placementOf(held, { spot: [2, 3], onWalls: [2, 3] }, shownWhile(held, plan), 0.25), null);
});

/** Pointing at a spot from above. */
const above = (x, z) => ({ spot: [x, z], onWalls: [x, z], above: true });
/** The middle of a door's open leaf. */
const openLeaf = ({ leaf: { hinge, rotationY, swing, size } }) => {
  const angle = -(rotationY + swing);
  return [hinge[0] + (Math.cos(angle) * size[0]) / 2, hinge[2] + (Math.sin(angle) * size[0]) / 2];
};
const doorOf = (plan, id) => doorsOf(plan).find((door) => door.id === id);

test("a door opens four ways, one after the other, and any of them with a pull at its leaf", () => {
  let plan = emptyRoom();
  const { id } = doorsOf(plan)[0];
  const start = openLeaf(doorOf(plan, id));
  const corners = [];
  for (let i = 0; i < 4; i++) {
    plan = swungOn(doorOf(plan, id), plan);
    corners.push(openLeaf(doorOf(plan, id)));
  }
  close(corners[3], start, 1e-9);
  assert.equal(new Set(corners.map((corner) => corner.map((v) => v.toFixed(2)).join())).size, 4);
  // Pulled to each of the four places, that is where the leaf ends up.
  for (const [x, z] of corners) {
    const held = takeLeaf(doorOf(plan, id), plan);
    const placement = placementOf(held, above(x, z), shownWhile(held, plan), 0.25);
    const there = placement.plan ?? plan;
    close(openLeaf(doorOf(there, id)), [x, z], 0.05);
    assert.equal(placement.plan === null, Math.hypot(x - start[0], z - start[1]) < 0.05, "a door that stays as it is isn't a change");
  }
});

test("the way someone wants a door to open stays, wherever it goes in its wall, and leaves with the door", () => {
  let plan = emptyRoom();
  const [{ id }] = doorsOf(plan);
  plan = swungOn(doorOf(plan, id), plan);
  const wayIn = (one) => swingOf(doorOf(one, id).leaf, one.walls[0]);
  const chosen = wayIn(plan);
  // Along its wall.
  const held = pickUp(id, above(1.4, 0), plan);
  const along = placementOf(held, above(4.6, 0), shownWhile(held, plan), 0.25);
  assert.equal(along.trouble, null);
  assert.deepEqual(wayIn(along.plan), chosen);
  // With its wall, and with a wardrobe in its way, that it runs into then.
  assert.deepEqual(wayIn(withWallMoved(plan, "wall_1", 0.5).plan), chosen);
  const [x, z] = openLeaf(doorOf(plan, id));
  assert.equal(doorOf(plan, id).hits, null);
  const blocked = withFurniture(plan, put({ ...library.get("closet"), id: "closet" }, [x, z], [0, 1]));
  assert.deepEqual(wayIn(blocked), chosen);
  assert.equal(doorOf(blocked, id).hits, "the wardrobe");
  // R turns it on while it is held.
  assert.notDeepEqual(turned(held, along).swing.way, chosen);
  // In another wall it finds its own way, and so does the next door of the same name.
  assert.deepEqual(Object.keys(placementOf(held, above(0, 3), shownWhile(held, plan), 0.25).plan.swings), []);
  assert.deepEqual(without(plan, id).swings, {});
  assert.deepEqual(without(plan, "wall_1").swings, {});
});

test("from above, a door's swing can be pointed at: its lines before what lies under them, its area before the floor only", () => {
  const plan = withSwing(emptyRoom(), doorsOf(emptyRoom())[0].id, { atStart: true, side: 1 }); // into the room
  const [door] = doorsOf(plan);
  const { hinge: [x, , z], size: [width] } = door.leaf;
  const at = (dx, dz, meta = null, seen = above(x + dx, z + dz)) => swingAt(seen, meta, plan, [door], 0.05);
  const sofa = { kind: "furniture", objectId: "sofa" };
  assert.equal(at(width * 0.4, width * 0.4), door.id);
  assert.equal(at(width * 0.4, width * 0.4, sofa), null);
  assert.equal(at(width * Math.SQRT1_2, width * Math.SQRT1_2, sofa), door.id); // on the arc
  assert.equal(at(0.02, width * 0.6, sofa), door.id); // on the leaf
  assert.equal(at(width, width), null); // beyond the arc
  assert.equal(at(width * 0.4, -width * 0.4), null); // the other side of the wall
  assert.equal(at(width * 0.5, 0), null); // the doorway: that's the door itself
  assert.equal(at(width * 0.4, width * 0.4, null, { ...above(x + width * 0.4, z + width * 0.4), above: false }), null);
});

test("a plan travels in an address, whatever its rooms are called", () => {
  const look = { finishes: { walls: "wood", pattern: "none", floor: "tiles", roof: "flat", roofFromAbove: false }, surroundings: "rural" };
  const build = { key: 1, plan: { ...planOf(sample("demo-apartment")), rooms: [{ id: "r1", name: "Kid’s Küche 🛁", polygon: null }] }, look };
  const address = addressWith(build, "http://localhost:8377/play/creative?for=teo#plan=old");
  assert.match(address, /^http:\/\/localhost:8377\/play\/creative\?for=teo#plan=[\w-]+$/);
  const { hash } = new URL(address);
  const { key, ...brought } = broughtAlong(hash);
  assert.deepEqual(brought, { plan: build.plan, look });
  assert.ok(key > 1, "another plan than the one before");
  for (const broken of ["", "#", "#plan=", "#plan=%%%", hash.slice(0, -40), `#plan=${btoa("{}")}`, "#rooms"]) assert.equal(broughtAlong(broken), null, broken.slice(0, 20));
});

test("a plan from an address is one that the view can show, with our own models only", () => {
  const plan = planOf(sample("demo-apartment"));
  const look = { finishes: {}, surroundings: "rural" };
  const bring = (changes, looks = look) => broughtAlong(new URL(addressWith({ key: 1, plan: { ...plan, ...changes }, look: looks }, "http://localhost/")).hash);
  assert.ok(bring({}));
  const [first, ...others] = plan.furniture;
  const [door, leaf] = Object.entries(plan.leaves)[0];
  for (const url of ["https://elsewhere.example/bed.glb", "/furniture/../../secret.glb", "//elsewhere.example/furniture/bed.glb"]) {
    assert.equal(bring({ furniture: [{ ...first, url }, ...others] }), null, `furniture from ${url}`);
    assert.equal(bring({ leaves: { ...plan.leaves, [door]: { ...leaf, url } } }), null, `a door from ${url}`);
  }
  const [wall] = plan.walls;
  for (const [what, changes] of Object.entries({
    "a wall without ends": { walls: [{ id: "w1", openings: [] }] },
    "a wall without openings": { walls: [{ ...wall, openings: undefined }] },
    "a wall as long as a city": { walls: [{ ...wall, end: [1e5, 0] }] },
    "no height": { ceiling: null },
    "no start": { start: undefined },
    "no doors": { leaves: undefined },
  })) assert.equal(bring(changes), null, what);
  // Materials that this version of the site doesn't have.
  assert.deepEqual(bring({}, { ...look, finishes: { walls: "gold", floor: "tiles" } }).look.finishes, { walls: "plaster", pattern: "none", floor: "tiles", roof: "gabled", roofFromAbove: false });
});
