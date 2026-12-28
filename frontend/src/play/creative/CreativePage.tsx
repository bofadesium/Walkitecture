import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { RedoIcon, UndoIcon } from "../../brand/Icons";
import type { Viewer } from "../../viewer/engine";
import HowTo from "../../viewer/HowTo";
import type { RoomSize } from "../../viewer/roomSizes";
import type { SceneResponse } from "../../viewer/types";
import { formatLength, type Units, useUnits } from "../../viewer/units";
import { TOUCH, useMediaQuery } from "../../viewer/useMediaQuery";
import ViewerPage, { type ViewControls } from "../../viewer/ViewerPage";
import { levelOf, passes, pointsOf } from "../career/career";
import { handIn, startCareer, useCareer } from "../career/store";
import { workById } from "../career/work";
import { type Plan, sceneOf } from "../plans/build";
import { type Library, type SheetId } from "../plans/catalogue";
import { isHinged } from "../plans/doors";
import { nameRooms } from "../plans/rooms";
import { loadLibrary, type Start, startById } from "../plans/starts";
import "../play.css";
import PlayTools from "../PlayTools";
import { useKeys, useMouse } from "../usePlay";
import { check, type Finding } from "./check";
import { type Client, clientById } from "./clients";
import ClientSheet, { type Checked } from "./ClientSheet";
import "./creative.css";
import { changedIds, withCeiling } from "./edit";
import { begin, change, type History, redo, undo } from "./history";
import Materials from "./Materials";
import { type Build, loadBuild, saveBuild } from "./saved";
import { useSkills } from "./skills";
import Starts from "./Starts";
import Stencil, { cutsOf } from "./Stencil";
import { type Hands, useHands } from "./useHands";
import Wishes from "./Wishes";

const STEP = { metric: 0.25, imperial: 0.3048 }; // m: the grid for walls, 25 cm or a foot
const LENS = 0.36; // radians: from above through a long lens, walls hide less of what stands beside them
const NAMES_AFTER = 60; // ms: naming the rooms takes a moment, so it waits until something is put down
const SAVE_AFTER = 400; // ms
const NEWS = 6000; // ms that a room's new name is announced

/** A plan the view shows, with its rooms measured and named. */
interface Named {
  key: number;
  plan: Plan;
  scene: SceneResponse;
  rooms: RoomSize[];
}

/** `/play/creative`; with `?from=<start>`, that plan to begin with; with `?for=<client>`, a plan for them. */
export default function CreativePage() {
  const [query] = useSearchParams();
  const client = clientById(query.get("for"));
  return <Bench key={client?.id} client={client} />;
}

