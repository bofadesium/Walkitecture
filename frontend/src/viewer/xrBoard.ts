import { type AbstractMesh, type Camera, Color3, DynamicTexture, type Mesh, MeshBuilder, type Scene, StandardMaterial, TransformNode, Vector3 } from "@babylonjs/core";
import { lettering } from "./lettering";

/** What a page has to say to someone in a headset, who can't see the page: a text, and answers to point at. */
export interface Board {
  title: string;
  lines: string[];
  /** Answers, picked with the trigger. A board without any goes away by itself. */
  choices?: string[];
}

/** Sizes in real meters, and pixels per meter of the drawn text. */
const WIDTH = 0.92;
const PIXELS = 1100;
const PADDING = 0.045;
const TITLE = { size: 0.052, gap: 1.35 };
const TEXT = { size: 0.036, gap: 1.4 };
const CHOICE = { height: 0.085, apart: 0.014 };
/** Where it hangs: this far ahead (nearer when a wall is in the way), its middle this much below your eyes. */
const DISTANCE = 1.45;
const BELOW_EYES = 0.12;
const FROM_WALL = 0.12;
const NEAREST = 0.6;
/** A question comes along when you walk this far from it (m) or look away from it this long (s). */
const LEFT_BEHIND = 2.2;
const LOOKED_AWAY = 1.2;
/** A text without answers stays this long (s). */
const READ = 14;
const PAPER = "#0b3260";
const INK = "#eef5ff";

/** A sheet floating in front of someone in a headset, with a text and up to a few answers. */
export class XrBoard {
  private root: TransformNode | null = null;
  private answers: Mesh[] = [];
  private content: Board | null = null;
  private away = 0;
  private shown = 0;

  constructor(
    private readonly scene: Scene,
    /** How far it is to the nearest wall, door or furniture along a line (scene units). */
    private readonly wallAhead: (from: Vector3, direction: Vector3, reach: number) => number,
  ) {}

  get showing(): Board | null {
    return this.root ? this.content : null;
  }

  /** The answers' middles in the scene, for tests. */
  get targets(): Vector3[] {
    return this.answers.map((mesh) => mesh.getAbsolutePosition().clone());
  }

  /** `numbered`: the answers show the key that picks them, for someone without a controller. */
  show(content: Board, camera: Camera, scale: number, numbered = false): void {
    this.hide();
    this.content = content;
    this.root = this.draw(content, numbered);
    this.shown = this.away = 0;
    this.hang(camera, scale);
  }

  hide(): void {
    for (const mesh of this.root?.getChildMeshes() ?? []) mesh.dispose(false, true);
    this.root?.dispose();
    this.root = null;
    this.answers = [];
  }

  /** Once a frame: keeps a question in reach, and puts a text away once it has been read. */
  update(camera: Camera, scale: number, seconds: number): void {
    const { root, content } = this;
    if (!root || !content) return;
    this.shown += seconds;
    const there = root.position.subtract(camera.globalPosition);
    there.y = 0;
    const far = there.length() > LEFT_BEHIND * scale;
    if (!content.choices?.length) {
      if (far || this.shown > READ) this.hide();
      return;
    }
    const ahead = level(camera.getForwardRay().direction);
    this.away = Vector3.Dot(there.normalize(), ahead) < 0.5 ? this.away + seconds : 0;
    if (far || this.away > LOOKED_AWAY) this.hang(camera, scale);
  }

  /** Which answer a controller's laser hit, or null. */
  answerOf(mesh: AbstractMesh | null | undefined): number | null {
    const index = this.answers.indexOf(mesh as Mesh);
    return index < 0 ? null : index;
  }

  private hang(camera: Camera, scale: number): void {
    const root = this.root!;
    const eyes = camera.globalPosition;
    const ahead = level(camera.getForwardRay().direction);
    const free = this.wallAhead(eyes, ahead, (DISTANCE + FROM_WALL) * scale) - FROM_WALL * scale;
    const distance = Math.max(NEAREST * scale, Math.min(DISTANCE * scale, free));
    root.position.copyFrom(eyes.add(ahead.scale(distance)));
    root.position.y = eyes.y - BELOW_EYES * scale;
    root.rotation.y = Math.atan2(ahead.x, ahead.z);
    // Nearer than planned, it gets smaller, so that it always takes up as much of the view.
    root.scaling.setAll(distance / DISTANCE);
    this.away = 0;
  }

