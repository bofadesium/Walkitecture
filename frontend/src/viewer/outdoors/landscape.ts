import { type Camera, Color3, Mesh, MeshBuilder, type Scene, StandardMaterial, Texture, TransformNode, VertexData } from "@babylonjs/core";
import type { MeshMeta } from "../types";
import type { Point } from "./geometry";
import { Grass } from "./grass";
import { GroundMap } from "./groundMap";
import type { Lot } from "./lot";
import { OutdoorMaterials, type Palette } from "./materials";
import { LAWN_Y, Site } from "./site";

/** A kind of place to put the house in. */
export interface Setting {
  /** Names its sky photo in public/outdoors: `<id>-sky.jpg` and `<id>-horizon.jpg`. */
  id: string;
  palette: Palette;
  /** Heading (rad, clockwise from above) the middle of the sky photo faces, so its sun stands where ours does. */
  skyYaw: number;
  /** Puts the street, fences, trees and neighbors around the lot. */
  layOut: (site: Site) => void;
}

/** Toward the sun: the heading the scene's own sunlight comes from (engine.ts), a bit lower for longer shadows. */
const SUN_HEADING = Math.atan2(0.4, 0.3);
const SUN_ELEVATION = (48 * Math.PI) / 180;

/** The sky photo's two pictures: elevations (degrees) and rings of the dome. The horizon has twice the detail. */
const SKY = { sky: { from: 14, to: 90, rings: 16 }, horizon: { from: -3, to: 14, rings: 4 } } as const;
const SKY_RADIUS = 900; // m: past the end of the ground (site.ts), and hardly moving as you walk around the lot
const SKY_COLUMNS = 96;
const EYE = 1.6; // m above the lawn, where the photo's horizon is level with yours

/** The ground map covers the lot and this much around it (m): shadows and grass heights past that don't show. */
const MAP_MARGIN = 55;
/** Blades of grass are drawn this far (m); past it the ground alone looks the same. */
const GRASS_REACH = 42;
/** How dark the ground is between blades of grass, compared to a lawn drawn without them. */
const THATCH = 0.6;

