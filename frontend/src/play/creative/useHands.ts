import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Aim, crossing, type Viewer } from "../../viewer/engine";
import type { Preview } from "../../viewer/ghost";
import type { MeshMeta } from "../../viewer/types";
import { footprint, type Plan, wallBox } from "../plans/build";
import type { Library } from "../plans/catalogue";
import { checkedZones, sameSwing } from "../plans/doors";
import { openingBox } from "../plans/geometry";
import { useFrames } from "../usePlay";
import { without } from "./edit";
import type { Skill } from "./skills";
import { type Door, doorsOf, type Held, pickUp, placementOf, shownWhile, swingAt, swungOn, take, takeLeaf, thingAt, turned } from "./hands";

const DRAG = 6; // px a press may move and still be a click
/** So far from a door's lines is still on them: pixels, and meters of the plan for the laser of a headset. */
const NEAR = { mouse: 7, touch: 18, laser: 0.2 };
const LOOK_EVERY = 5; // frames between looks at what is under the crosshair

/** What to write next to the pointer. */
export interface Tag {
  text: string | null;
  meters: number | null;
  trouble: string | null;
}

const NOTHING: Tag = { text: null, meters: null, trouble: null };

/** What is under the pointer. */
interface Found {
  id: string;
  aim: Aim;
  /** It is a door, by its swing: that can be changed right there. */
  swing: Door | null;
}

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
  /** They have just done one of the things that people are told about. */
  onSkill(skill: Skill): void;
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
export function useHands({ viewer, plan, library, step, touch, off, commit, onSkill }: Options): Hands {
  const [held, setHeld] = useState<Held | null>(null);
  const [symbol, setSymbol] = useState<string | null>(null);
  const [tag, setTag] = useState<Tag>(NOTHING);
  const tagRef = useRef<HTMLDivElement>(null);
  /** Read by the listeners and the render loop, which outlive a render. */
  const shown = useMemo(() => plan && shownWhile(held, plan), [held, plan]);
  const doors = useMemo(() => (shown ? doorsOf(shown) : []), [shown]);
  const zones = useMemo(() => (shown ? checkedZones(shown) : []), [shown]);
  const now = useRef({ held, symbol, plan, doors, zones, library, step, off, commit, onSkill, hovered: null as string | null });
  useEffect(() => void Object.assign(now.current, { held, symbol, plan, doors, zones, library, step, off, commit, onSkill }));
  const pointer = useRef({ x: 0, y: 0, over: false });
  const press = useRef<{ x: number; y: number; moved: boolean; found: Found | null; draws: boolean; symbol: string | null } | null>(null);
  /** Where a click last changed how a door swings: the next one there changes it again, though its leaf went elsewhere. */
  const swung = useRef<{ door: string; x: number; y: number } | null>(null);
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

  /** What could be picked up or changed under the pointer. Walls only from above: while walking they are what one looks at. */
  const under = useCallback((): Found | null => {
    const at = aim();
    const { plan, doors } = now.current;
    if (!at || !viewer || !plan) return null;
    const { x, y } = pointer.current;
    const meta = document.pointerLockElement ? viewer.pick() : viewer.pick(x, y);
    const near = touch ? NEAR.touch : NEAR.mouse;
    const last = swung.current;
    if (last && (Math.hypot(x - last.x, y - last.y) > near || !doors.some(({ id }) => id === last.door))) swung.current = null;
    const swinging = swung.current?.door ?? swingAt(at, meta, plan, doors, near / viewer.cameras.pixelsPerMeter());
    const id = swinging ?? thingAt(at, meta, plan);
    const wall = plan.walls.some((one) => one.id === id);
    if (!id || (wall && viewer.cameras.mode === "first-person")) return null;
    return { id, aim: at, swing: doors.find((door) => door.id === swinging) ?? null };
  }, [aim, touch, viewer]);

  /** Changes the plan at once; the next click may come before the page has drawn this one. */
  const apply = useCallback((next: Plan) => {
    now.current.plan = next;
    now.current.doors = doorsOf(next);
    now.current.commit(next);
  }, []);

  const swingOn = useCallback(
    (door: Door) => {
      if (!now.current.plan) return;
      apply(swungOn(door, now.current.plan));
      now.current.onSkill("swing");
      viewer?.sounds.door(true);
    },
    [apply, viewer],
  );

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
        apply(placement.plan);
        now.current.onSkill(held.kind === "leaf" ? "swing" : held.from ? "move" : "place");
        if (held.kind === "leaf") viewer.sounds.door(true);
        else viewer.sounds.putDown();
      }
      // With Shift, another one like it.
      const more = again && symbol && library && placement.plan ? take(symbol, placement.plan, library) : null;
      if (more?.kind === "piece" && held.kind === "piece") more.grip = held.grip;
      const next = placement.next ?? more;
      hold(next, next ? symbol : null);
      return true;
    },
    [aim, apply, hold, viewer],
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
    const { held, symbol, plan, doors, hovered, step } = now.current;
    const at = aim();
    if (!plan || !at) return;
    if (held) return hold(turned(held, placementOf(held, at, shownWhile(held, plan), step)), symbol);
    // Nothing in hand: what is pointed at turns where it is.
    const door = doors.find(({ id }) => id === hovered);
    if (door) return swingOn(door);
    const lifted = hovered ? pickUp(hovered, at, plan) : null;
    if (lifted?.kind !== "piece") return;
    const placement = placementOf(turned(lifted), at, shownWhile(lifted, plan), step);
    if (placement?.plan) apply(placement.plan);
    else viewer?.sounds.refuse();
  }, [aim, apply, hold, swingOn, viewer]);

  const remove = useCallback(() => {
    const { held, plan, hovered } = now.current;
    const id = held ? held.from && idOf(held) : hovered;
    hold(null);
    if (!id || !plan) return;
    apply(without(plan, id));
    viewer?.sounds.tick();
  }, [apply, hold, viewer]);

  const drag = useCallback((id: string, event: React.PointerEvent) => {
    if (event.pointerType === "touch" || event.button !== 0) return; // a finger scrolls the template
    press.current = { x: event.clientX, y: event.clientY, moved: false, found: null, draws: false, symbol: id };
  }, []);

  useEffect(() => {
    const canvas = viewer?.engine.getRenderingCanvas();
    if (!viewer || !canvas) return;
    const follow = (event: PointerEvent) => {
      const { left, top } = canvas.getBoundingClientRect();
      // A press that began on the template keeps sending its events there: look what is under it.
      const over = event.target === canvas || (!!press.current?.symbol && document.elementFromPoint(event.clientX, event.clientY) === canvas);
      if (!over && event.pointerType === "touch") return; // a finger on a button: what it holds stays where it last touched the plan
      pointer.current = { x: event.clientX - left, y: event.clientY - top, over };
    };
    const onDown = (event: PointerEvent) => {
      follow(event);
      spent.current = false;
      press.current = null;
      if (event.button !== 0 || !event.isPrimary || now.current.off || viewer.cameras.mode !== "top-down") return;
      const { held, plan } = now.current;
      let found = held ? null : under();
      // A finger on a wall or on a door's swing more likely wants to turn the plan than to move that. A tap still counts.
      if (event.pointerType === "touch" && (found?.swing || plan?.walls.some(({ id }) => id === found?.id))) found = null;
      const draws = held?.kind === "pencil";
      press.current = { x: event.clientX, y: event.clientY, moved: false, found, draws: false, symbol: null };
      if (found || draws) viewer.cameras.holdStill(true);
      // The first corner is where the mouse goes down, so that a wall can also be drawn in one stroke.
      if (draws && !held.start && putDown()) press.current.draws = true;
    };
    const onMove = (event: PointerEvent) => {
      follow(event);
      const pressed = press.current;
      if (!pressed || pressed.moved || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < DRAG) return;
      pressed.moved = true;
      const { plan, symbol } = now.current;
      const { found } = pressed;
      if (pressed.symbol) {
        if (symbol !== pressed.symbol) pick(pressed.symbol);
      } else if (found && plan) hold(found.swing ? takeLeaf(found.swing, plan) : pickUp(found.id, found.aim, plan));
    };
    const onUp = (event: PointerEvent) => {
      const pressed = press.current;
      if (!pressed) return;
      follow(event);
      press.current = null;
      viewer.cameras.holdStill(false);
      spent.current = pressed.moved || pressed.draws;
      if (!pressed.moved || !now.current.held) return;
      if (pressed.found) {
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
      if (found.swing) {
        swingOn(found.swing);
        swung.current = { door: found.id, x: pointer.current.x, y: pointer.current.y };
      } else hold(pickUp(found.id, found.aim, plan));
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
  }, [hold, pick, putDown, swingOn, touch, under, viewer]);

  // In the headset, on the model on the table: the trigger changes how a door swings.
  useEffect(() => {
    if (!viewer) return;
    viewer.xr.modelDoors = {
      at: (ray, mesh) => {
        const { plan, doors } = now.current;
        const spot = crossing(ray, 0);
        const meta = mesh?.metadata as MeshMeta | undefined;
        if (meta?.openingId) return doors.some(({ id }) => id === meta.openingId) ? meta.openingId : null;
        return spot && plan && meta?.kind !== "wall" ? swingAt({ spot, onWalls: spot, above: true }, null, plan, doors, NEAR.laser) : null;
      },
      use: (id) => {
        const door = now.current.doors.find((one) => one.id === id);
        if (door) swingOn(door);
      },
      does: "open a door another way",
    };
    return () => void (viewer.xr.modelDoors = null);
  }, [swingOn, viewer]);

  useEffect(() => viewer?.setBlockedDoors(new Set(doors.flatMap(({ id, hits }) => (hits ? [id] : [])))), [viewer, doors]);

  // Draws what is held where it would go, and marks what could be picked up.
  const frame = useRef(0);
  const seen = useRef({ x: -1, y: -1 });
  useFrames(viewer, true, () => {
    const { held, plan, zones, step, off } = now.current;
    const canvas = viewer!.engine.getRenderingCanvas()!;
    const say = (next: Tag) => setTag((last) => (last.text === next.text && last.meters === next.meters && last.trouble === next.trouble ? last : next));
    const at = off || !plan || viewer!.xr.current ? null : aim();
    if (tagRef.current) {
      const { x, y } = locked() ? { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 } : pointer.current;
      tagRef.current.style.transform = `translate(${Math.round(x + 18)}px, ${Math.round(y + 18)}px)`;
    }
    if (!held) {
      // Those that aren't clear, and the one of the door that is pointed at.
      const shown = off || viewer!.cameras.mode !== "top-down" ? [] : zones.filter(({ id, by }) => by || id === now.current.hovered);
      viewer!.showZones(shown.map(({ strip, by }) => ({ strip, crowded: !!by })));
    }
    if (!at || !plan) {
      if (held) viewer!.showZones([]);
      now.current.hovered = null;
      canvas.style.cursor = "";
      viewer!.ghost.show(null);
      if (!viewer!.xr.current) viewer!.swings.mark(null);
      return say(NOTHING);
    }
    if (held) {
      now.current.hovered = null;
      const placement = placementOf(held, at, shownWhile(held, plan), step);
      viewer!.ghost.show(placement?.preview ?? null);
      viewer!.showZones(placement?.zones ?? []);
      canvas.style.cursor = held.kind === "pencil" ? "crosshair" : "grabbing";
      const swing = placement?.swing;
      viewer!.swings.mark(held.kind === "leaf" ? held.id : null);
      if (held.kind === "leaf" && swing && !sameSwing(swing.way, held.way)) hold({ ...held, way: swing.way });
      const lost = held.kind === "hole" && !placement ? "Point at a wall." : null;
      return say({ text: lost, meters: placement?.meters ?? null, trouble: placement?.trouble ?? hitting(swing) });
    }
    const inTheWay = (door: string | null) => {
      const by = zones.find((zone) => zone.id === door && zone.by)?.by;
      return by ? `${by[0].toUpperCase()}${by.slice(1)} is in the way there.` : null;
    };
    // Finding out what is under the pointer takes longer: only when it moved, or now and then under the crosshair.
    const { x, y } = pointer.current;
    const moved = x !== seen.current.x || y !== seen.current.y;
    if (locked() ? ++frame.current % LOOK_EVERY : !moved) return;
    seen.current = { x, y };
    const walking = viewer!.cameras.mode === "first-person" && !locked();
    const found = touch || walking || press.current ? null : under();
    viewer!.swings.mark(found?.swing?.id ?? null);
    const id = found?.id ?? null;
    if (id === now.current.hovered && !!found?.swing === (canvas.style.cursor === "pointer")) return;
    now.current.hovered = id;
    canvas.style.cursor = found?.swing ? "pointer" : id ? "grab" : "";
    if (found?.swing) {
      viewer!.ghost.show(null);
      return say({ ...NOTHING, text: "Click to open it another way", trouble: hitting(found.swing) ?? inTheWay(found.id) });
    }
    const lifted = id ? pickUp(id, at, plan) : null;
    viewer!.ghost.show(lifted ? marked(lifted, plan) : null);
    say({ ...NOTHING, text: lifted?.name ?? null, trouble: inTheWay(id) });
  });

  // Whatever changed under the pointer: look again.
  useEffect(() => {
    seen.current = { x: -1, y: -1 };
    now.current.hovered = null;
    viewer?.ghost.show(null);
    setTag(NOTHING);
  }, [viewer, plan, held]);

  return { held, symbol, shown, tag, tagRef, pick, drag, turn, remove, putDown, cancel };
}

const hitting = (door: { hits: string | null } | null | undefined) => (door?.hits ? `It hits ${door.hits} there.` : null);

/** The id in the plan of what is held. */
function idOf(held: Held): string | null {
  switch (held.kind) {
    case "piece":
      return held.item.id;
    case "hole":
      return held.hole.id;
    case "wall":
      return held.wall.id;
    case "leaf":
      return held.id;
    case "pencil":
      return null;
  }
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
