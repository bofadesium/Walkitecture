// Where a walk through a plan starts. Run with `npm test`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { withOpening, withWall } from "../src/play/creative/edit.ts";
import { Walkways } from "../src/play/paths.ts";
import { sceneOf } from "../src/play/plans/build.ts";
import { libraryOf } from "../src/play/plans/catalogue.ts";
import { cabin } from "../src/play/plans/drawn.ts";
import { furnish } from "../src/play/plans/furnish.ts";
import { firstView } from "../src/viewer/firstView.ts";
import { standsOn } from "../src/viewer/nameSpots.ts";
import { wallStrips } from "../src/viewer/roomSizes.ts";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const SAMPLES = "../../contracts/fixtures/";
const library = libraryOf(read(`${SAMPLES}furniture-library.scene.json`));
const startOf = ({ camera: { position: [x, , z] } }) => [x, z];
const STEP = Math.PI / 36; // 5°
const AROUND = Array.from({ length: 72 }, (_, i) => i * STEP);

/** How far it is from a spot, in a direction (clockwise from +z), to the first of the things that stand there (30 m at most). */
function sight([x, z], yaw, strips) {
  let far = 30;
  for (const { x: cx, z: cz, length, thickness, angle } of strips) {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const turned = (dx, dz) => [dx * cos + dz * sin, dz * cos - dx * sin];
    const [at, to] = [turned(x - cx, z - cz), turned(Math.sin(yaw) || 1e-12, Math.cos(yaw) || 1e-12)];
    const through = [length / 2, thickness / 2].map((half, i) => [(-half - at[i]) / to[i], (half - at[i]) / to[i]].sort((a, b) => a - b));
    const [into, outOf] = [Math.max(through[0][0], through[1][0]), Math.min(through[0][1], through[1][1])];
    if (into <= outOf && outOf > 0) far = Math.min(far, Math.max(0, into));
  }
  return far;
}

/** How far one sees on average in a picture that is 60° wide. */
const picture = (from, yaw, strips) => AROUND.slice(0, 13).reduce((sum, turn) => sum + sight(from, yaw + turn - 6 * STEP, strips), 0) / 13;

function look(spec) {
  const { from, lookAt } = firstView(spec);
  const walls = wallStrips(spec);
  const everything = [...walls, ...spec.furniture.map(standsOn)];
  const yaw = Math.atan2(lookAt[0] - from[0], lookAt[1] - from[1]);
  return { from, sees: picture(from, yaw, walls), room: Math.min(...AROUND.map((way) => sight(from, way, everything))), walls };
}

const PLANS = {
  ...Object.fromEntries(readdirSync(new URL(SAMPLES, import.meta.url)).filter((name) => name.endsWith(".scene.json")).map((name) => [name.split(".")[0], read(SAMPLES + name)])),
  ...Object.fromEntries(["house", "flat", "office"].map((name) => [`${name} of the game`, sceneOf(read(`../src/play/plans/samples/${name}.json`))])),
  cabin: sceneOf(cabin(library)),
};
for (const [name, { babylon: spec }] of Object.entries(PLANS)) {
  test(`${name}: a walk starts where one sees into a room, not in front of a wall`, () => {
    const { from, sees, room, walls } = look(spec);
    assert.ok(room > 0.34, `only ${room.toFixed(2)} m to what stands next to one`);
    assert.ok(new Walkways(spec).toward(startOf(spec)).reaches(from), "one can't walk out of there");
    assert.ok(sees > 4.4, `one sees ${sees.toFixed(2)} m far on average`);
    // From the middle of a room, where the server puts one, there is less to see, whichever way one turns.
    const middle = Math.max(...AROUND.map((yaw) => picture(startOf(spec), yaw, walls)));
    assert.ok(Math.min(sees, 10) >= Math.min(middle, 10), `${sees.toFixed(2)} m, and ${middle.toFixed(2)} m from the middle`);
  });
}

