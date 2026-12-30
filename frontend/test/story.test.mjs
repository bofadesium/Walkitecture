// Story mode: every job can be walked and finished on its real plan, and what is said about the plans is true.
// Run with `npm test`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LEVELS, newCareer, settle } from "../src/play/career/career.ts";
import { Floor } from "../src/play/floor.ts";
import { Walkways } from "../src/play/paths.ts";
import { sceneOf } from "../src/play/plans/build.ts";
import { boardFor } from "../src/play/story/board.ts";
import { JOBS } from "../src/play/story/jobs.ts";
import { act, begin, hasLooked, stepOf } from "../src/play/story/run.ts";
import { Track } from "../src/play/track.ts";
import { inUnits } from "../src/viewer/units.ts";

const sample = (name) => JSON.parse(readFileSync(new URL(`../src/play/plans/samples/${name}.json`, import.meta.url)));
const PACE = 1.4; // m/s: the walking speed in a headset, where people are slowest
/** Whether a spot is inside a shape (its corners). */
const within = ([x, z], ring) =>
  ring.reduce((inside, [ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    return az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax ? !inside : inside;
  }, false);
const lengthOf = (points) => points.slice(1).reduce((sum, [x, z], i) => sum + Math.hypot(x - points[i][0], z - points[i][1]), 0);

const plans = new Map();
/** A job's plan: its scene, its floor, where one can walk on it, and the spots in front of the doors to the outside. */
function planOf(job) {
  if (!plans.has(job.plan)) {
    const scene = sceneOf(sample(job.plan));
    const floor = new Floor(scene);
    const exits = floor.openings.flatMap(({ type, strip: { x, z, angle } }) => {
      const [nx, nz] = [-Math.sin(angle) * 0.9, Math.cos(angle) * 0.9];
      const outside = [[x + nx, z + nz], [x - nx, z - nz]].filter((spot) => floor.isOutside(...spot));
      return type === "door" && outside.length === 1 ? outside : [];
    });
    plans.set(job.plan, { scene, floor, ways: new Walkways(scene.babylon), exits });
  }
  return plans.get(job.plan);
}

/** Someone who plays a job: walks where it sends them, and gets everything right or everything wrong. */
class Player {
  constructor(job, right) {
    Object.assign(this, planOf(job), { job, right, run: begin(job), at: job.start.from, seconds: 0 });
  }

  act(event) {
    this.run = act(this.run, event);
  }

  /** Walks somewhere, until something happens on the way. */
  walk(to) {
    const way = this.ways.route(this.at, to);
    assert.ok(way, `${this.job.id}: no way from ${this.at} to ${to}`);
    const before = this.run;
    for (const [x, z] of way) {
      this.seconds += Math.hypot(x - this.at[0], z - this.at[1]) / PACE;
      this.at = [x, z];
      this.act({ type: "at", space: this.floor.spaceAt(x, z), x, z, outside: this.floor.isOutside(x, z), seconds: this.right ? this.seconds : 60 });
      if (this.run.moment !== before.moment || this.run.index !== before.index) return;
    }
  }

  /** The nearest way out from where they are. */
  exit() {
    return this.exits.map((at) => ({ at, meters: lengthOf(this.ways.route(this.at, at)) })).sort((a, b) => a.meters - b.meters)[0].at;
  }

  /** Does what the job wants now. */
  go() {
    const { run, right, floor } = this;
    const step = stepOf(run);
    if (run.moment === "brief") return this.act({ type: "start" });
    if (run.moment === "reply") return this.act({ type: "next" });
    if (run.moment === "reasons") return this.act({ type: "answer", index: step.reasons.findIndex((reason) => !!reason.right === right) });
    if (run.moment === "walk") {
      this.seconds = 0;
      if ("room" in step) return this.walk(floor.room(step.room).spot);
      if (step.kind === "outside" || step.kind === "drill") return this.walk(this.exit());
      if (step.kind === "ask") return this.act({ type: "ready" });
      if (step.kind === "search") {
        for (const spot of step.around) if (!hasLooked(this.run)) this.walk(spot);
        return this.act({ type: "give up" });
      }
      const [room] = Object.entries(step.rooms).find(([, answer]) => !!answer.right === right);
      this.walk(floor.room(room).spot);
      return this.act({ type: "here", space: floor.spaceAt(...this.at) });
    }
    if (step.kind === "measure") {
      const actual = floor.room(step.room).length;
      return this.act({ type: "measure", meters: right ? actual : step.from, actual });
    }
    if (step.kind === "verdict") return this.act({ type: "decide", approve: step.approve === right });
    return this.act({ type: "answer", index: Math.max(0, step.answers.findIndex((answer) => !!answer.right === right)) });
  }

  /** Plays the job to its end, and returns everything Ines said on the way. */
  play() {
    const replies = [];
    for (let turns = 0; this.run.moment !== "result"; turns++) {
      const before = this.run;
      this.go();
      assert.notEqual(this.run, before, `${this.job.id}: stuck at "${stepOf(before).goal}" (${before.moment})`);
      if (this.run.reply && this.run.reply !== before.reply) replies.push(this.run.reply);
      assert.ok(turns < 40, `${this.job.id} doesn't end`);
    }
    return replies;
  }
}

for (const job of JOBS) {
  const verdict = job.steps.at(-1);

  test(`${job.title}: it can be walked from the start to the stamp without a single correction`, () => {
    const player = new Player(job, true);
    const replies = player.play();
    assert.deepEqual(player.run.corrections, []);
    assert.equal(player.run.stamp, verdict.approve ? "approved" : "returned");
    assert.equal(player.run.ending, verdict.endings.right);
    assert.ok(replies.every((reply) => reply.right !== false));
  });

  test(`${job.title}: wrong answers never block, each leaves its correction`, () => {
    const player = new Player(job, false);
    const replies = player.play();
    const wrong = replies.filter((reply) => reply.right === false).length;
    assert.equal(player.run.corrections.length, wrong + 1, "one for each wrong answer and one for the decision");
    assert.ok(wrong >= 2 && player.run.corrections.every(({ text, cost }) => text.length > 10 && cost > 0), JSON.stringify(player.run.corrections));
    assert.equal(player.run.stamp, verdict.approve ? "returned" : "approved");
    assert.equal(player.run.ending, verdict.endings.wrong);
  });

  test(`${job.title}: the board in a headset asks everything the page does, and one of its answers is right`, () => {
    const player = new Player(job, true);
    const career = newCareer("medium");
    const board = (run, more) => boardFor(run, { units: "metric", actual: null, here: null, career, outcome: null, ...more });
    for (let turns = 0; player.run.moment !== "result"; turns++) {
      const { run, floor, at } = player;
      const step = stepOf(run);
      const actual = step.kind === "measure" ? floor.room(step.room).length : null;
      const { board: asked, events } = board(run, { actual, here: floor.spaceAt(...at) });
      assert.ok(asked.title && (asked.lines.length || run.moment === "reasons"));
      assert.equal(asked.choices?.length ?? 0, events.length);
      assert.ok(events.length <= 3 && new Set(asked.choices).size === events.length, `${asked.choices}`);
      // No answers: they have to go somewhere first. An answer without an event only puts the board away: look further.
      const good = events.filter((event) => !event || act(run, event).corrections.length === 0);
      if (events.length) assert.ok(good.length, `${job.id}: nothing right to pick at "${asked.title}"`);
      player.go();
      assert.ok(turns < 40);
    }
    const { career: after, outcome } = settle(career, { id: job.id, role: "inspector" }, player.run.corrections, player.run.stamp);
    const { title, lines } = board(player.run, { career: after, outcome }).board;
    assert.equal(title, verdict.approve ? "Approved" : "Sent back");
    assert.ok(lines.includes("100 of 100 points. You earned $3,928."), lines.join(" / "));
  });

  test(`${job.title}: every length is told in feet too`, () => {
    const texts = [];
    const collect = (value, key) => {
      if (typeof value === "string" && !["id", "plan", "room", "kind", "value"].includes(key)) texts.push(value);
      else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) collect(v, Array.isArray(value) ? key : k);
    };
    collect(job);
    for (const right of [true, false]) {
      const player = new Player(job, right);
      texts.push(...player.play().map((reply) => reply.text), ...player.run.corrections.map((correction) => correction.text));
    }
    const metric = texts.map((text) => inUnits(text, "imperial")).filter((text) => /\d ?(m|cm|mm)\b/.test(text));
    assert.deepEqual(metric, []);
  });
}

