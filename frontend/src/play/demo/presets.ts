import type { Look } from "../../viewer/engine";
import type { Finishes } from "../../viewer/finishes";
import { loadBuild } from "../creative/saved";
import type { Plan } from "../plans/build";
import { startById } from "../plans/starts";

/** A plan with its look, and how it is shown: by walking through it, or as a model that turns. */
export interface Preset {
  id: string;
  name: string;
  about: string;
  look: Look;
  shown: "walk" | "turntable";
  /** The plan in creative mode (`?from=`); null for the one that is being built there. */
  start: string | null;
  load(): Promise<Plan>;
}

const from = (id: string): Pick<Preset, "id" | "name" | "about" | "look" | "start" | "load"> => ({ ...startById(id)!, start: id });

const dressed = (id: string, finishes: Partial<Finishes>): Look => {
  const { look } = startById(id)!;
  return { ...look, finishes: { ...look.finishes, ...finishes } };
};

const PRESETS: readonly Preset[] = [
  { ...from("family-house"), look: dressed("family-house", { pattern: "leaves" }), shown: "walk" },
  { ...from("cabin"), shown: "walk" },
  { ...from("office"), look: dressed("office", { pattern: "stripes" }), shown: "walk" },
  { ...from("cabin"), id: "dollhouse", name: "Dollhouse", about: "The cabin as a model, with other walls, floors and roofs.", shown: "turntable" },
];

/** The four presets, and the plan someone is building in creative mode. */
export function presetsNow(): Preset[] {
  const build = loadBuild();
  if (!build?.plan.walls.length) return [...PRESETS];
  const { plan, look } = build;
  return [...PRESETS, { id: "yours", name: "Your plan", about: "The one you are building in creative mode.", look, shown: "walk", start: null, load: async () => plan }];
}
