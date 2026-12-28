/**
 * What the server says about a change, as people would say it: without the IDs of walls and windows, which stand nowhere on the
 * page. "Window window_1: width 1.50 m -> 2.25 m." becomes "Window: width 1.50 m to 2.25 m."
 */
export function plainWords(text: string): string {
  return text
    .replaceAll(" -> ", " to ")
    .replace(" along its normal. Room outlines were not updated.", ".")
    .replace(" and its openings ", " with ")
    .replace(/^Wall wall_\d+ is/, "This wall is")
    .replace(/\b(windows?|walls?|door|doorway|room|opening) (?:window|wall|door|room|opening)_\d+/gi, "$1")
    .replace(/ furniture_\d+/g, "") // comes after what it is: "sink furniture_6"
    .replace(/\b(window|wall|door|room|opening)_\d+/g, "a $1")
    .replace(/\ba (\w+)(?:(?:,| and) a \1\b)+/g, "$1s");
}
