// What rooms are called, and where their names stand. Run with `npm test`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { withFurniture, withWall } from "../src/play/creative/edit.ts";
import { Floor } from "../src/play/floor.ts";
import { planOf, sceneOf } from "../src/play/plans/build.ts";
import { libraryOf } from "../src/play/plans/catalogue.ts";
import { emptyRoom } from "../src/play/plans/drawn.ts";
import { furnish } from "../src/play/plans/furnish.ts";
import { kindOf, nameRooms } from "../src/play/plans/rooms.ts";
import { NameSpots } from "../src/viewer/nameSpots.ts";
import { measureRooms } from "../src/viewer/roomSizes.ts";
import { roomName } from "../src/viewer/roomWords.ts";

const sample = (name) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.scene.json`, import.meta.url)));
/** One of the plans of story mode and creative mode. */
const game = (name) => JSON.parse(readFileSync(new URL(`../src/play/plans/samples/${name}.json`, import.meta.url)));
const library = libraryOf(sample("furniture-library"));
const furnished = (plan, ...pieces) => furnish(library, pieces, "piece").reduce(withFurniture, plan);
const names = (plan) => nameRooms(sceneOf(plan)).rooms.map(({ name }) => name);

test("rooms are called in English, whatever the drawing says", () => {
  for (const [written, name] of [
    ["SALÓN COMEDOR", "Living and dining room"],
    ["Salón-cocina", "Living room and kitchen"],
    ["DORMITORIO 2", "Bedroom 2"],
    ["Dormitorio A", "Bedroom A"],
    ["Dormitorio principal", "Main bedroom"],
    ["Cuarto de baño", "Bathroom"],
    ["Salón 24,5 m²", "Living room"],
    ["Camera matrimoniale", "Double bedroom"],
    ["Bagno e lavanderia", "Bathroom and laundry"],
    ["Salle de bains 1", "Bathroom 1"],
    ["Wohn-/Esszimmer", "Living and dining room"],
    ["KÜCHE", "Kitchen"],
    ["Gäste-WC", "Guest WC"],
    ["Sala de estar/jantar", "Living and dining room"],
  ]) assert.equal(roomName(written), name);
});

test("names in English, and names we don't know, are only written evenly", () => {
  for (const [written, name] of [
    ["house entrance", "House entrance"],
    ["Living Room", "Living room"],
    ["MASTER BEDROOM", "Master bedroom"],
    ["Call center 1", "Call center 1"],
    ["Studio", "Studio"],
    ["Camera room", "Camera room"],
    ["Anna's Room", "Anna's Room"],
    ["SALA VIP", "Sala VIP"],
    ["Dormitorio Ikea", "Dormitorio Ikea"],
    ["Room 2.1", "Room 2.1"],
    ["厨房", "厨房"],
  ]) assert.equal(roomName(written), name);
  const [, , living] = measureRooms(sample("apartments-140202"));
  assert.deepEqual([living.name, living.written], ["Living and dining room", "SALÓN COMEDOR"]);
  assert.ok(measureRooms(sample("call-center-offices")).every(({ written }) => written === null));
});

test("a name that is written beside its room goes into it", () => {
  // "bathroom 2" stands in the hallway: one that is open to the living room, and one that has doors on all sides.
  for (const [scene, hallway] of [[sceneOf(game("house")), "Living and dining room"], [sample("apartments-140202"), undefined]]) {
    const floor = new Floor(scene);
    const inIt = ({ category, footprintCenter: [x] }) => category === "toilet" && x < 5;
    const toilet = scene.babylon.furniture.find(inIt).footprintCenter;
    const bathroom = floor.roomAt(toilet[0], toilet[2]);
    assert.equal(bathroom.name, "Bathroom 2");
    assert.equal(floor.spaceAt(...bathroom.spot), bathroom.id);
    assert.ok(Math.abs(bathroom.length - 2.39) < 0.01 && Math.abs(bathroom.width - 1.6) < 0.01, `${bathroom.length} × ${bathroom.width}`);
    assert.equal(floor.roomAt(4.5, 3)?.name, hallway);
    // Without the toilet nothing says that it is the bathroom, and the name stays where the drawing has it.
    const furniture = scene.babylon.furniture.filter((item) => !inIt(item));
    const without = new Floor({ ...scene, babylon: { ...scene.babylon, furniture } });
    assert.equal(without.roomAt(toilet[0], toilet[2]), null);
  }
});

test("the only name in a room leaves it when three doors or more say that this is a hallway", () => {
  const wall = (id, start, end, ...doors) => ({
    id, start, end, thickness: 0.1, height: 3,
    openings: doors.map((offset) => ({ id: `${id}_${offset}`, type: "door", offset, width: 0.8, height: 2.1, sillHeight: 0 })),
  });
  const named = (...doors) => {
    const walls = [
      wall("south", [0, 0], [9, 0]), wall("east", [9, 0], [9, 5]), wall("north", [9, 5], [0, 5]), wall("west", [0, 5], [0, 0]),
      wall("hall", [0, 1.4], [9, 1.4], ...doors), wall("first", [3, 1.4], [3, 5]), wall("second", [6, 1.4], [6, 5]),
    ];
    const rooms = [["Bathroom", 1.4, 0.7], ["Den", 4.5, 3], ["Kitchen", 7.5, 3]].map(([name, ...at], i) => ({ id: `r${i}`, name, polygon: null, labelPosition: at }));
    const floor = new Floor(sceneOf(furnished({ ceiling: 3, walls, rooms, furniture: [], leaves: {}, start: [1, 0.7] }, ["toilet", 1.5, 4.5, 180])));
    return [floor.roomAt(1.5, 3)?.name, floor.roomAt(1.4, 0.7)?.name];
  };
  assert.deepEqual(named(1, 4, 7), ["Bathroom", undefined]);
  assert.deepEqual(named(1, 4), [undefined, "Bathroom"]); // a bathroom between two rooms may be just that
});

test("two rooms with a crack between two walls aren't one", () => {
  const rooms = (gap) => measureRooms(sceneOf({ ...withWall(emptyRoom(), [2.5, 0], [2.5, 4.9 - gap]), rooms: [["Kitchen", 1], ["Den", 5]].map(([name, x], i) => ({ id: `r${i}`, name, polygon: null, labelPosition: [x, 2] })) }));
  assert.deepEqual(rooms(0.1).map(({ openTo }) => openTo), [[], []]);
  assert.deepEqual(rooms(0.9).map(({ openTo }) => openTo), [["Den"], ["Kitchen"]]);
});

test("seen from above, a name isn't written in front of a door when there is another place", () => {
  // The door is in the middle of the south wall, and beds leave only a strip along it.
  const plan = furnished(emptyRoom(), ["bed_king", 1.1, 2.2, 180], ["bed_king", 3, 2.2, 180], ["bed_king", 4.9, 2.2, 180]);
  const { scene, rooms } = nameRooms(sceneOf(plan));
  const door = scene.babylon.openings.find(({ type }) => type === "door").position;
  const PER_METER = 100; // px
  const toPicture = ([x, z]) => [(x + 1) * PER_METER, (6 - z) * PER_METER];
  const picture = new NameSpots(rooms, scene.babylon).look({ width: 800, height: 700, line: (x, y) => ({ from: [x / PER_METER - 1, 10, 6 - y / PER_METER], along: [0, -1, 0] }) });
  const { floor, covers } = picture.find(rooms[0].id, 90, 30, toPicture([door[0], 1]));
  assert.equal(covers, 0);
  assert.ok(Math.abs(floor[0] - door[0]) > 0.6, `the name is at ${floor}, the door at ${door}`);
});

test("seen from above, rooms that are open to each other all have their names", () => {
  // One space of 5.8 × 4.8 m. The drawing shows where the first two rooms in it end, but not the third one.
  const box = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  for (const outlined of [["Kitchen", "Den"], ["Kitchen", "Den", "Hall"], []]) {
    const drawn = { Kitchen: box(0, 0, 3, 2.5), Den: box(3, 0, 6, 2.5), Hall: box(0, 2.5, 6, 5) };
    for (const order of [["Kitchen", "Den", "Hall"], ["Hall", "Den", "Kitchen"]]) {
      const rooms = order.map((name) => ({ id: name, name, polygon: outlined.includes(name) ? drawn[name] : null, labelPosition: { Kitchen: [1.5, 1], Den: [4.5, 1], Hall: [3, 4] }[name] }));
      const scene = sceneOf({ ...emptyRoom(), rooms });
      const picture = new NameSpots(measureRooms(scene), scene.babylon).look({ width: 800, height: 700, line: (x, y) => ({ from: [x / 100 - 1, 10, 6 - y / 100], along: [0, -1, 0] }) });
      for (const [name, [[x0, z0], , [x1, z1]]] of Object.entries(drawn)) {
        const [x, z] = picture.find(name, 90, 30, [400, 350])?.floor ?? [];
        assert.ok(x > x0 && x < x1 && z > z0 && z < z1, `${name} is at ${x}, ${z} (${order}; with an outline: ${outlined})`);
      }
    }
  }
});

test("one piece that belongs elsewhere doesn't change what a room is", () => {
  const PIECE = { bed: "bed_king", sink: "kitchen_sink", basin: "bathroom_sink", cupboard: "kitchen_cabinet", fridge: "kitchen_fridge", sofa: "couch_medium", table: "table_round", nightstand: "night_stand", wardrobe: "closet" };
  for (const [things, kind] of [
    ["bed sink", "Bedroom"],
    ["bed basin", "Bedroom"],
    ["bed fridge", "Bedroom"],
    ["bed desk office_chair", "Bedroom"],
    ["nightstand wardrobe sink", "Bedroom"], // no bed yet
    ["toilet sink", "Bathroom"],
    ["toilet shower sink cupboard", "Bathroom"],
    ["sofa sink", "Living room"],
    ["desk sink", "Study"],
    ["desk office_chair desk office_chair sofa", "Office"],
    ["sink", "Kitchen"],
    ["basin", "Bathroom"],
    ["sink table chair chair chair chair", "Kitchen"],
    ["basin cupboard fridge", "Kitchen"],
    // A room that is two things says so.
    ["bed toilet", "Bedroom and bathroom"],
    ["toilet basin shower bed", "Bedroom and bathroom"],
    ["bed sink fridge", "Studio"],
    ["sofa sink cupboard", "Living room and kitchen"],
  ]) assert.equal(kindOf(things.split(" ").map((thing) => PIECE[thing] ?? thing)), kind, things);
});

test("a name of the drawing doesn't change for a sink, but for a toilet", () => {
  const drawn = planOf(sample("demo-apartment"));
  for (const sink of ["kitchen_sink", "bathroom_sink"]) assert.deepEqual(names(furnished(drawn, [sink, 9, 2, 270])), ["Living room", "Bedroom 1", "Bedroom 2"]);
  assert.deepEqual(names(furnished(drawn, ["toilet", 9, 2, 270])), ["Living room", "Bathroom", "Bedroom 2"]);
});

test("the other rooms keep their numbers when one gets a name", () => {
  let plan = withWall(emptyRoom(), [2.6, 0], [2.6, 5]);
  plan = withWall(plan, [2.6, 2.5], [6, 2.5]);
  const { rooms } = nameRooms(sceneOf(plan));
  assert.deepEqual(rooms.map(({ name }) => name), ["Room 1", "Room 2", "Room 3"]);
  for (const { id, spot: [x, z] } of rooms) {
    const after = nameRooms(sceneOf(furnished(plan, ["bed_single", x, z, 0]))).rooms;
    for (const room of after) assert.equal(room.name, room.id === id ? "Bedroom" : rooms.find((one) => one.id === room.id).name);
  }
});
