import type { RoofKind } from "./roof";

/** What the plan's own walls, floors and roof look like. A drawing doesn't say, so it is the viewer's choice. */
export const WALLS = [
  { id: "plaster", label: "Plaster" },
  { id: "wood", label: "Wood" },
] as const;

/** Drawn on the indoor side of the walls, over the plaster or the wood (load/patterns.ts). */
export const PATTERNS = [
  { id: "none", label: "None" },
  { id: "stripes", label: "Stripes" },
  { id: "diamonds", label: "Diamonds" },
  { id: "scallops", label: "Scallops" },
  { id: "leaves", label: "Leaves" },
] as const;

export const FLOORS = [
  { id: "planks", label: "Wooden planks" },
  { id: "tiles", label: "Tiles" },
] as const;

export const ROOFS: readonly { id: RoofKind; label: string }[] = [
  { id: "gabled", label: "Triangle" },
  { id: "flat", label: "Flat" },
];

export type WallFinish = (typeof WALLS)[number]["id"];
export type WallPattern = (typeof PATTERNS)[number]["id"];
export type FloorFinish = (typeof FLOORS)[number]["id"];

export interface Finishes {
  walls: WallFinish;
  pattern: WallPattern;
  floor: FloorFinish;
  roof: RoofKind;
  /** The roof also shows in the top-down view, where it hides the plan. */
  roofFromAbove: boolean;
}

const KEY = "walkitecture.finishes";

/** These choices, with the first of each list where there is none (or one that no longer exists). */
export function knownFinishes(saved: Partial<Finishes> | null): Finishes {
  const pick = <Id extends string>(options: readonly { id: Id }[], id: Id | undefined): Id =>
    (options.find((option) => option.id === id) ?? options[0]).id;
  return {
    walls: pick(WALLS, saved?.walls),
    pattern: pick(PATTERNS, saved?.pattern),
    floor: pick(FLOORS, saved?.floor),
    roof: pick(ROOFS, saved?.roof),
    roofFromAbove: saved?.roofFromAbove === true,
  };
}

/** The remembered choices. */
export function loadFinishes(): Finishes {
  let saved: Partial<Finishes> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Finishes> | null;
  } catch {
    // private mode, or not ours: the defaults
  }
  return knownFinishes(saved);
}

export function saveFinishes(finishes: Finishes): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(finishes));
  } catch {
    // private mode: not remembered
  }
}
