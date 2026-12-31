import {
  type AbstractMesh,
  Color3,
  Color4,
  DirectionalLight,
  Engine,
  type FreeCamera,
  HemisphericLight,
  HighlightLayer,
  InstancedMesh,
  Matrix,
  Mesh,
  Ray,
  Scene,
  StandardMaterial,
  Vector3,
} from "@babylonjs/core";
import { cutAt, MODEL_WALLS } from "./cut";
import type { Divider } from "./dividers";
import { type Finishes, loadFinishes, saveFinishes } from "./finishes";
import { firstView } from "./firstView";
import { Footprint } from "./footprint";
import { Cameras, type Rect, type ViewMode } from "./cameras";
import { boxObjectId, createBox, MAP_END, SCENERY } from "./load/boxes";
import { Doors } from "./load/doors";
import { FurnitureLibrary } from "./load/furniture";
import { Ghost } from "./ghost";
import { RoomLabels, type ShownSizes } from "./load/labels";
import { Materials } from "./load/materials";
import { waitForFiles } from "./load/patience";
import { Shell } from "./load/shell";
import { Surroundings } from "./surroundings";
import { Registry } from "./registry";
import { type BabylonSceneSpec, leavesOf, type MeshMeta, type StartView } from "./types";
import type { Sight } from "./nameSpots";
import { HEIGHT_PRESETS, loadHeight, presetOf, saveHeight } from "./height";
import type { Point, RoomSize } from "./roomSizes";
import { WalkSounds } from "./sound";
import { Swings } from "./swings";
import { FloorTrail } from "./trail";
import { toggleUnits, type Units } from "./units";
import { type ShownZone, Zones } from "./zones";
import { type XrHost, XrSession } from "./xr";

const GRAVITY = -9.81 / 60; // per frame at 60 fps
const SPAWN_RAYS = 72; // every 5°
const SPAWN_FOV = (80 * Math.PI) / 180;
const MAX_SIGHTLINE = 100; // m
const SELECTION_COLOR = Color3.FromHexString("#ff9f1c");
const BLUEPRINT = new Color4(0.059, 0.239, 0.447, 1); // top-down background (--blueprint in styles.css)
const SKY = Color4.FromHexString("#5B93B5FF"); // first person: the clear color behind the sky photo
const PASSTHROUGH = new Color4(0, 0, 0, 0); // mixed reality: the headset's camera image shows through
const FELL_BELOW = -2; // m: a walker this far under the floor is put back at the spawn point
const OUT_OF_MAP = 0.5; // m beyond the map's boundary walls, likewise
const DOOR_REACH = 2.5; // m: a door this close under the crosshair can be opened with E
const AIM_REACH = 14; // m: how far away something can be put in first person
const UNDER_SWINGS = 0.01; // m over the wall tops: door zones, which the doors' swings lie on
const JUMP = 1.2; // m: who gets this far in one frame was put there
const FOCUS_EVERY = 6; // frames between door-focus checks
const UNSTICK_EVERY = 2; // frames between checks for colliders overlapping the walker
/** m a collider must reach into the walker's body before it is let go: it trapped the walker (a door swung shut
 * onto it, an edit put a wall where it stands). Walking along a wall or past a corner only touches the body. */
const EMBEDDED = 0.1;
/** m: a collider let go of collides again once it reaches no deeper than this (Babylon's own contact distance). */
const CLEAR = 0.03;
/** Never let go of these, even when overlapping the walker (it would fall through or leave the map). */
const ALWAYS_SOLID = new Set(["floor", "ground", "barrier", "boundary"]);

/** The door under the crosshair (first person, within reach), for the "Press E" hint. */
export interface DoorFocus {
  id: string;
  open: boolean;
}
/** What a plan looks like and what is around it. */
export interface Look {
  finishes: Partial<Finishes>;
  /** A SURROUNDINGS id. */
  surroundings: string;
}

/** What someone points at in the plan (scene [x, z]). */
export interface Aim {
  /** The spot on the floor, or in first person the first thing on the way there. */
  spot: [number, number];
  /** Likewise at the height of the wall tops, which is what one points at when drawing walls from above. */
  onWalls: [number, number];
  /** The plan is seen from above. */
  above?: boolean;
}

/** Where someone stands in the plan (scene x, z) and the way they face (radians, clockwise from +z). */
export interface Standing {
  x: number;
  z: number;
  yaw: number;
}

/** Pick targets that are "the building" rather than an editable object. */
const NOT_SELECTABLE = new Set(["floor", "ceiling"]);

/**
 * How deep a box collider (wall piece, door leaf, furniture footprint) reaches into the walker's round body: its
 * radius minus the distance from the box to the nearest of the body's `axis` points (heights at x, z). <= 0: apart.
 */
