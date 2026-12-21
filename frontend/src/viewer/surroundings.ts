import { Color3, Mesh, type Scene, StandardMaterial, Texture, VertexData } from "@babylonjs/core";
import type { BabylonSceneSpec, MeshMeta } from "./types";

/**
 * What you see around the building in first person: a real 360° photo (an equirectangular panorama from
 * Poly Haven, CC0; files in public/backgrounds, credits in its CREDITS.md) on a dome around the plan.
 *
 * The dome's lower half is flattened onto the ground ("ground projection"): the grass or pavement in the
 * photo becomes a real floor around the house, seen in perspective as you walk over it, while the trees,
 * houses, hills and sky stay far away at the dome's rim. This replaces the photo walls and sky box that used
 * to close the map; the walls are still there, invisible, so the walker can't leave the map.
 */
export interface SurroundingsPreset {
  id: string;
  label: string;
  url: string;
  /** Heading (rad, clockwise from above) the middle of the photo faces. */
  yaw: number;
}

/** Yaws turn each photo's sun toward the scene's sunlight (engine.ts: from +x, +z, about 53° right of +z). */
export const SURROUNDINGS: SurroundingsPreset[] = [
  { id: "meadow", label: "Meadow", url: "/backgrounds/meadow.jpg", yaw: 0.3 },
  { id: "park", label: "Park", url: "/backgrounds/park.jpg", yaw: 0 },
  { id: "suburb", label: "Suburb", url: "/backgrounds/suburb.jpg", yaw: 0.3 },
];

/** Dome radius (m): the horizon is this far away, so it barely moves while you walk around the plan. */
const RADIUS = 300;
/** How high the panorama's camera stood above the ground (m): Poly Haven shoots at about eye level. */
const PHOTO_CAMERA_HEIGHT = 1.7;
/**
 * The photo is projected as if it had been taken from higher up, so that wherever you can walk, the ground
 * under you comes from the photo's clean, sharp near ground (the panoramas have nothing standing close to the
 * camera) instead of being stretched in from near the horizon, where trees, fences and their shadows would be
 * smeared over the grass. The map's corners are seen this far below the horizon from the projection's center:
 * about 32° is the sharpest (the photo's pixels are smallest there); the grass gets bigger by the same factor
 * as the height, which reads as an ordinary lawn from eye level. The cap keeps huge plans from blowing it up.
 */
const CORNER_DIP = (32 * Math.PI) / 180;
const MAX_PROJECTION_HEIGHT = 20;
/** The flattened ground sits just under the house's floors (top at 0), so they always win. */
const GROUND_Y = -0.02;
/** Columns around the dome; ground rings (by distance) and sky rings (by elevation). */
const COLUMNS = 128;
const GROUND_RINGS = 96;
const SKY_RINGS = 48;
/** The nearest and farthest ground rings, in projection heights from the dome's center. */
const NEAR_RING = 0.15;
const FAR_RING = 240;

const KEY = "walkitecture.surroundings";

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

/**
 * Elevation angles (rad, from -π/2 straight down to +π/2 straight up) of the dome's rings. Below the horizon
 * the rings are spaced by their distance on the ground (geometrically, so they look evenly spaced in
 * perspective and the photo is mapped onto the ground without visible bending); above it, evenly by angle.
 */
function ringElevations(): number[] {
  const rings = [-Math.PI / 2];
  for (let k = 0; k <= GROUND_RINGS; k++) rings.push(-Math.atan(1 / (NEAR_RING * (FAR_RING / NEAR_RING) ** (k / GROUND_RINGS))));
  for (let k = 0; k <= SKY_RINGS; k++) rings.push((k / SKY_RINGS) * (Math.PI / 2));
  return rings;
}

/**
 * The dome's geometry around its center (the panorama's camera, `height` above the ground): a sphere of
 * RADIUS whose points below the horizon are pulled in along their ray onto the ground plane, with a smooth
 * blend back to the sphere just under the horizon (the same construction as three.js's GroundedSkybox).
 * Texture coordinates follow the ray, so the photo is seen undistorted from the center and in true
 * perspective on the ground from anywhere else.
 */
