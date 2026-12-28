import { payOf, type RoleId } from "./pay.ts";

/*
 * A career runs over all jobs. Every plan starts with 100 points, and whatever is wrong with it costs some. The level says
 * how many have to be left for the plan to pass: a plan that passes is paid, one that doesn't costs a life. Without any
 * lives left the career is over, money and all.
 */

export type LevelId = "easy" | "medium" | "hard";

export interface Level {
  id: LevelId;
  name: string;
  /** The points a plan needs to pass. */
  pass: number;
  lives: number;
}

export const LEVELS: readonly Level[] = [
  { id: "easy", name: "Easy", pass: 60, lives: 5 },
  { id: "medium", name: "Medium", pass: 75, lives: 4 },
  { id: "hard", name: "Hard", pass: 90, lives: 3 },
];

export const FULL = 100;

/** Something that is wrong with a plan, in red, and the points it costs. */
export interface Correction {
  text: string;
  cost: number;
}

export type Stamp = "approved" | "returned";

/** How a job that was paid went. */
export interface Paid {
  dollars: number;
  points: number;
  stamp: Stamp;
}

export interface Career {
  level: LevelId;
  /** Lives left. */
  lives: number;
  /** The jobs that passed, by id. */
  paid: Readonly<Record<string, Paid>>;
}

/** What comes of a finished job. */
export type Outcome =
  | { kind: "paid"; dollars: number }
  /** A life is gone. */
  | { kind: "failed" }
  /** It was paid before, so nothing was at stake. */
  | { kind: "practice" };

export function newCareer(level: LevelId): Career {
  return { level, lives: levelOf(level).lives, paid: {} };
}

export function levelOf(id: LevelId): Level {
  return LEVELS.find((level) => level.id === id)!;
}

/** Whether there is a career, and lives to go on with. */
export function isOn(career: Career | null): career is Career {
  return !!career && career.lives > 0;
}

export function pointsOf(corrections: readonly Correction[]): number {
  return Math.max(0, corrections.reduce((points, { cost }) => points - cost, FULL));
}

export function passes(points: number, level: LevelId): boolean {
  return points >= levelOf(level).pass;
}

export function earned({ paid }: Career): number {
  return Object.values(paid).reduce((sum, { dollars }) => sum + dollars, 0);
}

/** Hands in a finished job: money for a plan that passes, a life for one that doesn't. */
export function settle(career: Career, job: { id: string; role: RoleId }, corrections: readonly Correction[], stamp: Stamp): { career: Career; outcome: Outcome } {
  if (!isOn(career) || career.paid[job.id]) return { career, outcome: { kind: "practice" } };
  const points = pointsOf(corrections);
  if (!passes(points, career.level)) return { career: { ...career, lives: career.lives - 1 }, outcome: { kind: "failed" } };
  const dollars = payOf(job.role);
  return { career: { ...career, paid: { ...career.paid, [job.id]: { dollars, points, stamp } } }, outcome: { kind: "paid", dollars } };
}
