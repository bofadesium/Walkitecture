import type { Look } from "../../viewer/engine";
import { loadFixture } from "../../viewer/fixtures.ts";
import type { Point } from "../../viewer/roomSizes.ts";
import { type Plan, planOf } from "./build.ts";
import { type Library, libraryOf } from "./catalogue.ts";
import { cabin, emptyRoom } from "./drawn.ts";

/** A plan to begin from in creative mode and to visit in demo mode, with the look that suits it. */
export interface Start {
  id: string;
  name: string;
  about: string;
  look: Look;
  load(): Promise<Plan>;
}

let library: Promise<Library> | null = null;

/** One of every piece of furniture, loaded once. */
export function loadLibrary(): Promise<Library> {
  library ??= loadFixture("furniture-library").then(libraryOf);
  library.catch(() => (library = null)); // the next one to ask tries again
  return library;
}

/** One of the sample plans, with names as a person would write them. `more`: rooms the drawing names in the wrong place or not at all. */
const sample = (fixture: string, names: Record<string, string> = {}, more: Record<string, Point> = {}) => async (): Promise<Plan> => {
  const plan = planOf(await loadFixture(fixture));
  const placed = Object.entries(more).map(([name, at], i) => ({ id: `room_named_${i + 1}`, name, polygon: null, labelPosition: at }));
  const named = plan.rooms.map((room) => ({ ...room, name: names[room.id] ?? room.name })).filter(({ name }) => !more[name]);
  return { ...plan, rooms: [...named, ...placed] };
};

export const STARTS: readonly Start[] = [
  {
    id: "empty-room",
    name: "Empty room",
    about: "Four walls, a door and two windows.",
    look: { finishes: { walls: "plaster", pattern: "none", floor: "planks", roof: "gabled", roofFromAbove: false }, surroundings: "suburban" },
    load: async () => emptyRoom(),
  },
  {
    id: "empty-flat",
    name: "Empty flat",
    about: "Two bedrooms and a living room, no furniture yet.",
    look: { finishes: { walls: "plaster", pattern: "none", floor: "planks", roof: "flat", roofFromAbove: false }, surroundings: "suburban" },
    load: sample("demo-apartment", { room_1: "Living room" }),
  },
  {
    id: "cabin",
    name: "Country cabin",
    about: "One bedroom, a kitchen and a big window on the fields.",
    look: { finishes: { walls: "wood", pattern: "none", floor: "planks", roof: "gabled", roofFromAbove: false }, surroundings: "rural" },
    load: async () => cabin(await loadLibrary()),
  },
  {
    id: "family-house",
    name: "Family house",
    about: "Three bedrooms and two bathrooms.",
    look: { finishes: { walls: "plaster", pattern: "none", floor: "planks", roof: "gabled", roofFromAbove: false }, surroundings: "suburban" },
    load: sample("apartments-140202", {
      room_1: "Entrance", room_2: "Kitchen", room_3: "Living and dining room", room_4: "Bathroom 2",
      room_5: "Bedroom 2", room_6: "Bedroom 1", room_7: "Bedroom 3", room_8: "Bathroom 1",
    }, { "Bathroom 2": [1.4, 3.3], "Light well": [6.1, 5.5] }),
  },
  {
    id: "office",
    name: "Office",
    about: "A reception, two call centers and six small offices.",
    look: { finishes: { walls: "plaster", pattern: "none", floor: "tiles", roof: "flat", roofFromAbove: false }, surroundings: "suburban" },
    load: sample("call-center-offices", {
      room_1: "Bathroom", room_2: "Store", room_4: "Offices", room_5: "Offices", room_6: "Offices", room_9: "Offices",
      room_10: "Bathroom", room_11: "Offices", room_12: "Reception", room_13: "Reception",
    }),
  },
];

export const startById = (id: string | null | undefined) => STARTS.find((start) => start.id === id);