function depthInto(mesh: AbstractMesh, x: number, z: number, axis: number[], radius: number): number {
  const box = mesh.getBoundingInfo().boundingBox;
  const { minimumWorld: lo, maximumWorld: hi, centerWorld: c } = box;
  if (x < lo.x - radius || x > hi.x + radius || z < lo.z - radius || z > hi.z + radius) return -radius;
  // The box's own axes (world matrix rows include scaling: normalize) and half extents along them.
  const axes = box.directions.map((d) => d.normalizeToNew());
  const half = axes.map((d) =>
    Math.max(...box.vectorsWorld.map((v) => Math.abs((v.x - c.x) * d.x + (v.y - c.y) * d.y + (v.z - c.z) * d.z))),
  );
  let nearest = Infinity;
  for (const y of axis) {
    let squared = 0;
    axes.forEach((d, i) => {
      const outside = Math.abs((x - c.x) * d.x + (y - c.y) * d.y + (z - c.z) * d.z) - half[i];
      if (outside > 0) squared += outside * outside;
    });
    nearest = Math.min(nearest, Math.sqrt(squared));
  }
  return radius - nearest;
}

function sameOutline(a: Footprint, b: Footprint): boolean {
  const { x0, z0, columns, rows } = a.grid;
  if (x0 !== b.grid.x0 || z0 !== b.grid.z0 || columns !== b.grid.columns || rows !== b.grid.rows) return false;
  return a.inside.every((cell, i) => cell === b.inside[i]);
}

/** Where a line of sight crosses a height, or null when it doesn't. */
export function crossing({ origin, direction }: Ray, height: number): Point | null {
  const along = (height - origin.y) / direction.y;
  return along > 0 && Number.isFinite(along) ? [origin.x + direction.x * along, origin.z + direction.z * along] : null;
}

function e2eEnabled(): boolean {
  try {
    return localStorage.getItem("walkitecture.e2e") === "1";
  } catch {
    return false;
  }
}

/**
 * React-agnostic viewer: owns the Babylon engine/scene and turns the backend's scene spec into meshes.
 * `load` builds everything; `applyUpdate` rebuilds only the objects listed in an edit's `affectedIds`.
 */
export class Viewer {
  readonly engine: Engine;
  readonly scene: Scene;
  readonly cameras: Cameras;
  /** Headset sessions (PICO Browser and other WebXR browsers): VR walkthrough and MR passthrough. */
  readonly xr: XrSession;
  private readonly registry = new Registry();
  private readonly materials: Materials;
  /** Floor, ceiling, roof and floor dividers (see load/shell.ts). */
  readonly shell: Shell;
  /** What the walls, floors and roof look like; remembered. */
  private look: Finishes;
  private footprint: Footprint | null = null;
  private readonly furniture: FurnitureLibrary;
  private readonly doors: Doors;
  private readonly labels: RoomLabels;
  private focusedDoor: DoorFocus | null = null;
  private frame = 0;
  /** Door and footstep sounds (synthesized; see sound.ts). */
  readonly sounds = new WalkSounds();
  /** The lot, the neighborhood and the sky around the plan in first person (see surroundings.ts). */
  readonly surroundings: Surroundings;
  /** Where the walking camera stood on the last frame, for footsteps and doors. */
  private lastStep: Vector3 | null = null;
  /** Colliders let go of because they overlapped the walker (`freeTheWalker`). */
  private readonly ghosts = new Set<AbstractMesh>();
  /** Called when the walker's height changes (height setting, H in the headset). */
  onHeightChange: ((height: number | null) => void) | null = null;
  /** Called when the view changes between walking and from above. */
  onModeChange: ((mode: ViewMode) => void) | null = null;
  /** Called when the door under the crosshair changes (or opens/closes). */
  onDoorFocus: ((focus: DoorFocus | null) => void) | null = null;
  /** The dotted line on the floor that shows the way. */
  readonly trail: FloorTrail;
  /** What someone holds or points at while they build (creative mode). */
  readonly ghost: Ghost;
  /** How the doors swing, in the view from above. */
  readonly swings: Swings;
  private readonly zones: Zones;
  /** Doors with something in their way, by opening id: drawn in red. */
  private blocked: ReadonlySet<string> = new Set();
  /** Seen from above, walls are cut below their tops at doors and windows, as on a floor plan. */
  cutWalls = false;
  private isDriven = false;
  private readonly highlight: HighlightLayer;
  private readonly selectionMaterial: StandardMaterial;
  private spec: BabylonSceneSpec | null = null;
  /** The walls stand as the model on the table has them: cut, so that one can look into the rooms. */
  private asModel = false;
  private selectedId: string | null = null;
  private readonly onResize = () => {
    this.engine.resize();
    this.cameras.frame();
  };

