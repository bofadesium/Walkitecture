import {
  type AbstractMesh,
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  type Observer,
  PointerEventTypes,
  type PointerInfo,
  Ray,
  type Scene,
  StandardMaterial,
  Vector3,
  type WebXRCamera,
  WebXRDefaultExperience,
  WebXRSessionManager,
  WebXRState,
} from "@babylonjs/core";
import { eyeHeightOf } from "./height";
import { lettered, lettering } from "./lettering";
import type { BabylonSceneSpec, MeshMeta } from "./types";
import { type Board, XrBoard } from "./xrBoard";
import { ComfortVignette, TabletopStand } from "./xrComfort";

/**
 * Headset support (PICO 4 / 4 Ultra / Neo3 in the PICO Browser, and any other WebXR headset such as a Quest):
 * "vr" is the full walkthrough with the sky and landscape; "mr" (immersive-ar) shows the building over the
 * passthrough camera image, so the real room stays visible above the walls and around the model.
 */
export type XrMode = "vr" | "mr";

export interface XrSupport {
  vr: boolean;
  mr: boolean;
}

/** What the page shows while a headset session runs. */
export interface XrStatus {
  mode: XrMode;
  /** Tabletop: the building shrunk to a model on a virtual table, to walk around in the real room. */
  tabletop: boolean;
  /** Comfort vignette (darker edges while the stick moves you): on unless turned off with a left-stick click. */
  vignette: boolean;
}

/** What the XR layer needs from the viewer. */
export interface XrHost {
  readonly scene: Scene;
  spec(): BabylonSceneSpec | null;
  /** Height chosen in the viewer (m), or null: your real height. Used in VR only (MR keeps the real floor). */
  personHeight(): number | null;
  /** The non-XR walker, which the headset starts from (position and heading) and returns to on exit. */
  enterFrom(): void;
  /** Where the walker stands (scene units) and its heading (radians, Babylon yaw). */
  walker(): { position: Vector3; yaw: number };
  exitTo(position: Vector3 | null): void;
  /** Door the controller ray hit (an opening id), or null. */
  doorOf(mesh: AbstractMesh | null | undefined): string | null;
  toggleDoor(id: string): void;
  /** Visuals depend on the XR state (sky vs passthrough, ceiling, scenery): re-apply them. */
  sync(): void;
}

/** Walking speed with the left stick fully pushed (m/s), and the factor while a grip is held (run). */
const WALK_SPEED = 1.4;
const RUN_FACTOR = 2.2;
/** In the tabletop model the stick moves you around the table, at real-world speed. */
const TABLETOP_SPEED = 0.6;
const DEADZONE = 0.15;
const SNAP_TURN = Math.PI / 6; // 30°: snap turning is the comfortable default on standalone headsets
const STICK_ON = 0.7;
const STICK_OFF = 0.3;
/** Collision body in the headset: a capsule hanging from the head down to `BODY_CLEARANCE` above the floor (no
 * gravity in XR: the real floor is the floor), at most `BODY_HALF_HEIGHT` * 2 long. It is fitted to your real head
 * height every frame, so it reaches low furniture and every wall standing or seated, but never the floor (which
 * pushed seated players up into the air as they walked). */
const BODY_RADIUS = 0.25;
const BODY_HALF_HEIGHT = 0.7;
const BODY_CLEARANCE = 0.25;
const BODY_MIN_HALF_HEIGHT = 0.1;
/** Fixed foveation (0 none – 1 most) where the headset supports it: fewer pixels at the lens edges, steadier fps. */
const FOVEATION = 0.5;
/** Tabletop model: its longest side in real meters, the table height and how far in front of you it appears. */
const TABLETOP_SIZE = 1.2;
const TABLE_HEIGHT = 0.8;
const TABLE_DISTANCE = 0.9;
/** The room labels on the tabletop model are laid out like on a screen, with pixels of this size (m). */
const TABLETOP_PIXEL = 0.001;
/** A door farther than this from the controller can't be opened at life size (m). */
const DOOR_REACH = 3;
/** A controller closer than this to your eyes isn't drawn (m). */
const CONTROLLER_HIDE_DISTANCE = 0.15;
/** "xr-standard" gamepad layout (PICO, Quest and other OpenXR controllers): button indices. */
const SQUEEZE = 1;
const PRIMARY = 4; // A on the right controller, X on the left
const SECONDARY = 5; // B on the right controller, Y on the left
/** Onboarding card in the headset: how long it stays (ms), and the walk (m) that dismisses it early. */
const GUIDE_MS = 15000;
const GUIDE_TABLETOP_MS = 6000;
const GUIDE_WALK_AWAY = 2;
/** The card's distance in front of you and size (m). */
const GUIDE_DISTANCE = 1.3;
const GUIDE_WIDTH = 0.8;
const GUIDE_HEIGHT = 0.5;
/** Its text, in pixels of a card of 1024 × 640: the controls stand in one column, what they do in another. */
const CARD = { margin: 56, top: 146, gap: 65, column: 392 };
type Guide = "start" | "table" | "life size";
const STICK_CLICK = 3;

