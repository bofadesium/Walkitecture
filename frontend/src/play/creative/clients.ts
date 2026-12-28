import type { RoleId } from "../career/pay.ts";

/**
 * One thing a client asks for, and the most it costs when it is missing. A plan starts with 100 points, so the big wishes
 * alone decide whether it passes.
 */
export type Wish = { text: string; points: number } & (
  /** All of these things in one bathroom or kitchen; each entry lists what will do. */
  | { kind: "room"; room: "bathroom" | "kitchen"; things: string[][] }
  /** All of these things in one room where people sit together. */
  | { kind: "things"; things: string[][] }
  /** So many bedrooms with a bed in them, none smaller than this (m², and m across). */
  | { kind: "bedrooms"; count: number; area?: number; width?: number }
  | { kind: "equal bedrooms" }
  /** Into every room, or only into the ones with this name (`only`) or without it (`but`), and never through a bedroom. */
  | { kind: "ways"; only?: RegExp; but?: RegExp }
  /** Enough window in the rooms with such a name, or with such a thing in them. */
  | { kind: "daylight"; rooms?: RegExp; things?: string[] }
  | { kind: "desks"; count: number }
  | { kind: "seats"; count: number; rooms: RegExp }
  /** At most so many meters. */
  | { kind: "walk"; from: string[]; to: string[]; most: number }
  | { kind: "window seat"; seat: string; most: number }
  /** At most so many square meters of floor. */
  | { kind: "floor"; most: number }
);

/** Someone who pays for a plan: they get the pencil, and Ines checks what they draw against the client's list. */
export interface Client {
  id: string;
  title: string;
  /** What they want, in a few words. */
  asks: string;
  /** Who it is for and what they want. */
  brief: string;
  role: RoleId;
  /** The plan there is already (starts.ts). */
  start: string;
  wishes: Wish[];
  /** What comes of it. */
  endings: { passed: string; failed: string };
}

const BEDS = ["bed_king", "bed_single"];
const TABLES = ["table_by_kenney", "table_round"];
const SOFAS = ["couch_medium", "lounge_sofa_corner"];

/** The story goes on: these are the people whose plans were signed off in it (story/jobs.ts). */
export const CLIENTS: readonly Client[] = [
  {
    id: "a-place-to-brush-your-teeth",
    title: "A place to brush your teeth",
    asks: "A bathroom and a kitchen",
    brief: "Kit and Noor are back. Their flat has two equal bedrooms, and still no bathroom and no kitchen. This time you hold the pencil.",
    role: "drafter",
    start: "empty-flat",
    wishes: [
      { kind: "room", room: "bathroom", things: [["toilet"], ["bathroom_sink"], ["shower", "bathtub"]], text: "A bathroom: toilet, basin, shower or bathtub", points: 45 },
      { kind: "room", room: "kitchen", things: [["kitchen_sink"], ["kitchen_fridge"], ["kitchen_cabinet"], ["kitchen_cabinet"]], text: "A kitchen: sink, fridge, two cupboards", points: 45 },
      { kind: "bedrooms", count: 2, text: "A bed in both bedrooms", points: 15 },
      { kind: "equal bedrooms", text: "Bedrooms of the same size. They will measure.", points: 10 },
      { kind: "things", things: [SOFAS], text: "Noor's sofa in the living room", points: 5 },
      { kind: "ways", text: "No walking through a bedroom to get anywhere", points: 20 },
      { kind: "daylight", rooms: /living|bedroom/i, text: "Daylight in the living room and both bedrooms", points: 10 },
    ],
    endings: {
      passed: "Kit brushes, Noor cooks, and nobody has to ask the neighbors for anything.",
      failed: "They would move in tomorrow, if only they could live in it.",
    },
  },
  {
    id: "coffee-by-nine",
    title: "Coffee by nine",
    asks: "A kitchen people can get into",
    brief: "Nobody can get into the kitchen at Teo's call center. He wants that solved, and a few more things while you're at it.",
    role: "interior-designer",
    start: "office",
    wishes: [
      { kind: "ways", only: /kitchen/i, text: "A way into the kitchen", points: 45 },
      { kind: "room", room: "kitchen", things: [["kitchen_sink"], ["kitchen_fridge"], TABLES, ["chair"], ["chair"], ["chair"], ["chair"]], text: "In it: a sink, a fridge, a table and four chairs", points: 20 },
      { kind: "desks", count: 16, text: "16 desks, each with an office chair", points: 20 },
      { kind: "seats", count: 10, rooms: /reception|lobby/i, text: "10 seats in the reception and the lobby", points: 10 },
      { kind: "daylight", things: ["desk"], text: "Daylight in every room with a desk", points: 15 },
      { kind: "ways", but: /kitchen/i, text: "A way into all the other rooms too", points: 15 },
    ],
    endings: {
      passed: "Monday, nine o'clock. Everybody has a desk, and everybody has a coffee.",
      failed: "Teo sent it back with a list of what's missing. It's the list he gave you.",
    },
  },
  {
    id: "a-little-house-for-pilar",
    title: "A little house for Pilar",
    asks: "One bedroom for a grandmother",
    brief: "The Serranos' house is full, and Grandma Pilar would like a little one of her own at the end of the garden. You start with four walls.",
    role: "architect",
    start: "empty-room",
    wishes: [
      // The least that the International Residential Code 2024 allows for a bedroom (R312): 70 ft², and 7 ft across.
      { kind: "bedrooms", count: 1, area: 6.5, width: 2.13, text: "A bedroom with a bed, at least 6.5 m² and 2.13 m wide", points: 45 },
      { kind: "room", room: "bathroom", things: [["toilet"], ["bathroom_sink"], ["shower"]], text: "A bathroom: toilet, basin, and a shower instead of a bathtub", points: 45 },
      { kind: "room", room: "kitchen", things: [["kitchen_sink"], ["kitchen_fridge"], ["kitchen_cabinet"]], text: "A kitchen: sink, fridge and a cupboard", points: 45 },
      { kind: "walk", from: BEDS, to: ["toilet"], most: 4, text: "At most 4 m from her bed to the toilet", points: 15 },
      { kind: "window seat", seat: "couch_small", most: 1.2, text: "Her armchair by a window", points: 10 },
      { kind: "things", things: [TABLES, ["chair"], ["chair"]], text: "A table and two chairs, for when the twins come over", points: 10 },
      { kind: "daylight", rooms: /^(?!bath|hallway)/i, text: "Daylight in every room but the bathroom", points: 10 },
      { kind: "floor", most: 35, text: "At most 35 m² of floor: it's a small garden", points: 10 },
    ],
    endings: {
      passed: "Pilar has moved in. The twins have already asked if they can sleep over.",
      failed: "Pilar smiled, shook her head and gave it back to you.",
    },
  },
];

export function clientById(id: string | null | undefined): Client | undefined {
  return CLIENTS.find((client) => client.id === id);
}
