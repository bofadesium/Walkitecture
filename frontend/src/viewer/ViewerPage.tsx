import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ViewMode } from "./cameras";
import { type DoorFocus, type Look, Viewer } from "./engine";
import { roomDividers } from "./dividers";
import HowTo from "./HowTo";
import Hud, { type Drawer } from "./Hud";
import type { ShownSizes } from "./load/labels";
import RoomNames from "./RoomNames";
import { measureRooms, type RoomSize } from "./roomSizes";
import type { MeshMeta, SceneResponse, StartView } from "./types";
import { isTyping, keyOf } from "./typing";
import { toggleUnits, useUnits } from "./units";
import { COMPACT, TOUCH, useMediaQuery } from "./useMediaQuery";
import "./viewer.css";
import { detectXrSupport, type XrMode, type XrStatus, type XrSupport } from "./xr";

/** What a page that puts its own panels over the view (`Props.overlay`) can show and do. */
export interface ViewControls {
  mode: ViewMode;
  /** The view holds the mouse to look around: nothing can be clicked until Esc lets go of it. */
  locked: boolean;
  /** A phone: little room for panels. */
  compact: boolean;
  touch: boolean;
  xr: XrStatus | null;
  toggleMode(): void;
  /** Someone has turned, moved or zoomed the plan seen from above. */
  askew: boolean;
  /** Back to straight above, with the whole plan in view. */
  straighten(): void;
  /** The buttons that enter or leave the headset views; null where there is no headset. */
  headset: ReactNode;
}

interface Props {
  /** Scene to show (GET /api/plans/{id}/scene or a fixture); null while loading. */
  scene: SceneResponse | null;
  /**
   * The scene is (re)loaded into the viewer when this key changes (and once `scene` is available).
   * Later changes (edits, undo, AI fixes) are applied by the parent through the Viewer from `onReady`.
   */
  loadKey: string;
  title?: string;
  /** What to say until the plan shows. */
  wait?: string;
  /** The way out, a link before the title. */
  back?: ReactNode;
  /** View to start in (e.g. from `?view=top`). */
  initialMode?: ViewMode;
  /** First view of a fresh load, instead of the scene's own start. */
  startView?: StartView;
  /** Called once with the viewer so parents (edit panel, chat) can drive it. */
  onReady?: (viewer: Viewer) => void;
  /** Click on an object (crosshair in first person, pointer in top-down); null = clicked nothing. */
  onSelect?: (meta: MeshMeta | null) => void;
  /** Overlays shown on the right (edit panel, chat). */
  children?: ReactNode;
  /** The page's own buttons in the viewer's panel, and a line under them where there is room. */
  tools?: ReactNode;
  extra?: ReactNode;
  /**
   * The page's own panels, instead of the viewer's panel. They lie over the whole view; an element marked `data-stage`
   * fills what they leave free, and the plan seen from above is centered in it.
   */
  overlay?: (view: ViewControls) => ReactNode;
  /** How the plan looks at first, instead of the person's own remembered choices, which stay untouched. */
  look?: Look;
  /** Which of the rooms' sizes are written under their names (default: all). */
  roomSizes?: ShownSizes;
  /** The scene's rooms, when the page has already measured them (roomSizes.ts). */
  measured?: RoomSize[];
  /** Whether a click on the view takes the mouse to look around, and touch screens say how to walk (default: yes). */
  takesMouse?: boolean;
}

const DRAG_TOLERANCE_PX = 5;
const PLAN_GAP_PX = 12; // kept free around the plan seen from above, to the panels and the screen's edges

