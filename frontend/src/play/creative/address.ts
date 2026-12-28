import { knownFinishes } from "../../viewer/finishes.ts";
import { type Plan, sceneOf } from "../plans/build.ts";
import { type Build, buildFrom, textOf } from "./saved.ts";

/*
 * A plan can travel in a page's address. In PICO's app (pico-app/) it is drawn in a panel, and PICO Browser, which opens the same
 * page for VR, keeps plans of its own: it can't see that one.
 *
 * Anyone can write an address, and the plan in it is kept like any other. So it has to be one that the view can show, or this page
 * would never open again, and its models come from our own library only.
 */

const MARK = "#plan=";
const OURS = /^\/furniture\/[\w-]+\.glb$/;
const LARGEST = 500; // m from one end to the other

export function addressWith(build: Build, address: string): string {
  const letters = Array.from(new TextEncoder().encode(textOf(build)), (byte) => String.fromCharCode(byte));
  const text = btoa(letters.join("")).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return address.split("#")[0] + MARK + text;
}

/** The plan in an address (its part from "#"), or null. */
export function broughtAlong(hash: string): Build | null {
  if (!hash.startsWith(MARK)) return null;
  try {
    const letters = atob(hash.slice(MARK.length).replaceAll("-", "+").replaceAll("_", "/"));
    const build = buildFrom(new TextDecoder().decode(Uint8Array.from(letters, (letter) => letter.charCodeAt(0))));
    if (!build || !canBeShown(build.plan)) return null;
    return { ...build, key: Date.now(), look: { ...build.look, finishes: knownFinishes(build.look.finishes) } };
  } catch {
    return null; // cut off on the way, or not ours
  }
}

function canBeShown(plan: Plan): boolean {
  const { min, max } = sceneOf(plan).babylon.bounds;
  const sides = max.map((end, i) => end - min[i]);
  const models = [...plan.furniture, ...Object.values(plan.leaves)];
  return sides.every((side) => side > 0 && side < LARGEST) && models.every(({ url }) => OURS.test(url));
}
