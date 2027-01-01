import { useEffect, useState } from "react";

/** Phones, upright or on their side: the viewer's panels fold into a menu and a bottom sheet. */
export const COMPACT = "(max-width: 720px), (pointer: coarse) and (max-height: 500px)";
/** A phone on its side: hardly any height, so panels stand beside each other. The style sheets ask for the same. */
export const ON_ITS_SIDE = "(orientation: landscape) and (max-height: 500px)";
/** The main pointer is a finger: touch instructions instead of keyboard and mouse. */
export const TOUCH = "(pointer: coarse)";

/** The device asks for less motion. */
export const CALM = "(prefers-reduced-motion: reduce)";

/** Whether a CSS media query matches, kept up to date. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}