/** Full-screen Babylon canvas + HUD + crosshair; overlays from the parent go on the right. */
export default function ViewerPage({
  scene, loadKey, title, wait = "Putting up the walls…", back, initialMode, startView, onReady, onSelect, children, tools, extra, overlay, look, roomSizes = "all", measured,
  takesMouse = true,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  /** The viewer once it shows a plan. */
  const [loaded, setLoaded] = useState<Viewer | null>(null);
  const loadedKey = useRef<string | null>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const overlaysRef = useRef<HTMLDivElement>(null);
  const sheetButtonRef = useRef<HTMLButtonElement>(null);
  const downAt = useRef<{ x: number; y: number; touch: boolean } | null>(null);
  const compact = useMediaQuery(COMPACT);
  const touch = useMediaQuery(TOUCH);
  /** What the viewer's panel has open; on small screens also the bottom sheet with the parent's panels. */
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  /** Someone has walked with a finger: they know how. */
  const [dragged, setDragged] = useState(false);
  const [mode, setMode] = useState<ViewMode>("first-person");
  const [askew, setAskew] = useState(false);
  const [locked, setLocked] = useState(false);
  const [door, setDoor] = useState<DoorFocus | null>(null);
  const [xrSupport, setXrSupport] = useState<XrSupport>({ vr: false, mr: false });
  const [xr, setXr] = useState<XrStatus | null>(null);
  const [xrError, setXrError] = useState<string | null>(null);
  const units = useUnits();
  const rooms = useMemo(() => measured ?? (scene ? measureRooms(scene) : []), [scene, measured]);
  const dividers = useMemo(() => (scene ? roomDividers(scene) : []), [scene]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const viewer = new Viewer(canvas, look);
    viewerRef.current = viewer;
    setViewer(viewer);
    viewer.cameras.turnsToFit = !overlay;
    viewer.onDoorFocus = setDoor;
    viewer.onModeChange = setMode;
    const { cameras } = viewer;
    cameras.overhead.onViewMatrixChangedObservable.add(() => {
      setAskew(cameras.askew);
      canvas.parentElement!.style.setProperty("--turned", `${cameras.turned}rad`); // north arrows turn along
    });
    viewer.xr.onChange = (status) => {
      setXr(status);
      setMode(viewer.cameras.mode);
    };
    onReady?.(viewer);
    let alive = true;
    // PICO Browser (and other WebXR browsers): offer the headset views it supports. The XR helper is built
    // up front so that "Enter VR" can start the session inside the click itself.
    void detectXrSupport().then((support) => {
      if (!alive) return;
      setXrSupport(support);
      if (support.vr || support.mr) viewer.xr.prepare().catch((error: unknown) => setXrError(String(error)));
    });

    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      const key = event.repeat ? "" : keyOf(event);
      // In the headset T is the tabletop model (XrSession's own keys), not the top-down view.
      if (key === "KeyT" && !viewer.xr.current && !viewer.driven) viewer.toggleMode();
      if (key === "KeyE") viewer.toggleDoor();
      if (key === "KeyM") viewer.sounds.muted = !viewer.sounds.muted;
      if (key === "KeyU") toggleUnits();
    };
    const onLockChange = () => setLocked(document.pointerLockElement === canvas);
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerlockchange", onLockChange);
    return () => {
      alive = false;
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerlockchange", onLockChange);
      viewer.dispose();
      viewerRef.current = null;
      loadedKey.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the viewer lives as long as the page
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!scene || !viewer || loadedKey.current === loadKey) return;
    viewer.load(scene.babylon, { startView });
    if (initialMode && loadedKey.current === null) viewer.setMode(initialMode);
    loadedKey.current = loadKey;
    setLoaded(viewer);
    setMode(viewer.cameras.mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only on a new key (see Props.loadKey)
  }, [loadKey, scene === null]);

  useEffect(() => viewerRef.current?.setRooms(rooms, units, roomSizes), [rooms, units, roomSizes]);

  useEffect(() => viewerRef.current?.setDividers(dividers), [dividers]);

  // A small screen has room for the settings or the sheet, not both.
  const openSheet = () => {
    setDrawer(null);
    setSheetOpen(true);
  };
  const openDrawer = (next: Drawer | null) => {
    setDrawer(next);
    setSheetOpen(false);
  };

  // Tell the viewer which parts of the screen the panels leave free, whenever a panel changes size.
  const hasOverlays = !!children && (!compact || sheetOpen);
  useEffect(() => {
    const page = canvasRef.current!;
    const stage = page.parentElement!.querySelector("[data-stage]");
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = page;
      if (stage) {
        const { left, top, width, height } = stage.getBoundingClientRect();
        viewerRef.current?.setFreeAreas([{ left, top, width, height }]);
        page.parentElement!.style.setProperty("--hint-bottom", `${h - top - height + PLAN_GAP_PX}px`); // above their panels
        return;
      }
      const hud = hudRef.current?.getBoundingClientRect();
      const panels = (overlaysRef.current ?? sheetButtonRef.current)?.getBoundingClientRect();
      // Beside or below the viewer's own panel, and beside or above the page's: there is no room in most of these.
      const starts = hud ? [[hud.right, 0], [0, hud.bottom]] : [[0, 0]];
      const ends = panels ? [[panels.left, h], [w, panels.top]] : [[w, h]];
      const areas = starts.flatMap(([left, top]) =>
        ends.map(([right, bottom]) => ({
          left: left + PLAN_GAP_PX,
          top: top + PLAN_GAP_PX,
          width: right - left - 2 * PLAN_GAP_PX,
          height: bottom - top - 2 * PLAN_GAP_PX,
        })),
      );
      viewerRef.current?.setFreeAreas(areas);
    };
    const observer = new ResizeObserver(measure);
    for (const element of [page, stage, hudRef.current, overlaysRef.current, sheetButtonRef.current]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [viewer, compact, hasOverlays]);

  const onPointerDown = (event: React.PointerEvent) => {
    downAt.current = { x: event.clientX, y: event.clientY, touch: event.pointerType === "touch" };
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const start = downAt.current;
    if (!start?.touch || dragged || mode !== "first-person") return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_TOLERANCE_PX) setDragged(true);
  };

  /** A finger that began on the button for the door, and walks on from there: from now on it is the canvas's. */
  const letWalk = (event: React.PointerEvent) => {
    const [start, canvas] = [downAt.current, canvasRef.current!];
    if (!start?.touch || Math.hypot(event.clientX - start.x, event.clientY - start.y) <= DRAG_TOLERANCE_PX) return;
    const { pointerId, pointerType, isPrimary } = event;
    canvas.setPointerCapture(pointerId);
    canvas.dispatchEvent(new PointerEvent("pointerdown", { pointerId, pointerType, isPrimary, clientX: start.x, clientY: start.y, buttons: 1, bubbles: true }));
  };

  const pickAt = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const meta = viewerRef.current?.pick(event.clientX - rect.left, event.clientY - rect.top) ?? null;
    onSelect?.(meta);
    if (meta && compact && children) openSheet(); // its controls are in the sheet
  };

  const onClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const start = downAt.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_TOLERANCE_PX) return; // orbit drag
    // A finger has no pointer to lock: a tap picks what it touches in both views.
    if (mode === "first-person" && !start?.touch) {
      if (document.pointerLockElement !== canvasRef.current) {
        // Refused right after Esc: the next click takes it.
        if (takesMouse) Promise.resolve(canvasRef.current?.requestPointerLock()).catch(() => {});
        return;
      }
      onSelect?.(viewer.pick());
    } else {
      pickAt(event);
    }
  };

  const toggle = () => void viewerRef.current?.toggleMode();
  const straighten = () => viewerRef.current?.cameras.straighten();

  const enterXr = (xrMode: XrMode) => {
    setXrError(null);
    viewerRef.current?.xr.enter(xrMode).catch((error: unknown) => {
      setXrError(`Couldn't start ${xrMode === "vr" ? "VR" : "mixed reality"}: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  const headset = (xr || xrSupport.vr || xrSupport.mr) && (
    <>
      {!xr && xrSupport.vr && (
        <button type="button" className={overlay ? undefined : "primary"} onClick={() => enterXr("vr")} title="Walk through it in your headset">
          Enter VR
        </button>
      )}
      {!xr && xrSupport.mr && (
        <button type="button" onClick={() => enterXr("mr")} title="See it over your real room">
          Enter MR
        </button>
      )}
      {xr && (
        <button type="button" onClick={() => void viewerRef.current?.xr.exit()}>
          Exit {xr.mode === "vr" ? "VR" : "MR"}
        </button>
      )}
    </>
  );
  const view: ViewControls = { mode, locked, compact, touch, xr, toggleMode: toggle, askew: askew && mode === "top-down" && !xr, straighten, headset };

  return (
    <div className={`viewer${compact ? " compact" : ""}`}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="The plan in 3D"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onClick={onClick}
        className="viewer-canvas"
      />
      <RoomNames key={loadKey} viewer={loaded} scene={scene} rooms={rooms} units={units} sizes={roomSizes} />
      {mode === "first-person" && locked && <div className="crosshair" aria-hidden />}
      {mode === "first-person" && door && touch && (
        <button
          type="button"
          className="door-hint door-button"
          onPointerDown={onPointerDown}
          onPointerMove={letWalk}
          onClick={() => viewerRef.current?.toggleDoor()}
        >
          {door.open ? "Close" : "Open"} the door
        </button>
      )}
      {mode === "first-person" && door && !touch && (
        <div className="door-hint" role="status">
          {door.open ? "Press" : "Walk on, or press"} <kbd>E</kbd> to {door.open ? "close" : "open"} the door
        </div>
      )}
      {touch && scene && takesMouse && !xr && mode === "first-person" && !dragged && !hasOverlays && !drawer && (
        <p className="touch-hint" role="status">
          Drag up to walk, sideways to turn. Use two fingers to look up or down.
        </p>
      )}
      {overlay?.(view)}
      {!overlay && loaded && mode === "first-person" && !touch && !xr && <HowTo viewer={loaded} locked={locked} />}
      {overlay && xrError && (
        <p className="xr-error" role="alert">
          {xrError}
        </p>
      )}
      {!overlay && !loaded && (
        <p className="viewer-wait" role="status">
          {wait}
        </p>
      )}
      {!overlay && viewer && (
        <Hud
          ref={hudRef}
          viewer={viewer}
          view={view}
          back={back}
          title={title ?? "Walkitecture"}
          tools={tools}
          extra={extra}
          rooms={rooms}
          units={units}
          open={drawer}
          onOpen={openDrawer}
          error={xrError}
        />
      )}
      {compact && children && !sheetOpen && (
        <button type="button" className="primary sheet-open" ref={sheetButtonRef} onClick={openSheet}>
          Edit this plan
        </button>
      )}
      {hasOverlays && (
        <div className="overlays" ref={overlaysRef}>
          {compact && (
            <button type="button" className="sheet-close" onClick={() => setSheetOpen(false)}>
              Close
            </button>
          )}
          {children}
        </div>
      )}
    </div>
  );
}
