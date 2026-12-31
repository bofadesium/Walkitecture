// The career: what jobs pay, what the levels mean, and that every paid job can be passed and failed.
// Run with `npm test`.
import assert from "node:assert/strict";
import test from "node:test";
import { earned, isOn, LEVELS, newCareer, passes, pointsOf, settle } from "../src/play/career/career.ts";
import { dollars, payOf, ROLES, someone } from "../src/play/career/pay.ts";
import { nextUnpaid, WORK, workById } from "../src/play/career/work.ts";
import { check } from "../src/play/creative/check.ts";
import { CLIENTS } from "../src/play/creative/clients.ts";
import { PIECES } from "../src/play/plans/catalogue.ts";
import { JOBS } from "../src/play/story/jobs.ts";
import { inUnits } from "../src/viewer/units.ts";
import { Draft, SOLVED } from "./drafting.mjs";

const costing = (...costs) => costs.map((cost, i) => ({ text: `Correction ${i}`, cost }));
const [walk, drawing] = [WORK[0], WORK[3]];

test("a job pays one month of the starting salary in its profession", () => {
  assert.deepEqual(Object.fromEntries(Object.keys(ROLES).map((role) => [role, dollars(payOf(role))])), {
    inspector: "$3,928",
    drafter: "$3,892",
    "interior-designer": "$3,452",
    architect: "$5,192",
  });
  for (const { starting, median, source } of Object.values(ROLES)) {
    assert.ok(starting < median, "someone new earns less than the middle of the profession");
    assert.match(source, /^https:\/\/www\.bls\.gov\/ooh\//);
  }
  assert.deepEqual([someone("architect"), someone("inspector")], ["an architect", "a building inspector"]);
});

test("the harder the level, the better a plan has to be and the fewer may fail", () => {
  assert.deepEqual(LEVELS.map(({ id, pass, lives }) => [id, pass, lives]), [["easy", 60, 5], ["medium", 75, 4], ["hard", 90, 3]]);
  // One plan with 80 points: good enough on two levels, a lost life on the third.
  assert.deepEqual(LEVELS.map(({ id }) => settle(newCareer(id), walk, costing(20), "approved").outcome.kind), ["paid", "paid", "failed"]);
  for (const { id, pass } of LEVELS) assert.deepEqual([passes(pass, id), passes(pass - 1, id)], [true, false]);
});

test("corrections cost points, down to none", () => {
  assert.deepEqual([pointsOf([]), pointsOf(costing(20, 9)), pointsOf(costing(45, 45, 45))], [100, 71, 0]);
});

test("a plan that passes is paid once; one that doesn't costs a life, and the last one ends the career", () => {
  let career = newCareer("hard");
  const handIn = (work, ...costs) => {
    const settled = settle(career, work, costing(...costs), "approved");
    career = settled.career;
    return settled.outcome;
  };
  assert.deepEqual(handIn(walk, 10), { kind: "paid", dollars: 3928 });
  assert.deepEqual(handIn(walk, 50), { kind: "practice" }, "a job that was paid is at stake again");
  assert.deepEqual([career.lives, earned(career)], [3, 3928]);

  assert.deepEqual(handIn(drawing, 11), { kind: "failed" });
  assert.deepEqual(handIn(drawing), { kind: "paid", dollars: 3892 }, "a job that failed can't be tried again");
  assert.deepEqual([career.lives, earned(career)], [2, 7820]);

  for (const left of [1, 0]) {
    assert.deepEqual(handIn(WORK[5], 100), { kind: "failed" });
    assert.deepEqual([career.lives, isOn(career)], [left, left > 0]);
  }
  assert.deepEqual(handIn(WORK[5]), { kind: "practice" }, "it goes on without lives");
  assert.equal(earned(career), 7820, "how far they got is still there");
});

test("the next job is the next one that hasn't been paid, and comes around to the ones that failed", () => {
  const paid = (...work) => ({ ...newCareer("easy"), paid: Object.fromEntries(work.map(({ id }) => [id, { dollars: 1, points: 100, stamp: "approved" }])) });
  assert.equal(nextUnpaid(null), WORK[0]);
  assert.equal(nextUnpaid(paid(WORK[1]), WORK, WORK[0]), WORK[2]);
  assert.equal(nextUnpaid(paid(...WORK.slice(1)), WORK, WORK[5]), WORK[0]);
  assert.equal(nextUnpaid(paid(...WORK.slice(1)), WORK, WORK[0]), null, "the job they are at isn't the next one");
  assert.equal(nextUnpaid(paid(...WORK)), null);
  assert.equal(workById(CLIENTS[1].id).to, "/play/creative?for=coffee-by-nine");
});

// Story mode: what mistakes cost.

for (const job of JOBS) {
  test(`${job.title}: its steps are worth 100 points, and the wrong decision fails on every level`, () => {
    const graded = job.steps.filter((step) => "points" in step);
    assert.equal(graded.reduce((sum, { points }) => sum + points, 0), 100);
    const verdict = job.steps.at(-1).points;
    for (const { id } of LEVELS) assert.ok(!passes(100 - verdict, id), `${id} passes with the wrong decision`);
    assert.ok(passes(100 - verdict / 2, "medium"), "the right decision for the wrong reason fails on medium");
  });
}

// Creative mode: what clients ask for. The plans are drawn through the same rules as with the mouse (drafting.mjs).

const notes = (client, plan) => check(client, plan).flatMap(({ correction }) => correction ?? []);

for (const client of CLIENTS) {
  const given = notes(client, new Draft(client.start).plan);

  test(`${client.title}: the plan they have fails on every level, and everything on the list can be had`, () => {
    assert.ok(!passes(pointsOf(given), "easy"));
    assert.deepEqual(notes(client, SOLVED[client.id]().plan), []);
  });

  test(`${client.title}: every length is told in feet too`, () => {
    const texts = [client.brief, ...client.wishes.map((wish) => wish.text), ...given.map((note) => note.text)];
    assert.deepEqual(texts.map((text) => inUnits(text, "imperial")).filter((text) => /\d ?(m²|m|cm|mm)(?!\w)/.test(text)), []);
  });

  test(`${client.title}: what they ask for is on the template, and a big thing missing fails on every level`, () => {
    for (const { things = [], from = [], to = [], seat = [] } of client.wishes) {
      for (const id of [things, from, to, seat].flat(2)) assert.ok(PIECES.some((piece) => piece.id === id), `there is no ${id}`);
    }
    assert.ok(!passes(100 - Math.max(...client.wishes.map(({ points }) => points)), "easy"));
  });
}

/** What goes wrong with a plan that has everything, and what Ines says to it: [change, its corrections]. */
const SPOILED = {
  "a-place-to-brush-your-teeth": [
    [(draft) => draft.remove("toilet"), { "The bathroom still needs a toilet.": 15 }],
    [(draft) => draft.remove("kitchen_cabinet"), { "The kitchen still needs a cupboard.": 11 }],
    [(draft) => draft.remove("bed_king"), { "Only Bedroom 2 has a bed.": 8 }],
    [(draft) => draft.remove("couch_medium"), { "Still missing: a sofa.": 5 }],
    [(draft) => draft.remove("couch_medium").put(["couch_medium", 7.2, 7.4]), { "The sofa shares a room with a bed.": 5 }],
    [(draft) => draft.move("wall_6", [8, 4], [8, 4.5]), { "Bedroom 1 has 16.7 m², Bedroom 2 only 12.9 m².": 10 }],
    [(draft) => draft.remove("window_3"), { "Bedroom 2 is too dark: it has 0.0 m² of window and needs 1.2 m².": 5 }],
    [
      (draft) => draft.remove("door_4", "shower").put(["door", 6, 1.2], ["shower", 4.1, 1.7]),
      { "The only way to the bathroom goes through Bedroom 1.": 10 },
    ],
    [(draft) => draft.remove("door_4"), { "Nobody can get to the toilet.": 45, "Nobody can get into the bathroom.": 10 }],
    [
      (draft) => draft.remove("wall_8", "wall_9"),
      { "The bathroom shares a room with a fridge, a sink and a sofa.": 45, "The sofa shares a room with a toilet.": 5 },
    ],
    [
      (draft) => draft.remove("wall_1"), // the outer wall behind the bathroom and Bedroom 1
      {
        "The shower, the toilet and the basin aren't in a closed room.": 45,
        "The fridge, the sink and 2 cupboards aren't in a closed room.": 45,
        "The double bed isn't in a closed room.": 8,
        "Bedroom 1 isn't closed: its walls have a gap.": 10,
        "The sofa isn't in a closed room.": 5,
      },
    ],
  ],
  "coffee-by-nine": [
    [(draft) => draft.remove("desk"), { "That's 15 places to work, not 16.": 5 }],
    [(draft) => draft.remove("couch_medium"), { "That's 8 seats, not 10.": 5 }],
    [(draft) => draft.remove("table_round"), { "The kitchen still needs a table.": 3 }],
    [
      (draft) => draft.remove("wall_3"), // the outer wall along the desks and half of the reception
      {
        "That's 5 places to work, not 16. Some aren't in a closed room.": 20,
        "That's 5 seats, not 10. Some aren't in a closed room.": 10,
        "The bathroom isn't closed: its walls have a gap.": 15,
      },
    ],
  ],
  "a-little-house-for-pilar": [
    [(draft) => draft.move("wall_6", [5, 2.25], [5, 2.75]), { "The bedroom has 5.7 m², not 6.5 m².": 15 }],
    [(draft) => draft.remove("shower", "bathroom_sink").put(["bathtub", 4.9, 0.5]), { "The bathroom still needs a basin and a shower.": 30 }],
    [(draft) => draft.remove("door_3"), { "It's 6.8 m from the bed to the toilet, not 4 m.": 15 }],
    [(draft) => draft.remove("couch_small"), { "There's no armchair in a room with a window.": 10 }],
    [
      (draft) => draft.remove("table_round").move("couch_small", [1.5, 4.5], [0.7, 3.2]),
      { "The armchair is 1.8 m from the window.": 10, "Still missing: a table.": 3 },
    ],
    [(draft) => draft.move("wall_2", [6, 3], [8.25, 3]), { "It has 36.7 m² of floor, not 35.0 m².": 10 }],
    [
      (draft) => draft.remove("wall_1"), // the outer wall behind the kitchen and the bathroom
      {
        "The toilet, the basin and the shower aren't in a closed room.": 45,
        "The fridge, the sink and the cupboard aren't in a closed room.": 45,
        "The toilet isn't in a closed room.": 15,
        "The armchair isn't in a closed room.": 10,
        "The round table and 2 chairs aren't in a closed room.": 10,
      },
    ],
    [
      (draft) => draft.remove("wall_5"), // everything in one room
      {
        "The bed shares a room with a toilet, a fridge and a sink.": 45,
        "The bathroom shares a room with a single bed, a fridge, a sink and an armchair.": 45,
        "The round table and 2 chairs share a room with a bed.": 10,
      },
    ],
  ],
};

for (const [id, cases] of Object.entries(SPOILED)) {
  const client = CLIENTS.find((one) => one.id === id);
  test(`${client.title}: whatever is missing is said, and costs its points`, () => {
    for (const [change, wanted] of cases) {
      const found = notes(client, change(SOLVED[id]()).plan);
      assert.deepEqual(Object.fromEntries(found.map(({ text, cost }) => [text, cost])), wanted);
      for (const { text } of found) assert.doesNotMatch(inUnits(text, "imperial"), /\d ?(m²|m)(?!\w)/);
    }
  });
}
