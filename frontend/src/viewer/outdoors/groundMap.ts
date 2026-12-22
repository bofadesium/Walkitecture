import { DynamicTexture, type Scene, Texture } from "@babylonjs/core";
import type { Point } from "./geometry";
import type { Rect } from "./lot";

const SIZE_PX = 2048;
/** The tallest grass the map can hold (m): full green. */
export const MAX_GRASS = 0.7;

/** Outline of the points on the ground (convex hull, monotone chain). */
function outline(points: [number, number][]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: [number, number][]) => {
    const chain: [number, number][] = [];
    for (const p of list) {
      while (chain.length > 1) {
        const [a, b] = [chain[chain.length - 2], chain[chain.length - 1]];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        chain.pop();
      }
      chain.push(p);
    }
    return chain.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/**
 * A picture of the ground around the house seen from above, which the ground and the grass read:
 * red = shade (from the house, fences, trees and neighbors, painted once instead of computed every frame),
 * green = how tall the grass stands (0: none), blue = how dry it is.
 */
export class GroundMap {
  /** Side of the square the map covers (m), around the middle of the lot. */
  readonly size: number;
  readonly texture: DynamicTexture;
  private readonly grass: CanvasRenderingContext2D;
  private readonly shade: CanvasRenderingContext2D;
  /** How far a shadow falls per meter of height, along x and z. */
  private readonly slant: [number, number];

  /** `sun`: direction toward the sun, in the lot's own directions. */
  constructor(scene: Scene, size: number, sun: Point) {
    this.size = size;
    this.slant = [-sun[0] / sun[1], -sun[2] / sun[1]];
    const layer = (px: number) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = px;
      const context = canvas.getContext("2d")!;
      context.scale(px / size, px / size);
      context.translate(size / 2, size / 2);
      return context;
    };
    this.grass = layer(SIZE_PX);
    this.shade = layer(SIZE_PX / 2); // half the detail: enlarging it gives the shadows soft edges
    this.texture = new DynamicTexture("outdoors:map", { width: SIZE_PX, height: SIZE_PX }, scene, true, Texture.TRILINEAR_SAMPLINGMODE);
    this.texture.wrapU = this.texture.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.texture.anisotropicFilteringLevel = 4;
  }

  /** Grass of one height (m) and dryness (0 lush to 1 straw) over a rectangle; height 0 clears it. */
  lawn(area: Rect, height: number, dry = 0): void {
    this.grass.fillStyle = `rgb(0 ${Math.round((height / MAX_GRASS) * 255)} ${Math.round(dry * 255)})`;
    this.grass.fillRect(area.x0, area.z0, area.x1 - area.x0, area.z1 - area.z0);
  }

  /** The shadow of a convex solid with these corners. */
  shadow(corners: Point[], strength = 1): void {
    this.shade.fillStyle = `rgb(255 0 0 / ${strength})`;
    this.fill(corners.map(([x, y, z]) => [x + y * this.slant[0], z + y * this.slant[1]]));
  }

  /** The shadow of a ball of leaves. */
  blob([x, y, z]: Point, radius: number, strength: number): void {
    const context = this.shade;
    const [sx, sz] = this.slant;
    context.fillStyle = `rgb(255 0 0 / ${strength})`;
    context.beginPath();
    // A ball's shadow is stretched away from the sun.
    context.ellipse(x + y * sx, z + y * sz, radius * Math.hypot(1, Math.hypot(sx, sz)), radius, Math.atan2(sz, sx), 0, Math.PI * 2);
    context.fill();
  }

  /** The soft darkening where something meets the ground, around a convex footprint. */
  contact(corners: [number, number][], reach = 0.9): void {
    const context = this.shade;
    context.lineJoin = "round";
    for (const width of [1, 0.6, 0.3]) {
      context.strokeStyle = "rgb(255 0 0 / 0.14)";
      context.lineWidth = 2 * reach * width;
      this.trace(outline(corners));
      context.stroke();
    }
  }

  private trace(points: [number, number][]): void {
    this.shade.beginPath();
    points.forEach(([x, z], i) => (i ? this.shade.lineTo(x, z) : this.shade.moveTo(x, z)));
    this.shade.closePath();
  }

  private fill(points: [number, number][]): void {
    this.trace(outline(points));
    this.shade.fill();
  }

  /** Puts both layers into the texture. */
  finish(): void {
    const context = this.texture.getContext() as CanvasRenderingContext2D;
    context.globalCompositeOperation = "source-over";
    context.fillStyle = "black";
    context.fillRect(0, 0, SIZE_PX, SIZE_PX);
    context.globalCompositeOperation = "lighter";
    context.imageSmoothingQuality = "high";
    context.drawImage(this.grass.canvas, 0, 0, SIZE_PX, SIZE_PX);
    context.drawImage(this.shade.canvas, 0, 0, SIZE_PX, SIZE_PX);
    this.texture.update(false);
  }

  dispose(): void {
    this.texture.dispose();
  }
}
