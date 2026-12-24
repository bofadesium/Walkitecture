import type { Mesh, Scene } from "@babylonjs/core";
import type { Footprint } from "../footprint";
import type { Point3 } from "../roof";
import type { BabylonSceneSpec, BoxMeshSpec } from "../types";
import { Faces } from "./faces";

const STEP = 0.1; // m between the places where a wall's side is checked
const IN_FRONT = 0.07; // m from the wall's face
/** The pieces of a wall reach this far into each other (m), or a hairline of daylight shows where they meet. */
const LAP = 0.001;

/** The heights (from the middle of `box`) at which its end at `end` isn't covered by the next piece of the same wall. */
function uncovered(box: BoxMeshSpec, end: Point3, spec: BabylonSceneSpec): [number, number][] {
  const [middle, half] = [box.position[1], box.size[1] / 2];
  let open: [number, number][] = [[-half, half]];
  for (const other of spec.meshes) {
    if (other === box || other.wallId !== box.wallId || other.kind === "glass") continue;
    const apart = Math.hypot(other.position[0] - end[0], other.position[2] - end[2]) - other.size[0] / 2;
    if (Math.abs(apart) > LAP * 2) continue;
    const [low, high] = [other.position[1] - other.size[1] / 2 - middle, other.position[1] + other.size[1] / 2 - middle];
    open = open.flatMap(([a, b]): [number, number][] => [[a, Math.min(b, low)], [Math.max(a, high), b]]).filter(([a, b]) => b - a > LAP);
  }
  return open;
}

/** One piece of wall as a box whose sides are patterned where they face a room, and plain outdoors and in doorways. */
export function createWallBox(scene: Scene, box: BoxMeshSpec, spec: BabylonSceneSpec, footprint: Footprint): Mesh {
  const [w, h, d] = [box.size[0] / 2 + LAP, box.size[1] / 2, box.size[2] / 2];
  const [cos, sin] = [Math.cos(box.rotationY), Math.sin(box.rotationY)];
  const turn = ([x, y, z]: Point3): Point3 => [x * cos + z * sin, y, -x * sin + z * cos];
  const place = (p: Point3): Point3 => {
    const [x, y, z] = turn(p);
    return [x + box.position[0], y + box.position[1], z + box.position[2]];
  };
  const faces = new Faces();
  const add = (corners: Point3[], normal: Point3, patterned: boolean) =>
    faces.add(corners, normal, { at: corners.map(place), facing: turn(normal), patterned });

  for (const [nx, nz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    const [half, away] = nz ? [w, d] : [d, w];
    /** `s` along the side, `out` from the middle of the box. */
    const at = (s: number, y: number, out = away): Point3 => (nz ? [s, y, nz * out] : [nx * out, y, s]);
    // Where the next piece of the wall covers this end there is nothing to see, but its edges would glint through the joint.
    const heights = nx ? uncovered(box, place(at(0, 0, box.size[0] / 2)), spec) : [[-h, h]];
    const count = Math.max(1, Math.round((2 * half) / STEP));
    const edge = (i: number) => -half + (2 * half * i) / count;
    const ahead = (s: number) => {
      const [x, , z] = place(at(s, 0, away + IN_FRONT));
      return footprint.at(x, z);
    };
    const inFront = Array.from({ length: count }, (_, i) => ahead((edge(i) + edge(i + 1)) / 2));
    // Left out where another wall covers it completely, for the same reason as at the ends.
    const hidden = inFront.map((here, i) => here === "wall" && ahead(edge(i) + 2 * LAP) === "wall" && ahead(edge(i + 1) - 2 * LAP) === "wall");
    // Where another wall stands against this one, go by what is next to that: a sliver beside it may still show.
    const indoors = inFront.map((here, i) => {
      if (here !== "wall") return here === "room";
      const others = inFront.map((other, j) => ({ other, away: Math.abs(j - i) })).filter(({ other }) => other !== "wall");
      return others.sort((a, b) => a.away - b.away)[0]?.other === "room";
    });
    for (let i = 0; i < count; ) {
      let end = i + 1;
      while (end < count && indoors[end] === indoors[i] && hidden[end] === hidden[i]) end++;
      for (const [low, high] of hidden[i] ? [] : heights) {
        add([at(edge(i), low), at(edge(end), low), at(edge(end), high), at(edge(i), high)], [nx, 0, nz], indoors[i]);
      }
      i = end;
    }
  }
  for (const y of [h, -h]) add([[-w, y, -d], [w, y, -d], [w, y, d], [-w, y, d]], [0, Math.sign(y), 0], false);
  return faces.build(box.id, scene);
}
