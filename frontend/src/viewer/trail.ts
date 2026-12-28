import { Color3, Matrix, type Mesh, MeshBuilder, type Observer, type Scene, StandardMaterial } from "@babylonjs/core";
import { CALM } from "./useMediaQuery";

const YELLOW = "#ffcf4a"; // --walk in styles.css: the walker's color on every drawing
const HEIGHT = 0.03; // m: above the floor and its dividers
const DOT = 0.05; // m
const APART = 0.42; // m from dot to dot
/** The ring at the end: its size (m), and how much and how fast it breathes. */
const RING = { diameter: 0.8, thickness: 0.035, swing: 0.12, seconds: 1.6 };

/** The way to go, as dots on the floor and a ring around its end, in the walk and in the headset. */
export class FloorTrail {
  private readonly dots: Mesh;
  private readonly ring: Mesh;
  private readonly breathe: Observer<Scene>;

  constructor(private readonly scene: Scene) {
    const material = new StandardMaterial("trail", scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.FromHexString(YELLOW);
    material.backFaceCulling = false;
    this.dots = MeshBuilder.CreateDisc("trail:dots", { radius: DOT, tessellation: 12 }, scene);
    this.dots.rotation.x = Math.PI / 2;
    this.dots.bakeCurrentTransformIntoVertices();
    this.ring = MeshBuilder.CreateTorus("trail:end", { ...RING, tessellation: 40 }, scene);
    for (const mesh of [this.dots, this.ring]) {
      mesh.material = material;
      mesh.isPickable = false;
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.setEnabled(false);
    }
    const still = window.matchMedia(CALM).matches;
    this.breathe = scene.onBeforeRenderObservable.add(() => {
      if (!still && this.ring.isEnabled()) this.ring.scaling.setAll(1 + RING.swing * Math.sin((performance.now() / 1000 / RING.seconds) * 2 * Math.PI));
    });
  }

  get visible(): boolean {
    return this.ring.isEnabled();
  }

  /** Lays the dots along `points` (scene [x, z], close together); null takes them away. */
  show(points: [number, number][] | null): void {
    const on = !!points?.length;
    this.ring.setEnabled(on);
    this.dots.setEnabled(on && points.length > 1);
    if (!on) return;
    const end = points[points.length - 1];
    this.ring.position.set(end[0], HEIGHT, end[1]);
    const places: Matrix[] = [];
    let since = 0;
    for (let i = 1; i < points.length; i++) {
      since += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
      if (since < APART) continue;
      since = 0;
      if (Math.hypot(points[i][0] - end[0], points[i][1] - end[1]) < RING.diameter / 2 + DOT) break;
      places.push(Matrix.Translation(points[i][0], HEIGHT, points[i][1]));
    }
    const buffer = new Float32Array(places.length * 16);
    places.forEach((place, i) => place.copyToArray(buffer, i * 16));
    this.dots.setEnabled(places.length > 0);
    if (places.length) this.dots.thinInstanceSetBuffer("matrix", buffer, 16, false);
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.breathe);
    this.dots.material?.dispose();
    this.dots.dispose();
    this.ring.dispose();
  }
}
