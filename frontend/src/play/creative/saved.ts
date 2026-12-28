import type { Look } from "../../viewer/engine";
import type { Plan } from "../plans/build";

/** What creative mode keeps: a plan with its looks. */
export interface Build {
  /** Changes when another plan is begun, so that the view starts over too. */
  key: number;
  plan: Plan;
  look: Look;
}

const VERSION = 1;
/** The person's own plan, or the one for a client. */
const keyOf = (client?: string) => (client ? `walkitecture.build.${client}` : "walkitecture.build");

export const textOf = ({ plan, look }: Build) => JSON.stringify({ version: VERSION, plan, look });

export function buildFrom(text: string | null): Build | null {
  const kept = JSON.parse(text ?? "null") as (Build & { version: number }) | null;
  if (kept?.version !== VERSION || !Array.isArray(kept.plan?.walls) || !Array.isArray(kept.plan.furniture) || !kept.look) return null;
  return { key: 0, plan: kept.plan, look: kept.look };
}

/** The plan this browser was last building, or null. */
export function loadBuild(client?: string): Build | null {
  try {
    return buildFrom(localStorage.getItem(keyOf(client)));
  } catch {
    return null; // private mode, or not ours
  }
}

export function saveBuild(build: Build, client?: string): void {
  try {
    localStorage.setItem(keyOf(client), textOf(build));
  } catch {
    // private mode or full: the plan lives as long as the page
  }
}

/** Whether there is a plan of their own to go on with. */
export function hasBuild(): boolean {
  return loadBuild() !== null;
}
