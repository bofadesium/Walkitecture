import { useSyncExternalStore } from "react";
import { type Job, JOBS } from "./jobs";
import type { Stamp } from "./run";

/** How a job went: the decision, and how many corrections it took. The best go counts. */
export interface Done {
  stamp: Stamp;
  corrections: number;
}

type Progress = Readonly<Record<string, Done | undefined>>;

const KEY = "walkitecture.story";
const listeners = new Set<() => void>();
let current: Progress = load();

function load(): Progress {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Done> | null;
    return Object.fromEntries(Object.entries(saved ?? {}).filter(([, done]) => typeof done?.corrections === "number"));
  } catch {
    return {}; // private mode, or not ours
  }
}

/** Notes how a job went, unless an earlier go was better. */
export function saveJob(id: string, done: Done): void {
  const before = current[id];
  if (before && before.corrections <= done.corrections) return;
  current = { ...current, [id]: done };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // private mode: not remembered
  }
  for (const listener of [...listeners]) listener();
}

export function useProgress(): Progress {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

/** The job to do next: the first one that isn't done, or null after the last. */
export function nextJob(progress: Progress, after?: Job): Job | null {
  const order = after ? [...JOBS.slice(JOBS.indexOf(after) + 1), ...JOBS.slice(0, JOBS.indexOf(after))] : JOBS;
  return order.find((job) => !progress[job.id]) ?? null;
}
