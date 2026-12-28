// Creative mode builds the 3D scene in the browser: it has to come out as the server makes it. Run with `npm test`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { planOf, sceneOf } from "../src/play/plans/build.ts";
import { leafOn } from "../src/play/plans/doors.ts";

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
    // Where the server left a doorway open because a door would block a hallway, the browser may still hang one.
    assert.equal(difference(ours.openings.map((o, i) => ({ ...o, leaf: theirs.openings[i].leaf })), theirs.openings, "openings"), null);
    for (const [i, { leaf }] of theirs.openings.entries()) if (leaf) assert.equal(ours.openings[i].leaf, leaf);
  });
}

test("a door leaf is hung as the server hangs it", () => {
  let checked = 0;
  for (const name of samples) {
    for (const { leaf, width, height } of sample(name).babylon.openings) {
      if (!leaf) continue;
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