  /** `fixedLook`: how the plan looks at first, instead of the person's own remembered choices, which stay untouched. */
  constructor(
    canvas: HTMLCanvasElement,
    private readonly fixedLook: Look | null = null,
  ) {
    this.look = { ...loadFinishes(), ...fixedLook?.finishes };
    waitForFiles();
    this.engine = new Engine(canvas, true, { preserveDrawingBuffer: false, stencil: true });
    const scene = new Scene(this.engine);
    scene.clearColor = SKY;
    scene.ambientColor = Color3.White(); // how much of it a material takes: BOUNCED in load/materials.ts
    scene.collisionsEnabled = true;
    scene.gravity = new Vector3(0, GRAVITY, 0);
    this.scene = scene;

    const sky = new HemisphericLight("sky", new Vector3(0.2, 1, 0.1), scene);
    sky.intensity = 0.85;
    sky.groundColor = new Color3(0.45, 0.42, 0.4);
    const sun = new DirectionalLight("sun", new Vector3(-0.4, -1, -0.3), scene);
    sun.intensity = 0.35;

    this.highlight = new HighlightLayer("selection", scene, { isStroke: true });
    this.highlight.innerGlow = false;
    this.selectionMaterial = new StandardMaterial("selection-box", scene);
    this.selectionMaterial.diffuseColor = SELECTION_COLOR;
    this.selectionMaterial.emissiveColor = SELECTION_COLOR.scale(0.4);
    this.selectionMaterial.alpha = 0.25;

    this.cameras = new Cameras(scene, canvas);
    this.materials = new Materials(scene, this.look);
    this.shell = new Shell(scene, this.materials);
    this.furniture = new FurnitureLibrary(scene);
    this.doors = new Doors(scene);
    // Selecting something redraws the scene for its outline: without the neighborhood, which it never needs.
    const exclude = (meshes: Mesh[]) => {
      for (const mesh of meshes) {
        this.highlight.addExcludedMesh(mesh);
        mesh.onDisposeObservable.addOnce(() => this.highlight.removeExcludedMesh(mesh));
      }
    };
    this.surroundings = new Surroundings(scene, exclude, fixedLook?.surroundings);
    this.trail = new FloorTrail(scene);
    this.swings = new Swings(scene, "swings", () => (this.xr.current ? this.xr.tabletopPixelsPerMeter : this.cameras.pixelsPerMeter()));
    this.zones = new Zones(scene);
    this.ghost = new Ghost(scene, this.furniture, () => this.cameras.pixelsPerMeter());
    this.xr = new XrSession(this.xrHost());
    this.xr.onToggleUnits = toggleUnits;
    this.labels = new RoomLabels(scene, () => {
      if (this.xr.current?.tabletop) return { from: "above", pixelsPerMeter: this.xr.tabletopPixelsPerMeter };
      return this.cameras.mode === "first-person" ? { from: "inside" } : null;
    });
    this.xr.onCycleHeight = () => this.cycleHeight();
    this.cameras.personHeight = loadHeight();
    scene.onAfterRenderObservable.add(() => {
      if (++this.frame % FOCUS_EVERY === 0) this.updateDoorFocus();
    });

    scene.onBeforeRenderObservable.add(() => this.keepOnTheMap());
    scene.onAfterRenderObservable.add(() => this.walked());
    scene.onBeforeRenderObservable.add(() => {
      if (this.frame % UNSTICK_EVERY === 0) this.freeTheWalker();
    });
    this.engine.runRenderLoop(() => scene.render());
    window.addEventListener("resize", this.onResize);
    // Browser smoke test hook (frontend/e2e/smoke.mjs): dev builds, or localStorage "walkitecture.e2e" = "1".
    if (import.meta.env.DEV || e2eEnabled()) (window as unknown as { __viewer?: Viewer }).__viewer = this;
  }

  /**
   * Replaces whatever is shown with `spec`. A fresh load moves the walker to the spawn point;
   * `keepCamera` keeps both cameras where they are (after edits, AI fixes, undo); `startView` replaces the
   * scene's own spawn point and heading.
   */
  load(spec: BabylonSceneSpec, { keepCamera = false, startView }: { keepCamera?: boolean; startView?: StartView } = {}): void {
    const walker = this.cameras.walker;
    const saved = keepCamera && this.spec ? { position: walker.position.clone(), rotation: walker.rotation.clone() } : null;
    this.registry.disposeAll();
    if (!keepCamera) this.doors.reset();
    this.spec = spec;
    this.buildShell(spec, new Footprint(spec));
    this.buildBoxes();
    for (const item of spec.furniture) void this.furniture.place(item, this.registry);
    if (saved) {
      this.cameras.update(spec);
      walker.position.copyFrom(saved.position);
      walker.rotation.copyFrom(saved.rotation);
    } else {
      this.cameras.fit(spec);
      const view = startView ?? firstView(spec);
      if (view) this.cameras.startAt(view);
      else this.faceOpenSpace();
    }
    this.syncMode();
    this.select(this.selectedId);
  }

  /**
   * Applies a new spec after an edit without moving the camera. `affectedIds` are wall / opening /
   * furniture ids; "building" (global changes such as the ceiling height) rebuilds everything.
   */
  applyUpdate(spec: BabylonSceneSpec, affectedIds: string[]): void {
    if (!this.spec || affectedIds.includes("building")) {
      this.load(spec, { keepCamera: true });
      return;
    }
    const affected = new Set(affectedIds);
    // An outer wall moved: the floor, the ceiling, the ends of the map and all that is around it move with it.
    const grown = JSON.stringify(spec.mapBounds) !== JSON.stringify(this.spec.mapBounds);
    // Furniture alone leaves the building as it is.
    const pieces = new Set([...spec.furniture, ...this.spec.furniture].map(({ id }) => id));
    const building = grown || affectedIds.some((id) => !pieces.has(id));
    const footprint = building ? new Footprint(spec) : this.footprint!;
    if (building && !sameOutline(footprint, this.footprint!)) {
      // The building got another shape: which wall faces are indoors, the floor and the roof all follow.
      this.load(spec, { keepCamera: true });
      return;
    }
    // Openings belong to walls: rebuild the whole wall an affected opening sits in.
    for (const opening of [...spec.openings, ...this.spec.openings]) {
      if (affected.has(opening.id)) affected.add(opening.wallId);
    }
    if (grown) affected.add("building");
    for (const id of affected) this.registry.dispose(id);
    this.spec = spec;
    this.cameras.update(spec);
    if (building) this.buildShell(spec, footprint);
    this.buildBoxes(affected);
    for (const item of spec.furniture) if (affected.has(item.id)) void this.furniture.place(item, this.registry);
    this.syncMode();
    this.select(this.selectedId);
  }

