import { Color3, Mesh, MeshBuilder, type Scene, StandardMaterial, type TransformNode, VertexData } from "@babylonjs/core";
import type { FurnitureLibrary } from "./load/furniture";
import { corners, type Strip } from "./roomSizes";
import { type HungDoor, Swings } from "./swings";
import type { FurnitureSpec } from "./types";

const INK = "#eef5ff"; // --ink in styles.css
const REDLINE = "#ff8a7a"; // --redline: it can't go there
const LINE = 0.05; // m: how thick the outline on the floor is
const ABOVE_FLOOR = 0.02; // m
const LIFTED = 0.06; // m: a held piece doesn't quite touch the floor
const GLASSY = 0.5;

/** Something that isn't in the plan yet: what someone holds or points at. */
export interface Preview {
  /** A piece of furniture, as it will stand. */
  item?: FurnitureSpec | null;
  /** Its outline on the floor. */
  outline?: Strip | null;
  /** A wall, a door or a window: a see-through block from height `from` to `to` (m). */
  block?: { strip: Strip; from: number; to: number } | null;
  /** A door's swing, seen from above. */
  door?: HungDoor | null;
  /** It can go there: drawn like ink, otherwise in the reviewer's red. */
  ok: boolean;
}

/** Shows a `Preview` in the plan. Nothing of it can be clicked or bumped into. */
export class Ghost {
  private readonly paint: StandardMaterial;
  private readonly glass: StandardMaterial;
  private readonly outline: Mesh;
  private readonly block: Mesh;
  private readonly swing: Swings;
  private model: { item: FurnitureSpec; root: TransformNode | null } | null = null;

  constructor(
    scene: Scene,
    private readonly furniture: FurnitureLibrary,
    pixelsPerMeter: () => number,
  ) {
    this.swing = new Swings(scene, "ghost:swing", pixelsPerMeter);
    this.paint = new StandardMaterial("ghost:line", scene);
    this.glass = new StandardMaterial("ghost:block", scene);
    this.glass.alpha = GLASSY;
    for (const material of [this.paint, this.glass]) {
      material.disableLighting = true;
      material.backFaceCulling = false;
    }
    this.outline = new Mesh("ghost:outline", scene);
    this.outline.material = this.paint;
    this.block = MeshBuilder.CreateBox("ghost:block", { size: 1 }, scene);
    this.block.material = this.glass;
    for (const mesh of [this.outline, this.block]) {
      mesh.isPickable = false;
      mesh.setEnabled(false);
    }
  }

  show(preview: Preview | null): void {
    const color = Color3.FromHexString(preview && !preview.ok ? REDLINE : INK);
    this.paint.emissiveColor = color;
    this.glass.emissiveColor = color;
    this.showModel(preview?.item ?? null);

    const outline = preview?.outline;
    this.outline.setEnabled(!!outline);
    if (outline) this.drawOutline(outline);

    const block = preview?.block;
    this.block.setEnabled(!!block);
    if (block) {
      const { strip, from, to } = block;
      this.block.position.set(strip.x, (from + to) / 2, strip.z);
      this.block.rotation.y = -strip.angle;
      this.block.scaling.set(strip.length, to - from, strip.thickness);
    }

    const door = block && preview.door;
    this.swing.setVisible(!!door);
    if (door) this.swing.show([{ ...door, blocked: door.blocked || !preview.ok }], block.to);
  }

  private showModel(item: FurnitureSpec | null): void {
    if (this.model && item && this.model.item.url === item.url && this.model.item.id === item.id) {
      this.model.item = item;
      if (this.model.root) place(this.model.root, item);
      return;
    }
    this.model?.root?.dispose();
    this.model = null;
    if (!item) return;
    const model: NonNullable<Ghost["model"]> = { item, root: null };
    this.model = model;
    void this.furniture.instance(item, "ghost").then((root) => {
      if (!root) return;
      if (this.model !== model) return root.dispose(); // by now something else is held, or nothing
      for (const mesh of root.getChildMeshes()) mesh.isPickable = false;
      model.root = root;
      place(root, model.item);
    });
  }

  /** A flat frame around the strip. */
  private drawOutline(strip: Strip): void {
    const ring = (grow: number) => {
      const [a, b, c, d] = corners({ ...strip, length: strip.length + grow, thickness: strip.thickness + grow });
      return [a, b, d, c];
    };
    const [inner, outer] = [ring(0), ring(2 * LINE)];
    const data = new VertexData();
    data.positions = [...inner, ...outer].flatMap(([x, z]) => [x, ABOVE_FLOOR, z]);
    data.indices = [0, 1, 2, 3].flatMap((i) => {
      const next = (i + 1) % 4;
      return [i, next, i + 4, next, next + 4, i + 4];
    });
    data.applyToMesh(this.outline, true);
  }

  dispose(): void {
    this.showModel(null);
    this.outline.dispose();
    this.block.dispose();
    this.swing.dispose();
    this.paint.dispose();
    this.glass.dispose();
  }
}

function place(root: TransformNode, item: FurnitureSpec): void {
  root.position.set(item.position[0], item.position[1] + LIFTED, item.position[2]);
  root.rotation.y = item.rotationY;
}
