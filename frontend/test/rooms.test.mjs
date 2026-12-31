// Room sizes and units, without a browser: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NameSpots } from "../src/viewer/nameSpots.ts";
import { measureRooms } from "../src/viewer/roomSizes.ts";
import { formatLength, formatShort, formatSides, inUnits } from "../src/viewer/units.ts";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.scene.json`, import.meta.url)));
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.002, `${message}: ${actual}, not ${expected}`);
const sides = (room, length, width) => {
  near(room.length, length, `${room.name} length`);
  near(room.width, width, `${room.name} width`);
};

/** A plan from walls [x1, z1, x2, z2] (0.2 m thick) turned by `turn`, and rooms [name, x, z, outline?]. */
function plan(walls, rooms, { turn = 0, height = 3.048, openings = [], furniture = [] } = {}) {
  const at = ([x, z]) => [x * Math.cos(turn) - z * Math.sin(turn), x * Math.sin(turn) + z * Math.cos(turn)];
  const ends = walls.map(([a, b, c, d]) => [at([a, b]), at([c, d])]);
  const xs = ends.flat().map((p) => p[0]);
  const zs = ends.flat().map((p) => p[1]);
  return {
    model: { rooms: rooms.map(([name, , , outline], i) => ({ id: `r${i}`, name, polygon: outline?.map(at) ?? null })) },
    babylon: {
      wallHeight: height,
      bounds: { min: [Math.min(...xs) - 0.1, 0, Math.min(...zs) - 0.1], max: [Math.max(...xs) + 0.1, height, Math.max(...zs) + 0.1] },
      meshes: ends.map(([a, b], i) => ({
        id: `w${i}`, kind: "wall", wallId: `w${i}`,
        position: [(a[0] + b[0]) / 2, height / 2, (a[1] + b[1]) / 2],
        size: [Math.hypot(b[0] - a[0], b[1] - a[1]) + 0.2, height, 0.2], // reaching into the corners
        rotationY: -Math.atan2(b[1] - a[1], b[0] - a[0]),
      })),
      openings,
      furniture: furniture.map(([category, x, z]) => ({ category, footprintCenter: [at([x, z])[0], 0, at([x, z])[1]] })),
      rooms: rooms.map(([name, x, z], i) => ({ id: `r${i}`, name, position: [at([x, z])[0], 1.7, at([x, z])[1]] })),
    },
  };
}
const BOX = [[0, 0, 6, 0], [6, 0, 6, 4], [6, 4, 0, 4], [0, 4, 0, 0]];

test("sizes are between the wall faces, not the wall centers", () => {
  const [living, bed1, bed2] = measureRooms(fixture("demo-apartment"));
  sides(living, 7.85, 5.85); // drawn as 6 × 8 m on the centers of 15 cm walls
  sides(bed1, 3.85, 3.85);
  sides(bed2, 3.85, 3.85);
  assert.ok([living, bed1, bed2].every((r) => !r.irregular && r.heightAssumed && r.height === 3.048));
});

test("an L-shaped room is measured at its widest and says so", () => {
  const [studio] = measureRooms(fixture("orientation"));
  sides(studio, 5.85, 4.85);
  assert.equal(studio.irregular, true);
});

test("a plan turned on the sheet gives the same sizes", () => {
  for (const degrees of [0, 17, 30, 45, 73, 90, 200]) {
    const [room] = measureRooms(plan(BOX, [["Den", 3, 2]], { turn: (degrees * Math.PI) / 180 }));
    assert.ok(Math.abs(room.length - 5.8) < 0.01 && Math.abs(room.width - 3.8) < 0.01, `${degrees}°: ${room.length} × ${room.width}`);
    assert.equal(room.irregular, false, `${degrees}°`);
  }
});

test("rooms with no wall between them are one open area; a drawn outline separates them", () => {
  const open = measureRooms(plan(BOX, [["Kitchen", 1, 2], ["Dining", 5, 2]]));
  sides(open[0], 5.8, 3.8);
  assert.deepEqual(open.map((r) => r.openTo), [["Dining"], ["Kitchen"]]);
  const [kitchen] = measureRooms(plan(BOX, [["Kitchen", 1, 2, [[0, 0], [2.5, 0], [2.5, 4], [0, 4]]], ["Dining", 5, 2, [[2.5, 0], [6, 0], [6, 4], [2.5, 4]]]]));
  sides(kitchen, 3.8, 2.4);
  assert.deepEqual(kitchen.openTo, []);
});

test("a floor of offices whose doors weren't recognized is measured once, not once for every name on it", () => {
  const names = Array.from({ length: 150 }, (_, i) => [`Office ${i + 1}`, 2 + 4.4 * (i % 15), 2 + 4.4 * Math.floor(i / 15)]);
  const started = performance.now();
  const rooms = measureRooms(plan([[0, 0, 66, 0], [66, 0, 66, 44], [66, 44, 0, 44], [0, 44, 0, 0]], names));
  assert.ok(performance.now() - started < 6000, `${((performance.now() - started) / 1000).toFixed(1)} s`);
  for (const room of rooms) {
    sides(room, 65.8, 43.8);
    assert.equal(room.openTo.length, 149);
    assert.ok(Math.hypot(room.spot[0] - room.label[0], room.spot[1] - room.label[1]) <= 1.05, `${room.name} went to ${room.spot}`);
  }
});

test("a room that walls don't close in has no length and width", () => {
  const [porch] = measureRooms(plan(BOX.slice(0, 3), [["Porch", 3, 2]]));
  assert.equal(porch.length, null);
  assert.equal(porch.width, null);
});

test("a door closes a room, also when it is as high as the ceiling", () => {
  const door = { id: "d", type: "door", wallId: "w4", position: [3, 1, 2], width: 1, height: 3.048, sillHeight: 0, rotationY: Math.PI / 2 };
  const walls = [...BOX, [3, 0.1, 3, 1.4], [3, 2.6, 3, 3.9]];
  const [left] = measureRooms(plan(walls, [["Left", 1, 2], ["Right", 5, 2]], { openings: [door] }));
  sides(left, 3.8, 2.8);
});

test("a changed ceiling is not an assumed one", () => {
  const [room] = measureRooms(plan(BOX, [["Den", 3, 2]], { height: 2.7 }));
  assert.deepEqual([room.height, room.heightAssumed], [2.7, false]);
});

test("the public sample: every room is measured, the reception written twice counts once", () => {
  const rooms = measureRooms(fixture("call-center-offices"));
  assert.ok(rooms.every((r) => r.length > 0 && r.openTo.length === 0));
  assert.deepEqual(rooms.filter((r) => r.repeated).map((r) => r.id), ["room_13"]);
});

test("lengths in both units", () => {
  assert.equal(formatLength(3.048, "metric"), "3.05 m");
  assert.equal(formatLength(3.048, "imperial"), "10′ 0″");
  assert.equal(formatLength(3.04, "imperial"), "10′ 0″"); // 9′ 11.7″ rounds up to the next foot, not 9′ 12″
  assert.equal(formatShort(0.15, "metric"), "15 cm");
  assert.equal(formatShort(0.15, "imperial"), "6″");
  assert.equal(formatSides(5.85, 3.9, "metric"), "5.85 × 3.90 m");
  assert.equal(formatSides(5.85, 3.9, "imperial"), "19′ 2″ × 12′ 10″");
});

test("messages from the server follow the units", () => {
  assert.equal(inUnits("Ceiling height 3.05 m -> 2.70 m.", "imperial"), "Ceiling height 10′ 0″ -> 8′ 10″.");
  assert.equal(inUnits("outside 2.1-6.0 m.", "imperial"), "outside 6′ 11″ – 19′ 8″.");
  assert.equal(inUnits("drawn 0.90 x 2.00 m, 12.0 m² space, back 30 cm", "imperial"), "drawn 2′ 11″ x 6′ 7″, 129 ft² space, back 12″");
  assert.equal(inUnits("Moved bed_12 to wall_3 made 5 moves", "imperial"), "Moved bed_12 to wall_3 made 5 moves");
  assert.equal(inUnits("Ceiling height 3.05 m", "metric"), "Ceiling height 3.05 m");
  // Nothing is moved by nothing.
  assert.equal(inUnits("Moved chair 0.01 m to clear a wall.", "imperial"), "Moved chair less than 1″ to clear a wall.");
  assert.equal(inUnits("Moved chair 0.00 m to clear a wall.", "metric"), "Moved chair less than 1 cm to clear a wall.");
  assert.equal(inUnits("Moved chair 10.00 m, then 0.00 m²", "metric"), "Moved chair 10.00 m, then 0.00 m²");
});

test("names sit where there is room for them", () => {
  const [room] = measureRooms(plan(BOX, [["Den", 0.3, 0.3]])); // written in a corner, as CAD text often is
  assert.ok(Math.hypot(room.spot[0] - 3, room.spot[1] - 2) < 0.1, `in the middle: ${room.spot}`);
  assert.ok(room.space.x > 5.6 && room.space.z > 3.6 && Math.abs(room.space.around - 3.8) < 0.1, JSON.stringify(room.space));
  const kitchen = measureRooms(plan(BOX, [["Kitchen", 1, 2], ["Dining", 5, 2]]))[0];
  assert.ok(Math.hypot(kitchen.spot[0] - 1, kitchen.spot[1] - 2) <= 1.05, `an open area's names stay apart: ${kitchen.spot}`);
});