test("the board in a headset lets them pick a level when there is no career, or none with lives left", () => {
  const { board, events } = boardFor(begin(JOBS[0]), { units: "metric", actual: null, here: null, career: null, outcome: null });
  assert.deepEqual(board.choices, ["Easy: 60 points to pass, 5 lives", "Medium: 75 points to pass, 4 lives", "Hard: 90 points to pass, 3 lives"]);
  assert.deepEqual(events.map(({ type, level }) => [type, level]), LEVELS.map(({ id }) => ["start", id]));
  const over = { ...newCareer("hard"), lives: 0 };
  assert.equal(boardFor(begin(JOBS[0]), { units: "metric", actual: null, here: null, career: over, outcome: null }).events.length, 3);
});

test("the board in a headset tells of a lost life, and of the last one", () => {
  const player = new Player(JOBS[0], false);
  player.play();
  const told = (lives) => {
    const { career, outcome } = settle({ ...newCareer("medium"), lives }, { id: JOBS[0].id, role: "inspector" }, player.run.corrections, player.run.stamp);
    return boardFor(player.run, { units: "metric", actual: null, here: null, career, outcome }).board.lines.join(" ");
  };
  assert.match(told(4), /0 of 100 points, and it takes 75\. You lost a life: 3 left\./);
  assert.match(told(1), /That was your last life\./);
});

