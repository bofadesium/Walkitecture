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
    .replace(/\b(to clear|clear of) (.+?)\.(?=\s|$)/g, (_, clear: string, things: string) => `${clear} ${inTheWay(things.split(", "))}.`)
    .replace(/\b(windows?|walls?|door|doorway|room|opening) (?:window|wall|door|room|opening)_\d+/gi, "$1")
    .replace(/ furniture_\d+/g, "") // comes after what it is: "sink furniture_6"
    .replace(/\b(window|wall|door|room|opening)_\d+/g, "a $1")
    .replace(/\ba (\w+)(?:(?:,| and) a \1\b)+/g, "$1s");
}

/** What a piece of furniture had to make room for: "doorway door_12, table furniture_7" is "a doorway and a table". */
function inTheWay(things: string[]): string {
  const counts = new Map<string, number>();
  for (const thing of things) {
    const what = thing.startsWith("walkway ") ? WAY : thing.replace(/^(?:(\w+) )?([a-z]+)_\d+$/, (_, kind?: string, id?: string) => kind ?? id ?? "");
    counts.set(what, (counts.get(what) ?? 0) + 1);
  }
  const names = [...counts].map(([what, count]) => {
    if (what === WAY) return what;
    if (what === "furniture") return "other furniture"; // so it was called in messages from before
    if (count > 1) return /(?:s|sh|ch|x)$/.test(what) ? `${what}es` : what.replace(/f$/, "ve") + "s";
    return `${/^[aeiou]/.test(what) ? "an" : "a"} ${what}`;
  });
  const last = names.pop();
  return names.length ? `${names.join(", ")} and ${last}` : `${last}`;
}

const WAY = "the way between two doors";
