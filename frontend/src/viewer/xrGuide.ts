/** What controls do in the headset: each with what happens. */
export type Guide = readonly (readonly [control: string, does: string])[];

/** Life size. The card in the headset and the page's panel say the same. */
export const STICKS: Guide = [
  ["Left stick", "walk where you look (grip: run)"],
  ["Right stick", "turn"],
  ["Trigger or pinch", "open or close a door"],
  ["A or X", "see the plan as a model on a table"],
  ["B or Y", "leave"],
  ["Click left stick", "dark edges while walking, on or off"],
  ["Click right stick", "meters or feet"],
];

export const KEYS: Guide = [
  ["W A S D", "walk (Shift: run)"],
  ["← →", "turn"],
  ["E", "open or close a door"],
  ["T", "see the plan as a model on a table"],
  ["H", "another height"],
  ["V", "dark edges while walking, on or off"],
  ["U", "meters or feet"],
  ["Esc", "leave"],
];

/** When the card in the headset comes up: on entering, with the model on the table, and back at life size. */
export type Moment = "start" | "table" | "life size";

export interface CardText {
  title: string;
  controls: Guide;
}

/**
 * What the card says. `keys`: for the keyboard, when nobody holds a controller, as in the PICO Emulator. `onDoor`: what happens to
 * a door of the model that someone points at.
 */
export function cardText(moment: Moment, { mixed, keys, onDoor }: { mixed: boolean; keys: boolean; onDoor: string }): CardText {
  if (moment === "start") return { title: mixed ? "The plan in your room" : "Walk the plan", controls: keys ? KEYS : STICKS };
  if (moment === "life size") return { title: "Life size again", controls: [[keys ? "T" : "A or X", "the model on the table"]] };
  return {
    title: "The plan as a model",
    controls: [
      keys ? ["W A S D", "walk around it"] : ["Walk around it", "or use the left stick"],
      [keys ? "E" : "Trigger", onDoor],
      [keys ? "T" : "A or X", "back to life size, where you stood"],
    ],
  };
}
