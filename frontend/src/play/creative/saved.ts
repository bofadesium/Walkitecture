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

const write = ({ plan, look }: Build) => JSON.stringify({ version: VERSION, plan, look });

function read(text: string | null): Build | null {
  const kept = JSON.parse(text ?? "null") as (Build & { version: number }) | null;
  if (kept?.version !== VERSION || !Array.isArray(kept.plan?.walls) || !Array.isArray(kept.plan.furniture) || !kept.look) return null;
  return { key: 0, plan: kept.plan, look: kept.look };
}

/** The plan this browser was last building, or null. */
export function loadBuild(client?: string): Build | null {
  try {
    return read(localStorage.getItem(keyOf(client)));
  } catch {
    return null; // private mode, or not ours
  }
}

export function saveBuild(build: Build, client?: string): void {
  try {
    localStorage.setItem(keyOf(client), write(build));
  } catch {
    // private mode or full: the plan lives as long as the page
  }
}

/** Whether there is a plan of their own to go on with. */
export function hasBuild(): boolean {
  return loadBuild() !== null;
}

/*
 * A plan can travel in a page's address. In PICO's app (pico-app/) it is drawn in a panel, and PICO Browser, which opens the same
 * page for VR, keeps plans of its own: it can't see that one.
 */

const MARK = "#plan=";
/** Anyone can write an address, so furniture comes from our own library only. */
const OURS = /^\/furniture\/[\w-]+\.glb$/;

export function addressWith(build: Build, address: string): string {
  const letters = Array.from(new TextEncoder().encode(write(build)), (byte) => String.fromCharCode(byte));
  const text = btoa(letters.join("")).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return address.split("#")[0] + MARK + text;
}

/** The plan in an address (its part from "#"), or null. */
export function broughtAlong(hash: string): Build | null {
  if (!hash.startsWith(MARK)) return null;
  try {
    const letters = atob(hash.slice(MARK.length).replaceAll("-", "+").replaceAll("_", "/"));
    const build = read(new TextDecoder().decode(Uint8Array.from(letters, (letter) => letter.charCodeAt(0))));
    return build?.plan.furniture.every(({ url }) => OURS.test(url)) ? { ...build, key: Date.now() } : null;
  } catch {
    return null; // cut off on the way, or not ours
  }
}
