import { ArcRotateCamera, type Observer, type Scene, UniversalCamera, Vector3 } from "@babylonjs/core";
import { eyeHeightOf } from "./height";
import type { BabylonSceneSpec, StartView } from "./types";
import { isTyping } from "./typing";
import { CALM } from "./useMediaQuery";

export type ViewMode = "first-person" | "top-down";

/** An area of the canvas, in CSS pixels. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const FRAME_MARGIN = 1.08; // the plan plus a little blueprint around it
const MIN_FREE_PX = 40; // a free area thinner than this is no place for the plan
const WASD = { up: [87, 38], down: [83, 40], left: [65, 37], right: [68, 39] }; // W/S/A/D + arrows
const BODY_RADIUS = 0.3; // m
const DEFAULT_BODY_HEIGHT = 6 * 0.3048; // 6 ft, for specs that predate `bodyHeight`
const WALK_SPEED = 0.27; // Babylon units per frame (about 3x the original 0.09)
const TOUCH_TURN = 20000; // lower is faster: a finger held 100 px to the side turns about 45° a second (Babylon's 200000: 4°)
const FRAME = { usual: 1000 / 60, longest: 100 }; // ms
const SPRINT_FACTOR = 2.5; // while Shift is held
const STRAIGHTEN = 350; // ms
/** Up to here the view from above counts as straight (radians, m). */
const STRAIGHT = { turn: 0.01, distance: 0.05 };
/** The camera above has this angle when the drawing's top edge is up, and when it is on the left. */
const HEADING = { up: -Math.PI / 2, left: -Math.PI };
/** Tall screens and wide plans, from these ratios on. */
const TALL = 1.2;
const WIDE = 1.3;

