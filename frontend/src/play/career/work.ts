import { CLIENTS } from "../creative/clients.ts";
import type { Mode } from "../pages";
import { JOBS } from "../story/jobs.ts";
import type { Career } from "./career.ts";
import type { RoleId } from "./pay.ts";

/** A job that pays: a plan to walk and judge in story mode, or one to draw in creative mode. */
export interface Work {
  id: string;
  title: string;
  /** Whose work it is. Their starting salary decides what it pays. */
  role: RoleId;
  mode: Mode;
  /** The page it is done on. */
  to: string;
}

/** All paid work, in the order it is offered. Walking plans and signing them off is what a building inspector does. */
export const WORK: readonly Work[] = [
  ...JOBS.map(({ id, title }): Work => ({ id, title, role: "inspector", mode: "story", to: `/play/story/${id}` })),
  ...CLIENTS.map(({ id, title, role }): Work => ({ id, title, role, mode: "creative", to: `/play/creative?for=${id}` })),
];

export function workById(id: string): Work {
  return WORK.find((work) => work.id === id)!;
}

/** The next job that hasn't been paid yet, looking on from `after`; null when all of them have. */
export function nextUnpaid(career: Career | null, work = WORK, after?: Work): Work | null {
  const past = after ? work.indexOf(after) + 1 : 0;
  return [...work.slice(past), ...work.slice(0, past)].find(({ id }) => !career?.paid[id] && id !== after?.id) ?? null;
}
