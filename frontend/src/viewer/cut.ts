import type { BabylonSceneSpec } from "./types";

/** How high the walls of the model on the table are (m): above most window sills, and low enough to see the rooms. */
export const MODEL_WALLS = 1.1;
/** What a wall is made of. */
const PARTS = new Set(["wall", "header", "sill", "glass"]);

/** The building with its walls cut off at `height`, as in an architect's model: one looks into the rooms from the side, too. */
export function cutAt(spec: BabylonSceneSpec, height: number): BabylonSceneSpec {
  const meshes = spec.meshes.flatMap((box) => {
    const { kind, position: [x, y, z], size: [length, tall, thick] } = box;
    if (!PARTS.has(kind)) return [box];
    const [low, high] = [y - tall / 2, Math.min(y + tall / 2, height)];
    return low < high ? [{ ...box, position: [x, (low + high) / 2, z] as typeof box.position, size: [length, high - low, thick] as typeof box.size }] : [];
  });
  return { ...spec, meshes };
}
