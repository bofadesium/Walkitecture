import "@babylonjs/loaders/glTF";
import "@babylonjs/loaders/OBJ";
import "@babylonjs/loaders/SPLAT";
import {
  ArcRotateCamera,
  Color4,
  Engine,
  GaussianSplattingMesh,
  HemisphericLight,
  LoadAssetContainerAsync,
  Matrix,
  Mesh,
  Quaternion,
  Scene,
  TransformNode,
  Vector3,
  VertexBuffer,
} from "@babylonjs/core";
import { useEffect, useRef, useState } from "react";
import { belowHeight, meshCloud, splatCloud, type Triangles } from "./clouds";
import { type Cloud, type Frame, place } from "./floorPlan";

/*
 * The scan in 3D: a Gaussian splat (PLY or SPLAT, as Brush, LichtFeld Studio or Postshot export it from RealityScan's photos),
 * or a scanned mesh (the GLB or OBJ that the RealityScan phone app exports). Once the scan has been set straight it stands the
 * right way up, in meters, and its ceiling can be taken off to look in from above.
 */

export const SPLAT_FILES = [".ply", ".splat"];
export const MESH_FILES = [".glb", ".gltf", ".obj"];

export type View = "around" | "above";

interface Props {
  file: File;
  /** How the scan was set straight, once it has been. */
  frame: Frame | null;
  view: View;
  /** Leave out what is higher than this above the floor (m): the ceiling. Null keeps everything. */
  cutAt: number | null;
  /** The scan's points, once it has been read. */
  onCloud: (cloud: Cloud, kind: "splat" | "mesh") => void;
  onError: (message: string) => void;
}

const BACKGROUND = new Color4(0.043, 0.196, 0.376, 1); // --sheet in styles.css

export default function SplatView({ file, frame, view, cutAt, onCloud, onError }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const world = useRef<World | null>(null);
  const [loading, setLoading] = useState(true);
  // The latest callbacks, without loading the scan again when they change.
  const told = useRef({ onCloud, onError });
  told.current = { onCloud, onError };

  useEffect(() => {
    if (!canvas.current) return;
    let gone = false;
    const scene = new World(canvas.current);
    world.current = scene;
    setLoading(true);
    scene
      .load(file)
      .then(({ cloud, kind }) => {
        if (!gone) told.current.onCloud(cloud, kind);
      })
      .catch((e: unknown) => {
        if (!gone) told.current.onError(e instanceof Error ? e.message : "The scan could not be opened.");
      })
      .finally(() => !gone && setLoading(false));
    return () => {
      gone = true;
      scene.dispose();
      world.current = null;
    };
  }, [file]);

  useEffect(() => world.current?.straighten(frame), [frame]);
  useEffect(() => world.current?.cut(frame, cutAt), [frame, cutAt]);
  useEffect(() => world.current?.look(view), [view, frame]);

  return (
    <div className="scan-view">
      <canvas ref={canvas} aria-label="The scan in 3D. Drag to turn it, scroll or pinch to come closer." />
      {loading && <p className="scan-view-note">Opening {file.name}…</p>}
    </div>
  );
}

class World {
  private engine: Engine;
  private scene: Scene;
  private camera: ArcRotateCamera;
  private root: TransformNode;
  private splat: GaussianSplattingMesh | null = null;
  private whole: { data: ArrayBuffer; sh: Uint8Array[] | undefined } | null = null;
  private cutKey = "";
  private size = 10;

  constructor(canvas: HTMLCanvasElement) {
    this.engine = new Engine(canvas, true, { preserveDrawingBuffer: true });
    this.scene = new Scene(this.engine);
    // Scans come right-handed (COLMAP, glTF, OBJ): read as they are, so that nothing is mirrored.
    this.scene.useRightHandedSystem = true;
    this.scene.clearColor = BACKGROUND;
    new HemisphericLight("light", new Vector3(0.3, 1, 0.2), this.scene);
    this.camera = new ArcRotateCamera("camera", Math.PI / 4, Math.PI / 3, 12, Vector3.Zero(), this.scene);
    this.camera.attachControl(canvas, true);
    this.camera.minZ = 0.02;
    this.camera.wheelDeltaPercentage = 0.02;
    this.camera.pinchDeltaPercentage = 0.004;
    this.root = new TransformNode("scan", this.scene);
    this.engine.runRenderLoop(() => this.scene.render());
    this.onResize = () => this.engine.resize();
    window.addEventListener("resize", this.onResize);
  }

  private onResize: () => void;