  /** Names the rooms in the plan and writes their sizes under the names; call again after an edit or a change of units. */
  setRooms(rooms: RoomSize[], units: Units, sizes: ShownSizes = "all"): void {
    this.labels.show(rooms, units, sizes);
  }

  /** Whether the plan is seen from above with nothing over it. The page writes the rooms' names on it then (RoomNames.tsx). */
  get openPlan(): boolean {
    return this.cameras.mode === "top-down" && !this.xr.current && !this.look.roofFromAbove;
  }

  /** What is seen where on the canvas (CSS px) with the camera as it is. */
  sight(): Sight {
    const { clientWidth: width, clientHeight: height } = this.engine.getRenderingCanvas()!;
    const ray = (x: number, y: number) => this.scene.createPickingRay(x, y, null, this.scene.activeCamera);
    const ahead = ray(width / 2, height / 2).direction;
    // Lines of sight of equal depth: those between them follow by adding.
    const [corner, right, down] = [ray(0, 0), ray(width, 0), ray(0, height)].map(({ origin, direction }) => {
      const along = direction.scale(1 / Vector3.Dot(direction, ahead));
      return [origin.x, origin.y, origin.z, along.x, along.y, along.z];
    });
    const line = (x: number, y: number) => {
      const at = (i: number) => corner[i] + ((right[i] - corner[i]) * x) / width + ((down[i] - corner[i]) * y) / height;
      return { from: [at(0), at(1), at(2)], along: [at(3), at(4), at(5)] } as const;
    };
    return { width, height, line };
  }

  /** Where a spot of the plan is on the canvas (CSS px), as it was last drawn. `height`: above the floor (m). */
  project([x, z]: Point, height = 0): Point {
    const { scene, engine } = this;
    const width = engine.getRenderWidth();
    const viewport = scene.activeCamera!.viewport.toGlobal(width, engine.getRenderHeight());
    const at = Vector3.Project(new Vector3(x, height, z), Matrix.IdentityReadOnly, scene.getTransformMatrix(), viewport);
    const scale = engine.getRenderingCanvas()!.clientWidth / width;
    return [at.x * scale, at.y * scale];
  }

  /** Lays a strip on the floor where rooms meet without a wall; call again after an edit. */
  setDividers(dividers: Divider[]): void {
    this.shell.setDividers(dividers);
  }

  get finishes(): Finishes {
    return this.look;
  }

  /** Changes what the walls, floors or roof look like; remembered for next time (unless the look is fixed). */
  setFinishes(change: Partial<Finishes>): void {
    const roof = this.look.roof;
    this.look = { ...this.look, ...change };
    if (!this.fixedLook) saveFinishes(this.look);
    this.materials.setFinishes(this.look);
    if (this.spec && this.footprint && this.look.roof !== roof) this.buildShell(this.spec, this.footprint);
    this.syncMode();
  }

  /** Which doors have something in their way (opening ids). */
  setBlockedDoors(ids: ReadonlySet<string>): void {
    this.blocked = ids;
    this.showSwings();
  }

  /** Marks the clear floor of doors: on the wall tops from above, as their swings are, and on the floor while walking. */
  showZones(zones: readonly ShownZone[]): void {
    const { cameras, spec, xr } = this;
    if (xr.current || !spec) return this.zones.show([], null);
    this.zones.show(zones, cameras.mode === "top-down" ? { height: spec.wallHeight + UNDER_SWINGS, pixelsPerMeter: cameras.pixelsPerMeter() } : null);
  }

  private showSwings(): void {
    const { openings = [], wallHeight = 0 } = this.spec ?? {};
    // On the wall tops, so that no wall covers them; the model on the table is looked at from the side: on the floor.
    const height = this.xr.current ? 0 : wallHeight;
    const doors = openings.flatMap((opening) =>
      leavesOf(opening).map((leaf, i) => ({ id: opening.id, leaf, second: i > 0, blocked: this.blocked.has(opening.id) })),
    );
    this.swings.show(doors, height);
  }

