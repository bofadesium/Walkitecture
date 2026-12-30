import { Footprint } from "./footprint.ts";
import type { Point } from "./roomSizes.ts";
import type { SceneResponse } from "./types";

/** A strip on the floor where one room turns into the next with no wall between them, from end to end (scene x, z). */
export interface Divider {
  from: Point;
  to: Point;
  rooms: [string, string];
}

const SHORTEST = 0.3; // m
const FROM_NAME = 0.3; // m: a line guessed between two room names stays this far from every name
/** A line may be this much longer for each meter it is nearer to the middle between the two names. */
const OFF_CENTER = 0.3;
/** Several gaps are used instead of one line when they are together shorter than this share of it. */
const MANY_GAPS = 0.5;
/** More names in one space are no open rooms: the drawing's doors weren't recognized. Dividing them would only take long. */
const MOST_NAMES = 20;

interface Room {
  name: string;
  start: number;
  outline: Point[] | null;
}

/**
 * Where to put floor dividers: between rooms that share a space with no wall, door or window between them.
 *
 * When the drawing outlines the rooms, the divider follows the outlines. Most drawings only write a name in each room,
 * so where one ends is a guess: the shortest straight line across the floor that separates the two names (a narrowing,
 * the end of a wall, a few gaps around one), or halfway between them when the space is equally wide everywhere.
 */
export function roomDividers({ model, babylon: spec }: SceneResponse): Divider[] {
  if ((spec.rooms?.length ?? 0) < 2) return [];
  const footprint = new Footprint(spec);
  const { grid } = footprint;
  // Nothing outside the building counts as floor, also where its walls have gaps.
  footprint.inside.forEach((inside, index) => {
    if (!inside) grid.solid[index] = 1;
  });
  const outlines = new Map((model.rooms ?? []).map((room) => [room.id, room.polygon as Point[] | null | undefined]));
  const rooms: Room[] = [];
  for (const { id, name, position } of spec.rooms ?? []) {
    const outline = outlines.get(id)?.map((point) => footprint.toPlan(point)) ?? null;
    const start = grid.floorNear(footprint.toPlan([position[0], position[2]]), outline);
    if (start !== null) rooms.push({ name, start, outline });
  }

  const dividers: Divider[] = [];
  const seen = new Set<Room>();
  for (const room of rooms) {
    if (seen.has(room)) continue;
    const cells = grid.fill(room.start);
    if (!cells) continue;
    const space = new Uint8Array(grid.solid.length);
    for (const cell of cells) space[cell] = 1;
    // A name written twice in one space is one room.
    const here = rooms.filter((other) => space[other.start]);
    for (const other of here) seen.add(other);
    const distinct = here.filter((other, i) => here.findIndex(({ name }) => name === other.name) === i);
    if (distinct.length < 2 || distinct.length > MOST_NAMES) continue;

    for (const { between, edge } of footprint.borders(share(footprint, cells, space, distinct))) {
      if (Math.hypot(edge.u1 - edge.u0, edge.v1 - edge.v0) < SHORTEST) continue;
      const [mine, theirs] = between.map((number) => distinct[number - 1].name);
      dividers.push({ from: footprint.toScene([edge.u0, edge.v0]), to: footprint.toScene([edge.u1, edge.v1]), rooms: [mine, theirs] });
    }
  }
  return dividers;
}

