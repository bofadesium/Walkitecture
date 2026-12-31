import { Mesh, type Observer, type Scene, StandardMaterial, VertexData } from "@babylonjs/core";
import type { LeafSpec } from "./types";
import { CALM } from "./useMediaQuery";

type Point = [number, number];
type Rgb = readonly [number, number, number];

/** A door that swings, or one half of a double door: how it hangs, and whether something is in its way. */
export interface HungDoor {
  id: string;
  leaf: LeafSpec;
  second?: boolean;
  blocked?: boolean;
}

export const INK: Rgb = [0.933, 0.961, 1]; // --ink in styles.css
export const REDLINE: Rgb = [1, 0.541, 0.478]; // --redline: something is in the way
export const EDGE: Rgb = [0.039, 0.169, 0.322]; // --blueprint-deep: lines show on light floors too
/** Line widths on the screen (CSS px). */
const PX = { arc: 1.8, leaf: 4, edge: 1.3 };
const FILL = { usual: 0.2, marked: 0.62 };
const STEPS = 22; // of an arc
const SWEEP = 260; // ms that a door takes to swing to its other side
const ZOOMED = 0.08; // of the scale: from this change on, the lines get their width again
const ABOVE = 0.02; // m over the wall tops, so that no wall covers it
const LAYER = 0.004; // m

/**
 * How doors swing, as a floor plan shows it: the open leaf and the quarter circle it goes through. Only for the view from
 * above, where it lies on the height of the wall tops.
 */
export class Swings {
  private readonly areas: Mesh;
  private readonly lines: Mesh;
  private readonly observer: Observer<Scene>;
  private doors: (HungDoor & { since: number })[] = [];
  private marked: string | null = null;
  private height = 0;
  private scale = 0;
  private stale = false;
  private readonly still = window.matchMedia(CALM).matches;

  /** `pixelsPerMeter`: of the view from above. */
  constructor(
    private readonly scene: Scene,
    name: string,
    private readonly pixelsPerMeter: () => number,
  ) {
    this.areas = flatMesh(scene, `${name}:areas`, true);
    this.areas.alphaIndex = 0; // under the rooms' names
    this.lines = flatMesh(scene, `${name}:lines`, false);
    this.observer = scene.onBeforeRenderObservable.add(() => this.draw());
  }

  /** `height`: of the walls (m). A door that swings another way than before sweeps there. */
  show(doors: readonly HungDoor[], height: number): void {
    const half = ({ id, second }: HungDoor) => (second ? `${id}:second` : id);
    const before = new Map(this.doors.map((door) => [half(door), door]));
    const now = performance.now();
    this.height = height + ABOVE;
    this.doors = doors.map((door) => {
      const old = before.get(half(door));
      const turned = !this.still && old && !sameWay(old.leaf, door.leaf) && sameDoorway(old.leaf, door.leaf);
      return { ...door, since: turned ? now : (old?.since ?? -Infinity) };
    });
    this.stale = true;
  }

  /** Stands out: someone points at it. */
  mark(id: string | null): void {
    if (id === this.marked) return;
    this.marked = id;
    this.stale = true;
  }

  setVisible(visible: boolean): void {
    for (const mesh of [this.areas, this.lines]) mesh.setEnabled(visible);
    this.stale ||= visible;
  }

  private draw(): void {
    if (!this.lines.isEnabled()) return;
    const now = performance.now();
    const scale = this.pixelsPerMeter();
    const moving = this.doors.some(({ since }) => now - since < SWEEP);
    if (!this.stale && !moving && Math.abs(scale / this.scale - 1) < ZOOMED) return;
    this.stale = moving; // once more when they have arrived
    this.scale = scale;
    const areas = new Pen(this.height);
    const lines = new Pen(this.height + LAYER);
    for (const { id, leaf, blocked, since } of this.doors) {
      const part = Math.min(1, (now - since) / SWEEP);
      const marked = id === this.marked;
      drawDoor(leaf, 1 - (1 - part) ** 3, blocked ? REDLINE : INK, marked ? FILL.marked : FILL.usual, 1 / scale, areas, lines);
    }
    areas.applyTo(this.areas);
    lines.applyTo(this.lines);
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    for (const mesh of [this.areas, this.lines]) mesh.dispose(false, true);
  }
}

const sameWay = (a: LeafSpec, b: LeafSpec) => a.swing === b.swing && a.rotationY === b.rotationY;

function sameDoorway(a: LeafSpec, b: LeafSpec): boolean {
  const [[ax, az], [bx, bz]] = [a, b].map(({ hinge, rotationY, size }): Point => [
    hinge[0] + (Math.cos(rotationY) * size[0]) / 2,
    hinge[2] - (Math.sin(rotationY) * size[0]) / 2,
  ]);
  return Math.hypot(ax - bx, az - bz) < 0.05;
}

/** `part`: how far it is open, of all the way. `px`: a CSS pixel (m). */
function drawDoor({ hinge: [x, , z], rotationY, swing, size: [width] }: LeafSpec, part: number, color: Rgb, fill: number, px: number, areas: Pen, lines: Pen): void {
  const at = (r: number, turned: number, aside = 0): Point => {
    const angle = -(rotationY + swing * turned);
    return [x + Math.cos(angle) * r - Math.sin(angle) * aside, z + Math.sin(angle) * r + Math.cos(angle) * aside];
  };
  const steps = Array.from({ length: STEPS + 1 }, (_, i) => (part * i) / STEPS);
  const arc = (pen: Pen, inner: number, outer: number, [r, g, b]: Rgb, alpha: number, layer: number) =>
    pen.band(steps.map((turned) => at(inner, turned)), steps.map((turned) => at(outer, turned)), [r, g, b, alpha], layer);
  arc(areas, 0, width, color, fill, 0);
  for (const [layer, edge, ink] of [[0, PX.edge, EDGE], [1, 0, color]] as const) {
    const [a, l] = [(PX.arc / 2 + edge) * px, (PX.leaf / 2 + edge) * px];
    arc(lines, width - a, width + a, ink, 1, layer);
    lines.band([at(0, part, -l), at(width + a, part, -l)], [at(0, part, l), at(width + a, part, l)], [...ink, 1], layer);
  }
}

/** A mesh for what a `Pen` draws: in its own colors, whatever the light, and nothing one can point at. */
export function flatMesh(scene: Scene, name: string, seeThrough: boolean): Mesh {
  const mesh = new Mesh(name, scene);
  const material = new StandardMaterial(name, scene);
  material.disableLighting = true;
  material.emissiveColor.setAll(1);
  material.backFaceCulling = false;
  mesh.material = material;
  mesh.isPickable = false;
  mesh.hasVertexAlpha = seeThrough;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.setEnabled(false);
  return mesh;
}

/** Collects flat shapes at one height. */
export class Pen {
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  constructor(private readonly height: number) {}

  /** The area between two lines with as many points. */
  band(one: Point[], other: Point[], color: number[], layer: number): void {
    const first = this.positions.length / 3;
    one.forEach((point, i) => {
      for (const [x, z] of [point, other[i]]) {
        this.positions.push(x, this.height + layer * LAYER, z);
        this.colors.push(...color);
      }
      const at = first + 2 * i;
      if (i) this.indices.push(at - 2, at - 1, at, at - 1, at + 1, at);
    });
  }

  applyTo(mesh: Mesh): void {
    const data = new VertexData();
    data.positions = this.positions;
    data.colors = this.colors;
    data.indices = this.indices;
    data.applyToMesh(mesh, true);
  }
}