  /** Builds the walls with their doors, and the ground: all of it, or only the walls (or "building") in `only`. */
  private buildBoxes(only?: ReadonlySet<string>): void {
    const spec = this.asModel ? cutAt(this.spec!, MODEL_WALLS) : this.spec!;
    for (const box of spec.meshes) {
      if (!only || only.has(boxObjectId(box))) createBox(this.scene, box, spec, this.materials, this.footprint!, this.registry);
    }
    for (const opening of spec.openings) {
      if (!only || only.has(opening.wallId)) void this.doors.place(opening, this.registry);
    }
  }

  /** Cuts the walls for the model on the table, or puts them back up. */
  private standAsModel(on: boolean): void {
    if (this.asModel === on) return;
    this.asModel = on;
    const walls = new Set(this.spec?.meshes.flatMap(({ wallId }) => wallId ?? []));
    for (const id of walls) this.registry.dispose(id);
    if (this.spec) this.buildBoxes(walls);
  }

  private buildShell(spec: BabylonSceneSpec, footprint: Footprint): void {
    this.footprint = footprint;
    this.shell.build(spec, footprint, this.look.roof);
    this.surroundings.place(spec, this.shell.roofSolids);
  }

  /**
   * What is under the crosshair (first person, pointer locked: screen center) or under the pointer
   * (x, y in canvas CSS pixels). Floor and ceiling count as "nothing".
   */
  pick(x?: number, y?: number): MeshMeta | null {
    const canvas = this.engine.getRenderingCanvas()!;
    const px = x ?? canvas.clientWidth / 2;
    const py = y ?? canvas.clientHeight / 2;
    const hit = this.scene.pick(px, py, (mesh) => mesh.isPickable && mesh.isVisible && !!mesh.metadata);
    const meta = hit?.pickedMesh?.metadata as MeshMeta | undefined;
    if (!meta || NOT_SELECTABLE.has(meta.objectId) || NOT_SELECTABLE.has(meta.kind) || SCENERY.has(meta.kind)) return null;
    return meta;
  }

  /** What is pointed at under the crosshair or the pointer; null when that is the sky or far away. */
  aim(x?: number, y?: number): Aim | null {
    const canvas = this.engine.getRenderingCanvas()!;
    const [px, py] = [x ?? canvas.clientWidth / 2, y ?? canvas.clientHeight / 2];
    const ray = this.scene.createPickingRay(px, py, null, this.scene.activeCamera);
    const spot = crossing(ray, 0);
    if (this.cameras.mode === "top-down") {
      const onWalls = crossing(ray, this.spec?.wallHeight ?? 0) ?? spot;
      return spot && onWalls ? { spot, onWalls, above: true } : null;
    }
    const hit = this.scene.pickWithRay(new Ray(ray.origin, ray.direction, AIM_REACH), (mesh) => mesh.isPickable && mesh.isVisible && !!mesh.metadata);
    const found: [number, number] | null = hit?.pickedPoint
      ? // On this side of a wall's face, so that things go on the side one looks from.
        [hit.pickedPoint.x - ray.direction.x * 0.02, hit.pickedPoint.z - ray.direction.z * 0.02]
      : spot && Math.hypot(spot[0] - ray.origin.x, spot[1] - ray.origin.z) < AIM_REACH ? spot : null;
    return found && { spot: found, onWalls: found };
  }

  /** Where the person walks, on the desktop or in a headset; null while they look at the plan from above. */
  get standing(): Standing | null {
    if (this.cameras.mode !== "first-person" || this.xr.current?.tabletop) return null;
    const { position } = this.body;
    const ahead = this.body.getDirection(Vector3.Forward());
    return { x: position.x, z: position.z, yaw: Math.atan2(ahead.x, ahead.z) };
  }

  /** While something else moves the walker (a tour), the keyboard, mouse and touch don't, and nothing is in its way. */
  get driven(): boolean {
    return this.isDriven;
  }

  set driven(on: boolean) {
    if (on === this.isDriven) return;
    this.isDriven = on;
    const { walker } = this.cameras;
    walker.checkCollisions = walker.applyGravity = !on;
    walker.cameraDirection.setAll(0);
    walker.cameraRotation.setAll(0);
    if (this.cameras.mode !== "first-person") return;
    if (on) walker.detachControl();
    else walker.attachControl(this.engine.getRenderingCanvas()!, true);
  }

  /** Loads the pictures of all walls and floors, so that changing them shows at once. */
  loadFinishes(): void {
    this.materials.loadAll();
  }

  /** Puts the walker somewhere, looking somewhere: for whatever drives it (`driven`). */
  pose({ x, y, z, yaw, pitch }: { x: number; y: number; z: number; yaw: number; pitch: number }): void {
    const { walker } = this.cameras;
    walker.position.set(x, y, z);
    walker.rotation.set(pitch, yaw, 0);
  }

  /** Highlights every mesh of one object (wall, opening, furniture); null clears the selection. */
  select(objectId: string | null): void {
    this.selectedId = objectId;
    this.highlight.removeAllMeshes();
    for (const mesh of this.scene.meshes) {
      if (mesh.name.endsWith(":collider")) {
        mesh.isVisible = false;
        mesh.material = null;
      }
    }
    if (!objectId) return;
    for (const mesh of this.scene.meshes) {
      const meta = mesh.metadata as MeshMeta | undefined;
      if (meta?.objectId !== objectId) continue;
      if (mesh.name.endsWith(":collider")) {
        // Furniture: GLB parts are instances (no highlight support), so show the footprint box instead.
        mesh.material = this.selectionMaterial;
        mesh.isVisible = true;
        this.highlight.addMesh(mesh as Mesh, SELECTION_COLOR);
      } else if (mesh instanceof Mesh && !(mesh instanceof InstancedMesh)) {
        this.highlight.addMesh(mesh, SELECTION_COLOR);
      }
    }
  }

