import {
  type AbstractMesh,
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  type Observer,
  PointerEventTypes,
  type PointerInfo,
  type Scene,
  StandardMaterial,
  Vector3,
  type WebXRCamera,
  WebXRDefaultExperience,
  WebXRSessionManager,
  WebXRState,
} from "@babylonjs/core";
import type { BabylonSceneSpec } from "./types";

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
}

/** What the XR layer needs from the viewer. */
export interface XrHost {
  readonly scene: Scene;
  spec(): BabylonSceneSpec | null;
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
/** Collision body in the headset: a capsule hanging from the head. It doesn't reach the floor (no gravity in XR:
 * the real floor is the floor), but it does reach low furniture and every wall. */
const HEAD_BODY = new Vector3(0.25, 0.7, 0.25);
/** Tabletop model: its longest side in real meters, the table height and how far in front of you it appears. */
const TABLETOP_SIZE = 1.2;
const TABLE_HEIGHT = 0.8;
const TABLE_DISTANCE = 0.9;
/** A door farther than this from the controller can't be opened at life size (m). */
const DOOR_REACH = 3;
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
 * left stick walks, grip runs, right stick snap-turns, trigger opens the door you point at, A / X toggles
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
  /** Called whenever the headset session starts, ends or changes (tabletop). */
  onChange: ((status: XrStatus | null) => void) | null = null;