export async function detectXrSupport(): Promise<XrSupport> {
  const supported = async (mode: XRSessionMode) => {
    try {
      return await WebXRSessionManager.IsSessionSupportedAsync(mode);
    } catch {
      return false;
    }
  };
  const [vr, mr] = await Promise.all([supported("immersive-vr"), supported("immersive-ar")]);
  return { vr, mr };
}

/**
 * Immersive sessions on top of the viewer's scene: thumbstick walking with collisions, snap turning, doors opened
 * with the trigger (or a pinch with tracked hands), a tabletop model view, exit with B / Y, and a floating card
 * that explains the controls when you enter. Controls (PICO and Quest controllers alike):
 * left stick walks, grip runs, right stick snap-turns (click: meters / feet), trigger opens the door you point at, A / X toggles
 * tabletop, B / Y leaves the headset view.
 */
export class XrSession {
  private helper: WebXRDefaultExperience | null = null;
  private ready: Promise<WebXRDefaultExperience> | null = null;
  /** Buttons held on the previous frame, per controller, to act once per press. */
  private readonly held = new Map<XRInputSource, boolean[]>();
  /** Snap turn armed per controller: the stick went back to the middle since the last turn. */
  private readonly turnArmed = new Map<XRInputSource, boolean>();
  /** Requests from button handlers, carried out inside the next XR frame (poses are only valid there). */
  private queued: (() => void)[] = [];
  private pointerObserver: Observer<PointerInfo> | null = null;
  private status: XrStatus | null = null;
  private pending: XrMode | null = null;
  private running = false;
  /** Where you stood (scene x, z) before switching to tabletop: switching back returns you there. */
  private lifeSizeSpot: Vector3 | null = null;
  /** Floating onboarding card shown on entering (and briefly on switching to tabletop). */
  private guide: Mesh | null = null;
  private guideTexture: DynamicTexture | null = null;
  private guideUntil = 0;
  private guideFrom: Vector3 | null = null;
  /** Keys held down (KeyboardEvent.code) while a session runs: keyboard controls for the PICO Emulator. */
  private readonly keys = new Set<string>();
  private readonly onKeyDown = (event: KeyboardEvent) => this.keyDown(event);
  private readonly onKeyUp = (event: KeyboardEvent) => this.keys.delete(event.code);
  private readonly onBlur = () => this.keys.clear();
  private readonly vignette: ComfortVignette;
  private readonly stand: TabletopStand;
  /** The page's words in the headset (`say`): what waits to be shown, once the card with the controls is gone. */
  private readonly board: XrBoard;
  private message: Board | null = null;
  private unread = false;
  /** Called with the answer picked on the board (its place in `choices`). */
  onAnswer: ((index: number) => void) | null = null;
  /** H in the headset: the viewer switches to the next height preset. */
  onCycleHeight: (() => void) | null = null;
  /** Right-stick click: the viewer switches between meters and feet. */
  onToggleUnits: (() => void) | null = null;
  /** The trigger, pointing at the model on the table: a page that builds may use it (true), else it opens doors. `mesh`: what
   * the laser hits. */
  onModel: ((ray: Ray, mesh: AbstractMesh | null) => boolean) | null = null;
  /** What that does, for the card with the controls. */
  modelHint: string | null = null;
  /** Called whenever the headset session starts, ends or changes (tabletop, vignette). */
  onChange: ((status: XrStatus | null) => void) | null = null;

  constructor(private readonly host: XrHost) {
    this.vignette = new ComfortVignette(host.scene);
    this.stand = new TabletopStand(host.scene);
    this.board = new XrBoard(host.scene, (from, direction, reach) => {
      const hit = host.scene.pickWithRay(new Ray(from, direction, reach), laserTarget);
      return hit?.hit ? hit.distance : reach;
    });
  }

