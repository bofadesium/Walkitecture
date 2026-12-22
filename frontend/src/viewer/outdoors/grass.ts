import { type Camera, Frustum, Matrix, Mesh, type Plane, type Scene, type ShaderMaterial, type TransformNode, Vector3, VertexData } from "@babylonjs/core";
import { randomFrom } from "./geometry";
import type { Rect } from "./lot";
import type { OutdoorMaterials } from "./materials";

/**
 * One ring of grass around the walker. Near your feet the blades are dense, thin and curved; farther out they are
 * fewer, wider and simpler, so the grass costs about the same everywhere. The rings overlap: each fades out on its own.
 */
interface Layer {
  name: string;
  /** Side of the square patch of blades that is repeated (m). */
  patch: number;
  /** Blades per m². */
  density: number;
  /** Bends along a blade. */
  segments: number;
  /** Width of a blade at its root (m). */
  thickness: number;
  /** Where the blades start to thin out and where the last ones stand, as a share of the setting's reach. */
  fade: [number, number];
}

const LAYERS: Layer[] = [
  { name: "near", patch: 2, density: 950, segments: 3, thickness: 0.0055, fade: [0.07, 0.17] },
  { name: "middle", patch: 4, density: 95, segments: 2, thickness: 0.009, fade: [0.2, 0.45] },
  { name: "far", patch: 8, density: 14, segments: 1, thickness: 0.016, fade: [0.5, 1] },
];

/** Shares of the blades to draw, from a fast computer down to none: see `Grass.adapt`. */
const LEVELS = [1, 0.6, 0.35, 0.18, 0.08, 0];
/** A headset draws everything twice, once per eye: it starts at this level. */
const HEADSET_LEVEL = 2;
/** Frames a level is watched for before it is lowered. */
const WATCH_FRAMES = 24;
/** The longest a frame may take before there is less grass (ms): a headset must keep up with your head. */
const SLOW_FRAME = 28;
const SLOW_FRAME_HEADSET = 20;

/** A patch of blades with their roots spread evenly at random, sorted so that the first ones alone also cover it. */
function patchData(layer: Layer, seed: number): { data: VertexData; blades: Float32Array; perBlade: number } {
  const random = randomFrom(seed);
  const side = Math.round(layer.patch * Math.sqrt(layer.density));
  const count = side * side;
  const rows = layer.segments; // rows of two points, then the tip
  const points = rows * 2 + 1;
  const positions = new Float32Array(count * points * 3);
  const blades = new Float32Array(count * points * 4);
  const indices = new Uint32Array(count * (rows * 2 - 1) * 3);
  // One root per cell of a grid, taken in random order.
  const cells = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  let index = 0;
  cells.forEach((cell, n) => {
    const x = ((cell % side) + random()) / side - 0.5;
    const z = (Math.floor(cell / side) + random()) / side - 0.5;
    const heading = random() * Math.PI * 2;
    const own = random();
    const first = n * points;
    for (let p = 0; p < points; p++) {
      const tip = p === points - 1;
      positions.set([x * layer.patch, tip ? 1 : Math.floor(p / 2) / rows, z * layer.patch], (first + p) * 3);
      blades.set([tip ? 0 : p % 2 ? 1 : -1, heading, (n + 0.5) / count, own], (first + p) * 4);
    }
    for (let row = 0; row < rows; row++) {
      const a = first + row * 2;
      if (row < rows - 1) indices.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], index);
      else indices.set([a, a + 1, a + 2], index);
      index += row < rows - 1 ? 6 : 3;
    }
  });
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  return { data, blades, perBlade: (rows * 2 - 1) * 3 };
}

/** Real blades of grass in a ring around whoever walks there, moving with them. */
export class Grass {
  private readonly layers: {
    layer: Layer;
    mesh: Mesh;
    material: ShaderMaterial;
    matrices: Float32Array;
    blades: number;
    perBlade: number;
  }[] = [];
  private frames: number[] = [];
  private readonly planes = Array.from({ length: 2 }, () => Frustum.GetPlanes(Matrix.Identity()));

  /** `reach`: how far blades are drawn (m); `bare`: areas without grass, whose patches are skipped. */
  constructor(
    scene: Scene,
    private readonly parent: TransformNode,
    materials: OutdoorMaterials,
    private readonly reach: number,
    private readonly bare: Rect[],
    /** Which of the LEVELS is on: 0 draws every blade, higher ones fewer. */
    public level: number,
    /** Called with the share of blades drawn: the ground under them is darker where they stand. */
    private readonly onLevel: (share: number) => void,
  ) {
    LAYERS.forEach((layer, i) => {
      const { data, blades, perBlade } = patchData(layer, 71 + i);
      const mesh = new Mesh(`outdoors:grass:${layer.name}`, scene);
      data.applyToMesh(mesh);
      mesh.setVerticesData("blade", blades, false, 4);
      mesh.parent = parent;
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.doNotSyncBoundingInfo = true;
      const across = Math.ceil((2 * reach * layer.fade[1]) / layer.patch) + 2;
      const matrices = new Float32Array(across * across * 16);
      mesh.thinInstanceSetBuffer("matrix", matrices, 16, false);
      mesh.thinInstanceCount = 0;
      const material = materials.blades(layer.name);
      material.setFloat("thickness", layer.thickness);
      mesh.material = material;
      this.layers.push({ layer, mesh, material, matrices, blades: blades.length / 4 / (layer.segments * 2 + 1), perBlade });
    });
    this.setLevel(level);
  }

