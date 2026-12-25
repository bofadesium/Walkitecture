import { ArcRotateCamera, type Scene, UniversalCamera, Vector3 } from "@babylonjs/core";
import { eyeHeightOf } from "./height";
import type { BabylonSceneSpec, StartView } from "./types";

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
const SPRINT_FACTOR = 2.5; // while Shift is held

/** First-person walker (WASD + mouse, Shift to run, collisions, gravity) and an overhead orbit camera. */
export class Cameras {
  readonly walker: UniversalCamera;
  readonly overhead: ArcRotateCamera;
  mode: ViewMode = "first-person";
  /** Walker height chosen in the viewer (m), or null: the plan's own body height. */
  personHeight: number | null = null;
  private sprinting = false;
  private heldStill = false;
  /** Uncovered parts of the canvas (setFreeAreas); empty: all of it. */
  private freeAreas: Rect[] = [];
  /** Seen from above, the plan turns: keep far enough away for it to fit whichever way it is turned. */
  private isTurning = false;
  /** The building's width, depth and height (m), for framing it from above. */
  private size: { width: number; depth: number; height: number } | null = null;
  /** The radius `frame` chose: while the camera still has it, nobody has zoomed and it may be refitted. */
  private framedRadius = 0;
  /** Shift of the plan from the canvas center, per meter of camera distance. */
  private shift = { x: 0, y: 0 };

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Shift") this.setSprint(true);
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
    });

    scene.activeCamera = walker;
    walker.attachControl(canvas, true);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
  }

  /** Spawn point, body size, and overhead framing from the scene spec. */
  fit(spec: BabylonSceneSpec): void {
    this.setBodySize(spec);
    const eye = this.eyeHeight(spec);
    this.walker.position.set(spec.camera.position[0], eye, spec.camera.position[2]);
    this.walker.setTarget(new Vector3(spec.camera.target[0], eye, spec.camera.target[2]));

    const [x0, , z0] = spec.bounds.min;
    const [x1, y1, z1] = spec.bounds.max;
    this.overhead.target = new Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2);
    this.overhead.alpha = -Math.PI / 2;
    this.overhead.beta = 0.01;
    this.overhead.lowerRadiusLimit = 2;
    this.size = { width: Math.max(x1 - x0, 5), depth: Math.max(z1 - z0, 5), height: y1 };
    this.framedRadius = this.overhead.radius;
    this.frame();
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
    const around = Math.hypot(this.size.width, this.size.depth);
    const size = this.isTurning ? { ...this.size, width: around, depth: around } : this.size;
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
