import type { FurnitureSpec, SceneResponse } from "../../viewer/types";

export type SheetId = "building" | "living" | "kitchen" | "bedroom" | "bathroom" | "study";

/** The plates of the drawing template, in the order of their tabs. */
export const SHEETS: readonly { id: SheetId; label: string }[] = [
  { id: "building", label: "Walls and doors" },
  { id: "living", label: "Living room" },
  { id: "kitchen", label: "Kitchen" },
  { id: "bedroom", label: "Bedroom" },
  { id: "bathroom", label: "Bathroom" },
  { id: "study", label: "Study" },
];

/** What a piece makes of a room without a name, and how strongly (names.ts). */
export type RoomKind = "Bedroom" | "Bathroom" | "Kitchen" | "Living room" | "Dining room" | "Study";

/** A piece of furniture you can place. */
export interface Piece {
  /** How its model's file name begins. */
  id: string;
  name: string;
  sheet: SheetId;
  /** Stands with its back to a wall when there is one close by. */
  backToWall: boolean;
  /** An L: it has a second back, on its right as seen from above with the first one up, and its model faces backwards. */
  corner?: boolean;
  makes?: { kind: RoomKind; weight: number };
}

const piece = (id: string, name: string, sheet: SheetId, kind: RoomKind | null, weight = 0, backToWall = true): Piece => ({
  id, name, sheet, backToWall, ...(kind && { makes: { kind, weight } }),
});

export const PIECES: readonly Piece[] = [
  piece("couch_medium", "Sofa", "living", "Living room", 3),
  { ...piece("lounge_sofa_corner", "Corner sofa", "living", "Living room", 3), corner: true },
  piece("couch_small", "Armchair", "living", "Living room", 1.5),
  piece("coffee_table", "Coffee table", "living", "Living room", 1, false),
  piece("sideboard", "Sideboard", "living", "Living room", 0.5),
  piece("bookcase_wide", "Bookcase", "living", null),
  piece("bookcase_narrow", "Shelf", "living", null),
  piece("kitchen_sink", "Sink", "kitchen", "Kitchen", 3),
  piece("kitchen_cabinet", "Cupboard", "kitchen", "Kitchen", 1),
  piece("kitchen_bar", "Bar", "kitchen", "Kitchen", 1, false),
  piece("kitchen_fridge", "Fridge", "kitchen", "Kitchen", 2),
  piece("table_by_kenney", "Table", "kitchen", "Dining room", 2, false),
  piece("table_round", "Round table", "kitchen", "Dining room", 2, false),
  piece("chair", "Chair", "kitchen", "Dining room", 0.25, false),
  piece("bed_king", "Double bed", "bedroom", "Bedroom", 3),
  piece("bed_single", "Single bed", "bedroom", "Bedroom", 3),
  piece("night_stand", "Nightstand", "bedroom", "Bedroom", 0.5),
  piece("closet", "Wardrobe", "bedroom", "Bedroom", 0.5),
  piece("drawer", "Dresser", "bedroom", "Bedroom", 0.5),
  piece("toilet", "Toilet", "bathroom", "Bathroom", 3),
  piece("bathroom_sink", "Basin", "bathroom", "Bathroom", 1),
  piece("shower", "Shower", "bathroom", "Bathroom", 3),
  piece("bathtub", "Bathtub", "bathroom", "Bathroom", 3),
  piece("desk", "Desk", "study", "Study", 3),
  piece("office_chair", "Office chair", "study", "Study", 1, false),
  piece("file_cabinet", "File cabinet", "study", "Study", 1),
];

/** Which piece of the catalogue a placed item is. */
export function pieceOf({ model }: Pick<FurnitureSpec, "model">): Piece | undefined {
  return PIECES.find(({ id }) => model.startsWith(id));
}

export const isSeat = (id: string | undefined) => id === "chair" || id === "office_chair";
/** What chairs are drawn up to. */
export const isTable = (id: string | undefined) => id === "table_by_kenney" || id === "table_round" || id === "desk" || id === "kitchen_bar";

/** One of every piece, as the server's furniture library places and scales it (furniture-library.scene.json). */
export type Library = ReadonlyMap<string, FurnitureSpec>;

export function libraryOf({ babylon }: Pick<SceneResponse, "babylon">): Library {
  return new Map(babylon.furniture.flatMap((item) => (pieceOf(item) ? [[pieceOf(item)!.id, item] as const] : [])));
}

/** A door, a window or a way through that you can put in a wall (m). */
export interface Hole {
  id: string;
  name: string;
  type: "door" | "window";
  width: number;
  height: number;
  sillHeight: number;
}

export const HOLES: readonly Hole[] = [
  { id: "door", name: "Door", type: "door", width: 0.9, height: 2.1336, sillHeight: 0 },
  { id: "doorway", name: "Doorway", type: "door", width: 1.4, height: 2.1336, sillHeight: 0 },
  { id: "window", name: "Window", type: "window", width: 1.2, height: 1.2192, sillHeight: 0.762 },
  { id: "wide-window", name: "Wide window", type: "window", width: 2.4, height: 1.2192, sillHeight: 0.762 },
  { id: "glass-wall", name: "Glass wall", type: "window", width: 3, height: 2.3, sillHeight: 0.05 },
];
