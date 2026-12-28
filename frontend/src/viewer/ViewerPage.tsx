import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ViewMode } from "./cameras";
import Choice from "./Choice";
import { type DoorFocus, type Look, Viewer } from "./engine";
import { clampHeight, formatHeight, HEIGHT_PRESETS, MAX_HEIGHT, MIN_HEIGHT, presetLabel, presetOf } from "./height";
import { roomDividers } from "./dividers";
import { type Finishes, FLOORS, loadFinishes, PATTERNS, ROOFS, WALLS } from "./finishes";
import type { ShownSizes } from "./load/labels";
import RoomNames from "./RoomNames";
import RoomSizeList from "./RoomSizeList";
import { measureRooms, type RoomSize } from "./roomSizes";
import { SURROUNDINGS } from "./surroundings";
import type { MeshMeta, SceneResponse, StartView } from "./types";
import { setUnits, toggleUnits, type Units, useUnits } from "./units";
import { COMPACT, TOUCH, useMediaQuery } from "./useMediaQuery";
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
  /** The buttons that enter or leave the headset views, where there is a headset. */
  headset: ReactNode;
}

interface Props {
  /** Scene to show (GET /api/plans/{id}/scene or a fixture); null while loading. Drives the HUD stats. */
  scene: SceneResponse | null;
  /**
   * The scene is (re)loaded into the viewer when this key changes (and once `scene` is available).
   * Later changes (edits, undo, AI fixes) are applied by the parent through the Viewer from `onReady`.
   */
  loadKey: string;
  title?: string;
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
  /** Extra HUD lines/links under the stats. */
  hudExtra?: ReactNode;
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
  scene, loadKey, title, initialMode, startView, onReady, onSelect, children, hudExtra, overlay, look, roomSizes = "all", measured,
  takesMouse = true,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  /** The viewer once it shows a plan. */
  const [loaded, setLoaded] = useState<Viewer | null>(null);
  const loadedKey = useRef<string | null>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const overlaysRef = useRef<HTMLDivElement>(null);
  const downAt = useRef<{ x: number; y: number; touch: boolean } | null>(null);
  const compact = useMediaQuery(COMPACT);
  const touch = useMediaQuery(TOUCH);
  /** Small screens: the settings under the title, and the bottom sheet with the parent's panels. */
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  /** The touch instructions over the view: gone after the first drag in each view. */
  const [dragged, setDragged] = useState<Partial<Record<ViewMode, boolean>>>({});
  const [mode, setMode] = useState<ViewMode>("first-person");
  const [askew, setAskew] = useState(false);
  const [locked, setLocked] = useState(false);
  const [door, setDoor] = useState<DoorFocus | null>(null);
  const [xrSupport, setXrSupport] = useState<XrSupport>({ vr: false, mr: false });
  const [xr, setXr] = useState<XrStatus | null>(null);
  const [xrError, setXrError] = useState<string | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  /** The height picker shows the slider: a custom height, or "Custom…" just picked. */
  const [customHeight, setCustomHeight] = useState(false);
  /** What is around the plan (SURROUNDINGS id). */
  const [surroundings, setSurroundings] = useState(SURROUNDINGS[0].id);
  const units = useUnits();
  const rooms = useMemo(() => measured ?? (scene ? measureRooms(scene) : []), [scene, measured]);
  const dividers = useMemo(() => (scene ? roomDividers(scene) : []), [scene]);
  const [finishes, setFinishes] = useState<Finishes>(loadFinishes);
  const changeFinish = (change: Partial<Finishes>) => {
    viewerRef.current?.setFinishes(change);
    setFinishes((now) => ({ ...now, ...change }));
  };
  const [roomsOpen, setRoomsOpen] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const viewer = new Viewer(canvas, look);
    viewerRef.current = viewer;
    viewer.cameras.turnsToFit = !overlay;
    viewer.onDoorFocus = setDoor;
    viewer.onHeightChange = setHeight;
    viewer.onModeChange = setMode;
    setHeight(viewer.personHeight);
    setCustomHeight(viewer.personHeight !== null && !presetOf(viewer.personHeight));
    setSurroundings(viewer.surroundings.id);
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
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      // In the headset T is the tabletop model (XrSession's own keys), not the top-down view.
      if (event.code === "KeyT" && !viewer.xr.current && !viewer.driven) viewer.toggleMode();
      if (event.code === "KeyE" && !event.repeat) viewer.toggleDoor();
      if (event.code === "KeyM" && !event.repeat) viewer.sounds.muted = !viewer.sounds.muted;
      if (event.code === "KeyU" && !event.repeat) toggleUnits();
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