  /**
   * Shows a text, or a question with its answers, in front of whoever wears the headset, who can't see the page. It
   * stays the current one until the next call (null: nothing), also for a session that starts later.
   */
  say(message: Board | null): void {
    this.message = message;
    this.unread = !!message;
    this.board.hide();
  }

  /** What the board shows right now, and where its answers are (for tests). */
  get boardShowing(): { board: Board; targets: Vector3[] } | null {
    const board = this.board.showing;
    return board && { board, targets: this.board.targets };
  }

  /** Shows what there is to say, at life size only: nothing covers the tabletop model. */
  private updateBoard(seconds: number): void {
    const { camera, helper } = this;
    if (!camera || !helper) return;
    if (this.status?.tabletop) {
      if (this.board.showing) this.unread = true;
      this.board.hide();
      return;
    }
    const scale = helper.baseExperience.sessionManager.worldScalingFactor;
    if (this.unread && this.message && !this.guideShowing) {
      this.board.show(this.message, camera, scale);
      this.unread = false;
    }
    this.board.update(camera, scale, seconds);
  }

  /** How dark the comfort vignette is right now (0: not shown), and whether the tabletop's table shows. */
  get comfort(): { vignette: number; table: boolean } {
    return { vignette: this.vignette.level, table: this.stand.visible };
  }

  /** Size of the tabletop model for its room labels: "pixels" per meter of the plan. */
  get tabletopPixelsPerMeter(): number {
    return 1 / (TABLETOP_PIXEL * (this.helper?.baseExperience.sessionManager.worldScalingFactor ?? 1));
  }

  get current(): XrStatus | null {
    return this.status;
  }

  get camera(): WebXRCamera | null {
    return this.status && this.helper ? this.helper.baseExperience.camera : null;
  }

  /** Builds Babylon's XR helper ahead of time: entering must happen right inside the button's click. */
  prepare(): Promise<WebXRDefaultExperience> {
    this.ready ??= this.create();
    return this.ready;
  }

  private async create(): Promise<WebXRDefaultExperience> {
    void lettered(); // the cards and boards are drawn in the site's typeface
    const helper = await WebXRDefaultExperience.CreateAsync(this.host.scene, {
      disableDefaultUI: true,
      // Thumbstick walking with collisions instead of teleporting through walls.
      disableTeleportation: true,
      // Hand tracking on PICO 4 / 4 Ultra (and Quest): pinch while pointing at a door opens it, like the trigger.
      disableHandTracking: false,
      disableNearInteraction: true,
      optionalFeatures: false,
      // A laser for each hand. With one for both, the other hand's first pull of the trigger only moves it over there.
      pointerSelectionOptions: { maxPointerDistance: 50, enablePointerSelectionOnAllControllers: true },
    });
    this.helper = helper;
    // Controllers are read straight from their gamepads (standard layout), so walking works even before or
    // without the controller 3D models, which Babylon downloads from the WebXR input profiles repository.
    helper.baseExperience.sessionManager.onXRFrameObservable.add((frame) => this.onFrame(frame));
    // Laser picks: boxes only (walls, door and furniture colliders, doorways), never the triangles of every
    // furniture model, which cost a ray test per triangle for each controller on every frame. An open door can
    // still be closed by pointing into its doorway, as on the desktop.
    helper.pointerSelection.raySelectionPredicate = (mesh) => laserTarget(mesh);
    helper.baseExperience.onStateChangedObservable.add((state) => {
      if (state === WebXRState.IN_XR) this.started();
      if (state === WebXRState.NOT_IN_XR) this.ended();
    });
    this.pointerObserver = this.host.scene.onPointerObservable.add((info) => this.onPointer(info));
    return helper;
  }

  /** Starts a headset session ("vr" or "mr"); call from a click handler. */
  async enter(mode: XrMode): Promise<void> {
    if (this.running) return;
    const helper = await this.prepare();
    this.host.enterFrom();
    this.pending = mode;
    try {
      // Babylon falls back from local-floor to local when a browser lacks it; PICO Browser has local-floor.
      await helper.baseExperience.enterXRAsync(mode === "vr" ? "immersive-vr" : "immersive-ar", "local-floor");
    } catch (error) {
      this.pending = null;
      throw error;
    }
  }

