import { measureRooms, roomLabels, type RoomSize } from "../../viewer/roomSizes.ts";
import type { SceneResponse } from "../../viewer/types";
import { Floor } from "../floor.ts";
import { pieceOf, type RoomKind } from "./catalogue.ts";

/*
 * Rooms are called what they are used for: a room with a bed in it is a bedroom. One piece that belongs elsewhere doesn't
 * change that: a bedroom with a sink is still a bedroom. A room that really is two things says so: "Bedroom and bathroom".
 * A name from the drawing stays as long as nothing in the room says otherwise ("Living room" with only a bed in it doesn't).
 */

/** Points (catalogue.ts) from which things suggest what a room is, and from which they settle it. */
const ENOUGH = { some: 1, clearly: 3 };
const HALLWAY = { narrow: 1.7, long: 1.8 }; // m wide at most, and this many times as long
const OFFICE = 6; // points: two desks or more
const COOKING = 2; // points: a sink or a fridge

const UNMEASURED = { outline: null, length: 0, width: 0, irregular: false, openTo: [], repeated: false, space: null, height: 0, heightAssumed: false };

/** What the words of a name mean. */
const KNOWN: readonly [RegExp, RoomKind][] = [
  [/bed|twin|child/i, "Bedroom"],
  [/bath|toilet|shower/i, "Bathroom"],
  [/kitchen/i, "Kitchen"],
  [/living|lounge/i, "Living room"],
  [/dining/i, "Dining room"],
  [/study/i, "Study"],
];

/** The template has one sink for kitchens and one for bathrooms, but people put either of them anywhere. */
const SINKS = ["kitchen_sink", "bathroom_sink"];

interface Use {
  name: string;
  kinds: RoomKind[];
  /** Whether the things in the room settle it. */
  clear: boolean;
}

/** What a room is used for by the things in it, or null when they don't say. */
function purposeOf(contents: readonly string[]): Use | null {
  const points = new Map<RoomKind, number>();
  const of = (...kinds: RoomKind[]) => kinds.reduce((sum, kind) => sum + (points.get(kind) ?? 0), 0);
  const sinks: { kind: RoomKind; weight: number }[] = [];
  for (const model of contents) {
    const piece = pieceOf({ model });
    if (!piece?.makes) continue;
    if (SINKS.includes(piece.id)) sinks.push(piece.makes);
    else points.set(piece.makes.kind, of(piece.makes.kind) + piece.makes.weight);
  }
  // A sink goes with what else is there. It makes a kitchen or a bathroom only of a room that nothing else makes a room of.
  const washing = of("Bathroom") >= ENOUGH.clearly;
  const cooking = of("Kitchen") >= (washing ? COOKING : ENOUGH.some);
  const open = of("Bedroom", "Living room", "Study") < ENOUGH.some;
  for (const { kind, weight } of sinks) {
    const goesTo = washing && cooking ? kind : washing ? "Bathroom" : cooking ? "Kitchen" : open ? kind : null;
    if (goesTo) points.set(goesTo, of(goesTo) + weight);
  }

  const as = (name: string, ...kinds: RoomKind[]): Use => ({ name, kinds, clear: of(...kinds) >= ENOUGH.clearly });
  const clear = (kind: RoomKind) => of(kind) >= ENOUGH.clearly;
  if (clear("Bedroom") && clear("Kitchen")) return as("Studio", "Bedroom", "Kitchen");
  // A desk is at home in a bedroom, but a sofa doesn't make a living room of an office.
  if (!clear("Bedroom") && of("Study") >= OFFICE && of("Study") > of("Living room", "Kitchen")) return as("Office", "Study");
  const both = (["Living room", "Bedroom", "Kitchen", "Bathroom"] as const).filter(clear);
  if (both.length > 1) return as(`${both[0]} and ${both[1].toLowerCase()}`, both[0], both[1]);
  // A table in a kitchen or a living room doesn't make it a dining room, and a sofa says more than a desk beside it.
  const order: RoomKind[] = ["Bedroom", "Bathroom", "Kitchen", "Living room", "Study", "Dining room"];
  const most = order.find(clear) ?? order.reduce((a, b) => (of(b) > of(a) ? b : a));
  const kind = most === "Dining room" && of("Kitchen") >= COOKING ? "Kitchen" : most;
  return of(kind) < ENOUGH.some ? null : as(kind, kind);
}