/** Walls around a rectangle, 0.2 m thick, and others in it. */
function rooms([w, d], start, ...walls) {
  const around = [[0, 0], [w, 0], [w, d], [0, d]].map((corner, i, all) => [corner, all[(i + 1) % 4]]);
  const empty = { ceiling: 3, walls: [], rooms: [], furniture: [], leaves: {}, start };
  return [...around, ...walls].reduce((plan, [from, to]) => withWall(plan, from, to), empty);
}
const door = { id: "door_1", type: "door", offset: 1.5, width: 0.9, height: 2.1, sillHeight: 0 };

test("an empty room is seen from one of its corners", () => {
  const { from: [x, z], sees } = look(sceneOf(rooms([6, 5], [3, 2.5])).babylon);
  assert.ok(Math.min(x, 6 - x) < 1.1 && Math.min(z, 5 - z) < 1.1, `at ${x.toFixed(2)}, ${z.toFixed(2)}`);
  assert.ok(sees > 5, `one sees ${sees.toFixed(2)} m far`);
});

test("a walk starts in a larger room behind a door, but not in one that no door leads to", () => {
  const plan = rooms([9, 4], [1, 2], [[2.5, 0], [2.5, 4]]);
  assert.ok(look(sceneOf(plan).babylon).from[0] < 2.5);
  assert.ok(look(sceneOf(withOpening(plan, "wall_5", door)).babylon).from[0] > 2.5);
});

test("furniture that one can't get past closes off the rest of a room", () => {
  const plan = rooms([9, 4], [1, 2]);
  const desks = (...at) => furnish(library, at.map((z) => ["desk", 3, z, 90]), "desk");
  const { from } = look(sceneOf({ ...plan, furniture: desks(0.8, 2, 3.2) }).babylon);
  assert.ok(from[0] < 3, `at ${from}`);
  const past = look(sceneOf({ ...plan, furniture: desks(0.8, 3.2) }).babylon);
  assert.ok(past.sees > 6, `with a way between them, one sees ${past.sees.toFixed(2)} m far`);
});

test("nobody looks at the back of a closet", () => {
  const plan = { ...rooms([9, 4], [1, 2]), furniture: furnish(library, [["closet", 4.5, 1, 90], ["closet", 4.5, 2, 90], ["closet", 4.5, 3, 90]], "closet") };
  const spec = sceneOf(plan).babylon;
  const { from, lookAt } = firstView(spec);
  const closets = spec.furniture.map(standsOn);
  assert.ok(sight(from, Math.atan2(lookAt[0] - from[0], lookAt[1] - from[1]), closets) > 2.5);
});

test("on a floor of offices, a walk starts at a desk with a window, not in the empty hallway", () => {
  const plan = rooms([17.5, 11], [8.75, 5.5], [[0, 4.5], [17.5, 4.5]], [[0, 6.5], [17.5, 6.5]], ...[1, 2, 3, 4].flatMap((i) => [[[i * 3.5, 0], [i * 3.5, 4.5]], [[i * 3.5, 6.5], [i * 3.5, 11]]]));
  const offices = [0, 1, 2, 3, 4].map((i) => i * 3.5 + 1.75);
  const cut = (wallId, type, width, at) => offices.map((x, i) => [wallId, { ...door, id: `${wallId}_${i}`, type, width, offset: at(x) - width / 2, ...(type === "window" && { height: 1.2, sillHeight: 0.9 }) }]);
  const openings = [...cut("wall_1", "window", 1.5, (x) => x), ...cut("wall_3", "window", 1.5, (x) => 17.5 - x), ...cut("wall_5", "door", 0.9, (x) => x), ...cut("wall_6", "door", 0.9, (x) => x)];
  const furniture = furnish(library, offices.flatMap((x) => [["desk", x, 1.2, 0], ["desk", x, 9.8, 180]]), "desk");
  const { from: [, z] } = look(sceneOf(openings.reduce((all, [wallId, opening]) => withOpening(all, wallId, opening), { ...plan, furniture })).babylon);
  assert.ok(z < 4.5 || z > 6.5, `at ${z.toFixed(2)}, in the hallway`);
});

test("a plan whose walls don't close anything in has no first view of its own", () => {
  const plan = rooms([6, 5], [3, 2.5]);
  assert.equal(firstView(sceneOf({ ...plan, walls: plan.walls.slice(1) }).babylon), null);
  assert.equal(firstView(sceneOf({ ...plan, walls: [] }).babylon), null);
});
