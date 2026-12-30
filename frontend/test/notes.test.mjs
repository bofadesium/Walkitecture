// What a client says about a plan reads like something a person would write.
import assert from "node:assert/strict";
import test from "node:test";
import { check } from "../src/play/creative/check.ts";
import { CLIENTS } from "../src/play/creative/clients.ts";
import { Draft } from "./drafting.mjs";

const STARTS = ["empty-room", "empty-flat", "office"];
const notes = (plan) => CLIENTS.flatMap((client) => check(client, plan)).flatMap(({ correction }) => correction?.text ?? []);

test("an armchair, a sofa", () => {
  const wishes = { wishes: [{ kind: "things", things: [["couch_small"], ["couch_small"]], points: 10 }, { kind: "things", things: [["couch_small", "couch_medium"]], points: 10 }] };
  const said = check(wishes, new Draft("empty-room").plan).map(({ correction }) => correction.text);
  assert.deepEqual(said, ["Still missing: 2 armchairs.", "Still missing: an armchair or a sofa."]);
  for (const start of STARTS) for (const note of notes(new Draft(start).plan)) assert.doesNotMatch(note, /\ba [aeiou]/i);
});

test("one seat, one place", () => {
  const said = (draft, wish) => check({ wishes: [{ points: 10, ...wish }] }, draft.plan)[0].correction.text;
  const room = new Draft("empty-room").put(["desk", 3, 0.6], ["office_chair", 3, 1.4], ["chair", 1, 3]);
  assert.equal(said(room, { kind: "desks", count: 3 }), "That's 1 place to work, not 3.");
  assert.equal(said(room, { kind: "seats", count: 3, rooms: /./ }), "That's 1 seat, not 3.");
});
