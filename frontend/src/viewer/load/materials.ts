import { Color3, type Scene, StandardMaterial, Texture } from "@babylonjs/core";
import type { Finishes } from "../finishes";
import type { BabylonSceneSpec, BoxMeshSpec } from "../types";
import { patternTexture } from "./patterns";

/** A material's picture, how many meters one repeat covers, and how bright it is drawn (1: as it is). */
interface Picture {
  url: string;
  size: number;
  level?: number;
}

const WALL_PICTURES: Record<Finishes["walls"], Picture> = {
  plaster: { url: "/building/plaster.jpg", size: 2.4, level: 1.07 },
  wood: { url: "/building/wood.jpg", size: 1.9 },
};
const FLOOR_PICTURES: Record<Finishes["floor"], Picture> = {
  tiles: { url: "/building/tiles.jpg", size: 2.7 },
  planks: { url: "/building/planks.jpg", size: 1.7 },
};
// The outdoor pictures average 0.7: brightened back to the material's own color.
const SHINGLES: Picture = { url: "/outdoors/shingles.jpg", size: 2.4, level: 1.4 };
const CONCRETE: Picture = { url: "/outdoors/concrete.jpg", size: 2.5, level: 1.4 };

/** The parts of the plan's shell that aren't boxes of the scene spec (load/shell.ts), and their colors. */
const SHELL = {
  paving: { color: "#b5b2aa", picture: CONCRETE },
  shingles: { color: "#5f5a57", picture: SHINGLES },
  deck: { color: "#8d8c88", picture: CONCRETE },
  trim: { color: "#f1efe9", picture: null },
  divider: { color: "#3d2a1c", picture: null },
} as const;
export type ShellPart = keyof typeof SHELL;

/** Clearer than the scenes say (0.35), or everything outside looks gray through a window. */
const GLASS = 0.17;
/** Light that a room throws back at itself, on top of the sun and the sky: without it, ceilings are the darkest thing indoors. */
const BOUNCED: Record<string, number> = { wall: 0.12, ceiling: 0.46 };

/** Shared materials: one for all walls and one for the floor, in the chosen finish, and one per other kind. */
export class Materials {
  private readonly cache = new Map<string, StandardMaterial>();
  private readonly pictures = new Map<string, Texture>();

  constructor(
    private readonly scene: Scene,
    private finishes: Finishes,
  ) {}

  private picture({ url, size, level = 1 }: Picture): Texture {
    let texture = this.pictures.get(url);
    if (!texture) {
      texture = new Texture(url, this.scene, false, true, Texture.TRILINEAR_SAMPLINGMODE);
      texture.uScale = texture.vScale = 1 / size;
      texture.level = level;
      texture.anisotropicFilteringLevel = 8;
      this.pictures.set(url, texture);
    }
    return texture;
  }

  /** Loads the pictures of all walls and floors. */
  loadAll(): void {
    for (const picture of [...Object.values(WALL_PICTURES), ...Object.values(FLOOR_PICTURES)]) this.picture(picture);
  }

  private make(name: string, color: string): StandardMaterial {
    const material = new StandardMaterial(`mat:${name}`, this.scene);
    material.diffuseColor = Color3.FromHexString(color);
    material.specularColor = new Color3(0.05, 0.05, 0.05);
    this.cache.set(name, material);
    return material;
  }

  get(kind: string, spec: BabylonSceneSpec): StandardMaterial {
    const name = kind === "header" || kind === "sill" ? "wall" : kind;
    const existing = this.cache.get(name);
    if (existing) return existing;
    const def = spec.materials[name] ?? { color: "#cccccc", alpha: 1 };
    const material = this.make(name, def.color);
    const alpha = name === "glass" ? GLASS : (def.alpha ?? 1);
    if (alpha < 1) {
      material.alpha = alpha;
      material.backFaceCulling = false;
    }
    material.ambientColor = Color3.White().scale(BOUNCED[name] ?? 0);
    if (name === "wall") {
      material.metadata = { plaster: material.diffuseColor.clone() };
      material.useLightmapAsShadowmap = true; // the pattern is multiplied with the wall
      this.applyWalls(material);
    }
    if (name === "floor") this.applyFloor(material);
    return material;
  }

  /** Material for a box: the shared one for its kind. */
  forBox(box: BoxMeshSpec, spec: BabylonSceneSpec): StandardMaterial {
    return this.get(box.kind, spec);
  }

  forShell(part: ShellPart): StandardMaterial {
    const existing = this.cache.get(part);
    if (existing) return existing;
    const { color, picture } = SHELL[part];
    const material = this.make(part, color);
    if (picture) material.diffuseTexture = this.picture(picture);
    material.backFaceCulling = false;
    return material;
  }

  /** Repaints the walls and the floor. */
  setFinishes(finishes: Finishes): void {
    this.finishes = finishes;
    const [walls, floor] = [this.cache.get("wall"), this.cache.get("floor")];
    if (walls) this.applyWalls(walls);
    if (floor) this.applyFloor(floor);
  }

  private applyWalls(material: StandardMaterial): void {
    const { walls, pattern } = this.finishes;
    material.diffuseTexture = this.picture(WALL_PICTURES[walls]);
    // Plaster is painted in the plan's wall color; wood has its own.
    material.diffuseColor = walls === "plaster" ? (material.metadata as { plaster: Color3 }).plaster : Color3.White();
    let drawn = this.pictures.get(`pattern:${pattern}`) ?? null;
    if (pattern !== "none" && !drawn) this.pictures.set(`pattern:${pattern}`, (drawn = patternTexture(this.scene, pattern)));
    material.lightmapTexture = drawn;
  }

  private applyFloor(material: StandardMaterial): void {
    material.diffuseTexture = this.picture(FLOOR_PICTURES[this.finishes.floor]);
    material.diffuseColor = Color3.White();
  }

  dispose(): void {
    for (const material of this.cache.values()) material.dispose();
    for (const picture of this.pictures.values()) picture.dispose();
    this.cache.clear();
    this.pictures.clear();
  }
}
