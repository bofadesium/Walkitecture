import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Viewer } from "../viewer/engine";
import { loadFixture } from "../viewer/fixtures";
import type { Point } from "../viewer/roomSizes";
import type { SceneResponse } from "../viewer/types";
import type { Floor } from "./floor";
import { type Destination, lengthOf, Walkways } from "./paths";
import type { Track } from "./track";

const PAUSED = 1; // s without a frame: the tab was in the background, so that time doesn't count
const GUIDE_EVERY = 250; // ms
const DOORSTEP = 1.3; // m from the middle of a door to a spot in front of it

/** One of the sample plans, by name. */
export function useSample(name: string): { scene: SceneResponse | null; error: string | null } {
  const [loaded, setLoaded] = useState<{ name: string; scene: SceneResponse | null; error: string | null }>();
  useEffect(() => {
    let alive = true;
    loadFixture(name).then(
      (scene) => alive && setLoaded({ name, scene, error: null }),
      (error: Error) => alive && setLoaded({ name, scene: null, error: error.message }),
    );
    return () => void (alive = false);
  }, [name]);
  return loaded?.name === name ? loaded : { scene: null, error: null };
}

/** Calls `step` after every frame of the view while `on`, with the seconds since the last one. */
export function useFrames(viewer: Viewer | null, on: boolean, step: (seconds: number) => void): void {
  const latest = useRef(step);
  useEffect(() => void (latest.current = step));
  useEffect(() => {
    if (!viewer || !on) return;
    let last = performance.now();
    const observer = viewer.scene.onAfterRenderObservable.add(() => {
      const now = performance.now();
      const seconds = (now - last) / 1000;
      last = now;
      latest.current(seconds > PAUSED ? 0 : seconds);
    });
    return () => void viewer.scene.onAfterRenderObservable.remove(observer);
  }, [viewer, on]);
}

/** Follows the person through the plan while `on`, and calls `moved` after every step. */
export function useTrack(viewer: Viewer | null, track: Track | null, on: boolean, moved: (track: Track) => void): void {
  useFrames(viewer, on && !!track, (seconds) => {
    track!.step(viewer!.standing, seconds);
    moved(track!);
  });
}

/** Where the walker can go, around the yard's trees too. */
export function walkwaysOf(viewer: Viewer, scene: SceneResponse): Walkways {
  const trees = viewer.surroundings.trees.map(({ x, z, size }) => ({ x, z, length: size, thickness: size, angle: 0 }));
  return new Walkways(scene.babylon, trees);
}

/** Lays dots on the floor from the person to the nearest of `goals` while `on`. */
export function useGuide(viewer: Viewer | null, scene: SceneResponse | null, goals: Point[], on: boolean): void {
  // Worked out the first time someone asks for the way: a tenth of a second on a big plan.
  const ways = useRef<{ scene: SceneResponse; ways: Walkways } | null>(null);
  const key = JSON.stringify(goals);
  useEffect(() => {
    if (!viewer || !scene || !on) return;
    if (ways.current?.scene !== scene) ways.current = { scene, ways: walkwaysOf(viewer, scene) };
    const destinations = (JSON.parse(key) as Point[]).map((goal) => ways.current!.ways.toward(goal)).filter((way): way is Destination => !!way);
    const show = () => {
      const at = viewer.standing;
      if (!at) return viewer.trail.show(null);
      const routes = destinations.map((way) => way.from([at.x, at.z])).filter((route): route is Point[] => !!route);
      viewer.trail.show(routes.length ? routes.reduce((a, b) => (lengthOf(b) < lengthOf(a) ? b : a)) : null);
    };
    show();
    const timer = window.setInterval(show, GUIDE_EVERY);
    return () => {
      window.clearInterval(timer);
      viewer.trail.show(null);
    };
  }, [viewer, scene, key, on]);
}

/** The spots right outside the building's doors. */
export function doorsteps(floor: Floor): Point[] {
  return floor.openings.flatMap(({ type, strip: { x, z, angle, length } }) => {
    if (type !== "door" || length < 0.6) return [];
    const [nx, nz] = [-Math.sin(angle) * DOORSTEP, Math.cos(angle) * DOORSTEP];
    const [a, b]: Point[] = [[x + nx, z + nz], [x - nx, z - nz]];
    const [outA, outB] = [floor.isOutside(...a), floor.isOutside(...b)];
    return outA === outB ? [] : [outA ? a : b];
  });
}

/** Takes and gives back the mouse: looking around needs it, answering needs it free. */
export function useMouse(viewer: Viewer | null, touch: boolean): { take(): void; free(): void } {
  const wanted = useRef(false);
  useEffect(() => {
    const canvas = viewer?.engine.getRenderingCanvas();
    // The browser gives the mouse a moment after it was asked for: by then it may have to be free again.
    const onChange = () => {
      if (document.pointerLockElement && !wanted.current) document.exitPointerLock();
    };
    const onPress = () => void (wanted.current = true); // the view may take it on a click
    document.addEventListener("pointerlockchange", onChange);
    canvas?.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("pointerlockchange", onChange);
      canvas?.removeEventListener("pointerdown", onPress);
    };
  }, [viewer]);
  const take = useCallback(() => {
    wanted.current = true;
    const canvas = viewer?.engine.getRenderingCanvas();
    if (!canvas) return;
    canvas.focus({ preventScroll: true }); // the walking keys go to the view
    if (!touch && viewer!.cameras.mode === "first-person" && !viewer!.xr.current) {
      // Refused right after Esc: a click on the view takes it then.
      Promise.resolve(canvas.requestPointerLock()).catch(() => {});
    }
  }, [viewer, touch]);
  const free = useCallback(() => {
    wanted.current = false;
    if (document.pointerLockElement) document.exitPointerLock();
  }, []);
  return useMemo(() => ({ take, free }), [take, free]);
}

/** Calls `on[code]` for keys pressed anywhere but in a text field. */
export function useKeys(on: Record<string, (() => void) | undefined | false>): void {
  const latest = useRef(on);
  useEffect(() => void (latest.current = on));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target?.tagName === "SELECT" || (target?.tagName === "INPUT" && (target as HTMLInputElement).type !== "range");
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || typing || target?.isContentEditable) return;
      const act = latest.current[event.code];
      if (!act) return;
      // Enter and Space already press the button that has the focus.
      if ((event.code === "Enter" || event.code === "Space") && target?.closest("button, a, select")) return;
      event.preventDefault();
      act();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