  // A small screen has room for the menu or the sheet, not both.
  const openSheet = () => {
    setMenuOpen(false);
    setSheetOpen(true);
  };
  const toggleMenu = () => {
    setMenuOpen(!menuOpen);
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
      const panels = overlaysRef.current?.getBoundingClientRect();
      const right = !compact && panels ? panels.left : w;
      const bottom = compact && panels ? panels.top : h;
      const besideX = hud ? hud.right : 0;
      const belowY = hud ? hud.bottom : 0;
      const area = (left: number, top: number) => ({
        left: left + PLAN_GAP_PX,
        top: top + PLAN_GAP_PX,
        width: right - left - 2 * PLAN_GAP_PX,
        height: bottom - top - 2 * PLAN_GAP_PX,
      });
      viewerRef.current?.setFreeAreas([area(besideX, 0), area(0, belowY)]);
    };
    const observer = new ResizeObserver(measure);
    for (const element of [page, stage, hudRef.current, overlaysRef.current]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [compact, hasOverlays]);

  const onPointerDown = (event: React.PointerEvent) => {
    downAt.current = { x: event.clientX, y: event.clientY, touch: event.pointerType === "touch" };
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const start = downAt.current;
    if (!start?.touch || dragged[mode]) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_TOLERANCE_PX) {
      setDragged((views) => ({ ...views, [mode]: true }));
    }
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
        if (takesMouse) void canvasRef.current?.requestPointerLock();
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

