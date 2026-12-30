import type { Look } from "../../viewer/engine";
import type { StartView } from "../../viewer/types";
import type { SampleName } from "../plans/samples";

/** One of the answers to a question, and what Ines says to it. Lengths are in meters; the page converts them. */
export interface Answer {
  label: string;
  reply: string;
  right?: boolean;
}

interface Base {
  /** What Ines says as it begins. */
  say: string;
  /** What to do, as short as it gets. */
  goal: string;
}

/**
 * One thing to do in a job. Answers never block: a wrong one becomes a correction in red, and the job goes on.
 * `points`: the most that it can cost. In every job they add up to 100.
 */
export type Step = Base &
  (
    | { kind: "visit"; room: string; /** Neither the map nor the dots on the floor give the place away. */ secret?: boolean }
    | { kind: "outside" }
    /** Leave the building against the clock (s): a point for every second over. */
    | { kind: "drill"; within: number; points: number }
    /** `ready`: they look around first, and say so. `correction`: what a wrong answer puts on the plan. */
    | { kind: "ask"; ready?: string; question: string; answers: Answer[]; correction: string; points: number }
    /** Judge a room's length by eye, on a ruler `from` … `to` (m). `then`: what Ines adds to the right length. */
    | { kind: "measure"; room: string; question: string; from: number; to: number; then: string; points: number }
    /** Look for something that isn't there. They have to look from two of the spots `around` it before giving up. */
    | { kind: "search"; around: [number, number][]; tooSoon: string; giveUp: string; reply: string }
    /** Stand in one of these rooms and say so. */
    | { kind: "stand"; rooms: Record<string, Answer>; confirm: string; correction: string; points: number }
    /** Pure taste: every answer is fine and shows at once. A roof is chosen looking at the whole house from above. */
    | { kind: "pick"; question: string; change: "floor" | "roof"; answers: (Answer & { value: "planks" | "tiles" | "gabled" | "flat" })[] }
    | Verdict
  );

/** The end of every job: does the plan go to the builder? */
export interface Verdict {
  kind: "verdict";
  question: string;
  /** Whether the plan is any good. */
  approve: boolean;
  /** Why it goes back: one of these is right, unless there is nothing wrong with the plan. A wrong one costs half. */
  reasons: { label: string; right?: boolean }[];
  correction: string;
  points: number;
  /** What comes of it: the right decision, the plan built although it shouldn't be (or the other way around), or
   * sent back for the wrong reason. */
  endings: { right: string; wrong: string; wrongReason?: string };
}

export interface Job {
  id: string;
  title: string;
  /** Who it is for and what they want, for the list of jobs and the start. */
  brief: string;
  plan: SampleName;
  start: StartView;
  look: Look;
  steps: Step[];
}

