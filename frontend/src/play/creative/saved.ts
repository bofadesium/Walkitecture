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

/** The plan this browser was last building, or null. */
export function loadBuild(client?: string): Build | null {
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(client)) ?? "null") as (Build & { version: number }) | null;
    if (saved?.version !== VERSION || !Array.isArray(saved.plan?.walls) || !Array.isArray(saved.plan.furniture) || !saved.look) return null;
    return { key: 0, plan: saved.plan, look: saved.look };
  } catch {
    return null; // private mode, or not ours
  }
}

export function saveBuild({ plan, look }: Build, client?: string): void {
  try {
    localStorage.setItem(keyOf(client), JSON.stringify({ version: VERSION, plan, look }));
  } catch {
    // private mode or full: the plan lives as long as the page
  }
}

/** Whether there is a plan of their own to go on with. */
export function hasBuild(): boolean {
  return loadBuild() !== null;
}
