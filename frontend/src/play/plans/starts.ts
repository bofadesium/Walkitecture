import type { Look } from "../../viewer/engine";
import { loadFixture } from "../../viewer/fixtures.ts";
import type { Plan } from "./build.ts";
import { type Library, libraryOf } from "./catalogue.ts";
import { changed, type Changes, FLAT, HOUSE, OFFICE } from "./changed.ts";
import { cabin, emptyRoom } from "./drawn.ts";
import { loadSample, type SampleName } from "./samples.ts";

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

/** One of the sample plans, with a few changes. */
const sample = (name: SampleName, changes: Changes) => async (): Promise<Plan> => changed(await loadSample(name), changes, await loadLibrary());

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
    load: sample("flat", FLAT),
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
    load: sample("house", HOUSE),
  },
  {
    id: "office",
    name: "Office",
    about: "A reception, two call centers and a meeting room.",
    look: { finishes: { walls: "plaster", pattern: "none", floor: "tiles", roof: "flat", roofFromAbove: false }, surroundings: "suburban" },
    load: sample("office", OFFICE),
  },
];

export const startById = (id: string | null | undefined) => STARTS.find((start) => start.id === id);