/** Gives every cell of a space (1 in `space`) to one of its rooms: 1 for the first, 0 outside the space. */
function share({ grid }: Footprint, cells: number[], space: Uint8Array, rooms: Room[]): Uint16Array {
  const { columns } = grid;
  const owner = new Uint16Array(space.length);
  /** What no room has yet. */
  const free = space.slice();
  rooms.forEach(({ start, outline }, i) => {
    for (const cell of (outline && grid.fill(start, outline)) ?? []) {
      if (!free[cell]) continue;
      owner[cell] = i + 1;
      free[cell] = 0;
    }
  });

  /** Gives the free floor around these names to them, cut up until each piece holds one name. */
  const split = (names: number[]) => {
    for (const name of names) {
      const waiting = names.filter((i) => free[rooms[i].start]);
      if (!waiting.includes(name)) continue; // in a piece that was dealt with
      const piece = take(columns, free, rooms[name].start, cells.length);
      const inside = waiting.filter((i) => !free[rooms[i].start]);
      if (inside.length === 1) {
        for (const cell of piece) owner[cell] = name + 1;
        continue;
      }
      const cut = shortestCut(grid, piece, inside.map((i) => rooms[i].start));
      if (!cut) continue; // names too close together to draw a line between
      for (const cell of piece) free[cell] = 1;
      for (const cell of cut) free[cell] = 0;
      split(inside);
    }
  };
  split(rooms.flatMap(({ outline }, i) => (outline ? [] : [i])));

  // What is left over (the lines themselves, corners without a name) goes to the room next to it.
  const queue = cells.filter((cell) => owner[cell]);
  for (let i = 0; i < queue.length; i++) {
    for (const next of [queue[i] - 1, queue[i] + 1, queue[i] - columns, queue[i] + columns]) {
      if (owner[next] || !space[next]) continue;
      owner[next] = owner[queue[i]];
      queue.push(next);
    }
  }
  return owner;
}

/** Takes the cells connected to `start` out of `part` (1 for its cells). `size`: how many there can be. */
function take(columns: number, part: Uint8Array, start: number, size: number): Int32Array {
  const found = new Int32Array(size);
  const steps = [-1, 1, -columns, columns];
  let count = 1;
  found[0] = start;
  part[start] = 0;
  for (let i = 0; i < count; i++) {
    for (const step of steps) {
      const next = found[i] + step;
      if (!part[next]) continue;
      part[next] = 0;
      found[count++] = next;
    }
  }
  return found.subarray(0, count);
}

/** A straight line of floor from wall to wall. */
interface Line {
  cells: number[];
  length: number;
  /** The lines in the same direction right next to it. */
  beside: Set<Line>;
  /** When `walk` got here (its count of lines), and the earliest line next to this one and to those it found from here. */
  found: number;
  earliest: number;
  /** The lines that can only be reached across this one: from when to when they were found. */
  beyond: [number, number][];
}

/**
 * The shortest cut through `part` that separates two of the names, or null: one straight line, or the few gaps that
 * together lead around a wall when they are much shorter than any single line (or no single line does it).
 */
