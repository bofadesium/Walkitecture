import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { usePageTitle } from "../../pageTitle";
import type { Viewer } from "../../viewer/engine";
import { sizeLines } from "../../viewer/load/labels";
import type { RoomSize } from "../../viewer/roomSizes";
import type { SceneResponse } from "../../viewer/types";
import { useUnits } from "../../viewer/units";
import { CALM, TOUCH, useMediaQuery } from "../../viewer/useMediaQuery";
import ViewerPage, { type ViewControls } from "../../viewer/ViewerPage";
import { Floor } from "../floor";
import { sceneOf } from "../plans/build";
import { nameRooms } from "../plans/rooms";
import PlanMap, { MARGIN } from "../PlanMap";
import "../play.css";
import PlayTools from "../PlayTools";
import { Track } from "../track";
import { useFrames, useKeys, useMouse, walkwaysOf } from "../usePlay";
import "./demo.css";
import { type Preset, presetsNow } from "./presets";
import { planTour, type Shot, type Tour } from "./tour";
import { CHANGES, saidAt, SECONDS, type Stand, turntable } from "./turntable";

const CARD = 2400; // ms that a plan is shown on paper before the tour of it begins
const COVERED = 400; // ms until the paper covers the last plan (demo.css)
const LOADING = 9000; // ms after which it begins even if some picture is still missing
const LONGEST_FRAME = 0.1; // s: a slow frame doesn't make the tour jump
const AFTERWARDS = 0.8; // s between a tour's end and the next plan
const IDLE = 3500; // ms without a move of the mouse until the buttons make room for the view
const LENS = 0.5; // radians: a model is looked at from a little farther away

/** A preset's plan, ready to be shown. */
interface Shown {
  id: string;
  round: number;
  scene: SceneResponse;
  rooms: RoomSize[];
  floor: Floor;
  track: Track;
}

interface Reel {
  tour: Tour | null;
  /** How the model on the turntable stands, and how many times larger it is than its drawing. */
  stand: Stand;
  flat?: number;
  at: number;
  seen: Set<string>;
}

/** On paper, on tour, or in the hands of whoever wanted to walk it themselves. */
type Phase = "paper" | "tour" | "own";

