import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { plainWords } from "../src/edit/plainWords.ts";
import { planKind, planName } from "../src/plans/names.ts";
import { STEP_LABELS, stepOf } from "../src/plans/steps.ts";

test("what the server says about a change has no IDs in it", () => {
  const said = {
    "Window window_1: width 1.50 m -> 2.25 m.": "Window: width 1.50 m to 2.25 m.",
    "Undid: Deleted wall wall_2.": "Undid: Deleted wall.",
    "Ceiling height 3.05 m -> 3.50 m.": "Ceiling height 3.05 m to 3.50 m.",
    "Deleted wall wall_2 and its openings door_1, window_3.": "Deleted wall with a door, a window.",
    "Wall wall_3 is connected to wall_1, wall_2. Only free-standing walls can be moved.":
      "This wall is connected to walls. Only free-standing walls can be moved.",
    "Moved wall wall_9 by +0.25 m along its normal. Room outlines were not updated.": "Moved wall by +0.25 m.",
    "Removed shower furniture_4: no room for it clear of doorway door_12, wall_20, wall_4.": "Removed shower: no room for it clear of a doorway and walls.",
    "Moved sink furniture_6 0.01 m to clear wall_5.": "Moved sink 0.01 m to clear a wall.",
    "Added wall wall_26 (0.87 m).": "Added wall (0.87 m).",
  };
  for (const [before, after] of Object.entries(said)) assert.equal(plainWords(before), after);
});

test("what furniture has to make room for has a name", () => {
  const said = {
    "Moved chair furniture_10 0.30 m to clear table furniture_11.": "Moved chair 0.30 m to clear a table.",
    "Moved chair furniture_2 0.30 m to clear wall_3, armchair furniture_1, chair furniture_4.":
      "Moved chair 0.30 m to clear a wall, an armchair and a chair.",
    "Removed chair furniture_9: no room for it clear of desk furniture_1, desk furniture_2, doorway door_4.":
      "Removed chair: no room for it clear of desks and a doorway.",
    "Removed sink furniture_9: no room for it clear of bookshelf furniture_1, bookshelf furniture_2.": "Removed sink: no room for it clear of bookshelves.",
    "Shrank table furniture_18 to 85% and moved it 0.28 m to clear walkway door_3-door_7, walkway door_3-door_8.":
      "Shrank table to 85% and moved it 0.28 m to clear the way between two doors.",
    // A wall that was moved, and what that did to the furniture, are in one message.
    "Shifted wall wall_2 by +0.20 m. Moved bed furniture_1 0.10 m to clear wall_2. Moved chair furniture_2 0.10 m to clear bed furniture_1.":
      "Shifted wall by +0.20 m. Moved bed 0.10 m to clear a wall. Moved chair 0.10 m to clear a bed.",
    // After an upload, there is a line for every piece.
    "• Moved bed furniture_5 0.10 m to clear walkway door_4-door_6.\n• Moved nightstand furniture_6 0.00 m to clear bed furniture_5.\n• Added wall wall_27 (1.15 m).":
      "• Moved bed 0.10 m to clear the way between two doors.\n• Moved nightstand 0.00 m to clear a bed.\n• Added wall (1.15 m).",
    // So it was written in the plans that are there already.
    "Moved chair furniture_10 0.30 m to clear furniture_11.": "Moved chair 0.30 m to clear other furniture.",
    "Moved chair furniture_10 0.30 m to clear furniture_11, furniture_12, wall_1.": "Moved chair 0.30 m to clear other furniture and a wall.",
  };
  for (const [before, after] of Object.entries(said)) assert.equal(plainWords(before), after);
});

test("a plan is called what its file is called", () => {
  assert.equal(planName("my house.v2.dwg"), "my house.v2");
  assert.equal(planName("scan.JPEG"), "scan");
  assert.equal(planName("no-ending"), "no-ending");
  assert.equal(planName(".png"), ".png");
  assert.deepEqual(["a.dwg", "a.dxf", "a.pdf", "a.webp"].map(planKind), ["CAD drawing", "CAD drawing", "PDF", "Picture"]);
});

test("every step of the backend's belongs to one that people see, and none goes back", () => {
  const pipeline = readFileSync(new URL("../../backend/app/services/pipeline.py", import.meta.url), "utf8");
  const stages = [.../^STAGES = \(([^)]*)\)/m.exec(pipeline)[1].matchAll(/"(\w+)"/g)].map(([, stage]) => stage);
  const steps = stages.map(stepOf);
  assert.deepEqual([...new Set(steps)], STEP_LABELS.map((_, step) => step));
  assert.ok(stages.every((stage) => stage === "queued" || stage === "converting" || stepOf(stage) > 0));
  assert.deepEqual(steps, steps.toSorted((a, b) => a - b));
  // In a picture, the furniture is found before the walls.
  assert.equal(stepOf("furniture"), stepOf("reading"));
});
