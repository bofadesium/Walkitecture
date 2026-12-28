import type { Point } from "../../viewer/roomSizes.ts";
import type { Plan } from "./build.ts";
import type { Library } from "./catalogue.ts";
import { type Cut, cutInto } from "./drawn.ts";
import { furnish, type Placed } from "./furnish.ts";

/* What is changed on the sample drawings before someone builds on them or takes a tour. */

export interface Changes {
  /** Names as a person would write them, by room id. */
  names?: Record<string, string>;
  /** Rooms the drawing names in the wrong place or not at all. */
  rooms?: Record<string, Point>;
  /** More doors and windows, by wall id. */
  cuts?: Record<string, Cut[]>;
  /** Where walls end that stop short of the next one, by wall id. */
  ends?: Record<string, Point>;
  /** More furniture. */
  pieces?: Placed[];
}

export function changed(plan: Plan, { names = {}, rooms = {}, cuts = {}, ends = {}, pieces = [] }: Changes, library: Library): Plan {
  const placed = Object.entries(rooms).map(([name, at], i) => ({ id: `room_named_${i + 1}`, name, polygon: null, labelPosition: at }));
  const named = plan.rooms.map((room) => ({ ...room, name: names[room.id] ?? room.name })).filter(({ name }) => !rooms[name]);
  const walls = plan.walls.map((wall) => cutInto({ ...wall, end: ends[wall.id] ?? wall.end }, cuts[wall.id] ?? []));
  return { ...plan, rooms: [...named, ...placed], walls, furniture: [...plan.furniture, ...furnish(library, pieces, "added")] };
}

export const FLAT: Changes = { names: { room_1: "Living room" } };

export const HOUSE: Changes = {
  names: {
    room_1: "Entrance", room_2: "Kitchen", room_3: "Living and dining room", room_4: "Bathroom 2",
    room_5: "Bedroom 2", room_6: "Bedroom 1", room_7: "Bedroom 3", room_8: "Bathroom 1",
  },
  rooms: { "Bathroom 2": [1.4, 3.3], "Light well": [6.1, 5.5] },
  // As drawn, the side to the street has no window.
  cuts: { wall_20: [["window", 2.45], ["window", 4.85]], wall_21: [["wide-window", 2.1]] },
  ends: { wall_11: [9.94, 3.66] },
};

export const OFFICE: Changes = {
  names: {
    room_1: "Bathroom", room_2: "Store", room_4: "Office 1", room_5: "Office 2", room_6: "Lobby", room_9: "Office 3",
    room_10: "Bathroom", room_11: "Meeting room", room_12: "Reception", room_13: "Reception",
  },
  rooms: { Hallway: [9.6, 6.65] },
  // As drawn, there is nothing to work at in the call centers, and the reception can't be seen from the street.
  cuts: { wall_6: [["wide-window", 5.96], ["wide-window", 9.26]], wall_21: [["glass-wall", 1.5]] },
  // The chairs of Call center 2 leave the way to its bathroom free.
  pieces: [
    ...[7.7, 9.3, 10.9, 12.5].flatMap((x): Placed[] => [["desk", x, 0.57, 0], ["office_chair", x, 1.2, 180]]),
    ...[12.4, 14, 15.6].flatMap((x): Placed[] => [["desk", x, 10.13, 180], ["office_chair", x, 9.55, 0]]),
    ...[13.4, 15].flatMap((x): Placed[] => [["desk", x, 7.67, 0], ["office_chair", x, 8.25, 180]]),
    ...[4.1, 4.8, 5.5].flatMap((x): Placed[] => [["chair", x, 2.84, 180], ["chair", x, 0.85, 0]]),
    ["couch_medium", 4.3, 4.17, 0],
    ["bookcase_wide", 18.2, 2.8, 180],
    ["bookcase_wide", 16.96, 1.1, 90],
    ["file_cabinet", 18.4, 0.55, 0],
  ],
};