  async load(file: File): Promise<{ cloud: Cloud; kind: "splat" | "mesh" }> {
    const extension = `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`;
    const isSplat = SPLAT_FILES.includes(extension);
    if (!isSplat && !MESH_FILES.includes(extension))
      throw new Error("Please choose a Gaussian splat (PLY or SPLAT) or a scanned model (GLB or OBJ).");
    const container = await LoadAssetContainerAsync(file, this.scene, {
      pluginExtension: extension,
      pluginOptions: { splat: { keepInRam: true, disableAutoCameraLimits: true } },
    });
    container.addAllToScene();
    for (const node of container.rootNodes) node.parent = this.root;

    let cloud: Cloud;
    if (isSplat) {
      const splat = container.meshes.find((m): m is GaussianSplattingMesh => m instanceof GaussianSplattingMesh);
      const data = splat?.splatsData;
      if (!splat || !data) throw new Error("No splats were found in that file.");
      this.splat = splat;
      this.whole = { data: data.slice(0), sh: splat.shData ?? undefined };
      cloud = splatCloud(data);
    } else {
      const meshes: Triangles[] = [];
      for (const mesh of container.meshes) {
        if (!(mesh instanceof Mesh)) continue;
        const local = mesh.getVerticesData(VertexBuffer.PositionKind);
        if (!local?.length) continue;
        // In the scan's own coordinates: as the file has it, before it is set straight below.
        this.root.computeWorldMatrix(true);
        const toScan = mesh.computeWorldMatrix(true).multiply(Matrix.Invert(this.root.getWorldMatrix()));
        const positions = new Float32Array(local.length);
        const at = new Vector3();
        for (let i = 0; i < local.length; i += 3) {
          Vector3.TransformCoordinatesFromFloatsToRef(local[i], local[i + 1], local[i + 2], toScan, at);
          positions.set([at.x, at.y, at.z], i);
        }
        meshes.push({ positions, indices: mesh.getIndices() });
      }
      if (!meshes.length) throw new Error("No surfaces were found in that file.");
      cloud = meshCloud(meshes);
    }
    this.frameAll(cloud);
    return { cloud, kind: isSplat ? "splat" : "mesh" };
  }

  /** Before the scan is set straight: the camera on the middle of its points. */
  private frameAll(cloud: Cloud) {
    const { points } = cloud;
    const count = points.length / 3;
    const middle = new Vector3();
    for (let i = 0; i < count; i++) middle.addInPlaceFromFloats(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]);
    middle.scaleInPlace(1 / Math.max(1, count));
    let far = 0;
    for (let i = 0; i < count; i += 7) far += Vector3.Distance(middle, new Vector3(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]));
    this.size = Math.max(1, (far / Math.max(1, count / 7)) * 2);
    this.camera.target = middle;
    this.camera.radius = this.size * 1.6;
  }

  /** Stands the scan up in meters: east along x, up along y, north along −z, the floor at 0. */
  straighten(frame: Frame | null) {
    if (!frame) return;
    const { east, up, north, meters } = frame;
    // Babylon multiplies row vectors: the columns are where the scan's x, y and z go.
    const turn = Matrix.FromValues(east[0], up[0], -north[0], 0, east[1], up[1], -north[1], 0, east[2], up[2], -north[2], 0, 0, 0, 0, 1);
    this.root.rotationQuaternion = Quaternion.FromRotationMatrix(turn);
    this.root.scaling.setAll(meters);
    const [e, n, h] = place(frame, 0, 0, 0);
    this.root.position.set(e, h, -n);
    const height = (frame.ceiling - frame.floor) * meters;
    this.size = Math.max(4, this.size * meters);
    this.camera.target = new Vector3(0, height * 0.4, 0);
    this.camera.radius = this.size * 1.4;
  }

  /** Takes the ceiling off, or puts it back. Only splats can: a mesh keeps its ceiling. */
  cut(frame: Frame | null, top: number | null) {
    if (!this.splat || !this.whole) return;
    const key = frame && top !== null ? `${top}:${frame.floor}:${frame.meters}` : "";
    if (key === this.cutKey) return;
    this.cutKey = key;
    if (!frame || top === null) {
      this.splat.updateData(this.whole.data.slice(0), this.whole.sh);
      return;
    }
    this.splat.updateData(belowHeight(this.whole.data, (x, y, z) => place(frame, x, y, z)[2], top));
  }

  look(view: View) {
    if (view === "above") {
      this.camera.beta = 0.0001;
      this.camera.alpha = -Math.PI / 2;
    } else {
      this.camera.beta = Math.PI / 3.2;
      this.camera.alpha = -Math.PI / 2.6;
    }
  }

  dispose() {
    window.removeEventListener("resize", this.onResize);
    this.engine.dispose();
  }
}
