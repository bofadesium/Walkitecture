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
    "Removed shower furniture_4: no room for it clear of doorway door_12, wall_20, wall_4.": "Removed shower: no room for it clear of doorway, walls.",
    "Moved sink furniture_6 0.01 m to clear wall_5.": "Moved sink 0.01 m to clear a wall.",
    "Added wall wall_26 (0.87 m).": "Added wall (0.87 m).",
  };
  for (const [before, after] of Object.entries(said)) assert.equal(plainWords(before), after);
});

test("a plan is called what its file is called", () => {
  assert.equal(planName("my house.v2.dwg"), "my house.v2");
  assert.equal(planName("scan.JPEG"), "scan");
  assert.equal(planName("no-ending"), "no-ending");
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
