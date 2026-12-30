import type { Correction } from "../career/career.ts";
import type { Plan } from "../plans/build.ts";
import { PIECES } from "../plans/catalogue.ts";
import type { Client, Wish } from "./clients.ts";
import { Survey, type SurveyedRoom } from "./survey.ts";

/** What became of a wish. */
export interface Finding {
  wish: Wish;
  /** What is missing, and the points it costs; null when everything is there. */
  correction: Correction | null;
}

/** How much of a wish came true (0 to 1), and what to say about the rest. */
type Judged = { share: number; note?: string };

/** A room needs windows of this much of its floor (International Residential Code 2024, R325). */
const GLASS = 0.08;
/** Bedrooms this much apart are the same size (m²): the floor is measured in squares of 5 cm. */
const SAME = 0.4;
/** So many rooms that are wrong, or places that are missing, cost all the points of their wish. */
const ALL = { rooms: 2, places: 4 };
const BEDS = ["bed_king", "bed_single"];
const SEATS: Readonly<Record<string, number>> = { chair: 1, couch_small: 1, couch_medium: 2, lounge_sofa_corner: 3 };
/** What these rooms don't share with others. */
const OWN: Partial<Record<string, readonly string[]>> = {
  bathroom: [...BEDS, "couch_medium", "couch_small", "lounge_sofa_corner", "kitchen_sink", "kitchen_fridge"],
  bedroom: ["toilet", "kitchen_sink", "kitchen_fridge"],
};
const DONE: Judged = { share: 1 };
/** What to add to a number of things when there are more of them, but not indoors. */
const NOT_COUNTED = " Some aren't in a closed room.";

/** Checks a plan against a client's list, wish by wish. */
export function check({ wishes }: Client, plan: Plan): Finding[] {
  const survey = new Survey(plan);
  return wishes.map((wish) => {
    const { share, note } = judge(wish, survey);
    const cost = Math.round(wish.points * Math.min(1, 1 - share));
    return { wish, correction: share >= 1 ? null : { text: note!, cost: Math.max(1, cost) } };
  });
}