/** `/play/demo/:preset?`: sit back and watch one plan after the other. */
export default function DemoPage() {
  usePageTitle("Demo mode");
  const { preset: wanted } = useParams();
  const navigate = useNavigate();
  const presets = useMemo(presetsNow, []);
  const preset = presets.find(({ id }) => id === wanted) ?? presets[0];
  const [round, setRound] = useState(0); // counts the presets shown, so that the same one can begin again
  const units = useUnits();
  const touch = useMediaQuery(TOUCH);
  const calm = useMediaQuery(CALM);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mouse = useMouse(viewer, touch);

  const [loaded, setLoaded] = useState<Shown | null>(null);
  const shown = loaded?.id === preset.id && loaded.round === round ? loaded : null;
  useEffect(() => {
    let alive = true;
    setError(null);
    const covered = new Promise((done) => window.setTimeout(done, COVERED));
    Promise.all([preset.load(), covered]).then(
      ([plan]) => {
        if (!alive) return;
        const { scene, rooms } = nameRooms(sceneOf(plan));
        const floor = new Floor(scene, rooms);
        setLoaded({ id: preset.id, round, scene, rooms, floor, track: new Track(floor) });
      },
      () => alive && setError("This plan didn't load. Check your connection, or pick another one."),
    );
    return () => void (alive = false);
  }, [preset, round]);

  const [state, setState] = useState<{ of: Shown | null; phase: Phase }>({ of: null, phase: "paper" });
  const phase = shown && state.of === shown ? state.phase : "paper";
  const [paused, setPaused] = useState(calm);
  const turning = preset.shown === "turntable";

  const show = (next: Preset) => {
    setRound((count) => count + 1);
    navigate(`/play/demo/${next.id}`, { replace: true });
  };
  const showNext = () => show(presets[(presets.indexOf(preset) + 1) % presets.length]);

  const drawing = useRef<HTMLDivElement>(null);
  /** What is playing: the tour or the turntable, how far it is, and the rooms that were shown in an earlier part of it. */
  const reel = useRef<Reel>({ tour: null, stand: turntable(0), at: 0, seen: new Set() });

  // The next plan gets ready behind its drawing.
  useEffect(() => {
    if (!viewer || !shown || phase !== "paper") return;
    let alive = true;
    const began = performance.now();
    viewer.driven = true;
    viewer.cameras.turning = turning;
    viewer.setFinishes(turning ? CHANGES[0].finishes : preset.look.finishes);
    if (turning) viewer.loadFinishes();
    if (viewer.surroundings.id !== preset.look.surroundings) viewer.setSurroundings(preset.look.surroundings);
    viewer.setMode(turning ? "top-down" : "first-person");
    const begin = async () => {
      const eye = viewer.cameras.eyeHeight(shown.scene.babylon);
      const above = calm ? undefined : overDrawing(viewer, shown, drawing.current!);
      const tour = turning ? null : await planTour(shown.scene, shown.floor, walkwaysOf(viewer, shown.scene), { eye, above }, nextFrame);
      if (!alive) return;
      reel.current = { tour, stand: turntable(0), at: 0, seen: new Set() };
      if (tour) stage(viewer, tour, 0);
      else layDown(viewer, reel.current, shown, drawing.current!);
      const ready = () => viewer.scene.isReady() && (turning || !!viewer.surroundings.shown);
      for (;;) {
        await nextFrame();
        const waited = performance.now() - began;
        if (!alive || (waited > CARD && (ready() || waited > LOADING))) break;
      }
      if (alive) setState({ of: shown, phase: "tour" });
    };
    void begin();
    return () => void (alive = false);
  }, [viewer, shown, phase, preset, turning, calm]);

  const [here, setHere] = useState<string | null>(null); // the room they are in, or the last one they were in
  const [change, setChange] = useState(0);
  const [landed, setLanded] = useState(false);
  const playing = phase === "tour" && !paused;
  useFrames(viewer, playing, (passed) => {
    const { current } = reel;
    const seconds = Math.min(passed, LONGEST_FRAME);
    current.at += seconds;
    if (!current.tour) {
      setChange(turn(viewer!, current));
      if (current.at > SECONDS) showNext();
      return;
    }
    const { tour, at } = current;
    const shot = stage(viewer!, tour, at);
    const open = tour.openDoors(at);
    for (const { id, leaf } of shown!.floor.openings) if (leaf && open.has(id) !== viewer!.isDoorOpen(id)) viewer!.toggleDoor(id);
    for (const { room, from } of tour.visits) if (at > from) current.seen.add(room.id);
    const down = at >= tour.landed;
    setLanded(down);
    shown!.track.step(down ? shot : null, seconds);
    setHere((last) => whereNow(shown!, shot, last));
    if (at > tour.seconds + AFTERWARDS) showNext();
  });

  // Whoever walks it themselves has the walker, the doors and the mouse to themselves.
  useFrames(viewer, phase === "own", (passed) => {
    const { standing } = viewer!;
    shown!.track.step(standing, passed);
    if (standing) setHere((last) => whereNow(shown!, standing, last));
  });
  const takeOver = () => {
    if (!viewer || !shown || phase !== "tour") return;
    const { tour, at } = reel.current;
    if (tour && at < tour.landed) stage(viewer, tour, tour.landed);
    viewer.cameras.turning = false;
    viewer.shell.lift(0);
    viewer.driven = false;
    if (turning) viewer.setMode("first-person");
    setLanded(true);
    setState({ of: shown, phase: "own" });
  };

  /** On from where they stand, to the rooms that weren't shown yet. */
  const goOn = async () => {
    mouse.free();
    if (!viewer || !shown) return;
    if (turning) return show(preset);
    if (viewer.cameras.mode !== "first-person") viewer.setMode("first-person");
    const from = viewer.standing!;
    const { seen } = reel.current;
    const eye = viewer.cameras.eyeHeight(shown.scene.babylon);
    const tour = await planTour(shown.scene, shown.floor, walkwaysOf(viewer, shown.scene), { from, eye, seen }, nextFrame);
    if (!tour.visits.length) return showNext();
    viewer.driven = true;
    reel.current = { ...reel.current, tour, at: 0 };
    setPaused(false);
    setState({ of: shown, phase: "tour" });
  };

  const walk = () => {
    takeOver();
    mouse.take();
  };
  const wants = phase === "tour" && walk;
  useKeys({
    Space: phase === "tour" && (() => setPaused(!paused)),
    KeyW: wants, KeyA: wants, KeyS: wants, KeyD: wants, ArrowUp: wants, ArrowDown: wants, ArrowLeft: wants, ArrowRight: wants,
  });

  const quiet = useIdle(playing);
  const [sheet] = useState(() => ({ width: Math.min(window.innerWidth - 40, 1100), height: Math.min(window.innerHeight * 0.58, window.innerHeight - 210) }));
  // The plan's name stays from the drawing until someone is in a room.
  const room = phase !== "paper" && (landed || phase === "own") ? shown?.floor.room(here ?? "") : null;
  const said = turning && phase === "tour" ? saidAt(change) : null;
  const caption = error
    ? { name: preset.name, more: error }
    : said
      ? { name: said, more: "" }
      : room
        ? { name: room.name, more: sizeLines(room, units, "sides").join() }
        : { name: preset.name, more: preset.about };

  /** The headset begins where the walker is, and that isn't up in the air. */
  const headset = (buttons: ReactNode) => (
    <div className="demo-headset" onClickCapture={takeOver}>
      {buttons}
    </div>
  );
  const overlay = (view: ViewControls) => (
    <div className={`play demo${view.compact ? " compact" : ""}${quiet ? " quiet" : ""}`} data-phase={phase}>
      {view.xr && <OnMount key={phase} act={takeOver} />}
      {!view.xr && (
        <nav className="demo-presets" aria-label="Presets">
          {presets.map((one) => (
            <button
              key={one.id}
              type="button"
              aria-current={one === preset}
              onClick={(event) => {
                if (event.detail) event.currentTarget.blur(); // after a click, Space is for pausing again
                show(one);
              }}
            >
              {one.name}
            </button>
          ))}
        </nav>
      )}
      <PlayTools view={{ ...view, headset: phase !== "paper" && headset(view.headset) }} switches={phase === "own"} />
      <div className="demo-paper" key={`${preset.id} ${round}`} data-gone={phase !== "paper" || undefined} />
      <div className="play-stage demo-stage" data-stage data-gone={phase !== "paper" || undefined} aria-hidden={phase !== "paper"}>
        <div ref={drawing} key={`${preset.id} ${round}`}>
          {shown && <PlanMap floor={shown.floor} {...sheet} label={`Plan: ${preset.name}`} />}
        </div>
      </div>
      {shown && !view.xr && phase !== "paper" && landed && view.mode === "first-person" && (
        <PlanMap
          key={round}
          floor={shown.floor}
          track={shown.track}
          width={view.compact ? 120 : 268}
          height={view.compact ? 120 : 210}
          label={`Map of the plan: ${shown.track.entered.size} of ${shown.floor.spaces.length} rooms and hallways seen`}
        />
      )}
      {!view.xr && (
        <div className="play-talk demo-talk">
          <p className="demo-caption" role="status" key={caption.name}>
            <strong>{caption.name}</strong> {caption.more && <span>{caption.more}</span>}
          </p>
          <div className="row demo-controls">
            {phase === "own" ? (
              <button type="button" className="primary" onClick={() => void goOn()}>
                Go on with the tour
              </button>
            ) : (
              <>
                <button type="button" className={paused ? "primary" : ""} onClick={() => setPaused(!paused)}>
                  {paused ? "Play" : "Pause"} {!view.touch && <kbd>Space</kbd>}
                </button>
                <button type="button" onClick={walk}>
                  Walk it yourself {!view.touch && <kbd>W</kbd>}
                </button>
              </>
            )}
            <Link className="button" to={preset.start ? `/play/creative?from=${preset.start}` : "/play/creative"}>
              Open in creative mode
            </Link>
          </div>
        </div>
      )}
    </div>
  );

  const [firstLook] = useState(preset.look);
  return (
    <ViewerPage
      scene={loaded?.scene ?? null}
      measured={loaded?.rooms}
      roomSizes="hidden"
      loadKey={loaded ? `${loaded.id} ${loaded.round}` : ""}
      look={firstLook}
      takesMouse={phase === "own"}
      onReady={(ready) => {
        ready.cameras.overhead.fov = LENS;
        setViewer(ready);
      }}
      overlay={overlay}
    />
  );
}