  /** Horizontal viewing direction in plan coordinates (plan y = Babylon z), for "move it back". */
  cameraForward(): [number, number] {
    const camera = this.scene.activeCamera!;
    const dir = camera.getDirection(Vector3.Forward());
    if (this.cameras.mode === "top-down" || Math.hypot(dir.x, dir.z) < 1e-3) {
      // Looking straight down: "forward" is screen-up, i.e. away from the overhead camera's position.
      const t = this.cameras.overhead.target.subtract(this.cameras.overhead.position);
      const len = Math.hypot(t.x, t.z);
      return len < 1e-6 ? [0, 1] : [t.x / len, t.z / len];
    }
    const len = Math.hypot(dir.x, dir.z);
    return [dir.x / len, dir.z / len];
  }

  /** Walker height (m) chosen in the viewer, or null for the default (the plan's body; your own in the headset). */
  get personHeight(): number | null {
    return this.cameras.personHeight;
  }

  /** Picks what is around the plan (a SURROUNDINGS id); remembered for next time. */
  setSurroundings(id: string): void {
    this.surroundings.set(id);
  }

  /**
   * Sees the plan through the eyes of someone `height` m tall (null: default). The desktop walker's body and eye
   * height change at once, where it stands; a VR session moves your view up or down to match. Mixed reality always
   * keeps your real height, so the building stays on your real floor.
   */
  setPersonHeight(height: number | null): void {
    const spec = this.spec;
    const before = spec ? this.cameras.eyeHeight(spec) : 0;
    this.cameras.personHeight = height;
    saveHeight(height);
    this.onHeightChange?.(height);
    if (spec) {
      // Keep the feet where they are: the camera moves by the change in eye height.
      this.cameras.setBodySize(spec);
      this.cameras.walker.position.y += this.cameras.eyeHeight(spec) - before;
    }
    this.xr.applyHeight();
  }

  /** Next height preset (H in the headset): default, average woman, average man, and around. */
  cycleHeight(): void {
    const index = HEIGHT_PRESETS.indexOf(presetOf(this.cameras.personHeight) ?? HEIGHT_PRESETS[0]);
    this.setPersonHeight(HEIGHT_PRESETS[(index + 1) % HEIGHT_PRESETS.length].height);
  }

  /** Opens or closes a door (default: the one under the crosshair); returns its new state, or null. */
  toggleDoor(id: string | null = this.focusedDoor?.id ?? null): boolean | null {
    if (!id) return null;
    const open = this.doors.toggle(id);
    if (open !== null) this.sounds.door(open);
    if (open !== null && this.focusedDoor?.id === id) this.setDoorFocus({ id, open });
    return open;
  }

  isDoorOpen(id: string): boolean {
    return this.doors.isOpen(id);
  }

  get doorFocus(): DoorFocus | null {
    return this.focusedDoor;
  }

  /** First person: the nearest thing under the crosshair; a door within reach gets the "Press E" hint. */
  private updateDoorFocus(): void {
    let focus: DoorFocus | null = null;
    if (this.cameras.mode === "first-person" && this.spec && !this.isDriven && !this.xr.current?.tabletop) {
      const camera = this.body;
      const ray = new Ray(camera.position.clone(), camera.getDirection(Vector3.Forward()), DOOR_REACH);
      const target = (mesh: AbstractMesh) => {
        const kind = (mesh.metadata as MeshMeta | undefined)?.kind;
        // Not the neighborhood: hundreds of thousands of triangles, and no doors.
        if (!mesh.isEnabled() || !kind || kind === "surroundings") return false;
        return mesh.isVisible || mesh.name.endsWith(":doorway");
      };
      const hit = this.scene.pickWithRay(ray, target);
      const meta = hit?.pickedMesh?.metadata as MeshMeta | undefined;
      // A door that opened by itself also shuts by itself.
      if (hit?.hit && meta?.kind === "door" && meta.openingId && this.doors.has(meta.openingId) && !this.doors.openedItself(meta.openingId)) {
        focus = { id: meta.openingId, open: this.doors.isOpen(meta.openingId) };
      }
    }
    this.setDoorFocus(focus);
  }

  private setDoorFocus(focus: DoorFocus | null): void {
    if (focus?.id === this.focusedDoor?.id && focus?.open === this.focusedDoor?.open) return;
    this.focusedDoor = focus;
    this.onDoorFocus?.(focus);
  }

  /** The parts of the canvas no panel covers (CSS px): the top-down view centers the plan in the best of them. */
  setFreeAreas(areas: Rect[]): void {
    this.cameras.setFreeAreas(areas);
  }