function judge(wish: Wish, survey: Survey): Judged {
  const { rooms, inTheOpen } = survey;
  /** What to say when some of these are there, but not in a room. */
  const outdoors = (...ids: string[]): string | null => {
    const these = inTheOpen.filter((id) => ids.includes(id));
    return these.length ? `${capital(amounts(these))} ${these.length > 1 ? "aren't" : "isn't"} in a closed room.` : null;
  };
  switch (wish.kind) {
    case "room": {
      const { room: kind, things } = wish;
      const means = capital(kind);
      const such = rooms.filter(({ name, things }) => name.toLowerCase().includes(kind) || things.some((id) => makes(id) === means));
      if (such.some((room) => room.things.length)) return furnished(kind, things, such);
      const gap = such.find((room) => !room.closed);
      return { share: 0, note: gap ? unclosed(gap) : (outdoors(...things.flat()) ?? (such.length ? `There's nothing in the ${kind} yet.` : `There's no ${kind}.`)) };
    }

    case "things": {
      const { missing } = mostOf(wish.things, rooms.filter((room) => room.open && !privacy(room)));
      const areThere = (things: readonly string[]) => !!missing.length && !missingFrom(things, missing).length;
      const wrong = rooms.find((room) => privacy(room) && areThere(room.things));
      const note = areThere(inTheOpen) ? outdoors(...missing.flat()) : wrong && share(missing.flat(), wrong);
      return partly(missing, wish.things, note ?? `Still missing: ${listed(missing)}.`);
    }

    case "bedrooms": {
      const beds = rooms.filter(hasBed);
      const good = beds.filter((room) => room.open && !strangers("bedroom", room).length).sort((a, b) => b.area - a.area).slice(0, wish.count);
      if (good.length < wish.count) {
        const shut = beds.find((room) => !room.open);
        const shared = beds.find((room) => strangers("bedroom", room).length);
        const other = shut ? `Nobody can get into ${called(shut)}.` : shared ? `The bed shares a room with ${named(strangers("bedroom", shared))}.` : null;
        return { share: good.length / wish.count, note: outdoors(...BEDS) ?? other ?? (beds.length ? `Only ${called(beds[0])} has a bed.` : "There's no bed yet.") };
      }
      const { area = 0, width = 0 } = wish;
      const small = good.find((room) => room.area < area || room.width < width);
      if (!small) return DONE;
      return { share: 2 / 3, note: small.area < area ? `The bedroom has ${squares(small.area)}, not ${squares(area)}.` : `The bedroom is only ${small.width.toFixed(2)} m wide.` };
    }

    case "equal bedrooms": {
      const bedrooms = rooms.filter(({ name }) => /^bedroom/i.test(name)).sort((a, b) => b.area - a.area);
      if (bedrooms.length < 2) return { share: 0, note: "There aren't two bedrooms anymore." };
      const [largest, smallest] = [bedrooms[0], bedrooms.at(-1)!];
      if (!smallest.closed) return { share: 0, note: unclosed(smallest) };
      return largest.area - smallest.area <= SAME ? DONE : { share: 0, note: `${largest.name} has ${squares(largest.area)}, ${smallest.name} only ${squares(smallest.area)}.` };
    }

    case "ways": {
      const { only, but } = wish;
      const wanted = rooms.filter(({ name }) => (!only || only.test(name)) && !but?.test(name));
      if (!wanted.length) return { share: 0, note: only ? "There's no kitchen anymore." : "There are no rooms." };
      const bad = wanted.filter(({ open, through }) => !open || through);
      if (!bad.length) return DONE;
      const [{ closed, open, through }] = bad;
      const note = !closed ? unclosed(bad[0]) : open ? `The only way to ${called(bad[0])} goes through ${called({ name: through! })}.` : `Nobody can get into ${called(bad[0])}.`;
      return { share: only ? 0 : 1 - bad.length / ALL.rooms, note };
    }

    case "daylight": {
      const wanted = rooms.filter(({ name, things }) => wish.rooms?.test(name) || wish.things?.some((id) => things.includes(id)));
      const dark = wanted.filter(({ area, glass }) => glass < area * GLASS);
      if (wanted.length && !dark.length) return DONE;
      if (!wanted.length) return { share: 0, note: "There's no room to let the sun into." };
      const { area, glass } = dark[0];
      return { share: 1 - dark.length / ALL.rooms, note: `${capital(called(dark[0]))} is too dark: it has ${glass.toFixed(1)} m² of window and needs ${(area * GLASS).toFixed(1)} m².` };
    }

    case "desks": {
      const places = rooms.filter(({ open }) => open).reduce((sum, { things }) => sum + Math.min(count(things, "desk"), count(things, "office_chair")), 0);
      const others = inTheOpen.includes("desk") ? NOT_COUNTED : "";
      return enough(places, wish.count, `That's ${counted(places, "place")} to work, not ${wish.count}.${others}`);
    }

    case "seats": {
      const seats = rooms.filter(({ name, open }) => open && wish.rooms.test(name)).flatMap(({ things }) => things).reduce((sum, id) => sum + (SEATS[id] ?? 0), 0);
      const others = inTheOpen.some((id) => SEATS[id]) ? NOT_COUNTED : "";
      return enough(seats, wish.count, `That's ${counted(seats, "seat")}, not ${wish.count}.${others}`);
    }

    case "walk": {
      const meters = survey.walk(wish.from, wish.to);
      if (meters === null) return { share: 0, note: outdoors(...wish.from, ...wish.to) ?? "There's no way from the bed to a toilet." };
      return meters <= wish.most ? DONE : { share: 0, note: `It's ${meters.toFixed(1)} m from the bed to the toilet, not ${wish.most} m.` };
    }

    case "window seat": {
      const meters = survey.toWindow(wish.seat);
      if (meters === null) return { share: 0, note: outdoors(wish.seat) ?? "There's no armchair in a room with a window." };
      return meters <= wish.most ? DONE : { share: 0, note: `The armchair is ${meters.toFixed(1)} m from the window.` };
    }

    case "floor":
      return survey.area <= wish.most ? DONE : { share: 0, note: `It has ${squares(survey.area)} of floor, not ${squares(wish.most)}.` };
  }
}

