import {
  Color3,
  type Camera,
  DynamicTexture,
  type Mesh,
  MeshBuilder,
  type Scene,
  StandardMaterial,
  TransformNode,
} from "@babylonjs/core";

/** Seconds for the vignette to close in when you start moving with the stick, and to open up when you stop. */
const VIGNETTE_IN = 0.15;
const VIGNETTE_OUT = 0.35;
/** The vignette: a head-locked quad this far in front of the eyes (m), and its half width. */
const VIGNETTE_DISTANCE = 0.3;
const VIGNETTE_HALF = 1;
/** Where it starts to darken and where it is fully dark, as a fraction of its half width (about 40° and 57° off center). */
const VIGNETTE_CLEAR = 0.25;
const VIGNETTE_DARK = 0.47;
const VIGNETTE_KEY = "walkitecture.xr.vignette";

/**
 * Comfort vignette: while the stick moves you (smooth locomotion), the edges of your view darken, which keeps
 * motion sickness down on standalone headsets. It fades in and out quickly and is off while you stand still or
 * walk for real. The left stick's click turns it off and on (remembered in this browser).
 */
export class ComfortVignette {
  private mesh: Mesh | null = null;
  private material: StandardMaterial | null = null;
  private strength = 0;
  private enabledByUser = readEnabled();

  constructor(private readonly scene: Scene) {}

  get enabled(): boolean {
    return this.enabledByUser;
  }

  /** How dark the edges are right now (0: not shown, 1: fully). */
  get level(): number {
    return this.mesh?.isEnabled() ? this.strength : 0;
  }

  toggle(): boolean {
    this.enabledByUser = !this.enabledByUser;
    try {
      localStorage.setItem(VIGNETTE_KEY, this.enabledByUser ? "1" : "0");
    } catch {
      // private mode: not remembered
    }
    return this.enabledByUser;
  }

  /** Every XR frame: `moving` is whether the stick moves you right now. */
  update(camera: Camera, moving: boolean, seconds: number): void {
    const target = moving && this.enabledByUser ? 1 : 0;
    if (target === 0 && this.strength === 0) return this.hide();
    const mesh = this.mesh ?? this.build();
    if (mesh.parent !== camera) mesh.parent = camera;
    const rate = seconds / (target > this.strength ? VIGNETTE_IN : VIGNETTE_OUT);
    this.strength = target > this.strength ? Math.min(target, this.strength + rate) : Math.max(target, this.strength - rate);
    this.material!.alpha = this.strength;
    mesh.setEnabled(this.strength > 0);
  }

  hide(): void {
    this.strength = 0;
    this.mesh?.setEnabled(false);
  }

  private build(): Mesh {
    const size = 256;
    const texture = new DynamicTexture("xr-vignette", size, this.scene, false);
    const context = texture.getContext() as CanvasRenderingContext2D;
    const center = size / 2;
    const gradient = context.createRadialGradient(center, center, VIGNETTE_CLEAR * center, center, center, VIGNETTE_DARK * center);
    gradient.addColorStop(0, "rgba(0,0,0,0)");
    gradient.addColorStop(1, "rgba(0,0,0,1)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
    texture.hasAlpha = true;
    texture.update();

    const material = new StandardMaterial("xr-vignette", this.scene);
    material.disableLighting = true;
    material.diffuseColor = Color3.Black();
    material.emissiveColor = Color3.Black();
    material.opacityTexture = texture;
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.alpha = 0;
    this.material = material;

    const mesh = MeshBuilder.CreatePlane("xr-vignette", { size: VIGNETTE_HALF * 2 }, this.scene);
    mesh.material = material;
    mesh.position.set(0, 0, VIGNETTE_DISTANCE);
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.alwaysSelectAsActiveMesh = true; // head-locked: never culled
    // Drawn last, over everything (rendering groups clear the depth buffer in between).
    mesh.renderingGroupId = 3;
    mesh.setEnabled(false);
    this.mesh = mesh;
    return mesh;
  }

  dispose(): void {
    this.mesh?.dispose(false, true);
    this.mesh = null;
    this.material = null;
  }
}

function readEnabled(): boolean {
  try {
    return localStorage.getItem(VIGNETTE_KEY) !== "0";
  } catch {
    return true;
  }
}

const TABLE_COLOR = Color3.FromHexString("#8a6a4a");
const FLOOR_COLOR = Color3.FromHexString("#d9d4cc");
/** m of table around the model, the tabletop's thickness, and the room-floor disc's radius (VR only). */
const TABLE_MARGIN = 0.08;
const TABLE_THICKNESS = 0.04;
const FLOOR_RADIUS = 2.5;

/**
 * The tabletop view's furniture: a round table under the model and, in VR, a floor under your feet, so the
 * model doesn't float in the sky. Sizes are in real meters; `place` converts them to scene units at the
 * model's scale.
 */
export class TabletopStand {
  private root: TransformNode | null = null;
  private floor: Mesh | null = null;

  constructor(private readonly scene: Scene) {}

  get visible(): boolean {
    return !!this.root?.isEnabled();
  }

  /**
   * `center`: the model's middle (scene x, z); `radius`: its half diagonal (scene units); `tableHeight`: the
   * model's floor above the real floor (m); `scale`: scene units per real meter; `floor`: show the room floor.
   */
  place(center: { x: number; z: number }, radius: number, tableHeight: number, scale: number, floor: boolean): void {
    const root = this.root ?? this.build();
    root.position.set(center.x, 0, center.z);
    root.scaling.setAll(scale);
    const top = root.getChildMeshes(true).find((m) => m.name === "xr-table-top")!;
    const leg = root.getChildMeshes(true).find((m) => m.name === "xr-table-leg")!;
    const realRadius = radius / scale + TABLE_MARGIN;
    top.scaling.set(realRadius * 2, 1, realRadius * 2);
    top.position.y = -TABLE_THICKNESS / 2 - 0.002;
    const legHeight = Math.max(tableHeight - TABLE_THICKNESS, 0.01);
    leg.scaling.set(1, legHeight, 1);
    leg.position.y = -TABLE_THICKNESS - legHeight / 2;
    this.floor!.position.y = -tableHeight;
    this.floor!.setEnabled(floor);
    root.setEnabled(true);
  }

  hide(): void {
    this.root?.setEnabled(false);
  }

  private build(): TransformNode {
    const root = new TransformNode("xr-tabletop", this.scene);
    const material = (name: string, color: Color3) => {
      const m = new StandardMaterial(name, this.scene);
      m.diffuseColor = color;
      m.specularColor = Color3.Black();
      return m;
    };
    const top = MeshBuilder.CreateCylinder("xr-table-top", { diameter: 1, height: TABLE_THICKNESS, tessellation: 48 }, this.scene);
    top.material = material("xr-table", TABLE_COLOR);
    const leg = MeshBuilder.CreateCylinder("xr-table-leg", { diameter: 0.12, height: 1, tessellation: 16 }, this.scene);
    leg.material = top.material;
    const floor = MeshBuilder.CreateDisc("xr-room-floor", { radius: FLOOR_RADIUS, tessellation: 64 }, this.scene);
    floor.rotation.x = Math.PI / 2;
    floor.material = material("xr-room-floor", FLOOR_COLOR);
    for (const mesh of [top, leg, floor]) {
      mesh.parent = root;
      mesh.isPickable = false;
      mesh.checkCollisions = false;
    }
    this.floor = floor;
    root.setEnabled(false);
    this.root = root;
    return root;
  }

  dispose(): void {
    this.root?.dispose(false, true);
    this.root = null;
    this.floor = null;
  }
}