function shortestCut(grid: Footprint["grid"], part: Int32Array, names: number[]): number[] | null {
  const { columns, cell } = grid;
  const inside = new Uint8Array(grid.solid.length);
  for (const at of part) inside[at] = 1;
  const places = names.map((name) => grid.at(name));
  const pairs = names.flatMap((_, i) => names.slice(i + 1).map((_, j): [number, number] => [i, i + 1 + j]));

  const lines: Line[] = [];
  let single: Line | null = null;
  let least = Infinity;
  for (const [step, aside, along, across] of [[1, columns, 0, 1], [columns, 1, 1, 0]]) {
    const { all, lineAt } = linesThrough(inside, part, step, aside, cell);
    walk(all[0]);
    const found = names.map((name) => all[lineAt[name]].found);
    for (const line of all) {
      const [first, last] = [grid.at(line.cells[0]), grid.at(line.cells[line.cells.length - 1])];
      const at = first[across];
      const near = (place: Point) =>
        Math.abs(place[across] - at) < FROM_NAME && place[along] > first[along] - FROM_NAME && place[along] < last[along] + FROM_NAME;
      if (places.some(near)) continue;
      lines.push(line);
      if (!line.beyond.length || line.length >= least) continue;
      const side = found.map((name) => line.beyond.findIndex(([from, to]) => name >= from && name <= to));
      for (const [i, j] of pairs) {
        if (side[i] === side[j]) continue;
        const score = line.length + OFF_CENTER * Math.abs(at - (places[i][across] + places[j][across]) / 2);
        if (score < least) [single, least] = [line, score];
      }
    }
  }

  lines.sort((a, b) => a.length - b.length);
  const known = new Map<string, number[]>();
  /** For every name, the first one it can still be reached from when the `count` shortest lines and `kept` are walls. */
  const reached = (count: number, kept: number[]): number[] => {
    const key = `${count}: ${kept}`;
    let from = known.get(key);
    if (from) return from;
    const rest = inside.slice();
    for (const { cells } of [...lines.slice(0, count), ...kept.map((i) => lines[i])]) for (const at of cells) rest[at] = 0;
    from = names.map(() => -1);
    for (let i = 0; i < names.length; i++) {
      if (from[i] >= 0) continue;
      take(columns, rest, names[i], part.length);
      for (let j = i; j < names.length; j++) if (from[j] < 0 && !rest[names[j]]) from[j] = i;
    }
    known.set(key, from);
    return from;
  };
  let best = single && [single];
  let total = single ? (single as Line).length * MANY_GAPS : Infinity;
  for (const [i, j] of pairs) {
    const apart = (count: number, kept: number[]) => reached(count, kept)[i] !== reached(count, kept)[j];
    // Of the shortest lines that together separate the two, the last is needed: keep it, and look for the next one.
    const kept: number[] = [];
    let length = 0;
    let most = lines.findIndex((line) => line.length >= total);
    if (most < 0) most = lines.length;
    if (!apart(most, kept)) continue;
    while (!apart(0, kept)) {
      // At least one more is needed, which would make it too long.
      if (length + lines[0].length >= total) {
        length = Infinity;
        break;
      }
      let [low, high] = [1, most];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (apart(middle, kept)) high = middle;
        else low = middle + 1;
      }
      most = low - 1;
      kept.push(most);
      length += lines[most].length;
    }
    if (length < total) [best, total] = [kept.map((i) => lines[i]), length];
  }
  return best && best.flatMap(({ cells }) => cells);
}

/** All lines through `part` in one direction (`step` from cell to cell, `aside` from line to line), and which one a cell is on. */
function linesThrough(inside: Uint8Array, part: Int32Array, step: number, aside: number, cell: number): { all: Line[]; lineAt: Int32Array } {
  const all: Line[] = [];
  const lineAt = new Int32Array(inside.length);
  for (const first of part) {
    if (inside[first - step]) continue;
    const cells: number[] = [];
    for (let at = first; inside[at]; at += step) {
      cells.push(at);
      lineAt[at] = all.length;
    }
    all.push({ cells, length: cells.length * cell, beside: new Set(), found: -1, earliest: -1, beyond: [] });
  }
  for (const { cells, beside } of all) {
    for (const away of [-aside, aside]) {
      let before = -1;
      for (const at of cells) {
        const next = inside[at + away] ? lineAt[at + away] : -1;
        if (next >= 0 && next !== before) beside.add(all[next]);
        before = next;
      }
    }
  }
  return { all, lineAt };
}

/** Goes from line to line as deep as it can, and finds out what lies beyond each: what no way around it leads to. */
function walk(start: Line): void {
  let count = 0;
  const path: { line: Line; ahead: Iterator<Line> }[] = [];
  const enter = (line: Line) => {
    line.found = line.earliest = count++;
    path.push({ line, ahead: line.beside.values() });
  };
  enter(start);
  while (path.length) {
    const { line, ahead } = path[path.length - 1];
    const { value: next, done } = ahead.next();
    if (!done && next.found < 0) enter(next);
    else if (!done) line.earliest = Math.min(line.earliest, next.found);
    else {
      path.pop();
      const before = path.at(-1)?.line;
      if (!before) return;
      if (line.earliest >= before.found) before.beyond.push([line.found, count - 1]);
      before.earliest = Math.min(before.earliest, line.earliest);
    }
  }
}