/** Where plans are drawn: whatever they like, or what a client pays for. Each of them has a plan of its own. */
function Bench({ client }: { client?: Client }) {
  const [query, setQuery] = useSearchParams();
  const from = startById(client ? client.start : query.get("from"));
  const [builds, setBuilds] = useState<History<Build> | null>(() => {
    const saved = loadBuild(client?.id);
    return saved && begin(saved);
  });
  const [choosing, setChoosing] = useState(false);
  // Paid work begins and ends on the client's sheet.
  const career = useCareer();
  const [sheetOut, setSheetOut] = useState(!!client);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [listOut, setListOut] = useState(false);
  const [library, setLibrary] = useState<Library | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [sheet, setSheet] = useState<SheetId>("building");
  const [materials, setMaterials] = useState(false);
  const [{ walking, inHeadset }, setSeen] = useState<Seen>({ walking: false, inHeadset: false });
  /** While walking, the template is put away until someone wants something from it. */
  const [templateOut, setTemplateOut] = useState(false);
  const units = useUnits();
  const touch = useMediaQuery(TOUCH);
  const mouse = useMouse(viewer, touch);
  const now = builds?.now ?? null;
  const [begun] = useState(!!now);

  const start = (one: Start, plan: Plan) => {
    setBuilds((history) => {
      const next = { key: Date.now(), plan, look: one.look };
      return history ? change(history, next) : begin(next); // undo goes back to the plan before
    });
    setChoosing(false);
    setFindings(null);
    setSheet(plan.furniture.length ? "living" : "building");
  };

  useEffect(() => {
    let alive = true;
    loadLibrary().then(
      (loaded) => alive && setLibrary(loaded),
      () => alive && setError("The furniture didn't load. Check your connection and open this page again."),
    );
    return () => void (alive = false);
  }, []);

  const load = (one: Start, then?: () => void) => {
    let alive = true;
    one.load().then(
      (plan) => {
        if (!alive) return;
        start(one, plan);
        then?.();
      },
      () => alive && setError("That plan didn't load. Check your connection and open this page again."),
    );
    return () => void (alive = false);
  };
  // A client gives them a plan to draw on, once. A link from somewhere else says what to build on, and is taken off the
  // address, so that a reload goes on with the plan.
  useEffect(() => {
    if (!from || (client && builds)) return;
    return load(from, client ? undefined : () => setQuery({}, { replace: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per link
  }, [from]);

  useEffect(() => {
    if (!now) return;
    const timer = window.setTimeout(() => saveBuild(now, client?.id), SAVE_AFTER);
    return () => window.clearTimeout(timer);
  }, [now, client]);

  const commit = (plan: Plan) => setBuilds((history) => history && change(history, { ...history.now, plan }));
  const sheetOpen = client ? sheetOut : choosing || (!now && !from);
  const { tip, learn } = useSkills();
  const hands = useHands({ viewer, plan: now?.plan ?? null, library, step: STEP[units], touch, off: sheetOpen || inHeadset, commit, onSkill: learn });
  const { held, shown } = hands;

  // The view follows at once; the rooms' names and sizes a moment later.
  const [named, setNamed] = useState<Named | null>(null);
  const [news, setNews] = useState<string | null>(null);
  useEffect(() => {
    if (!now || named?.plan === now.plan) return;
    const same = named?.key === now.key;
    const timer = window.setTimeout(
      () => {
        const next = { key: now.key, plan: now.plan, ...nameRooms(sceneOf(now.plan)) };
        if (same) setNews((last) => renamed(named.rooms, next.rooms) ?? last);
        setNamed(next);
      },
      same ? NAMES_AFTER : 0,
    );
    return () => window.clearTimeout(timer);
  }, [now, named]);
  useEffect(() => {
    if (!news) return;
    const timer = window.setTimeout(() => setNews(null), NEWS);
    return () => window.clearTimeout(timer);
  }, [news]);

  /** What the view has drawn. It loads a new key by itself. */
  const drawn = useRef<{ key: number; scene: SceneResponse } | null>(null);
  useEffect(() => {
    if (!viewer || !named || !shown || now?.key !== named.key) return;
    if (drawn.current?.key !== named.key) drawn.current = { key: named.key, scene: named.scene };
    const next = sceneOf(shown);
    const changed = changedIds(drawn.current.scene, next);
    if (!changed.length) return;
    viewer.applyUpdate(next.babylon, changed);
    drawn.current = { key: named.key, scene: next };
  }, [viewer, named, shown, now]);

  const look = now?.look;
  useEffect(() => {
    if (!viewer || !look) return;
    viewer.setFinishes(look.finishes);
    if (viewer.surroundings.id !== look.surroundings) viewer.setSurroundings(look.surroundings);
  }, [viewer, look]);

  useEffect(() => {
    if (walking) learn("walk");
  }, [walking, learn]);

  const step = (way: typeof undo) => {
    hands.cancel();
    setBuilds((history) => history && way(history));
  };
  // Whoever clicks into the view wants to go on walking.
  useEffect(() => {
    const canvas = viewer?.engine.getRenderingCanvas();
    const putAway = () => setTemplateOut(false);
    canvas?.addEventListener("pointerdown", putAway);
    return () => canvas?.removeEventListener("pointerdown", putAway);
  }, [viewer]);
  const pick = (id: string) => {
    hands.pick(id);
    if (!walking) return;
    setTemplateOut(false);
    mouse.take(); // back to walking, with it in hand
  };
  const toggleTemplate = () => {
    if (templateOut) mouse.take();
    else mouse.free();
    setTemplateOut(!templateOut);
  };
  const cuts = cutsOf(sheet);
  const digit = (i: number) => !sheetOpen && (!walking || templateOut) && cuts[i] && (() => pick(cuts[i].id));
  useKeys({
    KeyQ: !sheetOpen && walking && toggleTemplate,
    KeyR: () => hands.turn(),
    Delete: () => hands.remove(),
    Backspace: () => hands.remove(),
    Escape: !!held && (() => hands.cancel()),
    ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`Digit${i + 1}`, digit(i)])),
  });
  const history = useRef(step);
  useEffect(() => void (history.current = step));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || (event.code !== "KeyZ" && event.code !== "KeyY")) return;
      event.preventDefault();
      history.current(event.code === "KeyY" || event.shiftKey ? redo : undo);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Ines checks the plan against the client's list. */
  const handItIn = () => {
    if (!client || !now || !career) return;
    hands.cancel();
    const found = check(client, now.plan);
    const corrections = found.flatMap(({ correction }) => correction ?? []);
    const stamp = passes(pointsOf(corrections), career.level) ? "approved" : "returned";
    const outcome = handIn(workById(client.id), corrections, stamp);
    viewer?.sounds.stamp();
    viewer?.sounds.settled(outcome.kind);
    setFindings(found);
    setChecked({ corrections, stamp, outcome });
    setSheetOut(true);
    setListOut(false);
    mouse.free();
  };

  const overlay = (view: ViewControls) => (
    <div className={`play creative${view.compact ? " compact" : ""}${client ? " for-client" : ""}`}>
      <Watch view={view} onChange={setSeen} />
      {!sheetOpen && now && (
        <div className="creative-tools">
          {!client && <h1 className="unseen">Creative mode</h1>}
          <div className="row">
            <div className="undo">
              <button type="button" title="Undo (Ctrl Z)" disabled={!builds?.past.length} onClick={() => step(undo)}>
                <UndoIcon /> <span>Undo</span>
              </button>
              <button type="button" title="Redo (Ctrl Y)" disabled={!builds?.future.length} onClick={() => step(redo)}>
                <RedoIcon /> <span>Redo</span>
              </button>
            </div>
            <button type="button" aria-expanded={materials} onClick={() => setMaterials(!materials)}>
              Materials
            </button>
            {!client && (
              <button type="button" onClick={() => setChoosing(true)}>
                New plan
              </button>
            )}
            {client && view.compact && (
              <button type="button" aria-expanded={listOut} onClick={() => setListOut(!listOut)}>
                Wish list
              </button>
            )}
          </div>
          {materials && (
            <Materials
              look={now.look}
              ceiling={now.plan.ceiling}
              units={units}
              onLook={(next) => setBuilds((history) => history && change(history, { ...history.now, look: next }))}
              onCeiling={(ceiling) => commit(withCeiling(now.plan, ceiling))}
            />
          )}
        </div>
      )}
      {!sheetOpen && <PlayTools view={view} walkFirst={!client} />}
      {!sheetOpen && client && career && (!view.compact || listOut) && (
        <Wishes client={client} level={levelOf(career.level)} findings={findings} onHandIn={handItIn} onReset={() => load(from!)} />
      )}
      <div className="play-stage" data-stage />
      {!sheetOpen && now && !view.xr && (
        <div className="creative-bench">
          <div className="bench-line">
            <InHand hands={hands} touch={view.touch} units={units} news={news} tip={walking ? null : tip(view.touch, now.plan.walls.some(({ openings }) => openings.some(isHinged)))} />
            {walking && !templateOut && !held && !view.touch && viewer && <HowTo viewer={viewer} locked={view.locked} />}
            {walking && !templateOut && !held && (
              <button type="button" className="template-out" onClick={toggleTemplate}>
                Get the template {!view.touch && <kbd>Q</kbd>}
              </button>
            )}
          </div>
          {library && (!walking || templateOut) && (
            <Stencil
              sheet={sheet}
              onSheet={setSheet}
              library={library}
              units={units}
              picked={hands.symbol}
              onPick={pick}
              onDrag={hands.drag}
              keys={!view.touch}
            />
          )}
        </div>
      )}
      {error && (
        <p className="xr-error" role="alert">
          {error}
        </p>
      )}
      {!view.touch && (
        <div className="creative-tag" ref={hands.tagRef} aria-hidden>
          {hands.tag.meters !== null && <strong>{formatLength(hands.tag.meters, units)}</strong>}
          {hands.tag.text && <span>{hands.tag.text}</span>}
          {hands.tag.trouble && <span className="trouble">{hands.tag.trouble}</span>}
        </div>
      )}
      {sheetOpen && !client && <Starts compact={view.compact} onPick={start} onBack={now ? () => setChoosing(false) : undefined} />}
      {sheetOpen && client && (
        <ClientSheet
          client={client}
          work={workById(client.id)}
          scene={named?.scene ?? null}
          checked={checked}
          begun={begun}
          compact={view.compact}
          headset={view.headset}
          onStart={(level) => {
            if (level) startCareer(level);
            setSheetOut(false);
          }}
          onBack={() => {
            setSheetOut(false);
            setChecked(null);
          }}
        />
      )}
    </div>
  );

  // The first look is the plan's own; later ones are changed through the viewer.
  const firstLook = useMemo(() => look, [viewer === null, !look]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <ViewerPage
      scene={named?.scene ?? null}
      measured={named?.rooms}
      roomSizes="sides"
      loadKey={String(named?.key ?? "")}
      initialMode="top-down"
      look={firstLook ?? NEUTRAL}
      takesMouse={!held && walking}
      onReady={(ready) => {
        ready.cutWalls = true;
        ready.cameras.overhead.fov = LENS;
        ready.cameras.turnsToFit = true;
        setViewer(ready);
      }}
      overlay={overlay}
    />
  );
}