/** First-person walker (WASD + mouse, Shift to run, collisions, gravity) and an overhead orbit camera. */
export class Cameras {
  readonly walker: UniversalCamera;
  readonly overhead: ArcRotateCamera;
  mode: ViewMode = "first-person";
  /** Walker height chosen in the viewer (m), or null: the plan's own body height. */
  personHeight: number | null = null;
  private sprinting = false;
  private heldStill = false;
  /** On an upright phone, the view from above turns a wide plan on its side, where it is larger. */
  turnsToFit = false;
  /** The angle of the camera above that counts as straight. */
  private heading = HEADING.up;
  /** Uncovered parts of the canvas (setFreeAreas); empty: all of it. */
  private freeAreas: Rect[] = [];
  /** Seen from above, the plan turns: keep far enough away for it to fit whichever way it is turned. */
  private isTurning = false;
  /** The building's width, depth and height (m), for framing it from above. */
  private size: { width: number; depth: number; height: number } | null = null;
  /** The radius `frame` chose: while the camera still has it, nobody has zoomed and it may be refitted. */
  private framedRadius = 0;
  /** The middle of the plan. */
  private readonly middle = new Vector3();
  /** The plan as it is by now, once an edit has changed it. */
  private edited: BabylonSceneSpec | null = null;
  private straightening: Observer<Scene> | null = null;
  /** Shift of the plan from the canvas center, per meter of camera distance. */
  private shift = { x: 0, y: 0 };

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Shift") this.setSprint(true);
    this.walkFrom(event);
  };
  private readonly onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Shift") this.setSprint(false);
  };
  private readonly onBlur = () => this.setSprint(false);

  constructor(
    private readonly scene: Scene,
    private readonly canvas: HTMLCanvasElement,
  ) {
    const walker = new UniversalCamera("walker", new Vector3(0, DEFAULT_BODY_HEIGHT, 0), scene);
    walker.minZ = 0.05;
    walker.fov = 1.1;
    walker.speed = WALK_SPEED;
    walker.inertia = 0.6;
    walker.angularSensibility = 2500;
    walker.touchAngularSensibility = TOUCH_TURN;
    walker.keysUp = WASD.up;
    walker.keysDown = WASD.down;
    walker.keysLeft = WASD.left;
    walker.keysRight = WASD.right;
    walker.applyGravity = true;
    walker.checkCollisions = true;
    this.walker = walker;

    const overhead = new ArcRotateCamera("overhead", -Math.PI / 2, 0.01, 30, Vector3.Zero(), scene);
    overhead.lowerBetaLimit = 0.01;
    overhead.upperBetaLimit = Math.PI / 2.2;
    overhead.wheelDeltaPercentage = 0.02;
    overhead.panningSensibility = 60;
    this.overhead = overhead;
    // The offset is in meters: scale it with the distance to the wall tops, the outline seen from above, so the plan
    // stays centered in its area at every zoom.
    scene.onBeforeRenderObservable.add(() => {
      const distance = Math.max(overhead.radius - (this.size?.height ?? 0), 0);
      overhead.targetScreenOffset.set(this.shift.x * distance, this.shift.y * distance);
      // A finger turns the walker a little every frame: more of it when frames take longer, or slow phones would hardly turn.
      walker.touchAngularSensibility = (TOUCH_TURN * FRAME.usual) / Math.min(scene.getEngine().getDeltaTime() || FRAME.usual, FRAME.longest);
    });

    scene.activeCamera = walker;
    walker.attachControl(canvas, true);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
  }

  /** The camera only hears the keys while the view has the focus: gives it the focus when someone starts to walk elsewhere on the page. */
  private walkFrom({ code, key, keyCode, target }: KeyboardEvent): void {
    const isArrow = code.startsWith("Arrow");
    if (this.mode !== "first-person" || target === this.canvas || !Object.values(WASD).some((keys) => keys.includes(keyCode))) return;
    // Arrows also move sliders and scroll lists.
    if (isArrow ? target !== document.body && !(target as Element).matches("button, a") : isTyping(target)) return;
    this.canvas.focus({ preventScroll: true });
    this.canvas.dispatchEvent(new KeyboardEvent("keydown", { code, key, keyCode }));
  }

  /** Spawn point, body size, and overhead framing from the scene spec. */
  fit(spec: BabylonSceneSpec): void {
    this.setBodySize(spec);
    const eye = this.eyeHeight(spec);
    this.walker.position.set(spec.camera.position[0], eye, spec.camera.position[2]);
    this.walker.setTarget(new Vector3(spec.camera.target[0], eye, spec.camera.target[2]));

    this.measure(spec);
    this.stopStraightening();
    this.overhead.target = this.middle.clone();
    this.overhead.alpha = this.heading;
    this.overhead.beta = 0.01;
    this.overhead.lowerRadiusLimit = 2;
    this.framedRadius = this.overhead.radius;
    this.frame();
  }

  private measure(spec: BabylonSceneSpec): void {
    const [x0, , z0] = spec.bounds.min;
    const [x1, y1, z1] = spec.bounds.max;
    this.middle.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
    this.size = { width: Math.max(x1 - x0, 5), depth: Math.max(z1 - z0, 5), height: y1 };
    this.edited = null;
  }

  /** After an edit: what is seen stays where it is, even if the plan has grown out of it. `straighten` brings all of it back. */
  update(spec: BabylonSceneSpec): void {
    this.setBodySize(spec);
    this.edited = spec;
    if (this.size) this.size.height = spec.bounds.max[1];
  }

  /** Puts the walker at a chosen spot, facing a chosen point at eye level (after `fit`). */
  startAt({ from, lookAt }: StartView): void {
    const eye = this.walker.position.y;
    this.walker.position.set(from[0], eye, from[1]);
    this.walker.setTarget(new Vector3(lookAt[0], eye, lookAt[1]));
  }

  setFreeAreas(areas: Rect[]): void {
    this.freeAreas = areas;
    this.frame();
  }

  /**
   * Centers the plan, seen from above, in the free area that shows it largest. The distance only changes while the
   * person hasn't zoomed.
   */
  frame(): void {
    const { canvas, overhead } = this;
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!this.size || !w || !h) return;
    const { width, depth, height } = this.size;
    const around = Math.hypot(width, depth);
    const onItsSide = this.turnsToFit && !this.isTurning && h > TALL * w && width > WIDE * depth;
    const heading = onItsSide ? HEADING.left : HEADING.up;
    if (overhead.alpha === this.heading) overhead.alpha = heading;
    this.heading = heading;
    const size = { height, width: this.isTurning ? around : onItsSide ? depth : width, depth: this.isTurning ? around : onItsSide ? width : depth };
    const usable = this.freeAreas.filter((area) => area.width >= MIN_FREE_PX && area.height >= MIN_FREE_PX);
    const areas = usable.length ? usable : [{ left: 0, top: 0, width: w, height: h }];
    const perPixel = (2 * Math.tan(overhead.fov / 2)) / h; // m per CSS pixel, per m of distance
    // The wall tops are nearest to the camera, so they decide whether the plan fits.
    const distance = (area: Rect) =>
      size.height + (Math.max(size.width / area.width, size.depth / area.height) * FRAME_MARGIN) / perPixel;
    const best = areas.reduce((a, b) => (distance(b) < distance(a) ? b : a));
    this.shift = {
      x: (best.left + best.width / 2 - w / 2) * perPixel,
      y: (h / 2 - (best.top + best.height / 2)) * perPixel,
    };
    if (Math.abs(overhead.radius - this.framedRadius) < 1e-3) {
      const radius = distance(best);
      overhead.upperRadiusLimit = radius * 3;
      overhead.radius = radius;
      this.framedRadius = radius;
    }
  }

  get turning(): boolean {
    return this.isTurning;
  }

  set turning(on: boolean) {
    if (on === this.isTurning) return;
    this.isTurning = on;
    this.framedRadius = this.overhead.radius;
    this.frame();
  }

  /** How far the drawing's top edge is turned from up, clockwise (radians), seen from above. */
  get turned(): number {
    return between(HEADING.up, this.overhead.alpha);
  }

  /** Whether someone has turned, tilted, moved or zoomed the view from above. */
  get askew(): boolean {
    const { alpha, beta, lowerBetaLimit, radius, target } = this.overhead;
    if (Math.abs(between(this.heading, alpha)) > STRAIGHT.turn || beta > lowerBetaLimit! + STRAIGHT.turn) return true;
    return Math.abs(radius - this.framedRadius) > STRAIGHT.distance || Vector3.Distance(target, this.middle) > STRAIGHT.distance;
  }

  /** Back to straight above, with the whole plan in view. */
  straighten(): void {
    const { overhead, scene, middle } = this;
    this.stopStraightening();
    overhead.inertialAlphaOffset = overhead.inertialBetaOffset = overhead.inertialRadiusOffset = 0;
    overhead.inertialPanningX = overhead.inertialPanningY = 0;
    const from = { alpha: overhead.alpha, beta: overhead.beta, radius: overhead.radius, target: overhead.target.clone() };
    if (this.edited) this.measure(this.edited);
    this.framedRadius = overhead.radius;
    this.frame(); // the window may have changed since
    const turned = between(this.heading, from.alpha);
    const began = performance.now() - (window.matchMedia(CALM).matches ? STRAIGHTEN : 0);
    const step = () => {
      const left = Math.max(0, 1 - (performance.now() - began) / STRAIGHTEN) ** 3;
      const straight = overhead.lowerBetaLimit!;
      overhead.alpha = this.heading + turned * left;
      overhead.beta = straight + (from.beta - straight) * left;
      overhead.radius = this.framedRadius + (from.radius - this.framedRadius) * left;
      Vector3.LerpToRef(middle, from.target, left, overhead.target);
      if (!left) this.stopStraightening();
    };
    this.straightening = scene.onBeforeRenderObservable.add(step);
    step();
  }

  private stopStraightening(): void {
    this.straightening?.remove();
    this.straightening = null;
  }

  /** Moves the camera above so far away that the wall tops look `times` smaller. */
  zoom(times: number): void {
    const height = this.size?.height ?? 0;
    const radius = height + (this.overhead.radius - height) * times;
    this.overhead.upperRadiusLimit = Math.max(this.overhead.upperRadiusLimit ?? 0, radius);
    this.overhead.radius = radius;
  }

  /** Seen from above: CSS pixels per meter at the wall tops. */
  pixelsPerMeter(): number {
    const { overhead, canvas, size } = this;
    const distance = Math.max(overhead.radius - (size?.height ?? 0), 0.1);
    return canvas.clientHeight / (2 * Math.tan(overhead.fov / 2) * distance);
  }

  /**
   * Collision body: an ellipsoid from the floor to the top of the head (`bodyHeight`, 6 ft) with the
   * camera at `eyeHeight`. Babylon places the ellipsoid center at `position - ellipsoid.y + ellipsoidOffset`,
   * so resting on the floor (center = H/2) with the camera at eye level E needs an offset of H - E.
   * A height chosen in the viewer (`personHeight`, e.g. the average woman / man presets) replaces the plan's.
   */
  setBodySize(spec: BabylonSceneSpec): void {
    const chosen = this.personHeight;
    const height = chosen ?? spec.camera.bodyHeight ?? DEFAULT_BODY_HEIGHT;
    const eye = chosen !== null ? eyeHeightOf(chosen) : Math.min(spec.camera.eyeHeight, height);
    this.walker.ellipsoid = new Vector3(BODY_RADIUS, height / 2, BODY_RADIUS);
    this.walker.ellipsoidOffset = new Vector3(0, height - eye, 0);
  }

  /** Eye height above the floor (m): the chosen height's, or the plan's. */
  eyeHeight(spec: BabylonSceneSpec): number {
    if (this.personHeight !== null) return eyeHeightOf(this.personHeight);
    return Math.min(spec.camera.eyeHeight, spec.camera.bodyHeight ?? DEFAULT_BODY_HEIGHT);
  }

  /** Shift held: run at 2.5x walking speed. */
  setSprint(on: boolean): void {
    if (on === this.sprinting) return;
    this.sprinting = on;
    this.walker.speed = on ? WALK_SPEED * SPRINT_FACTOR : WALK_SPEED;
  }

  /** Seen from above, a drag turns the plan, unless something in the plan is dragged (`still`). */
  holdStill(still: boolean): void {
    const { pointers } = this.overhead.inputs.attached;
    if (still === this.heldStill || !pointers || (still && this.mode !== "top-down")) return;
    this.heldStill = still;
    if (still) pointers.detachControl();
    else if (this.mode === "top-down") this.overhead.inputs.attachInput(pointers); // setMode does it for the other view
  }

  setMode(mode: ViewMode): void {
    if (mode === this.mode) return;
    const from = mode === "top-down" ? this.walker : this.overhead;
    const to = mode === "top-down" ? this.overhead : this.walker;
    from.detachControl();
    this.scene.activeCamera = to;
    to.attachControl(this.canvas, true);
    if (mode === "top-down" && document.pointerLockElement) document.exitPointerLock();
    this.mode = mode;
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
  }
}

/** From one angle to another, the short way round (radians). */
const between = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