  constructor(private readonly host: XrHost) {}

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
    const helper = await WebXRDefaultExperience.CreateAsync(this.host.scene, {
      disableDefaultUI: true,
      // Thumbstick walking with collisions instead of teleporting through walls.
      disableTeleportation: true,
      // Hand tracking on PICO 4 / 4 Ultra (and Quest): pinch while pointing at a door opens it, like the trigger.
      disableHandTracking: false,
      disableNearInteraction: true,
      optionalFeatures: false,
      pointerSelectionOptions: { maxPointerDistance: 50 },
    });
    this.helper = helper;
    // Controllers are read straight from their gamepads (standard layout), so walking works even before or
    // without the controller 3D models, which Babylon downloads from the WebXR input profiles repository.
    helper.baseExperience.sessionManager.onXRFrameObservable.add((frame) => this.onFrame(frame));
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
    camera.ellipsoid = HEAD_BODY.clone();
    camera.ellipsoidOffset = Vector3.Zero();
    camera.minZ = 0.05;
    camera.inertia = 0; // stick released: stop at once (gliding on in a headset is uncomfortable)
    this.held.clear();
    this.turnArmed.clear();
    this.queued = [];
    this.running = true;
    this.status = { mode: this.pending ?? "vr", tabletop: false };
    this.pending = null;
    this.helper!.baseExperience.sessionManager.worldScalingFactor = 1;
    // Babylon starts VR where the walker stands but leaves immersive-ar at the scene origin: put MR there too.
    if (this.status.mode === "mr") this.queued.push(() => this.startAtWalker());
    this.queued.push(() => this.showGuide(this.status?.mode === "mr" ? "Mixed reality" : "Walk the plan", GUIDE_MS));
    this.host.sync();
    this.onChange?.(this.status);
  }

  private ended(): void {
    if (!this.running) return;
    const camera = this.helper!.baseExperience.camera;
    const back = this.status?.tabletop ? null : new Vector3(camera.position.x, 0, camera.position.z);
    this.running = false;
    this.status = null;
    this.hideGuide();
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
      this.showGuide(on ? "Tabletop model" : "Life size", GUIDE_TABLETOP_MS);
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
    for (const action of this.queued.splice(0)) action();
    this.readControllers(session.scene.getEngine().getDeltaTime() / 1000);
    this.updateGuide();
  }

  /** What the onboarding card says, for the current mode. */
  private guideLines(title: string): string[] {
    const status = this.status;
    if (title === "Tabletop model") {
      return ["The building as a model on a table.", "Walk around it for real, or use the left stick.", "A / X: back to life size, where you stood."];
    }
    if (title === "Life size") return ["Back at real scale, where you stood.", "A / X: the tabletop model again."];
    return [
      status?.mode === "mr" ? "The building over your real room (passthrough)." : "You are standing in the plan at real scale.",
      "Left stick: walk where you look  ·  Grip: run",
      "Right stick: turn 30°",
      "Trigger or pinch at a door: open / close it",
      "A / X: tabletop model  ·  B / Y: leave",
    ];
  }

  /** Puts the onboarding card in front of you, at eye level, for `ms`. */
  private showGuide(title: string, ms: number): void {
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
    const lines = this.guideLines(title);
    const ctx = this.guideTexture.getContext() as CanvasRenderingContext2D;
    const { width, height } = this.guideTexture.getSize();
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(17, 24, 39, 0.88)";
    ctx.beginPath();
    ctx.roundRect(8, 8, width - 16, height - 16, 48);
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 64px system-ui, sans-serif";
    ctx.fillText(title, width / 2, 100);
    ctx.font = "40px system-ui, sans-serif";
    const top = 190;
    const gap = Math.min(80, (height - top - 50) / Math.max(1, lines.length - 1));
    lines.forEach((line, i) => ctx.fillText(line, width / 2, top + i * gap, width - 80));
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

  private readControllers(seconds: number): void {
    const camera = this.camera;
    if (!camera || !this.helper) return;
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
    }
    if (moveX === 0 && moveY === 0) return;
    // Walk where you look (heading only), like the keyboard walker.
    const forward = camera.getDirection(Vector3.Forward());
    forward.y = 0;
    if (forward.lengthSquared() < 1e-6) return;
    forward.normalize();
    const right = Vector3.Cross(Vector3.Up(), forward); // left-handed: up x forward = right
    const tabletop = !!this.status?.tabletop;
    const speed = tabletop ? TABLETOP_SPEED : run ? WALK_SPEED * RUN_FACTOR : WALK_SPEED;
    const scale = this.helper.baseExperience.sessionManager.worldScalingFactor;
    const step = forward.scale(-moveY).add(right.scale(moveX)).scale(speed * scale * Math.min(seconds, 0.1));
    if (tabletop) {
      // No collisions around the model: move the head straight away.
      this.moveHeadBy(step);
    } else {
      // Through Babylon's collisions (walls, furniture, closed doors), like the keyboard walker.
      camera.cameraDirection.addInPlace(step);
    }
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
    this.moveHeadTo(new Vector3(walker.position.x, this.headHeight(), walker.position.z));
  }

  /** Inside an XR frame: switches the world scale and puts the head where the new view needs it. */
  private placeTabletop(on: boolean): void {
    const spec = this.host.spec();
    const camera = this.camera;
    if (!spec || !camera || !this.helper) return;
    const session = this.helper.baseExperience.sessionManager;
    const head = this.headHeight();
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
      const center = new Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2);
      // The building's floor (y = 0) at table height, its middle a step in front of you.
      target = center.subtract(forward.scale(TABLE_DISTANCE * scale));
      target.y = Math.max(head - TABLE_HEIGHT, 0.3) * scale;
    } else {
      session.worldScalingFactor = 1;
      const spot = this.lifeSizeSpot;
      target = new Vector3(spot?.x ?? spec.camera.position[0], head, spot?.z ?? spec.camera.position[2]);
    }
    camera.checkCollisions = !on;
    this.moveHeadTo(target);
  }

  /** Trigger on a door: open or close it (within reach at life size; any door in the tabletop model). */
  private onPointer(info: PointerInfo): void {
    if (!this.status || info.type !== PointerEventTypes.POINTERDOWN) return;
    const pick = info.pickInfo;
    const id = this.host.doorOf(pick?.pickedMesh);
    if (!id) return;
    if (!this.status.tabletop && (pick?.distance ?? Infinity) > DOOR_REACH) return;
    this.host.toggleDoor(id);
  }

  dispose(): void {
    if (this.pointerObserver) this.host.scene.onPointerObservable.remove(this.pointerObserver);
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