  private draw({ title, lines, choices = [] }: Board, numbered: boolean): TransformNode {
    const root = new TransformNode("xr-board", this.scene);
    const measure = document.createElement("canvas").getContext("2d")!;
    const wrap = (text: string, font: string): string[] => {
      measure.font = font;
      const rows: string[] = [];
      for (const word of text.split(" ")) {
        const row = rows.length ? `${rows[rows.length - 1]} ${word}` : word;
        if (rows.length && measure.measureText(row).width <= (WIDTH - 2 * PADDING) * PIXELS) rows[rows.length - 1] = row;
        else rows.push(word);
      }
      return rows;
    };
    const titleFont = font(TITLE.size, 700);
    const textFont = font(TEXT.size, 400);
    const heads = wrap(title, titleFont);
    const rows = lines.flatMap((line) => wrap(line, textFont));
    const sheet = 2 * PADDING + heads.length * TITLE.size * TITLE.gap + rows.length * TEXT.size * TEXT.gap;
    const total = sheet + choices.length * (CHOICE.height + CHOICE.apart);

    let top = total / 2;
    this.panel(root, "xr-board:sheet", sheet, top, PAPER, (ctx) => {
      let y = PADDING * PIXELS;
      const write = (text: string, size: number, gap: number, style: string) => {
        ctx.font = style;
        ctx.fillStyle = INK;
        ctx.fillText(text, PADDING * PIXELS, y + (size * gap * PIXELS) / 2);
        y += size * gap * PIXELS;
      };
      for (const row of heads) write(row, TITLE.size, TITLE.gap, titleFont);
      for (const row of rows) write(row, TEXT.size, TEXT.gap, textFont);
    });
    top -= sheet;
    choices.forEach((choice, index) => {
      top -= CHOICE.apart;
      const mesh = this.panel(root, `xr-board:choice:${index}`, CHOICE.height, top, INK, (ctx, height) => {
        ctx.font = font(TEXT.size, 500);
        ctx.fillStyle = PAPER;
        ctx.fillText(numbered ? `${index + 1}   ${choice}` : choice, PADDING * PIXELS, height / 2, (WIDTH - 2 * PADDING) * PIXELS);
      });
      mesh.isPickable = true;
      mesh.metadata = { objectId: `choice:${index}`, kind: "choice" };
      this.answers.push(mesh);
      top -= CHOICE.height;
    });
    return root;
  }

  private panel(
    root: TransformNode, name: string, height: number, top: number, color: string,
    paint: (ctx: CanvasRenderingContext2D, height: number) => void,
  ): Mesh {
    const size = { width: Math.round(WIDTH * PIXELS), height: Math.round(height * PIXELS) };
    const texture = new DynamicTexture(name, size, this.scene, true);
    const ctx = texture.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.textBaseline = "middle";
    paint(ctx, size.height);
    texture.update();
    const material = new StandardMaterial(name, this.scene);
    material.emissiveTexture = texture;
    material.diffuseColor = material.specularColor = Color3.Black();
    material.disableLighting = true;
    const mesh = MeshBuilder.CreatePlane(name, { width: WIDTH, height }, this.scene);
    mesh.material = material;
    mesh.parent = root;
    mesh.position.y = top - height / 2;
    mesh.isPickable = false;
    mesh.renderingGroupId = 1; // over the building, like the card with the controls
    mesh.metadata = { objectId: name, kind: "xr-board" };
    return mesh;
  }

  dispose(): void {
    this.hide();
    this.content = null;
  }
}

function font(size: number, weight: 400 | 500 | 700): string {
  return lettering(size * PIXELS, weight);
}

function level(direction: Vector3): Vector3 {
  const flat = new Vector3(direction.x, 0, direction.z);
  return flat.lengthSquared() < 1e-6 ? new Vector3(0, 0, 1) : flat.normalize();
}