  const pickHeight = (value: string) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    if (value === "custom") {
      setCustomHeight(true);
      viewer.setPersonHeight(clampHeight(height ?? 1.7));
      return;
    }
    setCustomHeight(false);
    viewer.setPersonHeight(HEIGHT_PRESETS.find((preset) => preset.id === value)?.height ?? null);
  };
  const heightChoice = customHeight || (height !== null && !presetOf(height)) ? "custom" : (presetOf(height)?.id ?? "default");

  const touchHelp =
    mode === "first-person"
      ? "Drag up to walk, sideways to turn. Use two fingers to look up or down."
      : "Drag to turn the plan. Pinch to zoom.";

  const keyHelp =
    mode === "first-person"
      ? locked
        ? "WASD / arrows walk · Shift runs · E opens doors · mouse looks · click selects · Esc frees the mouse · T top-down · U units · M sound"
        : "Click the view to look around · WASD / arrows to walk · Shift to run · E opens doors · T top-down · U units · M mutes sound"
      : "Click selects · drag orbits · right-drag pans · wheel zooms · U units · T first person";

  const headset = (
    <>
      {!xr && xrSupport.vr && (
        <button type="button" onClick={() => enterXr("vr")} title="Walk through it in your headset">
          Enter VR
        </button>
      )}
      {!xr && xrSupport.mr && (
        <button type="button" onClick={() => enterXr("mr")} title="See it over your real room (passthrough)">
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

  const stats = scene
    ? `${scene.model.walls?.length ?? 0} walls · ${scene.model.rooms?.length ?? 0} rooms · ${scene.model.furniture?.length ?? 0} furniture`
    : "Loading…";

  return (
    <div className={`viewer${compact ? " compact" : ""}`}>
      <canvas ref={canvasRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onClick={onClick} className="viewer-canvas" />
      <RoomNames viewer={loaded} scene={scene} rooms={rooms} units={units} sizes={roomSizes} />
      {mode === "first-person" && locked && <div className="crosshair" aria-hidden />}
      {mode === "first-person" && door && touch && (
        <button type="button" className="door-hint door-button" onClick={() => viewerRef.current?.toggleDoor()}>
          {door.open ? "Close" : "Open"} the door
        </button>
      )}
      {mode === "first-person" && door && !touch && (
        <div className="door-hint" role="status">
          Press <kbd>E</kbd> to {door.open ? "close" : "open"} the door
        </div>
      )}
      {touch && scene && takesMouse && !xr && !dragged[mode] && !hasOverlays && !menuOpen && (
        <p className="touch-hint" role="status">
          {touchHelp}
        </p>
      )}
      {overlay?.({ mode, locked, compact, touch, xr, toggleMode: toggle, askew: askew && mode === "top-down" && !xr, straighten, headset })}
      {overlay && xrError && (
        <p className="xr-error" role="alert">
          {xrError}
        </p>
      )}
      {/* enable-xr: on PICO OS 6 (WebSpatial) the HUD floats in front of the 3D view as its own glass panel. */}
      {!overlay && (
        <div className="hud" ref={hudRef} enable-xr>
          <strong>{title ?? "Walkitecture"}</strong>
          {(!compact || menuOpen) && (
            <>
              <div>{stats}</div>
              <div className="hud-help">{touch ? touchHelp : keyHelp}</div>
            </>
          )}
          <div className="row">
            <button type="button" onClick={toggle}>
              {mode === "first-person" ? "Top-down view" : "First person"}
              {touch ? "" : " (T)"}
            </button>
            {compact && (
              <button type="button" aria-expanded={menuOpen} onClick={toggleMenu}>
                {menuOpen ? "Close menu" : "Menu"}
              </button>
            )}
            {headset}
          </div>
          {(!compact || menuOpen) && (
            <>
              <div className="row height-picker">
                <label>
                  Units
                  <select value={units} onChange={(event) => setUnits(event.target.value as Units)} aria-label="Units">
                    <option value="metric">Metric (m)</option>
                    <option value="imperial">Imperial (ft, in)</option>
                  </select>
                </label>
                {rooms.length > 0 && (
                  <button type="button" aria-expanded={roomsOpen} onClick={() => setRoomsOpen(!roomsOpen)}>
                    {roomsOpen ? "Hide room sizes" : "Room sizes"}
                  </button>
                )}
              </div>
              {roomsOpen && rooms.length > 0 && <RoomSizeList rooms={rooms} units={units} />}
              <div className="row height-picker">
                <label>
                  Eye level
                  <select value={heightChoice} onChange={(event) => pickHeight(event.target.value)} aria-label="Walker height">
                    {HEIGHT_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {presetLabel(preset, units)}
                      </option>
                    ))}
                    <option value="custom">Custom height…</option>
                  </select>
                </label>
                {heightChoice === "custom" && height !== null && (
                  <label>
                    <input
                      type="range"
                      min={MIN_HEIGHT}
                      max={MAX_HEIGHT}
                      step={0.01}
                      value={height}
                      onChange={(event) => viewerRef.current?.setPersonHeight(clampHeight(Number(event.target.value)))}
                      aria-label="Custom height"
                    />{" "}
                    {formatHeight(height, units)}
                  </label>
                )}
              </div>
              <div className="row height-picker">
                <Choice label="Walls" options={WALLS} value={finishes.walls} onPick={(walls) => changeFinish({ walls })} />
                <Choice label="Wall pattern" options={PATTERNS} value={finishes.pattern} onPick={(pattern) => changeFinish({ pattern })} />
              </div>
              <div className="row height-picker">
                <Choice label="Floor" options={FLOORS} value={finishes.floor} onPick={(floor) => changeFinish({ floor })} />
                <Choice label="Roof" options={ROOFS} value={finishes.roof} onPick={(roof) => changeFinish({ roof })} />
                {mode === "top-down" && (
                  <label className="tick">
                    <input
                      type="checkbox"
                      checked={finishes.roofFromAbove}
                      onChange={(event) => changeFinish({ roofFromAbove: event.target.checked })}
                    />{" "}
                    Show roof
                  </label>
                )}
              </div>
              <div className="row height-picker">
                <label>
                  Surroundings
                  <select
                    value={surroundings}
                    onChange={(event) => {
                      viewerRef.current?.setSurroundings(event.target.value);
                      setSurroundings(event.target.value);
                    }}
                    aria-label="Surroundings"
                  >
                    {SURROUNDINGS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {(xrSupport.vr || xrSupport.mr) && !xr && (
                <div className="hud-help">
                  Headset: left stick walks · grip runs · right stick turns · trigger opens doors · A / X tabletop model ·
                  B / Y exits · click the left stick to turn the comfort vignette off or on, the right stick for meters or feet.
                  Keyboard in the headset (PICO
                  Emulator): WASD walk · Shift runs · ← → turn · E door · T tabletop · V vignette · H height · U units · Esc exits. Mixed
                  reality always uses your real height
                </div>
              )}
            </>
          )}
          {xrError && (
            <div className="hud-help" role="alert">
              {xrError}
            </div>
          )}
          {(!compact || menuOpen) && hudExtra}
        </div>
      )}
      {compact && children && !sheetOpen && (
        <button type="button" className="primary sheet-open" onClick={openSheet}>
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