test("seen from above, names lie on the free floor of their own room", () => {
  const scene = fixture("apartments-140202");
  const { bounds, furniture } = scene.babylon;
  const rooms = measureRooms(scene);
  const PER_METER = 60; // px
  const [x0, z1] = [bounds.min[0], bounds.max[2]];
  const toPicture = ([x, z]) => [(x - x0) * PER_METER, (z1 - z) * PER_METER];
  const toFloor = ([x, y]) => [x0 + x / PER_METER, z1 - y / PER_METER];
  const [width, height] = toPicture([bounds.max[0], bounds.min[2]]);
  const straightDown = (x, y) => {
    const [fx, fz] = toFloor([x, y]);
    return { from: [fx, 10, fz], along: [0, -1, 0] };
  };
  const picture = new NameSpots(rooms, scene.babylon).look({ width, height, line: straightDown });
  const isOnFurniture = ([x, z]) =>
    furniture.some(({ footprintCenter: [cx, , cz], footprint: [length, depth], facing: [fx, fz] }) => {
      const [dx, dz] = [x - cx, z - cz];
      return Math.abs(dx * fz - dz * fx) < length / 2 - 0.1 && Math.abs(dx * fx + dz * fz) < depth / 2 - 0.1;
    });
  assert.ok(furniture.some(({ footprintCenter: [x, , z] }) => isOnFurniture([x, z])));
  for (const room of rooms.filter(({ repeated }) => !repeated)) {
    const [w, h] = [80, 18];
    const spot = picture.find(room.id, w, h, toPicture(room.spot));
    assert.ok(spot.covers < 0.1, `${room.name} covers ${spot.covers}`);
    for (const [dx, dy] of [[-w, -h], [w, -h], [w, h], [-w, h], [0, 0]]) {
      const at = toFloor([spot.at[0] + dx / 2, spot.at[1] + dy / 2]);
      assert.ok(!isOnFurniture(at), `${room.name} lies on furniture at ${at}`);
    }
  }
});
