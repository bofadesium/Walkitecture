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