/** CSS pixels per meter on a drawing. */
const scaleOf = (drawing: HTMLElement, { bounds }: Floor) => drawing.offsetWidth / (bounds.x1 - bounds.x0 + 2 * MARGIN);

/** Straight above the plan, where its walls cover their lines on the drawing. */
function overDrawing(viewer: Viewer, { floor, scene }: Shown, drawing: HTMLElement): { x: number; y: number; z: number } {
  const canvas = viewer.engine.getRenderingCanvas()!.getBoundingClientRect();
  const paper = drawing.getBoundingClientRect();
  const perMeter = scaleOf(drawing, floor);
  const aside = canvas.left + canvas.width / 2 - (paper.left + paper.width / 2);
  const below = canvas.top + canvas.height / 2 - (paper.top + paper.height / 2);
  return {
    x: (floor.bounds.x0 + floor.bounds.x1) / 2 + aside / perMeter,
    y: scene.babylon.wallHeight + canvas.height / perMeter / (2 * Math.tan(viewer.cameras.walker.fov / 2)),
    z: (floor.bounds.z0 + floor.bounds.z1) / 2 - below / perMeter,
  };
}

/** Lays the model under its drawing: seen from straight above, and as large. */
function layDown(viewer: Viewer, reel: Reel, { floor }: Shown, drawing: HTMLElement): void {
  const { overhead } = viewer.cameras;
  Object.assign(overhead, { alpha: -Math.PI / 2, beta: overhead.lowerBetaLimit });
  reel.flat = viewer.cameras.pixelsPerMeter() / scaleOf(drawing, floor);
  viewer.cameras.zoom(reel.flat);
  viewer.shell.lift(reel.stand.roof);
}

