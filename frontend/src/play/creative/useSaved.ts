import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import { addressWith, broughtAlong } from "./address";
import { begin, change, type History } from "./history";
import { type Build, loadBuild, saveBuild } from "./saved";

declare global {
  interface Window {
    /** For PICO's app: the address that opens what this page shows in PICO Browser (pico-app, HomePage.kt). */
    addressForHeadset?: () => string;
  }
}

const SAVE_AFTER = 400; // ms

/** A plan that came along in the address goes on top of the one from here, so that undo leads back to it. */
const onTop = (here: History<Build> | null, brought: Build | null) => {
  if (!brought) return here;
  return here ? change(here, brought) : begin(brought);
};

/** The plan that is being built, with what undo goes back to: it goes on where this browser left off, and is kept as it changes. */
export function useSaved(client?: string): [History<Build> | null, Dispatch<SetStateAction<History<Build> | null>>] {
  const [builds, setBuilds] = useState(() => {
    const saved = loadBuild(client);
    return onTop(saved && begin(saved), broughtAlong(window.location.hash));
  });
  const now = builds?.now ?? null;
  /** Saves the last change, until that has happened. */
  const unsaved = useRef<(() => void) | null>(null);

  // Once a plan has come along, the address lets go of it: a reload goes on with the plan as it is by then.
  useEffect(() => {
    const letGo = () => {
      const { hash, pathname, search } = window.location;
      if (hash) window.history.replaceState(window.history.state, "", pathname + search);
    };
    // PICO Browser may have this page open already, and then only the address changes.
    const arrive = () => {
      const brought = broughtAlong(window.location.hash);
      setBuilds((here) => onTop(here, brought));
      letGo();
    };
    letGo();
    window.addEventListener("hashchange", arrive);
    return () => window.removeEventListener("hashchange", arrive);
  }, []);

  useEffect(() => {
    if (!now) return;
    window.addressForHeadset = () => addressWith(now, window.location.href);
    unsaved.current = () => {
      unsaved.current = null;
      saveBuild(now, client);
    };
    const timer = window.setTimeout(() => unsaved.current?.(), SAVE_AFTER);
    return () => {
      window.clearTimeout(timer);
      delete window.addressForHeadset;
    };
  }, [now, client]);

  // Whoever leaves right after a change doesn't lose it.
  useEffect(() => {
    const save = () => unsaved.current?.();
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [client]);

  return [builds, setBuilds];
}