/** What a room is by the things in it, or null when they don't say. */
export const kindOf = (contents: readonly string[]): string | null => purposeOf(contents)?.name ?? null;

export interface NamedRooms {
  /** The scene with a label in every room. */
  scene: SceneResponse;
  rooms: RoomSize[];
}

/** Finds the plan's rooms and names them. */
export function nameRooms(scene: SceneResponse): NamedRooms {
  const { babylon } = scene;
  // Only where the rooms are matters here, not how large: they are measured once, at the end.
  const drawnRooms = roomLabels(scene).map((label) => ({ ...UNMEASURED, ...label, spot: label.label }));
  const floor = new Floor(scene, drawnRooms);
  const contents = new Map<string, string[]>(floor.spaces.map((space) => [space, []]));
  for (const { footprintCenter: [x, , z], model } of babylon.furniture) contents.get(floor.spaceAt(x, z) ?? "")?.push(model);

  const wanted = floor.spaces.map((space) => {
    const drawn = floor.room(space);
    const things = contents.get(space)!;
    const use = purposeOf(things);
    const known = drawn ? KNOWN.filter(([words]) => words.test(drawn.name)).map(([, means]) => means) : [];
    const fits = !use?.clear || !known.length || known.some((means) => use.kinds.includes(means) || things.some((model) => pieceOf({ model })?.makes?.kind === means));
    return drawn && fits ? { space, name: drawn.name, drawn } : { space, name: use?.name ?? null, drawn: null };
  });

  // Names the drawing gives come first: the others count on from them.
  const taken = new Set(wanted.filter(({ drawn }) => drawn).map(({ name }) => name!.toLowerCase()));
  const called = (name: string) => {
    for (let n = 1; ; n++) {
      const numbered = n > 1 ? `${name} ${n}` : name;
      if (taken.has(numbered.toLowerCase()) || (n === 1 && taken.has(`${name} 1`.toLowerCase()))) continue;
      taken.add(numbered.toLowerCase());
      return numbered;
    }
  };
  const height = babylon.camera.eyeHeight;
  const labels = wanted.map(({ space, name, drawn }): SceneResponse["babylon"]["rooms"][number] => {
    const [x, z] = floor.room(space)?.label ?? floor.somewhereIn(space) ?? [0, 0];
    return { id: space, name: drawn ? name! : name ? called(name) : "", position: [x, height, z] };
  });

  const labeled = { ...scene, babylon: { ...babylon, rooms: labels } };
  let count = 0;
  const rooms = measureRooms(labeled).map((room): RoomSize => {
    const { length, width } = room;
    const hallway = !!length && !!width && width <= HALLWAY.narrow && length >= width * HALLWAY.long;
    const drawn = wanted.find(({ space }) => space === room.id)?.drawn;
    // Every room keeps its number when another one gets a name.
    if (!drawn && !hallway) count++;
    while (taken.has(`room ${count}`)) count++;
    const name = room.name || (hallway ? called("Hallway") : `Room ${count}`);
    // Their height is what someone chose for this plan.
    return { ...room, name, written: drawn?.written ?? null, heightAssumed: false };
  });
  const names = new Map(rooms.map(({ id, name }) => [id, name]));
  return { rooms, scene: { ...labeled, babylon: { ...labeled.babylon, rooms: labels.map((label) => ({ ...label, name: names.get(label.id) ?? label.name })) } } };
}
