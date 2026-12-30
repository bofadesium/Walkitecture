import type { Material, Mesh, Scene } from "@babylonjs/core";
import type { Divider } from "../dividers";
import type { Footprint } from "../footprint";
import { buildRoof, type Point3, type RoofKind, type RoofPart } from "../roof";
import type { BabylonSceneSpec, MeshMeta } from "../types";
import { Faces } from "./faces";
import type { Materials } from "./materials";

/** The paving around the house's floor, just below it but above the lawn (outdoors/site.ts) (m). */
const PAVING_Y = -0.012;
/** The pieces of a floor and of a ceiling reach this far into each other (m), or dots of light show in a row where they meet. */
const LAP = 0.002;
/** A divider: a low strip of wood you walk over (m). */
const DIVIDER = { width: 0.09, top: 0.05, height: 0.014 };

/**
 * What closes the building at the bottom and the top, in its real outline: the floor, the ceiling, the roof and the
 * strips on the floor between rooms with no wall between them. None of it is solid (the spec's own floor box is).
 */
export class Shell {
  private parts: Mesh[] = [];
  private roof: Mesh[] = [];
  private strips: Mesh | null = null;
  /** Corners of the roof's convex solids, for its shadow. */
  roofSolids: Point3[][] = [];

  constructor(
    private readonly scene: Scene,
    private readonly materials: Materials,
  ) {}

  build(spec: BabylonSceneSpec, footprint: Footprint, roof: RoofKind): void {
    this.clear();
    const level = (mask: Uint8Array, y: number, up: 1 | -1) => {
      const faces = new Faces();
      for (const { u0, v0, u1, v1 } of footprint.blocks(mask)) {
        const corners = [[u0 - LAP, v0 - LAP], [u1 + LAP, v0 - LAP], [u1 + LAP, v1 + LAP], [u0 - LAP, v1 + LAP]].map(([u, v]): Point3 => {
          const [x, z] = footprint.toScene([u, v]);
          return [x, y, z];
        });
        faces.add(corners, [0, up, 0]);
      }
      return faces;
    };
    // The edges stay under the outer walls, which are at least twice as thick as a cell.
    this.add(this.parts, level(footprint.shrink(footprint.inside, 1), 0, 1), "floor", "floor", this.materials.get("floor", spec));
    const covered = spec.meshes.some(({ wallId }) => wallId); // with no wall left, nothing holds up a ceiling
    if (covered) {
      this.add(this.parts, level(footprint.shrink(footprint.covered, 1), spec.wallHeight, -1), "ceiling", "ceiling", this.materials.get("ceiling", spec));
    }
    const [[x0, , z0], [x1, , z1]] = [spec.bounds.min, spec.bounds.max];
    const paving = new Faces();
    paving.add([[x0, PAVING_Y, z0], [x1, PAVING_Y, z0], [x1, PAVING_Y, z1], [x0, PAVING_Y, z1]], [0, 1, 0]);
    this.add(this.parts, paving, "paving", "floor", this.materials.forShell("paving"));

    const { faces, solids } = covered ? buildRoof(footprint, roof, spec.wallHeight) : { faces: [], solids: [] };
    this.roofSolids = solids;
    const byPart = new Map<RoofPart, Faces>();
    for (const { part, corners, normal } of faces) {
      if (!byPart.has(part)) byPart.set(part, new Faces());
      byPart.get(part)!.add(corners, normal);
    }
    for (const [part, collected] of byPart) {
      const material = part === "wall" ? this.materials.get("wall", spec) : this.materials.forShell(part);
      this.add(this.roof, collected, `roof:${part}`, "roof", material);
    }
  }

  setDividers(dividers: Divider[]): void {
    this.strips?.dispose();
    this.strips = null;
    const faces = new Faces();
    for (const { from, to } of dividers) {
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const [ax, az] = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
      const at = (end: [number, number], side: number, y: number): Point3 => [end[0] - az * side, y, end[1] + ax * side];
      const [foot, edge, { height }] = [DIVIDER.width / 2, DIVIDER.top / 2, DIVIDER];
      faces.add([at(from, -edge, height), at(to, -edge, height), at(to, edge, height), at(from, edge, height)], [0, 1, 0]);
      for (const side of [-1, 1]) {
        const slope = Math.hypot(height, foot - edge);
        const [out, up] = [(side * height) / slope, (foot - edge) / slope];
        faces.add(
          [at(from, side * foot, 0), at(to, side * foot, 0), at(to, side * edge, height), at(from, side * edge, height)],
          [-az * out, up, ax * out],
        );
      }
    }
    const made: Mesh[] = [];
    this.add(made, faces, "dividers", "divider", this.materials.forShell("divider"));
    this.strips = made[0] ?? null;
  }

  setRoofVisible(visible: boolean): void {
    for (const mesh of this.roof) mesh.isVisible = visible;
  }

  /** Lifts the roof, and the ceiling with it, off the walls (m). */
  lift(by: number): void {
    const ceiling = this.parts.filter(({ metadata }) => (metadata as MeshMeta).kind === "ceiling");
    for (const mesh of [...ceiling, ...this.roof]) {
      if (mesh.position.y === by) continue;
      mesh.position.y = by;
      mesh.freezeWorldMatrix();
    }
  }

  private add(list: Mesh[], faces: Faces, name: string, kind: string, material: Material): void {
    if (faces.empty) return;
    const mesh = faces.build(name, this.scene);
    mesh.material = material;
    // The roof takes clicks so that nothing hidden under it gets picked.
    mesh.isPickable = kind === "floor" || kind === "roof";
    mesh.metadata = { objectId: kind, kind } satisfies MeshMeta;
    mesh.freezeWorldMatrix();
    list.push(mesh);
  }

  private clear(): void {
    for (const mesh of [...this.parts, ...this.roof]) mesh.dispose();
    this.parts = [];
    this.roof = [];
  }

  dispose(): void {
    this.clear();
    this.strips?.dispose();
    this.strips = null;
  }
}