  async exit(): Promise<void> {
    if (this.helper && this.running) await this.helper.baseExperience.exitXRAsync();
  }

  private started(): void {
    const camera = this.helper!.baseExperience.camera;
    camera.checkCollisions = true;
    camera.applyGravity = false;
    camera.ellipsoid = new Vector3(BODY_RADIUS, BODY_HALF_HEIGHT, BODY_RADIUS);
    camera.ellipsoidOffset = Vector3.Zero();
    camera.minZ = 0.05;
    camera.inertia = 0; // stick released: stop at once (gliding on in a headset is uncomfortable)
    this.held.clear();
    this.turnArmed.clear();
    this.queued = [];
    this.running = true;
    this.status = { mode: this.pending ?? "vr", tabletop: false, vignette: this.vignette.enabled };
    this.pending = null;
    this.lifeSizeSpot = null;
    const session = this.helper!.baseExperience.sessionManager;
    session.worldScalingFactor = 1;
    if (session.isFixedFoveationSupported) session.fixedFoveation = FOVEATION;
    // Babylon starts VR where the walker stands but leaves immersive-ar at the scene origin: put MR there too.
    if (this.status.mode === "mr") this.queued.push(() => this.startAtWalker());
    else this.queued.push(() => this.liftToHeight());
    this.keys.clear();
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    this.queued.push(() => this.showGuide("start", GUIDE_MS));
    this.host.sync();
    this.onChange?.(this.status);
  }

