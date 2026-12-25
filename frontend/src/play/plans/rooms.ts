import { measureRooms, type Point, type RoomSize } from "../../viewer/roomSizes.ts";
import type { SceneResponse } from "../../viewer/types";
import { Floor } from "../floor.ts";
import { pieceOf, type RoomKind } from "./catalogue.ts";

/*
 * Rooms are called what they are used for: a room with a bed in it is a bedroom. A name from the drawing stays as long
 * as nothing in the room says otherwise ("Living room" with only a bed in it doesn't).
 */

const ENOUGH = { some: 1, clearly: 3 };
const HALLWAY = { narrow: 1.7, long: 1.8 }; // m wide at most, and this many times as long
const OFFICE = 6; // points: two desks or more

const UNMEASURED = { length: 0, width: 0, irregular: false, openTo: [], repeated: false, space: null, height: 0, heightAssumed: false };

/** What the words of a name mean. */
const KNOWN: readonly [RegExp, RoomKind][] = [
  [/bed|twin|child/i, "Bedroom"],
  [/bath|toilet|shower/i, "Bathroom"],
  [/kitchen/i, "Kitchen"],
  [/living|lounge/i, "Living room"],
  [/dining/i, "Dining room"],
  [/study/i, "Study"],
];

/** What a room is by the things in it, or null when they don't say. */
export function kindOf(contents: readonly string[]): string | null {
  const points = new Map<RoomKind, number>();
  for (const model of contents) {
    const makes = pieceOf({ model })?.makes;
    if (makes) points.set(makes.kind, (points.get(makes.kind) ?? 0) + makes.weight);
  }
  const of = (kind: RoomKind) => points.get(kind) ?? 0;
  if (of("Kitchen") >= ENOUGH.clearly && of("Bedroom") >= ENOUGH.clearly) return "Studio";
  if (of("Kitchen") >= ENOUGH.clearly && of("Living room") >= ENOUGH.clearly) return "Living room and kitchen";
  // A table in a kitchen or a living room doesn't make it a dining room, and a bed says more than a desk beside it.
  const order: RoomKind[] = ["Bathroom", "Bedroom", "Kitchen", "Living room", "Study", "Dining room"];
  const best = order.reduce((a, b) => (of(b) > of(a) ? b : a));
  const clear = order.find((kind) => of(kind) >= ENOUGH.clearly);
  const kind = clear ?? best;
  if (of(kind) < ENOUGH.some) return null;
  return kind === "Study" && of("Study") >= OFFICE ? "Office" : kind;
}

export interface NamedRooms {
  /** The scene with a label in every room. */
  scene: SceneResponse;
  rooms: RoomSize[];
}

/** Finds the plan's rooms and names them. */
export function nameRooms(scene: SceneResponse): NamedRooms {
  const { babylon } = scene;
  // Only where the rooms are matters here, not how large: they are measured once, at the end.
  const drawnRooms = babylon.rooms.map(({ id, name, position: [x, , z] }) => ({ ...UNMEASURED, id, name, spot: [x, z] as Point }));
  const floor = new Floor(scene, drawnRooms);
  const contents = new Map<string, string[]>(floor.spaces.map((space) => [space, []]));
  for (const { footprintCenter: [x, , z], model } of babylon.furniture) contents.get(floor.spaceAt(x, z) ?? "")?.push(model);

  const wanted = floor.spaces.map((space) => {
    const things = contents.get(space)!;
    const drawn = floor.room(space)?.name;
    const kind = kindOf(things);
    if (drawn) {
      const known = KNOWN.filter(([words]) => words.test(drawn)).map(([, means]) => means);
      const fits = !kind || !known.length || known.some((means) => kind.startsWith(means) || things.some((model) => pieceOf({ model })?.makes?.kind === means));
      return { space, name: fits ? drawn : kind, drawn: fits };
    }
    return { space, name: kind, drawn: false };
  });

  const labels: SceneResponse["babylon"]["rooms"] = [];
  // Names the drawing gives come first: the others count on from them.
  const taken = new Set(wanted.filter(({ drawn }) => drawn).map(({ name }) => name!.toLowerCase()));
  const called = (name: string, always = false) => {
    for (let n = 1; ; n++) {
      const numbered = n > 1 || always ? `${name} ${n}` : name;
      if (taken.has(numbered.toLowerCase()) || (n === 1 && !always && taken.has(`${name} 1`.toLowerCase()))) continue;
      taken.add(numbered.toLowerCase());
      return numbered;
    }
  };
  const height = babylon.camera.eyeHeight;
  for (const { space, name, drawn } of wanted) {
    const [x, z] = floor.somewhereIn(space) ?? [0, 0];
    const given = babylon.rooms.find(({ id }) => id === space);
    if (given && drawn) labels.push(given);
    else labels.push({ id: space, name: name ? called(name) : "", position: given ? given.position : [x, height, z] });
  }

  const labeled = { ...scene, babylon: { ...babylon, rooms: labels } };
  const rooms = measureRooms(labeled).map((room): RoomSize => {
    const { length, width } = room;
    const hallway = !!length && !!width && width <= HALLWAY.narrow && length >= width * HALLWAY.long;
    const name = room.name || (hallway ? called("Hallway") : called("Room", true));
    // Rooms are named where nothing stands, and their height is what someone chose for this plan.
    return { ...room, name, heightAssumed: false, ...floor.clearing(room) };
  });
  const names = new Map(rooms.map(({ id, name }) => [id, name]));
  return { rooms, scene: { ...labeled, babylon: { ...labeled.babylon, rooms: labels.map((label) => ({ ...label, name: names.get(label.id) ?? label.name })) } } };
}
