import { useCallback, useEffect, useRef, useState } from "react";
import type { Aim, Viewer } from "../../viewer/engine";
import type { Preview } from "../../viewer/ghost";
import { footprint, type Plan, wallBox } from "../plans/build";
import type { Library } from "../plans/catalogue";
import { useFrames } from "../usePlay";
import { without } from "./edit";
import { openingBox } from "./fit";
import { type Held, pickUp, placementOf, shownWhile, take, thingAt, turned } from "./hands";

const DRAG = 6; // px a press may move and still be a click
const LOOK_EVERY = 5; // frames between looks at what is under the crosshair

/** What to write next to the pointer. */
export interface Tag {
  text: string | null;
  meters: number | null;
  trouble: string | null;
}

const NOTHING: Tag = { text: null, meters: null, trouble: null };

interface Options {
  viewer: Viewer | null;
  /** The plan as it was last put down; null while there is none. */
  plan: Plan | null;
  library: Library | null;
  /** The grid for walls (m). */
  step: number;
  touch: boolean;
  /** Nothing can be held for now (a sheet or a headset is in the way). */
  off: boolean;
  commit(plan: Plan): void;
}

export interface Hands {
  held: Held | null;
  /** The template symbol that is held, by its id. */
  symbol: string | null;
  /** The plan as it looks while something is held: without that. */
  shown: Plan | null;
  tag: Tag;
  /** Follows the pointer. */
  tagRef: React.RefObject<HTMLDivElement | null>;
  /** Picks a symbol from the template; the one that is held already is put back. */
  pick(symbol: string): void;
  /** For a symbol that is dragged off the template. */
  drag(symbol: string, event: React.PointerEvent): void;
  turn(): void;
  remove(): void;
  putDown(): void;
  cancel(): void;
}

/**
 * The hands of whoever builds: a click picks something up and the next one puts it down, or it is dragged there in one
 * go; from above with the pointer, and walking with the pointer or the crosshair. A finger taps instead.
 */