/** Turns the model to its next moment, on top of however someone turned it themselves; returns which change is on. */
function turn(viewer: Viewer, reel: Reel): number {
  const { overhead } = viewer.cameras;
  const [last, next] = [reel.stand, turntable(reel.at)];
  const size = ({ risen }: Stand) => reel.flat! ** (1 - risen);
  overhead.alpha += next.turned - last.turned;
  overhead.beta += next.tilt - last.tilt;
  if (size(next) !== size(last)) viewer.cameras.zoom(size(next) / size(last));
  if (next.change !== last.change) viewer.setFinishes(CHANGES[next.change].finishes);
  viewer.shell.lift(next.roof);
  reel.stand = next;
  return next.change;
}

/** The room they are in; in a doorway still the last one. */
function whereNow({ track, floor }: Shown, { x, z }: { x: number; z: number }, last: string | null): string | null {
  return track.here ?? (floor.isOutside(x, z) ? null : last);
}

/** Sets the house and whoever walks through it to a moment of a tour. */
function stage(viewer: Viewer, tour: Tour, at: number): Shot {
  const shot = tour.shot(at);
  viewer.pose(shot);
  viewer.shell.lift(tour.roof(at));
  return shot;
}

/** Does something as soon as it is there: in a headset, their own head and legs move them. */
function OnMount({ act }: { act(): void }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  useEffect(act, []);
  return null;
}

/** Whether nobody has touched anything for a while, as long as `on`. */
function useIdle(on: boolean): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!on) return;
    let timer = 0;
    const awake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), IDLE);
    };
    awake();
    const events = ["pointermove", "pointerdown", "keydown"] as const;
    for (const event of events) window.addEventListener(event, awake);
    return () => {
      window.clearTimeout(timer);
      setIdle(false);
      for (const event of events) window.removeEventListener(event, awake);
    };
  }, [on]);
  return idle;
}

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