/** `rooms`: the ones that may be meant, with something in at least one of them. */
function furnished(kind: string, things: string[][], rooms: SurveyedRoom[]): Judged {
  const { room, missing } = mostOf(things, rooms, kind);
  if (missing.length === things.length) return { share: 0, note: `There's nothing in the ${kind} yet.` };
  const others = strangers(kind, room!);
  if (others.length) return { share: 0, note: `The ${kind} shares a room with ${named(others)}.` };
  if (!room!.open) return { share: 0, note: `Nobody can get to the ${nameOf(things.flat().find((id) => room!.things.includes(id))!)}.` };
  return partly(missing, things, `The ${kind} still needs ${listed(missing)}.`);
}

/** The room with the most of some things, and what it doesn't have. Of two with as much, the one that can be used. */
function mostOf(things: string[][], rooms: SurveyedRoom[], kind = ""): { room: SurveyedRoom | null; missing: string[][] } {
  const [best] = rooms
    .map((room) => ({ room, missing: missingFrom(room.things, things), flaws: strangers(kind, room).length + Number(!room.open) }))
    .sort((a, b) => a.missing.length - b.missing.length || a.flaws - b.flaws);
  return best ?? { room: null, missing: things };
}

function partly(missing: string[][], wanted: string[][], note: string): Judged {
  return missing.length ? { share: 1 - missing.length / wanted.length, note } : DONE;
}

/** Which of `wanted` aren't there. A second chair needs a second chair. */
function missingFrom(things: readonly string[], wanted: string[][]): string[][] {
  const left = [...things];
  return wanted.filter((ids) => {
    const at = left.findIndex((id) => ids.includes(id));
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

const strangers = (kind: string, { things }: SurveyedRoom) => [...new Set(things.filter((id) => OWN[kind]?.includes(id)))];
const hasBed = ({ things }: SurveyedRoom) => things.some((id) => BEDS.includes(id));
/** What makes a room one where people don't sit together. */
const privacy = (room: SurveyedRoom) => (hasBed(room) ? "a bed" : room.things.includes("toilet") ? "a toilet" : null);
const count = (things: readonly string[], id: string) => things.filter((one) => one === id).length;
const enough = (there: number, wanted: number, note: string): Judged => (there >= wanted ? DONE : { share: 1 - (wanted - there) / ALL.places, note });
const makes = (id: string) => PIECES.find((piece) => piece.id === id)?.makes?.kind;
const squares = (area: number) => `${area.toFixed(1)} m²`;
const nameOf = (id: string) => PIECES.find((piece) => piece.id === id)!.name.toLowerCase();
/** "a sofa", "an armchair" */
const oneOf = (id: string) => `${/^[aeiou]/.test(nameOf(id)) ? "an" : "a"} ${nameOf(id)}`;
const counted = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** "Bedroom 1", but "the kitchen". */
function called({ name }: { name: string }): string {
  return /\d/.test(name) ? name : `the ${name.toLowerCase()}`;
}

/** What to say about things in a room with a bed or a toilet. */
function share(ids: readonly string[], room: SurveyedRoom): string {
  const these = room.things.filter((id) => ids.includes(id));
  return `${capital(amounts(these))} ${these.length > 1 ? "share" : "shares"} a room with ${privacy(room)}.`;
}

/** What to say about a room that has a gap in its walls. */
const unclosed = (room: SurveyedRoom) => `${capital(called(room))} isn't closed: its walls have a gap.`;

/** "a sofa and a fridge" */
function named(ids: readonly string[]): string {
  return joined(ids.map(oneOf));
}

/** "the sink, the fridge and 2 cupboards" */
function amounts(ids: readonly string[]): string {
  return joined([...new Set(ids)].map((id) => (count(ids, id) > 1 ? `${count(ids, id)} ${nameOf(id)}s` : `the ${nameOf(id)}`)));
}

/** "a basin, a shower or a bathtub and two chairs" */
function listed(missing: string[][]): string {
  const times = new Map<string, number>();
  for (const ids of missing) {
    // A round table is a table, but a bathtub isn't a shower.
    const either = ids.filter((id, i) => !i || !nameOf(id).endsWith(nameOf(ids[0]))).map(oneOf).join(" or ");
    times.set(either, (times.get(either) ?? 0) + 1);
  }
  return joined([...times].map(([one, n]) => (n > 1 ? `${n} ${one.replace(/^an? /, "")}s` : one)));
}

function joined(words: string[]): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