export function useHands({ viewer, plan, library, step, touch, off, commit }: Options): Hands {
  const [held, setHeld] = useState<Held | null>(null);
  const [symbol, setSymbol] = useState<string | null>(null);
  const [tag, setTag] = useState<Tag>(NOTHING);
  const tagRef = useRef<HTMLDivElement>(null);
  /** Read by the listeners and the render loop, which outlive a render. */
  const now = useRef({ held, symbol, plan, library, step, off, commit, hovered: null as string | null });
  useEffect(() => void Object.assign(now.current, { held, symbol, plan, library, step, off, commit }));
  const pointer = useRef({ x: 0, y: 0, over: false });
  const press = useRef<{ x: number; y: number; moved: boolean; thing: string | null; aim: Aim | null; draws: boolean; symbol: string | null } | null>(null);
  /** The click after a drag, or after a press that was already acted on, isn't one of its own. */
  const spent = useRef(false);

  const hold = useCallback((next: Held | null, nextSymbol: string | null = null) => {
    now.current.held = next;
    now.current.symbol = nextSymbol;
    setHeld(next);
    setSymbol(nextSymbol);
  }, []);

  const locked = () => !!viewer && document.pointerLockElement === viewer.engine.getRenderingCanvas();
  const aim = useCallback((): Aim | null => {
    if (!viewer) return null;
    if (document.pointerLockElement === viewer.engine.getRenderingCanvas()) return viewer.aim();
    return pointer.current.over ? viewer.aim(pointer.current.x, pointer.current.y) : null;
  }, [viewer]);

  /** What could be picked up under the pointer. Walls only from above: while walking they are what one looks at. */
  const under = useCallback((): { id: string; aim: Aim } | null => {
    const at = aim();
    if (!at || !viewer || !now.current.plan) return null;
    const { x, y } = pointer.current;
    const meta = document.pointerLockElement ? viewer.pick() : viewer.pick(x, y);
    const id = thingAt(at, meta, now.current.plan);
    const wall = now.current.plan.walls.some((one) => one.id === id);
    return id && !(wall && viewer.cameras.mode === "first-person") ? { id, aim: at } : null;
  }, [aim, viewer]);

  const putDown = useCallback(
    (again = false): boolean => {
      const { held, plan, library, step, symbol } = now.current;
      const at = aim();
      if (!held || !plan || !at || !viewer) return false;
      const placement = placementOf(held, at, shownWhile(held, plan), step);
      if (!placement || placement.trouble) {
        viewer.sounds.refuse();
        return false;
      }
      const same = held.kind === "piece" && held.from && JSON.stringify(place(held.item)) === JSON.stringify(place(placement.preview.item!));
      if (placement.plan && !same) {
        now.current.plan = placement.plan; // the next click may come before the page has drawn this one
        now.current.commit(placement.plan);
        viewer.sounds.putDown();
      }
      // With Shift, another one like it.
      const more = again && symbol && library && placement.plan ? take(symbol, placement.plan, library) : null;
      if (more?.kind === "piece" && held.kind === "piece") more.grip = held.grip;
      const next = placement.next ?? more;
      hold(next, next ? symbol : null);
      return true;
    },
    [aim, hold, viewer],
  );

  const cancel = useCallback(() => {
    const { held, symbol } = now.current;
    if (held?.kind === "pencil" && held.start) hold({ ...held, start: null }, symbol);
    else hold(null);
  }, [hold]);

  const pick = useCallback(
    (id: string) => {
      const { plan, library, symbol } = now.current;
      if (symbol === id) return hold(null);
      const next = plan && library && take(id, plan, library);
      if (!next) return;
      if (touch && viewer) {
        // There is no pointer to follow: it waits in the middle of the view for a tap.
        const { clientWidth, clientHeight } = viewer.engine.getRenderingCanvas()!;
        pointer.current = { x: clientWidth / 2, y: clientHeight * 0.42, over: next.kind !== "pencil" };
      }
      hold(next, id);
    },
    [hold, touch, viewer],
  );

  const turn = useCallback(() => {
    const { held, symbol, plan, hovered, step } = now.current;
    if (held) return hold(turned(held), symbol);
    // Nothing in hand: the piece that is pointed at turns where it stands.
    const at = aim();
    const lifted = hovered && plan && at ? pickUp(hovered, at, plan) : null;
    if (lifted?.kind !== "piece" || !plan || !at) return;
    const placement = placementOf(turned(lifted), at, shownWhile(lifted, plan), step);
    if (placement?.plan) commit(placement.plan);
    else viewer?.sounds.refuse();
  }, [aim, commit, hold, viewer]);

  const remove = useCallback(() => {
    const { held, plan, hovered } = now.current;
    const id = held ? (held.from ? (held.kind === "piece" ? held.item.id : held.kind === "hole" ? held.hole.id : held.wall.id) : null) : hovered;
    hold(null);
    if (!id || !plan) return;
    commit(without(plan, id));
    viewer?.sounds.tick();
  }, [commit, hold, viewer]);

  const drag = useCallback((id: string, event: React.PointerEvent) => {
    if (event.pointerType === "touch" || event.button !== 0) return; // a finger scrolls the template
    press.current = { x: event.clientX, y: event.clientY, moved: false, thing: null, aim: null, draws: false, symbol: id };
  }, []);

  useEffect(() => {
    const canvas = viewer?.engine.getRenderingCanvas();
    if (!viewer || !canvas) return;
    const follow = (event: PointerEvent) => {
      const { left, top } = canvas.getBoundingClientRect();
      // A press that began on the template keeps sending its events there: look what is under it.
      const over = event.target === canvas || (!!press.current?.symbol && document.elementFromPoint(event.clientX, event.clientY) === canvas);
      pointer.current = { x: event.clientX - left, y: event.clientY - top, over };
    };
    const onDown = (event: PointerEvent) => {
      follow(event);
      spent.current = false;
      press.current = null;
      if (event.button !== 0 || !event.isPrimary || now.current.off || viewer.cameras.mode !== "top-down") return;
      const { held } = now.current;
      const found = held ? null : under();
      // A finger on a wall more likely wants to turn the plan than to move the wall.
      const wall = !!found && !!now.current.plan?.walls.some(({ id }) => id === found.id);
      const thing = found && !(wall && event.pointerType === "touch") ? found : null;
      const draws = held?.kind === "pencil";
      press.current = { x: event.clientX, y: event.clientY, moved: false, thing: thing?.id ?? null, aim: thing?.aim ?? null, draws: false, symbol: null };
      if (thing || draws) viewer.cameras.holdStill(true);
      // The first corner is where the mouse goes down, so that a wall can also be drawn in one stroke.
      if (draws && !held.start && putDown()) press.current.draws = true;
    };
    const onMove = (event: PointerEvent) => {
      follow(event);
      const pressed = press.current;
      if (!pressed || pressed.moved || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < DRAG) return;
      pressed.moved = true;
      const { plan, symbol } = now.current;
      if (pressed.symbol) {
        if (symbol !== pressed.symbol) pick(pressed.symbol);
      } else if (pressed.thing && pressed.aim && plan) hold(pickUp(pressed.thing, pressed.aim, plan));
    };
    const onUp = (event: PointerEvent) => {
      const pressed = press.current;
      if (!pressed) return;
      follow(event);
      press.current = null;
      viewer.cameras.holdStill(false);
      spent.current = pressed.moved || pressed.draws;
      if (!pressed.moved || !now.current.held) return;
      if (pressed.thing) {
        if (!putDown()) hold(null); // back to where it was
      } else if (pressed.draws || (pressed.symbol && pointer.current.over)) putDown();
    };
    const onClick = (event: MouseEvent) => {
      if (now.current.off || viewer.xr.current) return;
      const { held, plan } = now.current;
      if (spent.current) {
        spent.current = false;
        event.stopPropagation();
        return;
      }
      if (held) {
        event.stopPropagation(); // a click that builds doesn't take the mouse
        putDown(event.shiftKey);
        return;
      }
      // While walking, a click takes the mouse to look around; from then on it picks things up.
      const picks = viewer.cameras.mode === "top-down" || touch || document.pointerLockElement === canvas;
      const found = picks ? under() : null;
      if (!found || !plan) return;
      event.stopPropagation();
      hold(pickUp(found.id, found.aim, plan));
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("click", onClick);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("click", onClick);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      viewer.ghost.show(null);
    };
  }, [hold, pick, putDown, touch, under, viewer]);

  // Draws what is held where it would go, and marks what could be picked up.
  const frame = useRef(0);
  const seen = useRef({ x: -1, y: -1 });
  useFrames(viewer, true, () => {
    const { held, plan, step, off } = now.current;
    const canvas = viewer!.engine.getRenderingCanvas()!;
    const say = (next: Tag) => setTag((last) => (last.text === next.text && last.meters === next.meters && last.trouble === next.trouble ? last : next));
    const at = off || !plan || viewer!.xr.current ? null : aim();
    if (tagRef.current) {
      const { x, y } = locked() ? { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 } : pointer.current;
      tagRef.current.style.transform = `translate(${Math.round(x + 18)}px, ${Math.round(y + 18)}px)`;
    }
    if (!at || !plan) {
      now.current.hovered = null;
      canvas.style.cursor = "";
      viewer!.ghost.show(null);
      return say(NOTHING);
    }
    if (held) {
      now.current.hovered = null;
      const placement = placementOf(held, at, shownWhile(held, plan), step);
      viewer!.ghost.show(placement?.preview ?? null);
      canvas.style.cursor = held.kind === "pencil" ? "crosshair" : "grabbing";
      const lost = held.kind === "hole" && !placement ? "Point at a wall." : null;
      return say({ text: lost, meters: placement?.meters ?? null, trouble: placement?.trouble ?? null });
    }
    // Finding out what is under the pointer takes longer: only when it moved, or now and then under the crosshair.
    const { x, y } = pointer.current;
    const moved = x !== seen.current.x || y !== seen.current.y;
    if (locked() ? ++frame.current % LOOK_EVERY : !moved) return;
    seen.current = { x, y };
    const walking = viewer!.cameras.mode === "first-person" && !locked();
    const id = touch || walking || press.current ? null : (under()?.id ?? null);
    if (id === now.current.hovered) return;
    now.current.hovered = id;
    canvas.style.cursor = id ? "grab" : "";
    const lifted = id ? pickUp(id, at, plan) : null;
    viewer!.ghost.show(lifted ? marked(lifted, plan) : null);
    say({ ...NOTHING, text: lifted?.name ?? null });
  });

  // Whatever changed under the pointer: look again.
  useEffect(() => {
    seen.current = { x: -1, y: -1 };
    now.current.hovered = null;
    viewer?.ghost.show(null);
    setTag(NOTHING);
  }, [viewer, plan, held]);

  return { held, symbol, shown: plan && shownWhile(held, plan), tag, tagRef, pick, drag, turn, remove, putDown, cancel };
}

const place = ({ footprintCenter, facing }: { footprintCenter: number[]; facing: number[] }) => [...footprintCenter, ...facing].map((v) => Math.round(v * 1000));

/** Marks something that could be picked up. */
function marked(thing: Held, plan: Plan): Preview | null {
  if (thing.kind === "piece") return { outline: footprint(thing.item), ok: true };
  if (thing.kind === "hole") {
    for (const wall of plan.walls) {
      const opening = wall.openings.find(({ id }) => id === thing.hole.id);
      if (!opening) continue;
      const strip = openingBox(wall, opening);
      return { block: { strip: { ...strip, thickness: strip.thickness + 0.06 }, from: opening.sillHeight, to: opening.sillHeight + opening.height }, ok: true };
    }
  }
  if (thing.kind !== "wall") return null;
  const strip = wallBox(thing.wall);
  return { block: { strip: { ...strip, thickness: strip.thickness + 0.02 }, from: thing.wall.height - 0.02, to: thing.wall.height + 0.02 }, ok: true };
}