function domeVertexData(height: number): VertexData {
  const elevations = ringElevations();
  const positions: number[] = [];
  const uvs: number[] = [];
  const blendBelow = -1.5 * height; // sphere y (m) where the ground starts to blend into the rim
  for (const elevation of elevations) {
    for (let j = 0; j <= COLUMNS; j++) {
      const u = j / COLUMNS;
      const heading = (u - 0.5) * 2 * Math.PI; // u = 0.5 (the photo's middle) faces +z; right in the photo is clockwise
      let x = Math.sin(heading) * Math.cos(elevation) * RADIUS;
      let y = Math.sin(elevation) * RADIUS;
      let z = Math.cos(heading) * Math.cos(elevation) * RADIUS;
      if (y < 0) {
        const f = y < blendBelow ? -height / y : 1 - (y * y) / (3 * blendBelow * blendBelow);
        x *= f;
        y *= f;
        z *= f;
      }
      positions.push(x, y, z);
      uvs.push(u, 0.5 + elevation / Math.PI);
    }
  }
  const indices: number[] = [];
  const row = COLUMNS + 1;
  for (let i = 0; i < elevations.length - 1; i++) {
    for (let j = 0; j < COLUMNS; j++) {
      const a = i * row + j;
      const b = a + row;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.uvs = uvs;
  return data;
}

export class Surroundings {
  private readonly mesh: Mesh;
  private readonly material: StandardMaterial;
  private texture: Texture | null = null;
  private current: SurroundingsPreset;
  /** Height of the projection's center above the ground (m), for the plan now loaded. */
  private height = 0;

  constructor(private readonly scene: Scene) {
    this.mesh = new Mesh("surroundings", scene);
    this.mesh.isPickable = false;
    this.mesh.checkCollisions = false;
    this.mesh.isVisible = false; // shown in first person once a plan is loaded (Viewer.syncMode)
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.metadata = { objectId: "surroundings", kind: "surroundings" } satisfies MeshMeta;
    this.material = new StandardMaterial("mat:surroundings", scene);
    this.material.disableLighting = true; // a photo: shown as is, not lit like the house
    this.material.diffuseColor = Color3.Black();
    this.material.specularColor = Color3.Black();
    this.material.emissiveColor = new Color3(0.62, 0.72, 0.6); // until the photo arrives: a hazy green-grey
    this.material.backFaceCulling = false;
    this.mesh.material = this.material;
    this.current = SURROUNDINGS.find((preset) => preset.id === loadSurroundings()) ?? SURROUNDINGS[0];
  }

  get id(): string {
    return this.current.id;
  }

  /** The address of the photo on show, once it has loaded (null until then). */
  get shown(): string | null {
    return this.texture?.url ?? null;
  }

  /** Centers the dome on the plan (its map's middle), sized for the plan, and loads the photo if needed. */
  place(spec: BabylonSceneSpec): void {
    const [x0, , z0] = spec.mapBounds.min;
    const [x1, , z1] = spec.mapBounds.max;
    const corner = Math.hypot(x1 - x0, z1 - z0) / 2;
    const height = Math.min(MAX_PROJECTION_HEIGHT, Math.max(PHOTO_CAMERA_HEIGHT, corner * Math.tan(CORNER_DIP)));
    if (Math.abs(height - this.height) > 0.01) {
      domeVertexData(height).applyToMesh(this.mesh, true);
      this.height = height;
    }
    this.mesh.position.set((x0 + x1) / 2, GROUND_Y + height, (z0 + z1) / 2);
    this.mesh.rotation.y = this.current.yaw;
    if (!this.texture) this.show(this.current);
  }

  /** Switches to another preset (remembered for next time). */
  set(id: string): void {
    const preset = SURROUNDINGS.find((p) => p.id === id);
    if (!preset || preset.id === this.current.id) return;
    this.current = preset;
    saveSurroundings(id);
    this.mesh.rotation.y = preset.yaw;
    this.show(preset);
  }

  private show(preset: SurroundingsPreset): void {
    const texture = new Texture(preset.url, this.scene, false, true, Texture.TRILINEAR_SAMPLINGMODE, () => {
      if (this.current !== preset) return texture.dispose(); // another preset was picked meanwhile
      const previous = this.texture;
      this.texture = texture;
      this.material.emissiveTexture = texture;
      this.material.emissiveColor = Color3.Black();
      previous?.dispose();
    });
    texture.wrapU = Texture.WRAP_ADDRESSMODE;
    texture.wrapV = Texture.CLAMP_ADDRESSMODE;
    texture.anisotropicFilteringLevel = 8; // keeps the ground sharp at a glancing angle
  }

  dispose(): void {
    this.texture?.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}