test("sent back for the wrong reason: the decision was right, so Ines says to look again", () => {
  const player = new Player(JOBS[0], true);
  while (player.run.moment !== "reasons") player.go();
  const verdict = stepOf(player.run);
  player.act({ type: "answer", index: verdict.reasons.findIndex((reason) => !reason.right) });
  assert.equal(player.run.stamp, "returned");
  assert.equal(player.run.ending, verdict.endings.wrongReason);
  assert.deepEqual(player.run.corrections, [{ text: verdict.correction, cost: verdict.points / 2 }]);
});

test("giving up before looking around gets a nudge, not a correction", () => {
  const player = new Player(JOBS[1], true);
  while (stepOf(player.run).kind !== "search") player.go();
  player.act({ type: "give up" });
  assert.equal(player.run.moment, "walk");
  assert.equal(player.run.nudge, stepOf(player.run).tooSoon);
  assert.deepEqual(player.run.corrections, []);
});

test("lengths judged within 12 percent need no correction, and others cost more the farther off they are", () => {
  const player = new Player(JOBS[0], true);
  while (stepOf(player.run).kind !== "measure" || player.run.moment !== "question") player.go();
  const guess = (share) => act(player.run, { type: "measure", meters: 7.85 * share, actual: 7.85 });
  for (const share of [0.89, 1, 1.11]) assert.deepEqual(guess(share).corrections, []);
  for (const share of [0.86, 1.14]) assert.equal(guess(share).corrections.length, 1);
  assert.equal(guess(1.2).corrections[0].text, "The living room is 7.85 m long, not 9.42 m.");
  const costs = [1.14, 1.2, 1.3, 1.4, 1.6].map((share) => guess(share).corrections[0].cost);
  assert.deepEqual(costs, [3, 9, 20, 30, 30]);
});

test("the fire drill costs a point for every second over", () => {
  const player = new Player(JOBS[1], true);
  while (stepOf(player.run).kind !== "drill") player.go();
  const out = (seconds) => act(player.run, { type: "at", space: null, x: 0, z: 0, outside: true, seconds });
  const { within, points } = stepOf(player.run);
  for (const [seconds, cost] of [[within, 0], [within + 1, 1], [within + 9, 9], [within + 200, points]]) assert.equal(out(seconds).reply.cost, cost);
  assert.equal(out(within + 9).corrections[0].text, `The way out took ${within + 9} seconds, not ${within}.`);
});

// What the texts say about the plans.

const near = (actual, said, what) => assert.ok(Math.abs(actual - said) < 0.005 + 1e-9, `${what}: ${actual}, not ${said}`);

test("The bigger bedroom: the bedrooms are the same size, the doorways 0.90 m, and there is no bathroom or kitchen", () => {
  const { floor, scene } = planOf(JOBS[0]);
  for (const id of ["room_2", "room_3"]) {
    near(floor.room(id).length, 3.85, id);
    near(floor.room(id).width, 3.85, id);
  }
  for (const { type, width } of scene.babylon.openings) if (type === "door") near(width, 0.9, "a doorway");
  assert.deepEqual(floor.rooms.map((room) => room.name), ["Living room", "Bedroom 1", "Bedroom 2"]);
  assert.equal(scene.babylon.furniture.length, 0);
});