  setMode(mode: ViewMode): void {
    const changed = mode !== this.cameras.mode;
    this.cameras.setMode(mode);
    if (this.isDriven) this.cameras.walker.detachControl();
    this.syncMode();
    if (changed) this.onModeChange?.(mode);
  }

  toggleMode(): ViewMode {
    this.setMode(this.cameras.mode === "first-person" ? "top-down" : "first-person");
    return this.cameras.mode;
  }

  /**
   * Turns the walker toward the longest sightline that stays inside the building, so you don't spawn
   * staring at a wall — or out of an open front door at the sky (rays that hit nothing don't count).
   */
  private faceOpenSpace(): void {
    const origin = this.cameras.walker.position.clone();
    const solid = (mesh: AbstractMesh) => mesh.checkCollisions && mesh.isEnabled();
    // Sightline length in every direction (0 when the ray leaves the building: hits the map's end).
    const distances = Array.from({ length: SPAWN_RAYS }, (_, i) => {
      const yaw = (i / SPAWN_RAYS) * Math.PI * 2;
      const hit = this.scene.pickWithRay(new Ray(origin, new Vector3(Math.sin(yaw), 0, Math.cos(yaw)), MAX_SIGHTLINE), solid);
      const kind = (hit?.pickedMesh?.metadata as MeshMeta | undefined)?.kind;
      return hit?.hit && !SCENERY.has(kind ?? "") && !MAP_END.has(kind ?? "") ? hit.distance : 0;
    });
    // Score each heading by the mean sightline across the field of view, so the view runs along the
    // room (not into its farthest corner, which is the longest single ray in a rectangular room).
    const half = Math.round((SPAWN_FOV / 2 / (Math.PI * 2)) * SPAWN_RAYS);
    let best = { score: -1, yaw: this.cameras.walker.rotation.y };
    for (let i = 0; i < SPAWN_RAYS; i++) {
      let sum = 0;
      for (let k = -half; k <= half; k++) sum += distances[(i + k + SPAWN_RAYS) % SPAWN_RAYS];
      const score = sum / (2 * half + 1);
      if (score > best.score + 1e-3) best = { score, yaw: (i / SPAWN_RAYS) * Math.PI * 2 };
    }
    this.cameras.walker.rotation.set(0, best.yaw, 0);
  }

  /**
   * The ceiling hides the plan from above, and the neighborhood would distract from it: both are only shown in first
   * person, where the background is the sky rather than blueprint.
   */
  private syncMode(): void {
    const firstPerson = this.cameras.mode === "first-person";
    const xr = this.xr.current;
    this.standAsModel(!!xr?.tabletop);
    this.showSwings();
    this.swings.setVisible(xr ? xr.tabletop : !firstPerson);
    // Mixed reality shows the real room instead of the sky and landscape, and no ceiling (the real one is
    // there). A tabletop model has neither ceiling nor scenery either: you look at it from above.
    const passthrough = xr?.mode === "mr";
    const bare = passthrough || !!xr?.tabletop;
    for (const mesh of this.scene.meshes) {
      const kind = (mesh.metadata as MeshMeta | undefined)?.kind;
      if (kind === "ceiling") mesh.isVisible = firstPerson && !bare;
      if (kind === "header") mesh.isVisible = firstPerson || !this.cutWalls;
    }
    // The roof would hide the plan from above, unless you ask to see it there.
    this.shell.setRoofVisible(firstPerson ? !bare : this.look.roofFromAbove);
    this.surroundings.setVisible(firstPerson && !bare);
    this.scene.clearColor = passthrough ? PASSTHROUGH : firstPerson ? SKY : BLUEPRINT;
  }

  /**
   * Footsteps, and doors that open, while walking in first person (keyboard, thumbstick, or for real in a headset); not in
   * the tabletop.
   */
  private walked(): void {
    const walking = this.cameras.mode === "first-person" && !this.xr.current?.tabletop;
    const here = walking ? this.body.position : null;
    const last = this.lastStep;
    this.lastStep = here ? here.clone() : null;
    if (!here || !last) return;
    const step: Point = [here.x - last.x, here.z - last.z];
    const meters = Math.hypot(...step);
    // Whoever goes up or down is falling or flying.
    if (Math.abs(here.y - last.y) < 0.01) this.sounds.walked(meters);
    if (this.isDriven || meters > JUMP) return; // a tour has the doors to itself
    const seconds = this.engine.getDeltaTime() / 1000;
    // Where they want to go, which a wall may keep them from, as fast as they get there.
    const { x, z } = this.body.cameraDirection;
    const wanted = Math.hypot(x, z);
    const speed = seconds ? meters / seconds : 0;
    const going: Point = wanted > 1e-4 ? [(x / wanted) * Math.max(speed, 1), (z / wanted) * Math.max(speed, 1)] : meters ? [(step[0] / meters) * speed, (step[1] / meters) * speed] : [0, 0];
    this.doors.letThrough([here.x, here.z], going, seconds, (open) => this.sounds.door(open));
  }

  /** The camera that walks: the headset's while a life-size XR session runs, else the keyboard walker. */
  private get body(): FreeCamera {
    const camera = this.xr.camera;
    return camera && !this.xr.current?.tabletop ? camera : this.cameras.walker;
  }

