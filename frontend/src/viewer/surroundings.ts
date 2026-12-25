import type { Mesh, Observer, Scene } from "@babylonjs/core";
import { Landscape, type Setting } from "./outdoors/landscape";
import { type Lot, layLot } from "./outdoors/lot";
import { RURAL, rural } from "./outdoors/rural";
import { SUBURBAN, suburban } from "./outdoors/suburban";
import type { Point3 } from "./roof";
import type { BabylonSceneSpec } from "./types";

/**
 * What you see around the building in first person: a lot with real blades of grass and a fence on its property line,
 * in a neighborhood or in the countryside. Everything within walking distance and well past it is 3D (outdoors/), so
 * it moves past you as you walk; only the sky and what stands on the horizon are a photo (Poly Haven, CC0; credits in
 * public/outdoors/CREDITS.md).
 *
 * The fence stands where the walkable map ends (the scene spec's `mapBounds`): invisible walls right there, from the
 * same spec, stop the walker. A floor plan doesn't say where its property lines are, so this lot is an assumption.
 */
export interface SurroundingsPreset extends Setting {
  label: string;
}

/** Sky yaws turn each photo's sun, 36° right of its middle, to where the scene's sunlight comes from. */
export const SURROUNDINGS: SurroundingsPreset[] = [
  { id: "suburban", label: "Suburban street", palette: SUBURBAN, skyYaw: 0.3, layOut: suburban },
  { id: "rural", label: "Countryside", palette: RURAL, skyYaw: 0.3, layOut: rural },
];

const KEY = "walkitecture.surroundings";

/** The remembered choice; the first one when there is none (or one that no longer exists). */
export function loadSurroundings(): string {
  try {
    const id = localStorage.getItem(KEY);
    return SURROUNDINGS.some((preset) => preset.id === id) ? id! : SURROUNDINGS[0].id;
  } catch {
    return SURROUNDINGS[0].id;
  }
}

export function saveSurroundings(id: string): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // private mode: not remembered
  }
}

/** Phones and headsets start with less grass than computers (levels of outdoors/grass.ts). */
function firstGrassLevel(): number {
  return window.matchMedia("(pointer: coarse)").matches ? 2 : 0;
}

export class Surroundings {
  private current: SurroundingsPreset;
  /** Built when first shown, and again when the preset or the lot changes. */
  private landscape: Landscape | null = null;
  private lot: Lot | null = null;
  private visible = false;
  private grassLevel = firstGrassLevel();
  private readonly observer: Observer<Scene>;

  constructor(
    private readonly scene: Scene,
    /** Called with every newly built landscape's meshes. */
    private readonly onBuilt: (meshes: Mesh[]) => void,
    /** Starts with this preset instead of the remembered one, and remembers no change. */
    private readonly fixed: string | null = null,
  ) {
    const id = fixed ?? loadSurroundings();
    this.current = SURROUNDINGS.find((preset) => preset.id === id) ?? SURROUNDINGS[0];
    this.observer = scene.onBeforeRenderObservable.add(() => {
      const camera = scene.activeCamera;
      if (this.visible && camera) this.landscape?.update(camera, scene.getEngine().getDeltaTime(), performance.now() / 1000);
    });
  }

  get id(): string {
    return this.current.id;
  }

  /** The preset on show, once its sky photo has loaded (null until then). */
  get shown(): string | null {
    return this.visible && this.landscape?.ready ? this.landscape.setting.id : null;
  }

  /** The grass on show (its amount follows the device's speed). */
  get grass(): Landscape["grass"] | null {
    return this.landscape?.grass ?? null;
  }

  /** Lays the lot around the plan, whose roof (its convex solids) throws a shadow on it. Edits that leave the plan's outline and outside doors alone change nothing. */
  place(spec: BabylonSceneSpec, roof: Point3[][]): void {
    const lot = layLot(spec, roof);
    if (JSON.stringify(lot) === JSON.stringify(this.lot)) return;
    this.lot = lot;
    this.rebuild();
  }

  /** The trees in the yard, as squares on the ground: solid, but not in the scene spec. */
  get trees(): { x: number; z: number; size: number }[] {
    return (this.landscape?.meshes ?? [])
      .filter((mesh) => mesh.name === "outdoors:trunk")
      .map((mesh) => {
        const { centerWorld, extendSizeWorld } = mesh.getBoundingInfo().boundingBox;
        return { x: centerWorld.x, z: centerWorld.z, size: 2 * Math.max(extendSizeWorld.x, extendSizeWorld.z) };
      });
  }

  /** Switches to another preset (remembered for next time). */
  set(id: string): void {
    const preset = SURROUNDINGS.find((p) => p.id === id);
    if (!preset || preset === this.current) return;
    this.current = preset;
    if (this.fixed === null) saveSurroundings(id);
    this.rebuild();
  }

  /** Shows or hides everything, the trees' trunks you bump into included. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible && !this.landscape) this.rebuild();
    this.landscape?.setVisible(visible);
  }

  private rebuild(): void {
    const previous = this.landscape;
    if (previous) this.grassLevel = previous.grass.level;
    // The new one first: pictures that both use stay loaded.
    this.landscape = this.lot && this.visible ? new Landscape(this.scene, this.current, this.lot, this.grassLevel) : null;
    previous?.dispose();
    if (this.landscape) this.onBuilt(this.landscape.meshes);
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    this.landscape?.dispose();
    this.landscape = null;
  }
}