const NEUTRAL = { finishes: { roofFromAbove: false }, surroundings: "suburban" };

/** What is in hand and what can be done with it; otherwise what just happened, or what they could try next. */
function InHand({ hands, touch, units, news, tip }: { hands: Hands; touch: boolean; units: Units; news: string | null; tip: string | null }) {
  const { held } = hands;
  if (!held) {
    const text = news ?? tip;
    return text ? (
      <p className="play-line said" role="status">
        {text}
      </p>
    ) : null;
  }
  const drawing = held.kind === "pencil";
  const say = {
    piece: held.from ? `Moving: ${held.name}` : held.name,
    hole: held.from ? `Moving: ${held.name}` : `${held.name}: point at a wall`,
    pencil: drawing && held.start ? "Now where the wall ends" : "Point where the wall starts",
    wall: "Moving a wall. The rooms on both sides follow.",
    leaf: "Let go where the door should open.",
  }[held.kind];
  const { meters, text, trouble } = hands.tag;
  return (
    <div className="in-hand" role="status">
      <strong>{say}</strong>
      {/* A finger hides what stands next to it. */}
      {touch && (meters || text || trouble) && (
        <span className={trouble ? "trouble" : undefined}>{trouble ?? text ?? formatLength(meters!, units)}</span>
      )}
      {(held.kind === "piece" || (held.kind === "hole" && isHinged(held.hole))) && (
        <button type="button" onClick={hands.turn}>
          {held.kind === "piece" ? "Turn" : "Open it another way"} {!touch && <kbd>R</kbd>}
        </button>
      )}
      {held.from && held.kind !== "leaf" && (
        <button type="button" onClick={hands.remove}>
          Remove {!touch && <kbd>Del</kbd>}
        </button>
      )}
      {touch && !drawing && (
        <button type="button" className="primary" onClick={() => hands.putDown()}>
          Put here
        </button>
      )}
      <button type="button" onClick={hands.cancel}>
        {drawing ? "Stop" : "Put back"} {!touch && <kbd>Esc</kbd>}
      </button>
    </div>
  );
}

/** How the plan is looked at. */
interface Seen {
  walking: boolean;
  inHeadset: boolean;
}

/** Tells the page how the plan is looked at: the view decides that. */
function Watch({ view, onChange }: { view: ViewControls; onChange(seen: Seen): void }) {
  const walking = view.mode === "first-person";
  const inHeadset = !!view.xr;
  useEffect(() => onChange({ walking, inHeadset }), [walking, inHeadset, onChange]);
  return null;
}

/** Says so when a room got another name because of what is in it now. */
function renamed(before: RoomSize[], after: RoomSize[]): string | null {
  const known = new Set(before.map(({ name }) => name));
  for (const room of after) {
    if (known.has(room.name) || /^(Room|Hallway)/.test(room.name)) continue;
    const [x, z] = room.spot;
    const was = before.reduce<RoomSize | null>((best, one) => {
      const away = Math.hypot(one.spot[0] - x, one.spot[1] - z);
      return away < 2.5 && (!best || away < Math.hypot(best.spot[0] - x, best.spot[1] - z)) ? one : best;
    }, null);
    return was ? `${was.name} is the ${room.name.toLowerCase()} now.` : `There's a ${room.name.toLowerCase()} now.`;
  }
  return null;
}
