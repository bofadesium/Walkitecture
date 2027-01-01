// Creative mode builds the 3D scene in the browser: it has to come out as the server makes it. Run with `npm test`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { planOf, sceneOf } from "../src/play/plans/build.ts";
import { leafOn } from "../src/play/plans/doors.ts";
import { leavesOf } from "../src/viewer/types.ts";

const folder = new URL("../../contracts/fixtures/", import.meta.url);
const samples = readdirSync(folder).filter((name) => name.endsWith(".scene.json"));
const sample = (name) => JSON.parse(readFileSync(new URL(name, folder)));

/** The first place where two values differ by more than a tenth of a millimeter's rounding. */
function difference(ours, theirs, path = "") {
  if (typeof theirs === "number") return typeof ours === "number" && Math.abs(ours - theirs) < 3e-4 ? null : `${path}: ${ours} instead of ${theirs}`;
  if (theirs === null || typeof theirs !== "object") return ours === theirs || (ours ?? null) === (theirs ?? null) ? null : `${path}: ${ours} instead of ${theirs}`;
  if (typeof ours !== "object" || ours === null) return `${path}: ${ours} instead of an object`;
  for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    const found = difference(ours[key], theirs[key], `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

for (const name of samples) {
  test(`${name}: the browser builds the same scene as the server`, () => {
    const { babylon: theirs, ...rest } = sample(name);
    const { babylon: ours } = sceneOf(planOf({ babylon: theirs, ...rest }));
    for (const part of ["wallHeight", "bounds", "mapBounds", "furniture", "materials", "meshes"]) {
      assert.equal(difference(ours[part], theirs[part], part), null);
    }
    // Rooms whose name isn't written anywhere have no label in either.
    assert.equal(difference(ours.rooms, theirs.rooms, "rooms"), null);
    // Where the server left a doorway open because a door would block a hallway, the browser may still hang one. And
    // it knows no double doors: creative mode only has plans of its own, without any.
    const hung = theirs.openings.map(({ leaf, secondLeaf }) => ({ leaf, secondLeaf }));
    assert.equal(difference(ours.openings.map((o, i) => ({ ...o, ...hung[i] })), theirs.openings, "openings"), null);
    for (const [i, { leaf, secondLeaf }] of hung.entries()) if (leaf && !secondLeaf) assert.equal(ours.openings[i].leaf, leaf);
  });
}

test("a door leaf is hung as the server hangs it", () => {
  let checked = 0;
  for (const name of samples) {
    for (const leaf of sample(name).babylon.openings.flatMap(leavesOf)) {
      const [width, height] = leaf.size;
      const closed = [Math.cos(leaf.rotationY), -Math.sin(leaf.rotationY)];
      const towards = leaf.swing < 0 ? [-closed[1], closed[0]] : [closed[1], -closed[0]];
      const ours = leafOn([leaf.hinge[0], leaf.hinge[2]], closed, towards, width, height);
      assert.equal(difference({ ...ours, rotationY: 0 }, { ...leaf, rotationY: 0 }, name), null);
      assert.ok(Math.abs(Math.sin(ours.rotationY - leaf.rotationY)) < 1e-3);
      checked++;
    }
  }
  assert.ok(checked > 20);
});

test("walls that meet at an angle end where their outer faces do, as on the server", () => {
  const wall = (id, start, end) => ({ id, start, end, thickness: 0.3, height: 3, openings: [] });
  for (const angle of [5, 10, 15, 22.5, 30, 45, 60, 80, 90]) {
    const turn = (angle * Math.PI) / 180;
    const walls = [wall("a", [0, 0], [2, 0]), wall("b", [2, 0], [2 + 2 * Math.cos(turn), 2 * Math.sin(turn)])];
    const { babylon } = sceneOf({ ceiling: 3, walls, rooms: [], furniture: [], leaves: {}, start: [1, 1] });
    for (const { size } of babylon.meshes.filter(({ kind }) => kind === "wall")) {
      assert.ok(Math.abs(size[0] - 2 - 0.15 * Math.tan(turn / 2)) < 0.005, `${angle}°: ${size[0]}`);
    }
  }
});
