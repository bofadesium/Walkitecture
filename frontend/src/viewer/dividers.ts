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
const FROM_NAME = 0.3; // m: a line guessed between two room names stays this far from both
/** A line may be this much longer for each meter it is nearer to the middle between the two names. */
const OFF_CENTER = 0.3;
/** Several gaps are used instead of one line when they are together shorter than this share of it. */
const MANY_GAPS = 0.5;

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
    const space = new Set(cells);
    // A name written twice in one space is one room.
    const here = rooms.filter((other) => space.has(other.start));
    for (const other of here) seen.add(other);
    const distinct = here.filter((other, i) => here.findIndex(({ name }) => name === other.name) === i);
    if (distinct.length < 2) continue;

    const owner = share(footprint, cells, distinct);
    distinct.forEach((a, i) => {
      for (let j = i + 1; j < distinct.length; j++) {
        const [mine, theirs] = [i, j].map((k) => owner.map((value) => (value === k + 1 ? 1 : 0)));
        for (const { u0, v0, u1, v1 } of footprint.edges(mine, theirs)) {
          if (Math.hypot(u1 - u0, v1 - v0) < SHORTEST) continue;
          dividers.push({ from: footprint.toScene([u0, v0]), to: footprint.toScene([u1, v1]), rooms: [a.name, distinct[j].name] });
        }
      }
    });
  }
  return dividers;
}

/** Gives every cell of a space to one of its rooms (1 for the first; 0 is outside the space). */
function share({ grid }: Footprint, cells: number[], rooms: Room[]): Uint8Array {
  const owner = new Uint8Array(grid.solid.length);
  const drawn = rooms.map(({ outline }) => (outline ? new Set(grid.fill(rooms.find((r) => r.outline === outline)!.start, outline) ?? []) : null));
  const free: number[] = [];
  for (const cell of cells) {
    const index = drawn.findIndex((area) => area?.has(cell));
    if (index >= 0) owner[cell] = index + 1;
    else free.push(cell);
  }

  /** Splits `part` until each piece holds one name. */
  const split = (part: Set<number>, names: number[]) => {
    if (names.length === 1) {
      for (const cell of part) owner[cell] = names[0] + 1;
      return;
    }
    const cut = shortestCut(grid, part, names.map((i) => rooms[i].start));
    if (!cut) return; // names too close together to draw a line between
    for (const cell of cut) part.delete(cell);
    const rest = [...names];
    while (rest.length) {
      const piece = reach(grid.columns, part, rooms[rest[0]].start);
      const inside = rest.filter((i) => piece.has(rooms[i].start));
      for (const i of inside) rest.splice(rest.indexOf(i), 1);
      split(piece, inside);
    }
  };
  const named = rooms.map((_, i) => i).filter((i) => !drawn[i]);
  const left = new Set(free);
  for (const i of named) {
    if (owner[rooms[i].start]) continue; // already in a piece that was dealt with
    const piece = reach(grid.columns, left, rooms[i].start);
    split(piece, named.filter((j) => piece.has(rooms[j].start)));
  }

  // What is left over (the lines themselves, corners without a name) goes to the room next to it.
  const space = new Set(cells);
  const queue = cells.filter((cell) => owner[cell]);
  for (let i = 0; i < queue.length; i++) {
    for (const next of [queue[i] - 1, queue[i] + 1, queue[i] - grid.columns, queue[i] + grid.columns]) {
      if (owner[next] || !space.has(next)) continue;
      owner[next] = owner[queue[i]];
      queue.push(next);
    }
  }
  return owner;
}

/** The cells of `part` connected to `start`. */
function reach(columns: number, part: Set<number>, start: number): Set<number> {
  const found = new Set([start]);
  for (const cell of found) {
    for (const next of [cell - 1, cell + 1, cell - columns, cell + columns]) if (part.has(next)) found.add(next);
  }
  return found;
}

interface Line {
  cells: number[];
  length: number;
  score: number;
  pair: [number, number];
}

/**
 * The shortest cut through `part` that separates two of the names, or null: one straight line, or the few gaps that
 * together lead around a wall when they are much shorter than any single line (or no single line does it).
 */
function shortestCut(grid: Footprint["grid"], part: Set<number>, names: number[]): number[] | null {
  const { columns, cell } = grid;
  const candidates: Line[] = [];
  for (const step of [1, columns]) {
    for (const first of part) {
      if (part.has(first - step)) continue;
      const cells: number[] = [];
      for (let at = first; part.has(at); at += step) cells.push(at);
      const across = step === 1 ? 1 : 0;
      const at = grid.at(first)[across];
      const length = cells.length * cell;
      for (let i = 0; i < names.length; i++) {
        for (let j = i + 1; j < names.length; j++) {
          const [a, b] = [grid.at(names[i])[across], grid.at(names[j])[across]];
          if (Math.abs(at - a) < FROM_NAME || Math.abs(at - b) < FROM_NAME) continue;
          candidates.push({ cells, length, score: length + OFF_CENTER * Math.abs(at - (a + b) / 2), pair: [names[i], names[j]] });
        }
      }
    }
  }
  const separates = (lines: Line[], [a, b]: [number, number]) => {
    const rest = new Set(part);
    for (const { cells } of lines) for (const at of cells) rest.delete(at);
    return !reach(columns, rest, a).has(b);
  };
  candidates.sort((a, b) => a.score - b.score);
  const single = candidates.find((line) => separates([line], line.pair)) ?? null;

  let best = single ? [single] : null;
  let total = single ? single.length * MANY_GAPS : Infinity;
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const pair: [number, number] = [names[i], names[j]];
      const lines = candidates.filter((line) => line.pair[0] === pair[0] && line.pair[1] === pair[1]).sort((a, b) => a.length - b.length);
      if (!separates(lines, pair)) continue;
      // Of the shortest lines that together separate the two, the last is needed: keep it, and look for the next one.
      const kept: Line[] = [];
      while (!separates(kept, pair)) {
        let [low, high] = [1, lines.length];
        while (low < high) {
          const middle = (low + high) >> 1;
          if (separates([...lines.slice(0, middle), ...kept], pair)) high = middle;
          else low = middle + 1;
        }
        kept.push(lines[low - 1]);
      }
      const length = kept.reduce((sum, line) => sum + line.length, 0);
      if (length < total) [best, total] = [kept, length];
    }
  }
  return best && best.flatMap(({ cells }) => cells);
}