export const JOBS: Job[] = [
  {
    id: "the-bigger-bedroom",
    title: "The bigger bedroom",
    brief: "Kit and Noor are moving in together. Each of them is sure the other one got the bigger bedroom.",
    plan: "flat",
    start: { from: [0.9, 1.5], lookAt: [6, 3] },
    look: { finishes: { walls: "plaster", pattern: "none", floor: "planks", roof: "flat" }, surroundings: "suburban" },
    steps: [
      { kind: "visit", room: "room_2", say: "Kit has Bedroom 1. Go and have a look around.", goal: "Walk into Bedroom 1" },
      { kind: "visit", room: "room_3", say: "Remember that one. Noor's is next door.", goal: "Walk into Bedroom 2" },
      {
        kind: "ask",
        say: "They're both on the phone. What do I tell them?",
        goal: "Settle the argument",
        question: "Who got the bigger bedroom?",
        answers: [
          { label: "Kit did", reply: "I had them measured: 3.85 × 3.85 m, both of them. The doors sit in different corners, and that fools everyone." },
          { label: "Noor did", reply: "I had them measured: 3.85 × 3.85 m, both of them. The doors sit in different corners, and that fools everyone." },
          { label: "Nobody, they're the same", reply: "To the centimeter: 3.85 × 3.85 m each. You can be the one to tell them.", right: true },
        ],
        correction: "The bedrooms are the same size, 3.85 × 3.85 m each.",
        points: 20,
      },
      {
        kind: "measure",
        room: "room_1",
        say: "Noor owns a very long sofa. Go back to the living room for me.",
        goal: "Walk into the living room",
        question: "How long is the living room? The doorways are 0.90 m wide, if that helps.",
        from: 3,
        to: 12,
        then: "The sofa fits, with room to argue.",
        points: 30,
      },
      {
        kind: "pick",
        change: "floor",
        say: "One more thing. They have a dog who loves puddles.",
        goal: "Choose a floor",
        question: "What goes on the floor?",
        answers: [
          { label: "Wooden planks", value: "planks", reply: "Planks. They'll be mopping a lot, but they'll do it in style." },
          { label: "Tiles", value: "tiles", reply: "Tiles. The dog will never know what you did for it." },
        ],
      },
      {
        kind: "verdict",
        say: "That's every room. If you sign it, the builder starts tomorrow.",
        goal: "Decide",
        question: "Does this plan go to the builder?",
        approve: false,
        reasons: [
          { label: "The bedrooms are too small" },
          { label: "There's no bathroom and no kitchen", right: true },
          { label: "The front door is in the wrong wall" },
        ],
        correction: "There's no bathroom and no kitchen.",
        points: 50,
        endings: {
          right: "Two equal bedrooms and nowhere to brush your teeth. Good thing somebody walked it first.",
          wrong: "They moved in on Friday. By Saturday they were asking the neighbors if they could shower.",
          wrongReason: "You were right to stop it, but look again: there's nowhere to brush your teeth, or to cook.",
        },
      },
    ],
  },
  {
    id: "monday-nine-oclock",
    title: "Monday, nine o'clock",
    brief: "Teo's call center opens on Monday at nine. Walk it the way his team will on their first day.",
    plan: "office",
    start: { from: [1.75, 9.9], lookAt: [1.3, 4] },
    look: { finishes: { walls: "plaster", pattern: "none", floor: "tiles", roof: "flat" }, surroundings: "suburban" },
    steps: [
      {
        kind: "ask",
        ready: "I counted them",
        say: "This is reception. People wait here for their interview.",
        goal: "Count the seats in reception",
        question: "How many people can sit down while they wait?",
        answers: [
          { label: "Four", reply: "Count again: there are five. And one more behind the desk, but that's the receptionist's." },
          { label: "Five", reply: "Five. Teo will have to keep the interviews short.", right: true },
          { label: "Six", reply: "The sixth is behind the desk. That one belongs to the receptionist." },
        ],
        correction: "Reception has five seats for people who wait.",
        points: 15,
      },
      {
        kind: "visit",
        room: "room_8",
        say: "Teo's team sits in Call center 2, at the other end of the building.",
        goal: "Walk to Call center 2",
      },
      {
        kind: "measure",
        room: "room_8",
        say: "Teo wants three desks in one row here, each of them 1.60 m.",
        goal: "Stay in Call center 2",
        question: "How long is this room? Judge it by eye.",
        from: 2,
        to: 9,
        then: "Three desks need 4.80 m. They fit, as long as nobody brings a bag.",
        points: 15,
      },
      {
        kind: "search",
        around: [[12.4, 6.6], [9, 6.6], [9.5, 3], [14.2, 4.9], [7, 5]],
        say: "Nobody gets through a Monday without coffee. Find out how they get into the kitchen.",
        goal: "Find the way into the kitchen",
        tooSoon: "Have a proper look first. The kitchen is right in the middle of the building.",
        giveUp: "There's no way in",
        reply: "Oh no. It has one door, and that opens right onto a wall. How did I draw that?",
      },
      {
        kind: "drill",
        within: 20,
        say: "Fire drill! Everybody out!",
        goal: "Get out of the building",
        points: 20,
      },
      {
        kind: "verdict",
        say: "The builder is waiting, and Teo has already ordered the balloons.",
        goal: "Decide",
        question: "Does this plan go to the builder?",
        approve: false,
        reasons: [
          { label: "There's only one way out" },
          { label: "Call center 2 is too small" },
          { label: "Nobody can get into the kitchen", right: true },
        ],
        correction: "Nobody can get into the kitchen.",
        points: 50,
        endings: {
          right: "One kitchen, no way in. I'll move that door before Teo sees it.",
          wrong: "They built it. Nobody there has had a coffee since.",
          wrongReason: "Right to stop it, but that isn't what's wrong. Try getting a coffee in there.",
        },
      },
    ],
  },
  {
    id: "a-house-for-five",
    title: "A house for five",
    brief: "The Serranos are five: two parents, the twins and Grandma Pilar. This is the house they want to build.",
    plan: "house",
    start: { from: [8.6, -4.5], lookAt: [8.6, 2] },
    look: { finishes: { walls: "plaster", pattern: "none", floor: "planks", roof: "gabled" }, surroundings: "suburban" },
    steps: [
      { kind: "visit", room: "room_1", say: "Arrive the way they will, from the street.", goal: "Go in through the front door" },
      {
        kind: "visit",
        room: "room_7",
        secret: true,
        say: "The twins share a room, and each of them gets a bed.",
        goal: "Find the twins' room",
      },
      {
        kind: "stand",
        say: "Pilar gets up twice a night. She wants the bedroom with the shortest walk to a toilet.",
        goal: "Stand in the best bedroom for Pilar",
        confirm: "This is the one",
        rooms: {
          room_5: { label: "bedroom 2", reply: "Bedroom 2. She'll be there in five steps, half asleep.", right: true },
          room_6: { label: "bedroom 1", reply: "From here it's 4.9 m. In bedroom 2 it would be 3.6 m, right across the hall." },
          room_7: { label: "bedroom 3", reply: "From here it's 6.0 m, and the twins got here first. In bedroom 2 it would be 3.6 m." },
        },
        correction: "Pilar's shortest walk is from bedroom 2, 3.6 m.",
        points: 20,
      },
      {
        kind: "measure",
        room: "room_2",
        say: "Five people, one kitchen. Go and stand in it.",
        goal: "Walk into the kitchen",
        question: "How long is the kitchen? The fridge might help you guess.",
        from: 1.5,
        to: 6,
        then: "Cozy, on a Sunday. They like it that way.",
        points: 30,
      },
      {
        kind: "outside",
        say: "That's the inside. Go back out to the street.",
        goal: "Go back outside",
      },
      {
        kind: "pick",
        change: "roof",
        say: "The family can't agree on a roof, so you decide.",
        goal: "Choose a roof",
        question: "Which roof do the Serranos get?",
        answers: [
          { label: "A pitched roof", value: "gabled", reply: "Pilar wanted a proper roof. She'll be pleased." },
          { label: "A flat roof", value: "flat", reply: "Flat it is. The twins are already planning a football pitch up there." },
        ],
      },
      {
        kind: "verdict",
        say: "You know what I'm going to ask.",
        goal: "Decide",
        question: "Does this plan go to the builder?",
        approve: true,
        reasons: [
          { label: "There aren't enough bedrooms" },
          { label: "Nobody can get into the kitchen" },
          { label: "There's no bathroom" },
        ],
        correction: "There was nothing wrong with this plan.",
        points: 50,
        endings: {
          right: "Nothing to add, not even a comma. They break ground in spring.",
          wrong: "There was nothing wrong with it. The Serranos spend another winter at their cousin's.",
        },
      },
    ],
  },
];

export function jobById(id: string | undefined): Job | undefined {
  return JOBS.find((job) => job.id === id);
}
