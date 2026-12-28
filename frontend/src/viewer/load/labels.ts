import { Color3, DynamicTexture, Mesh, MeshBuilder, type Observer, type Scene, StandardMaterial } from "@babylonjs/core";
import { lettered, lettering } from "../lettering";
import type { RoomSize } from "../roomSizes";
import { formatLength, formatSides, type Units } from "../units";

const NAME_PX = 64; // texture pixels
const SIZE_PX = 50;
const LINE_GAP = 1.3;
const PADDING_PX = 30;
/** As the panels of the page: --panel, --ink and --ink-soft in styles.css. */
const PAPER = "rgba(9, 38, 72, 0.88)";
const INK = "#eef5ff";
const INK_SOFT = "#c3d5ea";
/** Walking: height of the room's name (m), and how far above the floor the label starts (over your head). */
const NAME_M = 0.17;
const SMALLEST_NAME_M = 0.03;
const LABEL_BOTTOM = 2.0;
const BELOW_CEILING = 0.05;
/** Walking: a label is at most this share of the free floor around it, but never narrower than this (m). */
const ROOM_SHARE = 0.9;
/** Walking: up close a label is smaller, so that its name is never higher than this from where one stands (radians). */
const LARGEST_NAME = 0.036;
const MIN_WIDTH_M = 0.9;
/** From above: name height on the screen (CSS px), and the smallest at which the sizes are still readable. */
const NAME_ON_SCREEN = 15;
const SMALLEST_ON_SCREEN = 12;
const SMALLEST_NAME = 8; // a name alone may get this small to stay inside its room
const ABOVE_WALLS = 0.1; // m: from above, labels float over the wall tops so that no wall covers them

/** How the plan is being looked at: from inside, or as a model on a table with so many pixels per meter at the wall tops. */
export type LabelView = { from: "inside" } | { from: "above"; pixelsPerMeter: number };

/** One drawn text panel. */
interface Panel {
  mesh: Mesh;
  /** Size (m) when the name is 1 m high. */
  width: number;
  height: number;
}

interface Label {
  room: RoomSize;
  /** The room's name with all its sizes, with only its sides, and alone. */
  full: Panel;
  sides: Panel;
  nameOnly: Panel;
}

/** Which of a room's sizes are written under its name; `hidden`: not even the name. */
export type ShownSizes = "all" | "sides" | "none" | "hidden";

/** The lines under a room's name. */
export function sizeLines(room: RoomSize, units: Units, shown: ShownSizes = "all"): string[] {
  if (shown === "none" || shown === "hidden") return [];
  const height = shown === "all" ? [`Height ${formatLength(room.height, units)}${room.heightAssumed ? " (assumed)" : ""}`] : [];
  if (room.length === null || room.width === null) return height;
  const sides = formatSides(room.length, room.width, units);
  if (room.openTo.length) return [`Open area ${sides}`, ...height];
  return [`${room.irregular ? "Up to " : ""}${sides}`, ...height];
}

/**
 * Room names that hang in the plan, with length, width and height, and turn to whoever looks. Walking (and in the headset) they
 * float over head height in the room; over the tabletop model they sit in the middle of the room at a readable size, without
 * the height, and a room too small for its sizes only shows its name. On a screen, seen from above, the page writes them (RoomNames.tsx).
 */
export class RoomLabels {
  private labels: Label[] = [];
  private readonly observer: Observer<Scene> | null;
  private last: Parameters<RoomLabels["show"]> | null = null;

  constructor(
    private readonly scene: Scene,
    /** null: they aren't shown. */
    private readonly view: () => LabelView | null,
  ) {
    this.observer = scene.onBeforeRenderObservable.add(() => this.layout());
    void lettered().then(() => this.last && !scene.isDisposed && this.show(...this.last));
  }

  show(rooms: RoomSize[], units: Units, sizes: ShownSizes = "all"): void {
    this.last = [rooms, units, sizes];
    this.clear();
    if (sizes === "hidden") return;
    for (const room of rooms) {
      if (room.repeated) continue;
      this.labels.push({
        room,
        full: this.panel(room, "size", [room.name, ...sizeLines(room, units, sizes)]),
        sides: this.panel(room, "sides", [room.name, ...sizeLines(room, units, sizes === "all" ? "sides" : sizes)]),
        nameOnly: this.panel(room, "name", [room.name]),
      });
    }
    this.layout();
  }

