import { useCallback, useState } from "react";

/** What there is to learn in creative mode, in the order in which people are told. */
const ORDER = ["place", "move", "swing", "walk"] as const;
export type Skill = (typeof ORDER)[number];

const KEY = "walkitecture.creative.skills";

/** One line for each, with a mouse and with a finger. */
const TIPS: Record<Skill, { mouse: string; touch: string }> = {
  place: { mouse: "Pick something below, then click where it goes.", touch: "Tap something below, then tap where it goes." },
  move: { mouse: "Drag anything in the plan to move it. Walls too.", touch: "Tap anything in the plan to move it. Walls too." },
  swing: { mouse: "Click a door's arc, and the door opens another way.", touch: "Tap a door's arc, and the door opens another way." },
  walk: { mouse: "Ready to step inside? Press T and walk through it.", touch: "Ready to step inside? Tap \u201cWalk through it\u201d." },
};

function load(): Skill[] {
  try {
    const known = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(known) ? ORDER.filter((skill) => known.includes(skill)) : [];
  } catch {
    return []; // private mode, or not ours
  }
}

/** The tip for the first thing they haven't done yet, one at a time, and a way to say that they have. */
export function useSkills(): { tip(touch: boolean, hasDoors: boolean): string | null; learn(skill: Skill): void } {
  const [known, setKnown] = useState(load);
  const learn = useCallback((skill: Skill) => {
    setKnown((before) => {
      if (before.includes(skill)) return before;
      const now = [...before, skill];
      try {
        localStorage.setItem(KEY, JSON.stringify(now));
      } catch {
        // private mode: they are told again next time
      }
      return now;
    });
  }, []);
  const tip = (touch: boolean, hasDoors: boolean) => {
    const next = ORDER.find((skill) => !known.includes(skill) && (skill !== "swing" || hasDoors));
    return next ? TIPS[next][touch ? "touch" : "mouse"] : null;
  };
  return { tip, learn };
}