test("Monday, nine o'clock: five seats for people who wait, three desks fit, and only the kitchen has no way in", () => {
  const { floor, scene, ways, exits } = planOf(JOBS[1]);
  const seats = scene.babylon.furniture.filter(({ model, footprintCenter: [x, , z] }) => /chair/.test(model) && floor.roomAt(x, z)?.name === "Reception");
  const waiting = seats.filter(({ model }) => !/office/.test(model));
  assert.deepEqual([seats.length, waiting.length], [6, 5]);
  assert.ok(floor.room("room_8").length >= 3 * 1.6, "three desks of 1.60 m don't fit in Call center 2");

  const shut = floor.rooms.filter((room) => !ways.route(JOBS[1].start.from, room.spot)).map((room) => room.name);
  assert.deepEqual(shut, ["Kitchen"]);
  assert.ok(exits.length >= 2, "there is only one way out");

  // "It has one door, and that opens right onto a wall."
  const beside = ({ strip: { x, z, angle, thickness } }, side, far) => {
    const off = side * (thickness / 2 + far);
    return [x - Math.sin(angle) * off, z + Math.cos(angle) * off];
  };
  const isKitchen = (door, side) => floor.spaceAt(...beside(door, side, 0.25)) === "room_3";
  const doors = floor.openings.filter((opening) => opening.type === "door" && (isKitchen(opening, 1) || isKitchen(opening, -1)));
  assert.equal(doors.length, 1);
  const behind = beside(doors[0], isKitchen(doors[0], 1) ? -1 : 1, 0.05);
  assert.ok(floor.walls.some((wall) => within(behind, wall)), "there is room behind the kitchen door");
});

test("A house for five: the twins have a bed each, and Pilar's walk to the nearest toilet is what Ines says", () => {
  const { floor, scene, ways } = planOf(JOBS[2]);
  const inside = (kind, id) => scene.babylon.furniture.filter(({ model, footprintCenter: [x, , z] }) => model.includes(kind) && (!id || floor.spaceAt(x, z) === id));
  assert.deepEqual(["room_5", "room_6", "room_7"].map((id) => inside("bed_", id).length), [1, 1, 2]);
  assert.equal(inside("fridge", "room_2").length, 1, "no fridge in the kitchen to judge its length by");
  assert.ok(inside("toilet").length >= 2);

  const toilets = inside("toilet").map(({ footprintCenter: [x, , z] }) => ways.toward([x, z]));
  const walks = Object.fromEntries(["room_5", "room_6", "room_7"].map((id) => [id, Math.min(...toilets.map((there) => lengthOf(there.from(floor.room(id).spot))))]));
  const { rooms, correction } = JOBS[2].steps.find((step) => step.kind === "stand");
  const said = (text) => Number(/(\d\.\d) m/.exec(text)[1]);
  const round = (meters) => Math.round(meters * 10) / 10;
  assert.equal(round(walks.room_6), said(rooms.room_6.reply));
  assert.equal(round(walks.room_7), said(rooms.room_7.reply));
  assert.equal(round(walks.room_5), said(correction));
  assert.ok(walks.room_5 < walks.room_6 && walks.room_5 < walks.room_7);
});

test("the map fills in room by room, and being put somewhere else starts a new line", () => {
  const { floor, ways } = planOf(JOBS[0]);
  const track = new Track(floor);
  const way = ways.route([0.9, 1.5], floor.room("room_2").spot);
  for (const [x, z] of way) track.step({ x, z, yaw: 0 }, 0.05);
  assert.deepEqual([...track.entered.keys()], ["room_1", "room_2"]);
  assert.equal(track.here, "room_2");
  assert.equal(track.lines.length, 1);
  const walked = lengthOf(way);
  assert.ok(Math.abs(track.meters - walked) < 0.01, `${track.meters} m on the map, ${walked} m walked`);

  track.step(null, 0.05); // a look from above
  const [x, z] = floor.room("room_3").spot;
  track.step({ x, z, yaw: 0 }, 0.05);
  assert.equal(track.lines.length, 2);
  assert.ok(Math.abs(track.meters - walked) < 0.01, "a jump counted as walking");
  assert.deepEqual([...track.entered.keys()], ["room_1", "room_2", "room_3"]);
});