  private layout(): void {
    if (!this.labels.length) return;
    const view = this.view();
    const eye = this.scene.activeCamera?.globalPosition;
    for (const { room, full, sides, nameOnly } of this.labels) {
      for (const { mesh } of [full, sides, nameOnly]) mesh.setEnabled(false);
      if (!view) continue;
      if (view.from === "inside") {
        const widest = Math.max(MIN_WIDTH_M, ROOM_SHARE * (room.space?.around ?? Infinity));
        const away = eye ? Math.hypot(room.spot[0] - eye.x, room.spot[1] - eye.z) : Infinity;
        const scale = Math.min(NAME_M, widest / full.width, Math.max(SMALLEST_NAME_M, away * LARGEST_NAME));
        const middle = Math.min(LABEL_BOTTOM + (full.height * scale) / 2, room.height - BELOW_CEILING - (full.height * scale) / 2);
        place(full, scale, room.spot[0], middle, room.spot[1]);
        continue;
      }
      const perMeter = view.pixelsPerMeter;
      const fits = ({ width, height }: Panel) =>
        room.space ? perMeter * Math.min(room.space.x / width, room.space.z / height) : SMALLEST_ON_SCREEN;
      const readable = !!room.space && fits(sides) >= SMALLEST_ON_SCREEN;
      const pixels = readable
        ? Math.min(NAME_ON_SCREEN, fits(sides))
        : Math.min(SMALLEST_ON_SCREEN, Math.max(SMALLEST_NAME, fits(nameOnly)));
      place(readable ? sides : nameOnly, pixels / perMeter, room.spot[0], room.height + ABOVE_WALLS, room.spot[1]);
    }
  }

  private panel(room: RoomSize, part: string, lines: string[]): Panel {
    const { scene } = this;
    const id = `label:${room.id}:${part}`;
    const font = (i: number) => (i === 0 ? lettering(NAME_PX, 500) : lettering(SIZE_PX));
    const measure = document.createElement("canvas").getContext("2d")!;
    const widths = lines.map((line, i) => {
      measure.font = font(i);
      return measure.measureText(line).width;
    });
    const width = Math.ceil(Math.max(...widths)) + 2 * PADDING_PX;
    const height = Math.ceil((NAME_PX + (lines.length - 1) * SIZE_PX) * LINE_GAP) + PADDING_PX;

    const texture = new DynamicTexture(id, { width, height }, scene, true);
    texture.hasAlpha = true;
    texture.anisotropicFilteringLevel = 8;
    const ctx = texture.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, width, height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    let y = PADDING_PX / 2;
    lines.forEach((line, i) => {
      const lineHeight = (i === 0 ? NAME_PX : SIZE_PX) * LINE_GAP;
      ctx.font = font(i);
      ctx.fillStyle = i === 0 ? INK : INK_SOFT;
      ctx.fillText(line, width / 2, y + lineHeight / 2);
      y += lineHeight;
    });
    texture.update();

    const material = new StandardMaterial(id, scene);
    material.diffuseTexture = texture;
    material.useAlphaFromDiffuseTexture = true;
    material.emissiveColor = Color3.White(); // the colors as painted: a second, emissive picture would be multiplied with the first
    material.disableLighting = true;
    material.backFaceCulling = false;

    const size = { width: width / NAME_PX, height: height / NAME_PX };
    const mesh = MeshBuilder.CreatePlane(id, size, scene);
    mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    mesh.material = material;
    mesh.isPickable = false;
    mesh.metadata = { objectId: room.id, kind: "room_label", lines };
    mesh.setEnabled(false);
    return { mesh, ...size };
  }

  private clear(): void {
    for (const { full, sides, nameOnly } of this.labels) {
      for (const { mesh } of [full, sides, nameOnly]) mesh.dispose(false, true); // with its material and texture
    }
    this.labels = [];
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    this.clear();
  }
}

function place({ mesh }: Panel, scale: number, x: number, y: number, z: number): void {
  mesh.setEnabled(true);
  mesh.scaling.setAll(scale);
  mesh.position.set(x, y, z);
}
