import type { Plan } from "./build.ts";

/*
 * The plans that the game is played on. They were read from the sample drawings once and belong to the game since then,
 * so that what Ines says about them and what the clients ask for stays true when the server learns to read a drawing
 * better. The office's kitchen has no way in, for example: the drawing has one.
 */

export type SampleName = "flat" | "house" | "office";

const files = import.meta.glob<Plan>("./samples/*.json", { import: "default" });

export const loadSample = (name: SampleName): Promise<Plan> => files[`./samples/${name}.json`]();
