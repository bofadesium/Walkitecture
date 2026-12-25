/** What there is now, what undo goes back to, and what redo brings back. */
export interface History<T> {
  past: readonly T[];
  now: T;
  future: readonly T[];
}

const KEPT = 100;

export const begin = <T>(now: T): History<T> => ({ past: [], now, future: [] });

export function change<T>({ past, now }: History<T>, next: T): History<T> {
  return { past: [...past.slice(1 - KEPT), now], now: next, future: [] };
}

export function undo<T>(history: History<T>): History<T> {
  const { past, now, future } = history;
  return past.length ? { past: past.slice(0, -1), now: past[past.length - 1], future: [now, ...future] } : history;
}

export function redo<T>(history: History<T>): History<T> {
  const { past, now, future } = history;
  return future.length ? { past: [...past, now], now: future[0], future: future.slice(1) } : history;
}