/** One band of the sky photo on a sphere around the lot. */
function skyBand(scene: Scene, setting: Setting, part: keyof typeof SKY, picture: Texture): Mesh {
  const { from, to, rings } = SKY[part];
  const [positions, uvs, indices]: number[][] = [[], [], []];
  for (let i = 0; i <= rings; i++) {
    const elevation = ((from + ((to - from) * i) / rings) * Math.PI) / 180;
    for (let j = 0; j <= SKY_COLUMNS; j++) {
      const heading = (j / SKY_COLUMNS - 0.5) * 2 * Math.PI;
      const level = Math.cos(elevation) * SKY_RADIUS;
      positions.push(Math.sin(heading) * level, Math.sin(elevation) * SKY_RADIUS, Math.cos(heading) * level);
      uvs.push(j / SKY_COLUMNS, i / rings);
      if (i === rings || j === SKY_COLUMNS) continue;
      const a = i * (SKY_COLUMNS + 1) + j;
      const b = a + SKY_COLUMNS + 1;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const data = new VertexData();
  Object.assign(data, { positions, uvs, indices });
  const mesh = new Mesh(`outdoors:${part}`, scene);
  data.applyToMesh(mesh);
  mesh.rotation.y = setting.skyYaw;
  const material = new StandardMaterial(`outdoors:${part}`, scene);
  material.disableLighting = true; // a photo: shown as it is
  material.diffuseColor = material.specularColor = Color3.Black();
  // Until the photo arrives: the color of the air.
  material.emissiveColor = new Color3(...(setting.palette.haze.map(Math.sqrt) as Point));
  material.backFaceCulling = false;
  picture.wrapU = Texture.WRAP_ADDRESSMODE;
  picture.wrapV = Texture.CLAMP_ADDRESSMODE;
  mesh.material = material;
  return mesh;
}

/** One setting built around one lot: ground, grass, fences, trees, neighbors and the sky. */
export class Landscape {
  /** Everything but the sky, in the lot's own directions. */
  private readonly root: TransformNode;
  private readonly sky: Mesh[];
  private readonly pictures: Texture[];
  private readonly map: GroundMap;
  private readonly materials: OutdoorMaterials;
  readonly grass: Grass;
  private missing = 2;

  constructor(
    scene: Scene,
    readonly setting: Setting,
    readonly lot: Lot,
    /** How much grass to start with (see grass.ts). */
    grassLevel: number,
  ) {
    const { palette, skyYaw } = setting;
    const level = Math.cos(SUN_ELEVATION);
    const sunFrom = (heading: number): Point => [Math.sin(heading) * level, Math.sin(SUN_ELEVATION), Math.cos(heading) * level];

    this.pictures = (["sky", "horizon"] as const).map((part) => {
      const url = `/outdoors/${setting.id}-${part}.jpg`;
      const picture: Texture = new Texture(url, scene, part === "sky", true, Texture.TRILINEAR_SAMPLINGMODE, () => {
        const material = this.sky[part === "sky" ? 0 : 1].material as StandardMaterial;
        material.emissiveTexture = picture;
        material.emissiveColor = Color3.Black();
        this.missing--;
      });
      return picture;
    });
    this.sky = [skyBand(scene, setting, "sky", this.pictures[0]), skyBand(scene, setting, "horizon", this.pictures[1])];
    for (const band of this.sky) band.position.set(lot.center.x, LAWN_Y + EYE, lot.center.z);

    this.root = new TransformNode("outdoors", scene);
    this.root.position.set(lot.center.x, 0, lot.center.z);
    this.root.rotation.y = lot.yaw;
    this.map = new GroundMap(scene, Math.max(lot.width, lot.depth) + 2 * MAP_MARGIN, sunFrom(SUN_HEADING - lot.yaw));
    this.materials = new OutdoorMaterials(scene, palette, sunFrom(SUN_HEADING), this.map, { picture: this.pictures[0], yaw: skyYaw });

    const site = new Site(lot, this.map);
    setting.layOut(site);
    site.boxShadow(lot.house, lot.height);
    for (const solid of lot.roof) this.map.shadow(solid);
    this.map.lawn(lot.house, 0);
    this.map.finish();

    const solids = site.builder.build(scene, this.root, (finish) => this.materials.solid(finish));
    const ground = site.buildGround(scene, this.root, (surface) => this.materials.ground(surface));
    this.grass = new Grass(scene, this.root, this.materials, GRASS_REACH, site.bare, grassLevel, (share) =>
      this.materials.ground("turf").setFloat("thatch", share > 0 ? THATCH : 1),
    );
    const trunks = site.trunks.map(({ x, z, radius }) => {
      const trunk = MeshBuilder.CreateBox("outdoors:trunk", { width: 2 * radius, depth: 2 * radius, height: 3 }, scene);
      trunk.position.set(x, 1.5, z);
      trunk.parent = this.root;
      trunk.isVisible = false;
      trunk.checkCollisions = true;
      return trunk;
    });
    for (const mesh of [...this.sky, ...solids, ...ground, ...this.grass.meshes, ...trunks]) {
      mesh.isPickable = false;
      mesh.metadata = { objectId: "surroundings", kind: "surroundings" } satisfies MeshMeta;
      if (!this.grass.meshes.includes(mesh)) mesh.freezeWorldMatrix();
    }
    for (const mesh of [...solids, ...ground, ...this.sky]) mesh.doNotSyncBoundingInfo = true;
  }

  /** Everything there is to see (the invisible tree trunks too). */
  get meshes(): Mesh[] {
    return [...this.sky, ...(this.root.getChildMeshes() as Mesh[])];
  }

  /** Whether the sky photo has arrived. */
  get ready(): boolean {
    return this.missing === 0;
  }

  setVisible(visible: boolean): void {
    this.root.setEnabled(visible);
    for (const band of this.sky) band.setEnabled(visible);
  }

  /** Once a frame, before drawing: the grass follows the camera, the breeze moves on. */
  update(camera: Camera, frameMs: number, seconds: number): void {
    this.grass.adapt(frameMs, camera.rigCameras.length > 0);
    this.grass.update(camera);
    this.materials.setTime(seconds);
  }

  dispose(): void {
    for (const band of this.sky) band.dispose(false, false);
    for (const band of this.sky) band.material?.dispose();
    this.root.dispose(false, false);
    this.materials.dispose();
    this.map.dispose();
    for (const picture of this.pictures) picture.dispose();
  }
}