  private xrHost(): XrHost {
    return {
      scene: this.scene,
      spec: () => this.spec,
      personHeight: () => this.cameras.personHeight,
      enterFrom: () => {
        // The headset starts where the walker stands, facing the same way.
        this.setMode("first-person");
        if (document.pointerLockElement) document.exitPointerLock();
      },
      walker: () => ({ position: this.cameras.walker.position.clone(), yaw: this.cameras.walker.rotation.y }),
      exitTo: (position) => {
        // Babylon copies the headset's pose (at real head height) to the walker: put it back on its feet, where
        // the headset walked to, or at the spawn point after the tabletop view.
        // That copy can land after the session's end is reported, so do it on the next frame.
        this.scene.onBeforeRenderObservable.addOnce(() => {
          const spec = this.spec;
          if (!spec) return;
          const [x, , z] = spec.camera.position;
          this.cameras.walker.position.set(position?.x ?? x, this.cameras.eyeHeight(spec), position?.z ?? z);
          this.cameras.walker.cameraDirection.setAll(0);
        });
      },
      doorOf: (mesh) => {
        const meta = mesh?.metadata as MeshMeta | undefined;
        return meta?.kind === "door" && meta.openingId && this.doors.has(meta.openingId) ? meta.openingId : null;
      },
      toggleDoor: (id) => void this.toggleDoor(id),
      markDoor: (id) => this.swings.mark(id),
      sync: () => this.syncMode(),
    };
  }

  /**
   * Guardrail: the walker can always walk away. Babylon only stops the walker's own moves, so a collider that
   * ends up deep inside its body (a door swung shut onto it, an edit or undo that put a wall or furniture
   * where it stands, a spawn point too close to something) would pin it in place for good. Such a collider
   * stops colliding until the walker has stepped out of it. The floor and the map's end always stay solid.
   *
   * The body is round (Babylon's ellipsoid), so depth is measured from its axis: a square stand-in reaches
   * past the ellipsoid at its corners, and walking diagonally past a door jamb let go of the wall, which the
   * walker could then walk into (and, inside it, see through every wall around).
   */
  private freeTheWalker(): void {
    for (const mesh of this.ghosts) {
      if (mesh.isDisposed()) this.ghosts.delete(mesh);
    }
    if (this.cameras.mode !== "first-person" || this.xr.current?.tabletop || this.isDriven) return;
    const walker = this.body;
    const { ellipsoid, ellipsoidOffset, position } = walker;
    const radius = ellipsoid.x;
    // Babylon centers the collision ellipsoid at position - ellipsoid.y + ellipsoidOffset: sample the body's
    // axis a radius above the feet, at the middle, and a radius below the head.
    const middle = position.y - ellipsoid.y + ellipsoidOffset.y;
    const axis = [middle - ellipsoid.y + radius, middle, middle + ellipsoid.y - radius];
    for (const mesh of this.ghosts) {
      if (depthInto(mesh, position.x, position.z, axis, radius) <= CLEAR) {
        mesh.checkCollisions = true;
        this.ghosts.delete(mesh);
      }
    }
    for (const mesh of this.scene.meshes) {
      if (!mesh.checkCollisions || !mesh.isEnabled()) continue;
      const kind = (mesh.metadata as MeshMeta | undefined)?.kind;
      if (!kind || ALWAYS_SOLID.has(kind)) continue;
      if (depthInto(mesh, position.x, position.z, axis, radius) > EMBEDDED) {
        mesh.checkCollisions = false;
        this.ghosts.add(mesh);
      }
    }
  }

  /** Guardrail: whatever happens (a gap in a collider, a glitch), the walker never leaves the map. */
  private keepOnTheMap(): void {
    const spec = this.spec;
    if (!spec || this.cameras.mode !== "first-person" || this.xr.current?.tabletop || this.isDriven) return;
    const body = this.body;
    const { position } = body;
    const [x0, , z0] = spec.mapBounds.min;
    const [x1, , z1] = spec.mapBounds.max;
    const off =
      position.y < FELL_BELOW ||
      position.x < x0 - OUT_OF_MAP ||
      position.x > x1 + OUT_OF_MAP ||
      position.z < z0 - OUT_OF_MAP ||
      position.z > z1 + OUT_OF_MAP;
    if (off) {
      const [x, y, z] = spec.camera.position;
      // In the headset the height is the person's real head height: keep it.
      position.set(x, this.xr.camera ? Math.max(position.y, 0) : y, z);
      body.cameraDirection.setAll(0);
    }
  }

  dispose(): void {
    window.removeEventListener("resize", this.onResize);
    this.xr.dispose();
    this.sounds.dispose();
    this.cameras.dispose();
    this.registry.disposeAll();
    this.labels.dispose();
    this.furniture.dispose();
    this.doors.dispose();
    this.surroundings.dispose();
    this.trail.dispose();
    this.ghost.dispose();
    this.swings.dispose();
    this.zones.dispose();
    this.shell.dispose();
    this.materials.dispose();
    this.highlight.dispose();
    this.scene.dispose();
    this.engine.dispose();
  }
}
