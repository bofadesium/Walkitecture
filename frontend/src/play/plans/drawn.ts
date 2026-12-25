import type { Point } from "../../viewer/roomSizes.ts";
import type { Opening, Plan, Wall } from "./build.ts";
import { HOLES, type Library } from "./catalogue.ts";
import { furnish, type Placed } from "./furnish.ts";

/* Plans drawn here rather than read from a sample drawing. */

const CEILING = 3.048;

/** A door or window of the template (HOLES), and how far from the start of its wall it begins (m). */
export type Cut = [hole: string, offset: number, change?: Partial<Opening>];

/** Cuts doors and windows into a wall. */
export function cutInto(wall: Wall, cuts: Cut[]): Wall {
  const openings = cuts.map(([hole, offset, change], i) => {
    const { type, width, height, sillHeight } = HOLES.find((one) => one.id === hole)!;
    return { id: `${wall.id}_${type}_${wall.openings.length + i + 1}`, type, offset, width, height, sillHeight, ...change };
  });
  return { ...wall, openings: [...wall.openings, ...openings] };
}

const wall = (id: string, start: Point, end: Point, thickness: number, cuts: Cut[] = []): Wall =>
  cutInto({ id, start, end, thickness, height: CEILING, openings: [] }, cuts);

const plan = (walls: Wall[], start: Point): Plan => ({ ceiling: CEILING, walls, rooms: [], furniture: [], leaves: {}, start });

export function emptyRoom(): Plan {
  return plan(
    [
      wall("wall_1", [0, 0], [6, 0], 0.2, [["door", 1], ["window", 3.4]]),
      wall("wall_2", [6, 0], [6, 5], 0.2),
      wall("wall_3", [6, 5], [0, 5], 0.2, [["wide-window", 1.8]]),
      wall("wall_4", [0, 5], [0, 0], 0.2),
    ],
    [3, 2],
  );
}

/** Kitchen, living and dining in one, a bedroom and a bathroom: x to the east, z to the north, the front door south. */
const CABIN_FURNITURE: Placed[] = [
  ["kitchen_cabinet", 0.42, 6.08, 180],
  ["kitchen_cabinet", 1.02, 6.08, 180],
  ["kitchen_sink", 1.62, 6.08, 180],
  ["kitchen_cabinet", 2.22, 6.08, 180],
  ["kitchen_cabinet", 2.82, 6.08, 180],
  ["kitchen_fridge", 3.47, 6.03, 180],
  ["table_round", 1.9, 4.55, 180],
  ["chair", 1.24, 4.55, 90],
  ["chair", 2.56, 4.55, 270],
  ["chair", 1.9, 3.89, 0],
  ["chair", 1.9, 5.21, 180],
  ["couch_medium", 3.55, 1.95, 270],
  ["coffee_table", 2.25, 1.95, 270],
  ["couch_small", 1.6, 0.5, 0],
  ["bookcase_narrow", 5.34, 2.35, 270],
  ["sideboard", 5.29, 5.1, 270],
  ["bed_king", 7.2, 5.33, 180],
  ["night_stand", 6.04, 6.15, 180],
  ["night_stand", 8.36, 6.15, 180],
  ["closet", 7.7, 2.98, 0],
  ["bathtub", 7.05, 0.5, 0],
  ["toilet", 8.55, 0.85, 270],
  ["shower", 8.43, 2.07, 270],
  ["bathroom_sink", 7.2, 2.31, 180],
];

export function cabin(pieces: Library): Plan {
  const walls = [
    wall("wall_1", [0, 0], [9, 0], 0.2, [["window", 1], ["door", 3.9], ["window", 6.65, { width: 0.8, height: 0.8, sillHeight: 1.25 }]]),
    wall("wall_2", [9, 0], [9, 6.5], 0.2, [["window", 3.9]]),
    wall("wall_3", [9, 6.5], [0, 6.5], 0.2, [["window", 6.8]]),
    wall("wall_4", [0, 6.5], [0, 0], 0.2, [["glass-wall", 3]]),
    wall("wall_5", [5.6, 0], [5.6, 6.5], 0.12, [["door", 0.9, { width: 0.8 }], ["door", 3]]),
    wall("wall_6", [5.6, 2.6], [9, 2.6], 0.12),
  ];
  return { ...plan(walls, [4.35, 0.9]), furniture: furnish(pieces, CABIN_FURNITURE, "cabin") };
}
