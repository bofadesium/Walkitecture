import type { Cloud } from "./floorPlan";

/*
 * The points of a scan, from what Babylon.js read: a Gaussian splat's splats, or the triangles of a scanned mesh (the OBJ or GLB
 * that the RealityScan phone app exports).
 */

/** One splat as Babylon.js keeps it in memory: position (3 floats), size (3 floats), color (4 bytes), turn (4 bytes). */
const SPLAT_BYTES = 32;

/** The centers of a splat's splats, and how opaque each one is. */
export function splatCloud(data: ArrayBuffer): Cloud {
  const count = Math.floor(data.byteLength / SPLAT_BYTES);
  const floats = new Float32Array(data, 0, (count * SPLAT_BYTES) / 4);
  const bytes = new Uint8Array(data);
  const points = new Float32Array(count * 3);
  const solid = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    points[i * 3] = floats[i * 8];
    points[i * 3 + 1] = floats[i * 8 + 1];
    points[i * 3 + 2] = floats[i * 8 + 2];
    solid[i] = bytes[i * SPLAT_BYTES + 27] / 255;
  }
  return { points, solid };
}

/** One triangle mesh: its corners (x, y, z after one another, already in world space) and its triangles. */
export interface Triangles {
  positions: ArrayLike<number>;
  indices?: ArrayLike<number> | null;
}

/**
 * Points spread evenly over a mesh's surface: a wall that is two big triangles gets as many points as one that is two hundred
 * small ones.
 */
export function meshCloud(meshes: Triangles[], about = 300_000): Cloud {
  const corner = (m: Triangles, t: number, k: number) => (m.indices ? m.indices[t * 3 + k] : t * 3 + k);
  const areas: number[] = [];
  let total = 0;
  for (const m of meshes) {
    const triangles = Math.floor((m.indices ? m.indices.length : m.positions.length / 3) / 3);
    for (let t = 0; t < triangles; t++) {
      const area = triangleArea(m.positions, corner(m, t, 0), corner(m, t, 1), corner(m, t, 2));
      areas.push(area);
      total += area;
    }
  }
  const each = total > 0 ? about / total : 0;
  const out: number[] = [];
  let next = 0;
  let carried = 0;
  // A fixed sequence instead of Math.random, so the same scan always makes the same plan.
  let seed = 12345;
  const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (const m of meshes) {
    const triangles = Math.floor((m.indices ? m.indices.length : m.positions.length / 3) / 3);
    for (let t = 0; t < triangles; t++) {
      carried += areas[next++] * each;
      const [a, b, c] = [0, 1, 2].map((k) => corner(m, t, k) * 3);
      // Always the corners, so that a mesh with few triangles still has its outline.
      for (const at of [a, b, c]) out.push(m.positions[at], m.positions[at + 1], m.positions[at + 2]);
      for (; carried >= 1; carried--) {
        let u = random();
        let v = random();
        if (u + v > 1) [u, v] = [1 - u, 1 - v];
        for (let k = 0; k < 3; k++)
          out.push(m.positions[a + k] + u * (m.positions[b + k] - m.positions[a + k]) + v * (m.positions[c + k] - m.positions[a + k]));
      }
    }
  }
  return { points: Float32Array.from(out) };
}

function triangleArea(p: ArrayLike<number>, i: number, j: number, k: number) {
  const [ax, ay, az] = [p[j * 3] - p[i * 3], p[j * 3 + 1] - p[i * 3 + 1], p[j * 3 + 2] - p[i * 3 + 2]];
  const [bx, by, bz] = [p[k * 3] - p[i * 3], p[k * 3 + 1] - p[i * 3 + 1], p[k * 3 + 2] - p[i * 3 + 2]];
  return Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2;
}

/**
 * A copy of a splat's splats without the ceiling and what hangs from it, for looking in from above like into a doll's house.
 * `heightOf` gives a splat's height above the floor in meters; what is higher than `top` is left out.
 */
export function belowHeight(data: ArrayBuffer, heightOf: (x: number, y: number, z: number) => number, top: number): ArrayBuffer {
  const count = Math.floor(data.byteLength / SPLAT_BYTES);
  const floats = new Float32Array(data, 0, (count * SPLAT_BYTES) / 4);
  const source = new Uint8Array(data);
  const kept = new Uint8Array(count * SPLAT_BYTES);
  let n = 0;
  for (let i = 0; i < count; i++) {
    if (heightOf(floats[i * 8], floats[i * 8 + 1], floats[i * 8 + 2]) > top) continue;
    kept.set(source.subarray(i * SPLAT_BYTES, (i + 1) * SPLAT_BYTES), n * SPLAT_BYTES);
    n++;
  }
  return kept.slice(0, n * SPLAT_BYTES).buffer;
}
