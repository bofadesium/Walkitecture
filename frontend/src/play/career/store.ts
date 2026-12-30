import { useSyncExternalStore } from "react";
import { type Career, type Correction, type LevelId, LEVELS, newCareer, type Outcome, settle, type Stamp } from "./career";
import type { Work } from "./work";

/* The career this browser is in the middle of. */

const KEY = "walkitecture.career";
const listeners = new Set<() => void>();
let current: Career | null = load();

const tell = () => [...listeners].forEach((listener) => listener());

// Another tab has gone on with it: from there on, or it would be overwritten with what this one remembers.
globalThis.window?.addEventListener("storage", ({ key }) => {
  if (key !== KEY && key !== null) return;
  current = load();
  tell();
});

function load(): Career | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Career | null;
    const level = LEVELS.find(({ id }) => id === saved?.level);
    if (!saved || !level || !Number.isInteger(saved.lives) || saved.lives < 0 || saved.lives > level.lives) return null;
    const paid = Object.entries(saved.paid ?? {}).filter(([, job]) => Number.isFinite(job?.dollars) && Number.isFinite(job.points));
    return { level: level.id, lives: saved.lives, paid: Object.fromEntries(paid) };
  } catch {
    return null; // private mode, or not ours
  }
}

function save(career: Career): void {
  current = career;
  try {
    localStorage.setItem(KEY, JSON.stringify(career));
  } catch {
    // private mode: it lasts as long as the page
  }
  tell();
}

/** Starts over: with all lives, and no money. */
export function startCareer(level: LevelId): void {
  save(newCareer(level));
}

/** Hands in a finished job, and says what came of it. */
export function handIn(job: Work, corrections: readonly Correction[], stamp: Stamp): Outcome {
  if (!current) return { kind: "practice" };
  const { career, outcome } = settle(current, job, corrections, stamp);
  if (career !== current) save(career);
  return outcome;
}

/** The career, over or not; null before the first one. */
export function useCareer(): Career | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
