import { Mesh, type Scene, VertexData } from "@babylonjs/core";
import type { Point3 } from "../roof";

/** Picture coordinates (m) of a face with this normal: along it and up it. Neighboring faces continue each other. */
function pictureAxes([nx, ny, nz]: Point3): [Point3, Point3] {
  const level = Math.hypot(nx, nz);
  if (level < 0.02) return [[1, 0, 0], [0, 0, 1]];
  const across: Point3 = [-nz / level, 0, nx / level];
  // up = normal x across, turned to point upward
  const up: Point3 = [(-ny * nx) / level, level, (-ny * nz) / level];
  return [across, up];
}

const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Collects flat convex faces into one mesh. Pictures lie on them at real size: `uv` counts meters in the scene, so a
 * texture runs on from one piece of wall, floor or roof to the next.
 */
export class Faces {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly uvs2: number[] = [];
  private readonly indices: number[] = [];

  get empty(): boolean {
    return this.indices.length === 0;
  }

  /**
   * `corners` in the mesh's own coordinates, in either direction around the face; `at` gives them in the scene for the
   * picture (default: the same). `patterned` faces get the wall pattern too.
   */
  add(corners: Point3[], normal: Point3, { at = corners, facing = normal, patterned = false }: { at?: Point3[]; facing?: Point3; patterned?: boolean } = {}): void {
    const first = this.positions.length / 3;
    const [across, up] = pictureAxes(facing);
    corners.forEach((corner, i) => {
      const [u, v] = [dot(at[i], across), dot(at[i], up)];
      this.positions.push(...corner);
      this.normals.push(...normal);
      this.uvs.push(u, v);
      // The pattern's picture is blank at its corner: a face without a pattern shows only that point.
      this.uvs2.push(...(patterned ? [u, v] : [0, 0]));
    });
    const [a, b, c] = corners;
    const [p, q]: Point3[] = [
      [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
    ];
    const turn: Point3 = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    const clockwise = dot(turn, normal) > 0;
    for (let i = 2; i < corners.length; i++) {
      this.indices.push(first, ...(clockwise ? [first + i, first + i - 1] : [first + i - 1, first + i]));
    }
  }

  build(name: string, scene: Scene): Mesh {
    const data = new VertexData();
    data.positions = this.positions;
    data.normals = this.normals;
    data.uvs = this.uvs;
    data.uvs2 = this.uvs2;
    data.indices = this.indices;
    const mesh = new Mesh(name, scene);
    data.applyToMesh(mesh);
    return mesh;
  }
}