  /**
   * Keyboard controls in the headset, for the PICO Emulator (and a keyboard paired with a headset): WASD walk
   * (arrows up / down too), Shift runs, arrows left / right snap-turn, T tabletop, V vignette, Esc leaves. E opens
   * doors as on the desktop (the viewer's own key).
   */
  private keyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    this.keys.add(event.code);
    if (event.repeat) return;
    if (event.code === "ArrowLeft") this.snapTurn(-1);
    if (event.code === "ArrowRight") this.snapTurn(1);
    if (event.code === "KeyT") this.setTabletop(!this.status?.tabletop);
    if (event.code === "KeyV") this.toggleVignette();
    if (event.code === "KeyH") this.onCycleHeight?.();
    if (event.code === "Escape") void this.exit();
  }

  /** Walking from the keyboard: x (right) and y (forward = -1), like a stick. */
  private keyboardStick(): [number, number] {
    const held = (...codes: string[]) => codes.some((code) => this.keys.has(code));
    const x = (held("KeyD") ? 1 : 0) - (held("KeyA") ? 1 : 0);
    const y = (held("KeyS", "ArrowDown") ? 1 : 0) - (held("KeyW", "ArrowUp") ? 1 : 0);
    const length = Math.hypot(x, y);
    return length > 1 ? [x / length, y / length] : [x, y];
  }

  private ended(): void {
    if (!this.running) return;
    const camera = this.helper!.baseExperience.camera;
    // From the tabletop model: back where you stood at life size before switching to it.
    const back = this.status?.tabletop ? this.lifeSizeSpot : new Vector3(camera.position.x, 0, camera.position.z);
    this.running = false;
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.keys.clear();
    this.vignette.hide();
    this.stand.hide();
    this.status = null;
    this.hideGuide();
    this.board.hide();
    this.unread = !!this.message;
    this.host.exitTo(back);
    this.host.sync();
    this.onChange?.(null);
    // Back to life size for the next session. Not before the above: the scale's observers (Babylon's XR camera
    // and controllers) can throw once the session is gone.
    try {
      this.helper!.baseExperience.sessionManager.worldScalingFactor = 1;
    } catch {
      // started() sets it again anyway
    }
  }

  /** Life-size walkthrough vs. the building as a model on a table in front of you. */
  setTabletop(on: boolean): void {
    const status = this.status;
    if (!status || !this.host.spec() || status.tabletop === on) return;
    this.status = { ...status, tabletop: on };
    this.queued.push(() => {
      this.placeTabletop(on);
      this.showGuide(on ? "table" : "life size", GUIDE_TABLETOP_MS);
    });
    this.host.sync();
    this.onChange?.(this.status);
  }

  /** Snap turn by 30° (direction 1: to the right), around the head. */
  snapTurn(direction: 1 | -1): void {
    if (this.status) this.queued.push(() => this.turn(direction * SNAP_TURN));
  }

  private onFrame(frame: XRFrame): void {
    if (!this.running || !this.helper) return;
    const session = this.helper.baseExperience.sessionManager;
    const pose = frame.getViewerPose(session.referenceSpace);
    if (!pose) return;
    this.hideControllersAtEyes(frame, pose.transform.position);
    for (const action of this.queued.splice(0)) action();
    const seconds = Math.min(session.scene.getEngine().getDeltaTime() / 1000, 0.1);
    const moving = this.readControllers(seconds);
    this.fitBody();
    const camera = this.camera;
    if (camera) this.vignette.update(camera, moving && !this.status?.tabletop, seconds);
    this.updateGuide();
    this.updateBoard(seconds);
  }

  /**
   * Leaves out a controller that sits at your eyes: its 3D model and laser beam (the ring where it points stays).
   * The PICO Emulator reports a controller nobody moves at the head's own position, which put you inside its shell.
   */
  private hideControllersAtEyes(frame: XRFrame, head: DOMPointReadOnly): void {
    const { baseExperience, input } = this.helper!;
    for (const { inputSource, motionController, pointer } of input.controllers) {
      const space = inputSource.gripSpace ?? inputSource.targetRaySpace;
      const at = frame.getPose(space, baseExperience.sessionManager.referenceSpace)?.transform.position;
      if (!at) continue;
      const shown = Math.hypot(at.x - head.x, at.y - head.y, at.z - head.z) > CONTROLLER_HIDE_DISTANCE;
      motionController?.rootMesh?.setEnabled(shown);
      for (const beam of pointer.getChildMeshes(true)) beam.setEnabled(shown);
    }
  }

  /** What the card says: a title, and what each control does. */
  private guideOf(kind: Guide): { title: string; controls: [string, string][] } {
    if (kind === "table") {
      return {
        title: "The plan as a model",
        controls: [
          ["Walk around it", "or use the left stick"],
          ["Trigger", this.modelHint ?? "open or close a door"],
          ["A or X", "back to life size, where you stood"],
        ],
      };
    }
    if (kind === "life size") return { title: "Life size again", controls: [["A or X", "the model on the table"]] };
    return {
      title: this.status?.mode === "mr" ? "The plan in your room" : "Walk the plan",
      controls: [
        ["Left stick", "walk where you look (grip: run)"],
        ["Right stick", "turn"],
        ["Trigger or pinch", "open or close a door"],
        ["A or X", "see the plan as a model on a table"],
        ["B or Y", "leave"],
        ["Click left stick", "dark edges while walking, on or off"],
        ["Click right stick", "meters or feet"],
      ],
    };
  }

  /** Puts the onboarding card in front of you, at eye level, for `ms`. */
  private showGuide(kind: Guide, ms: number): void {
    const camera = this.camera;
    if (!camera || !this.helper) return;
    const scene = this.host.scene;
    if (!this.guide || !this.guideTexture) {
      const plane = MeshBuilder.CreatePlane("xr-guide", { width: GUIDE_WIDTH, height: GUIDE_HEIGHT }, scene);
      const texture = new DynamicTexture("xr-guide", { width: 1024, height: 640 }, scene, true);
      texture.hasAlpha = true;
      const material = new StandardMaterial("xr-guide", scene);
      material.diffuseTexture = texture;
      material.useAlphaFromDiffuseTexture = true;
      material.emissiveColor = Color3.White();
      material.disableLighting = true;
      material.backFaceCulling = false;
      plane.material = material;
      plane.isPickable = false;
      plane.checkCollisions = false;
      plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
      // Drawn after the building, so a wall between you and the card never hides it.
      plane.renderingGroupId = 1;
      plane.metadata = { kind: "xr-guide" };
      this.guide = plane;
      this.guideTexture = texture;
    }
    const { title, controls } = this.guideOf(kind);
    const ctx = this.guideTexture.getContext() as CanvasRenderingContext2D;
    const { width } = this.guideTexture.getSize();
    const { margin, top, gap, column } = CARD;
    ctx.clearRect(0, 0, width, this.guideTexture.getSize().height);
    ctx.fillStyle = "rgba(9, 38, 72, 0.94)"; // as the page's panels
    ctx.fillRect(0, 0, width, top + controls.length * gap + margin * 0.6);
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#eef5ff";
    ctx.font = lettering(62, 700);
    ctx.fillText(title, margin, top * 0.56);
    controls.forEach(([control, does], i) => {
      const y = top + (i + 0.5) * gap;
      ctx.font = lettering(37, 500);
      ctx.fillStyle = "#eef5ff";
      ctx.fillText(control, margin, y);
      ctx.font = lettering(37);
      ctx.fillStyle = "#c3d5ea";
      ctx.fillText(does, column, y, width - column - margin / 2);
    });
    this.guideTexture.update();

    const scale = this.helper.baseExperience.sessionManager.worldScalingFactor;
    const forward = camera.getDirection(Vector3.Forward());
    forward.y = 0;
    if (forward.lengthSquared() < 1e-6) forward.set(0, 0, 1);
    forward.normalize();
    const position = camera.position.add(forward.scale(GUIDE_DISTANCE * scale));
    position.y = camera.position.y - 0.1 * scale;
    this.guide.position.copyFrom(position);
    this.guide.scaling.setAll(scale);
    this.guide.setEnabled(true);
    this.guideUntil = performance.now() + ms;
    this.guideFrom = camera.position.clone();
  }

  /** Hides the card when its time is up or once you have walked away from it. */
  private updateGuide(): void {
    const guide = this.guide;
    const camera = this.camera;
    if (!guide?.isEnabled() || !camera || !this.helper) return;
    const scale = this.helper.baseExperience.sessionManager.worldScalingFactor;
    const from = this.guideFrom;
    const walked = from ? Math.hypot(camera.position.x - from.x, camera.position.z - from.z) / scale : 0;
    if (performance.now() > this.guideUntil || walked > GUIDE_WALK_AWAY) this.hideGuide();
  }

  private hideGuide(): void {
    this.guide?.setEnabled(false);
  }

  /** Whether the onboarding card is showing (for the headset test). */
  get guideShowing(): boolean {
    return !!this.guide?.isEnabled();
  }

  /** The collision capsule from just above the floor up to the head, whatever your real height (standing, seated). */
  private fitBody(): void {
    const camera = this.camera;
    if (!camera || this.status?.tabletop) return;
    const half = Math.max(BODY_MIN_HALF_HEIGHT, Math.min(BODY_HALF_HEIGHT, (camera.position.y - BODY_CLEARANCE) / 2));
    if (Math.abs(camera.ellipsoid.y - half) > 0.005) camera.ellipsoid.y = half;
  }

  /** Reads both controllers; returns whether the stick moves you this frame. */
  private readControllers(seconds: number): boolean {
    const camera = this.camera;
    if (!camera || !this.helper) return false;
    let moveX = 0;
    let moveY = 0;
    let run = false;
    for (const controller of this.helper.input.controllers) {
      const source = controller.inputSource;
      const pad = source.gamepad;
      if (!pad) continue;
      // xr-standard: the thumbstick is axes 2/3 (0/1 are a touchpad, if any).
      const [x, y] = pad.axes.length >= 4 ? [pad.axes[2], pad.axes[3]] : [pad.axes[0] ?? 0, pad.axes[1] ?? 0];
      const pressed = pad.buttons.map((button) => button.pressed);
      const before = this.held.get(source) ?? [];
      const down = (index: number) => !!pressed[index] && !before[index];
      this.held.set(source, pressed);
      run ||= !!pressed[SQUEEZE];
      if (source.handedness === "right") {
        if (this.turnArmed.get(source) !== false && Math.abs(x) > STICK_ON) {
          this.turnArmed.set(source, false);
          this.turn((x > 0 ? 1 : -1) * SNAP_TURN);
        } else if (Math.abs(x) < STICK_OFF) {
          this.turnArmed.set(source, true);
        }
      } else if (Math.hypot(x, y) > DEADZONE) {
        moveX = x;
        moveY = y;
      }
      if (down(PRIMARY)) this.setTabletop(!this.status?.tabletop);
      if (down(SECONDARY)) void this.exit();
      if (down(STICK_CLICK) && source.handedness === "left") this.toggleVignette();
      if (down(STICK_CLICK) && source.handedness === "right") this.onToggleUnits?.();
    }
    if (moveX === 0 && moveY === 0) {
      [moveX, moveY] = this.keyboardStick();
      run ||= this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    }
    if (moveX === 0 && moveY === 0) return false;
    // Walk where you look (heading only), like the keyboard walker.
    const forward = camera.getDirection(Vector3.Forward());
    forward.y = 0;
    if (forward.lengthSquared() < 1e-6) return false;
    forward.normalize();
    const right = Vector3.Cross(Vector3.Up(), forward); // left-handed: up x forward = right
    const tabletop = !!this.status?.tabletop;
    const speed = tabletop ? TABLETOP_SPEED : run ? WALK_SPEED * RUN_FACTOR : WALK_SPEED;
    const scale = this.helper.baseExperience.sessionManager.worldScalingFactor;
    const step = forward.scale(-moveY).add(right.scale(moveX)).scale(speed * scale * seconds);
    if (tabletop) {
      // No collisions around the model: move the head straight away.
      this.moveHeadBy(step);
    } else {
      // Through Babylon's collisions (walls, furniture, closed doors), like the keyboard walker.
      camera.cameraDirection.addInPlace(step);
    }
    return true;
  }

  /** The height chosen in the viewer changed: in a life-size VR session, move the view up or down to match. */
  applyHeight(): void {
    if (this.status?.mode === "vr" && !this.status.tabletop) this.queued.push(() => this.liftToHeight());
  }

  /** Eye height in a life-size VR view: the chosen height's eyes, else your real head height. */
  private eyeHeight(): number {
    const chosen = this.host.personHeight();
    return chosen !== null && this.status?.mode === "vr" ? eyeHeightOf(chosen) : this.headHeight();
  }

  /** Inside an XR frame: puts the view at `eyeHeight()` above the floor, where you stand. */
  private liftToHeight(): void {
    const camera = this.camera;
    if (!camera) return;
    this.moveHeadTo(new Vector3(camera.position.x, this.eyeHeight(), camera.position.z));
  }

  /** Comfort vignette on / off (left-stick click). */
  toggleVignette(): void {
    const on = this.vignette.toggle();
    if (!this.status) return;
    this.status = { ...this.status, vignette: on };
    this.onChange?.(this.status);
  }

  /** Head pose in the current reference space (WebXR coordinates: right-handed, real meters). */
  private headPose(): DOMPointReadOnly | null {
    const session = this.helper?.baseExperience.sessionManager;
    const pose = session?.currentFrame?.getViewerPose(session.referenceSpace);
    return pose?.transform.position ?? null;
  }

  /** Real head height above the real floor (m). */
  private headHeight(): number {
    const session = this.helper?.baseExperience.sessionManager;
    const pose = session?.currentFrame?.getViewerPose(session.baseReferenceSpace);
    return pose?.transform.position.y ?? 1.6;
  }

  private offsetReference(position: DOMPointInit, orientation?: DOMPointInit): void {
    const session = this.helper!.baseExperience.sessionManager;
    session.referenceSpace = session.referenceSpace.getOffsetReferenceSpace(new XRRigidTransform(position, orientation));
  }

  /** Scene coordinates -> WebXR coordinates (Babylon is left-handed unless the scene says otherwise). */
  private toXr(v: Vector3, scale: number): { x: number; y: number; z: number } {
    const flip = this.host.scene.useRightHandedSystem ? 1 : -1;
    return { x: v.x / scale, y: v.y / scale, z: (flip * v.z) / scale };
  }

  /** Moves the head by `step` (scene units), without collisions: shifts the reference space. */
  private moveHeadBy(step: Vector3): void {
    const scale = this.helper!.baseExperience.sessionManager.worldScalingFactor;
    // A pose in an offset space is the old pose minus the offset: shift by the step itself.
    this.offsetReference(this.toXr(step, scale));
  }

  /** Puts the head at `target` (scene units) at the current world scale. */
  private moveHeadTo(target: Vector3): void {
    const head = this.headPose();
    if (!head) return;
    const scale = this.helper!.baseExperience.sessionManager.worldScalingFactor;
    const wanted = this.toXr(target, scale);
    this.offsetReference({ x: head.x - wanted.x, y: head.y - wanted.y, z: head.z - wanted.z });
  }

  /** Turns the view by `angle` (radians, positive: to the right) around the head. */
  private turn(angle: number): void {
    const head = this.headPose();
    if (!head) return;
    // WebXR is right-handed (y up): turning right is a negative yaw there. Rotating the reference space by
    // the opposite of what the view should do, around the head (p - R·p keeps the head in place).
    const yaw = this.host.scene.useRightHandedSystem ? -angle : angle;
    const half = yaw / 2;
    const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    // R·p for a rotation about y: (cos·x + sin·z, y, -sin·x + cos·z).
    const rx = cos * head.x + sin * head.z;
    const rz = -sin * head.x + cos * head.z;
    this.offsetReference({ x: head.x - rx, y: 0, z: head.z - rz }, { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) });
  }

  /** Puts the head over the walker's spot, facing the walker's way. */
  private startAtWalker(): void {
    const camera = this.camera;
    const walker = this.host.walker();
    if (!camera) return;
    const facing = camera.getDirection(Vector3.Forward());
    const yaw = Math.atan2(facing.x, facing.z);
    let delta = walker.yaw - yaw;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    this.turn(delta);
    this.moveHeadTo(new Vector3(walker.position.x, this.eyeHeight(), walker.position.z));
  }

  /** Inside an XR frame: switches the world scale and puts the head where the new view needs it. */
  private placeTabletop(on: boolean): void {
    const spec = this.host.spec();
    const camera = this.camera;
    if (!spec || !camera || !this.helper) return;
    const session = this.helper.baseExperience.sessionManager;
    const head = this.headHeight();
    const center = new Vector3((spec.bounds.min[0] + spec.bounds.max[0]) / 2, 0, (spec.bounds.min[2] + spec.bounds.max[2]) / 2);
    const [x0, , z0] = spec.bounds.min;
    const [x1, , z1] = spec.bounds.max;
    const forward = camera.getDirection(Vector3.Forward());
    forward.y = 0;
    if (forward.lengthSquared() < 1e-6) forward.set(0, 0, 1);
    forward.normalize();
    let target: Vector3;
    if (on) {
      this.lifeSizeSpot = camera.position.clone();
      const scale = Math.max(1, Math.max(x1 - x0, z1 - z0) / TABLETOP_SIZE);
      session.worldScalingFactor = scale;
      // The building's floor (y = 0) at table height, its middle a step in front of you.
      target = center.subtract(forward.scale(TABLE_DISTANCE * scale));
      const above = Math.max(head - TABLE_HEIGHT, 0.3); // head above the model's floor (m)
      target.y = above * scale;
      // A table under the model, and in VR a floor under your feet: the model doesn't float in the sky.
      const radius = Math.hypot(x1 - x0, z1 - z0) / 2;
      this.stand.place(center, radius, Math.max(head - above, 0.05), scale, this.status?.mode === "vr");
    } else {
      this.stand.hide();
      session.worldScalingFactor = 1;
      const spot = this.lifeSizeSpot;
      target = new Vector3(spot?.x ?? spec.camera.position[0], this.eyeHeight(), spot?.z ?? spec.camera.position[2]);
    }
    camera.checkCollisions = !on;
    this.moveHeadTo(target);
  }

  /** Trigger on a door: open or close it (within reach at life size; any door in the tabletop model). */
  private onPointer(info: PointerInfo): void {
    if (!this.status || info.type !== PointerEventTypes.POINTERDOWN) return;
    const pick = info.pickInfo;
    const answer = this.board.answerOf(pick?.pickedMesh);
    if (answer !== null) {
      this.onAnswer?.(answer);
      return;
    }
    if (this.status.tabletop && pick?.ray && this.onModel?.(pick.ray, pick.pickedMesh)) return;
    const id = this.host.doorOf(pick?.pickedMesh);
    if (!id) return;
    if (!this.status.tabletop && (pick?.distance ?? Infinity) > DOOR_REACH) return;
    this.host.toggleDoor(id);
  }

  dispose(): void {
    if (this.pointerObserver) this.host.scene.onPointerObservable.remove(this.pointerObserver);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.vignette.dispose();
    this.stand.dispose();
    this.board.dispose();
    this.guide?.material?.dispose();
    this.guideTexture?.dispose();
    this.guide?.dispose();
    this.guide = null;
    this.guideTexture = null;
    this.helper?.dispose();
    this.helper = null;
    this.ready = null;
  }
}

/** What the controller lasers can hit: boxes (walls, colliders, doorways), not furniture and door models. */
function laserTarget(mesh: AbstractMesh): boolean {
  if (!mesh.isEnabled()) return false;
  const meta = mesh.metadata as MeshMeta | undefined;
  if (!meta) return false;
  if (mesh.name.endsWith(":doorway") || mesh.name.endsWith(":collider")) return true;
  return mesh.isPickable && mesh.isVisible && meta.kind !== "furniture" && meta.kind !== "door";
}
