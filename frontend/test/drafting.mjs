// Plans drawn the way a player draws them in creative mode: every wall, door and piece of furniture goes through the same
// rules as the mouse does. For the tests of the paid jobs, in Node and in a browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { without } from "../src/play/creative/edit.ts";
import { pickUp, placementOf, take, turned } from "../src/play/creative/hands.ts";
import { planOf } from "../src/play/plans/build.ts";
import { libraryOf, pieceOf } from "../src/play/plans/catalogue.ts";
import { changed, FLAT, OFFICE } from "../src/play/plans/changed.ts";
import { emptyRoom } from "../src/play/plans/drawn.ts";

const sample = (name) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.scene.json`, import.meta.url)));
export const library = libraryOf(sample("furniture-library"));
const GRID = 0.25; // m

/** The plans of starts.ts, which only loads in a browser. */
const STARTS = {
  "empty-room": () => emptyRoom(),
  "empty-flat": () => changed(planOf(sample("demo-apartment")), FLAT, library),
  office: () => changed(planOf(sample("call-center-offices")), OFFICE, library),
};

export class Draft {
  constructor(start) {
    this.plan = STARTS[start]();
  }

  #place(held, [x, z], plan = this.plan) {
    const placement = placementOf(held, { spot: [x, z], onWalls: [x, z] }, plan, GRID);
    assert.ok(placement, `nothing to put a ${held.name} into at ${x}, ${z}`);
    assert.equal(placement.trouble, null, `${held.name} at ${x}, ${z}`);
    return placement;
  }

  /** Walls from corner to corner. */
  walls(...corners) {
    let held = take("wall", this.plan, library);
    for (const corner of corners) {
      const { plan, next } = this.#place(held, corner);
      this.plan = plan ?? this.plan;
      held = next;
    }
    return this;
  }

  /** Something from the template: [id, x, z], and how many times R is pressed first. */
  put(...things) {
    for (const [id, x, z, turns = 0] of things) {
      let held = take(id, this.plan, library);
      for (let i = 0; i < turns; i++) held = turned(held);
      this.plan = this.#place(held, [x, z]).plan;
    }
    return this;
  }

  /** The id of something in the plan. Furniture goes by what it is called on the template: the first one of them. */
  #find(name) {
    return this.plan.furniture.find((item) => pieceOf(item)?.id === name)?.id ?? name;
  }

  /** Takes hold of something that is there already and puts it somewhere else. */
  move(name, from, to) {
    const id = this.#find(name);
    const held = pickUp(id, { spot: from, onWalls: from }, this.plan);
    this.plan = this.#place(held, to, held.kind === "wall" ? this.plan : without(this.plan, id)).plan;
    return this;
  }

  remove(...names) {
    for (const name of names) this.plan = without(this.plan, this.#find(name));
    return this;
  }
}

/** For every client, a draft with everything on the list. */
export const SOLVED = {
  "a-place-to-brush-your-teeth": () =>
    new Draft("empty-flat")
      .walls([3.5, 0], [3.5, 2.25], [6, 2.25])
      .put(
        ["door", 3.5, 1.2], ["shower", 5.5, 1.7], ["toilet", 4.9, 0.4], ["bathroom_sink", 4.2, 0.3],
        ["kitchen_fridge", 0.5, 7.5], ["kitchen_sink", 0.4, 6.85], ["kitchen_cabinet", 0.4, 6.2], ["kitchen_cabinet", 0.4, 5.6],
        ["couch_medium", 2, 0.6], ["bed_king", 9.2, 2], ["bed_king", 9.2, 6],
      ),
  "coffee-by-nine": () =>
    new Draft("office")
      .put(
        ["door", 10, 6.1], ["kitchen_fridge", 12.7, 4], ["kitchen_sink", 12, 4], ["table_round", 9, 4.6],
        ["chair", 8.2, 4.6], ["chair", 9.8, 4.6], ["chair", 9, 3.9], ["chair", 9, 5.4],
        ["window", 3.8, 10.6], ["window", 10, 10.6],
        ["desk", 2.8, 8.9], ["desk", 7.4, 8.9], ["desk", 1.4, 2.6], ["office_chair", 1.4, 3.3],
        ["couch_medium", 5.9, 5.4], ["chair", 3.3, 6.9],
      ),
  "a-little-house-for-pilar": () =>
    new Draft("empty-room")
      .move("wall_3_window_1", [3, 5], [1.5, 5])
      .walls([3, 0], [3, 5])
      .walls([3, 2.25], [6, 2.25])
      .put(
        ["window", 4.5, 5], ["door", 3, 3.8], ["door", 3, 1.2], ["door", 3.7, 2.25],
        ["bed_single", 5.3, 4.5], ["toilet", 5.6, 1.6], ["bathroom_sink", 5.7, 0.9], ["shower", 4.6, 0.5],
        ["kitchen_fridge", 0.4, 0.5], ["kitchen_sink", 0.4, 1.2], ["kitchen_cabinet", 0.4, 1.8],
        ["table_round", 1, 3], ["chair", 1, 2.3], ["chair", 1.8, 3], ["couch_small", 1.5, 4.5],
      ),
};
