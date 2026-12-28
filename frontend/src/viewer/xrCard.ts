import { Color3, DynamicTexture, Mesh, MeshBuilder, type Scene, StandardMaterial, Vector3, type WebXRCamera } from "@babylonjs/core";
import { lettering } from "./lettering";
import type { CardText } from "./xrGuide";

/** Its distance in front of you, and its size (m). */
const DISTANCE = 1.3;
const SIZE = { width: 0.8, height: 0.5 };
/** The same in pixels. The controls stand in one column, what they do in another; a long list stands closer together. */
const SHEET = { width: 1024, height: 640, margin: 56, top: 146, bottom: 34, row: 65, column: 392 };
/** Whoever has walked this far (m) doesn't need it any more. */
const WALKED_AWAY = 2;

/** The card with the controls that floats in front of whoever has just put on the headset. It goes away by itself. */
export class XrCard {
  private plane: Mesh | null = null;
  private texture: DynamicTexture | null = null;
  private until = 0;
  private from = Vector3.Zero();
  private content: CardText | null = null;

  constructor(private readonly scene: Scene) {}

  /** What it says right now. */
  get showing(): CardText | null {
    return this.plane?.isEnabled() ? this.content : null;
  }

  /** Puts it in front of you, at eye level, for `ms`. `scale`: meters of the plan in one of the room's. */
  show(text: CardText, camera: WebXRCamera, scale: number, ms: number): void {
    this.write(text);
    const ahead = camera.getDirection(Vector3.Forward());
    ahead.y = 0;
    if (ahead.lengthSquared() < 1e-6) ahead.set(0, 0, 1);
    const plane = this.plane!;
    plane.position = camera.position.add(ahead.normalize().scale(DISTANCE * scale));
    plane.position.y = camera.position.y - 0.1 * scale;
    plane.scaling.setAll(scale);
    plane.setEnabled(true);
    this.until = performance.now() + ms;
    this.from = camera.position.clone();
  }

  write(text: CardText): void {
    this.content = text;
    const texture = (this.texture ??= this.build());
    const ctx = texture.getContext() as CanvasRenderingContext2D;
    const { width, height, margin, top, bottom, column } = SHEET;
    const { title, controls } = text;
    const row = Math.min(SHEET.row, (height - top - bottom) / controls.length);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(9, 38, 72, 0.94)"; // as the page's panels
    ctx.fillRect(0, 0, width, top + controls.length * row + bottom);
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#eef5ff";
    ctx.font = lettering(62, 700);
    ctx.fillText(title, margin, top * 0.56);
    controls.forEach(([control, does], i) => {
      const y = top + (i + 0.5) * row;
      ctx.font = lettering(37, 500);
      ctx.fillStyle = "#eef5ff";
      ctx.fillText(control, margin, y);
      ctx.font = lettering(37);
      ctx.fillStyle = "#c3d5ea";
      ctx.fillText(does, column, y, width - column - margin / 2);
    });
    texture.update();
  }

  /** Once a frame: hides it when its time is up or once you have walked away from it. */
  update(camera: WebXRCamera, scale: number): void {
    if (!this.showing) return;
    const walked = Math.hypot(camera.position.x - this.from.x, camera.position.z - this.from.z) / scale;
    if (performance.now() > this.until || walked > WALKED_AWAY) this.hide();
  }

  hide(): void {
    this.plane?.setEnabled(false);
  }

  private build(): DynamicTexture {
    const plane = MeshBuilder.CreatePlane("xr-card", SIZE, this.scene);
    const texture = new DynamicTexture("xr-card", SHEET, this.scene, true);
    texture.hasAlpha = true;
    const material = new StandardMaterial("xr-card", this.scene);
    material.diffuseTexture = texture;
    material.useAlphaFromDiffuseTexture = true;
    material.emissiveColor = Color3.White();
    material.disableLighting = true;
    material.backFaceCulling = false;
    plane.material = material;
    plane.isPickable = false;
    plane.checkCollisions = false;
    plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
    // Drawn after the building, so a wall between you and the card never hides it.
    plane.renderingGroupId = 1;
    plane.metadata = { kind: "xr-card" };
    plane.setEnabled(false);
    this.plane = plane;
    return texture;
  }

  dispose(): void {
    this.plane?.dispose(false, true);
    this.plane = this.texture = null;
  }
}