  get meshes(): Mesh[] {
    return this.layers.map(({ mesh }) => mesh);
  }

  /** Share of the blades drawn now, 0 to 1. */
  get share(): number {
    return LEVELS[this.level];
  }

  /** Blades in view right now (for tests). */
  get count(): number {
    const drawn = this.layers.filter(({ mesh }) => mesh.isEnabled());
    return drawn.reduce((sum, { mesh, blades }) => sum + mesh.thinInstanceCount * Math.round(blades * this.share), 0);
  }

  setLevel(level: number): void {
    this.level = Math.max(0, Math.min(LEVELS.length - 1, level));
    this.frames = [];
    const share = this.share;
    for (const { layer, mesh, material, blades, perBlade } of this.layers) {
      // The first blades of a patch are spread over all of it, so fewer of them only makes the grass thinner.
      if (mesh.subMeshes[0]) mesh.subMeshes[0].indexCount = Math.max(perBlade, Math.round(blades * share) * perBlade);
      material.setVector3("reach", new Vector3(this.reach * layer.fade[0], this.reach * layer.fade[1], share));
      material.setFloat("thickness", layer.thickness / Math.sqrt(Math.max(share, 0.1)));
      mesh.setEnabled(share > 0);
    }
    this.onLevel(share);
  }

  /**
   * Draws less grass when the device can't keep up, step by step, and never more again: frames that take long because
   * something loads don't count, because the middle one of many decides.
   */
  adapt(frameMs: number, headset: boolean): void {
    if (this.share === 0) return;
    if (headset && this.level < HEADSET_LEVEL) this.setLevel(HEADSET_LEVEL);
    this.frames.push(frameMs);
    if (this.frames.length < WATCH_FRAMES) return;
    const middle = [...this.frames].sort((a, b) => a - b)[WATCH_FRAMES / 2];
    this.frames = [];
    const limit = headset ? SLOW_FRAME_HEADSET : SLOW_FRAME;
    if (middle > limit) this.setLevel(this.level + (middle > limit * 4 ? LEVELS.length : middle > limit * 2 ? 2 : 1));
  }

  /** Puts patches where the camera looks. Call once a frame, before drawing. */
  update(camera: Camera): void {
    if (this.share === 0) return;
    const eyes = camera.rigCameras.length ? camera.rigCameras : [camera];
    if (eyes[0] === camera) camera.getViewMatrix(); // where it stands now, not on the last frame
    const views: Plane[][] = eyes.slice(0, 2).map((eye, i) => {
      Frustum.GetPlanesToRef(eye.getTransformationMatrix(), this.planes[i]);
      return this.planes[i];
    });
    const walker = camera.position;
    const [cos, sin] = [Math.cos(this.parent.rotation.y), Math.sin(this.parent.rotation.y)];
    const [dx, dz] = [walker.x - this.parent.position.x, walker.z - this.parent.position.z];
    const [cx, cz] = [dx * cos - dz * sin, dx * sin + dz * cos];
    for (const { layer, mesh, material, matrices } of this.layers) {
      const { patch } = layer;
      const radius = this.reach * layer.fade[1];
      const half = patch / 2;
      const size = half * Math.SQRT2 + 0.6; // plus some for tall blades, and for a head that turns during the frame
      let count = 0;
      const steps = Math.ceil(radius / patch);
      const [i0, j0] = [Math.round(cx / patch), Math.round(cz / patch)];
      for (let i = i0 - steps; i <= i0 + steps; i++) {
        for (let j = j0 - steps; j <= j0 + steps; j++) {
          const [x, z] = [i * patch, j * patch];
          const nearest = Math.hypot(Math.max(Math.abs(x - cx) - half, 0), Math.max(Math.abs(z - cz) - half, 0));
          if (nearest > radius) continue;
          const [wx, wz] = [this.parent.position.x + x * cos + z * sin, this.parent.position.z - x * sin + z * cos];
          const inView = views.some((planes) => planes.every((p) => p.normal.x * wx + p.normal.y * 0.2 + p.normal.z * wz + p.d > -size));
          if (!inView) continue;
          if (this.bare.some((r) => x - half >= r.x0 && x + half <= r.x1 && z - half >= r.z0 && z + half <= r.z1)) continue;
          // Each patch is turned by a multiple of 90° of its own, so the repeat doesn't show.
          const turn = ((i * 7 + j * 13) % 4 + 4) % 4;
          const [c, s] = [[1, 0, -1, 0][turn], [0, 1, 0, -1][turn]];
          matrices.set([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, x, 0, z, 1], count * 16);
          count++;
        }
      }
      mesh.setEnabled(count > 0); // without instances the bare patch itself would be drawn
      if (!count) continue;
      mesh.thinInstanceCount = count;
      mesh.thinInstanceBufferUpdated("matrix");
      material.setVector3("walker", walker);
    }
  }
}
