import { DynamicTexture, type Scene, Texture } from "@babylonjs/core";
import type { WallPattern } from "../finishes";

/** Meters one repeat of every pattern covers. */
export const PATTERN_SIZE = 0.8;
const PX = 512;

type Draw = (context: CanvasRenderingContext2D) => void;

/** Calls `draw` at a spot and wherever it comes back into the picture past an edge, so the picture repeats cleanly. */
function repeated(context: CanvasRenderingContext2D, x: number, y: number, draw: Draw): void {
  for (const dx of [-PX, 0, PX]) {
    for (const dy of [-PX, 0, PX]) {
      context.save();
      context.translate(x + dx, y + dy);
      draw(context);
      context.restore();
    }
  }
}

function leaf(context: CanvasRenderingContext2D, length: number): void {
  context.beginPath();
  context.moveTo(0, 0);
  context.quadraticCurveTo(length * 0.32, -length * 0.45, 0, -length);
  context.quadraticCurveTo(-length * 0.32, -length * 0.45, 0, 0);
  context.fill();
}

/**
 * The patterns, on white: the wall's own texture is multiplied by them, so the plaster or the wood stays visible. The
 * very corner of each picture stays white (load/faces.ts uses it for walls without a pattern).
 */
const PATTERNS: Record<Exclude<WallPattern, "none">, Draw> = {
  stripes: (context) => {
    for (const x of [PX / 8, (PX * 5) / 8]) {
      context.fillStyle = "#b9cbd3";
      context.fillRect(x, 0, PX / 4, PX);
      context.fillStyle = "#8fa9b5";
      for (const edge of [x - 12, x + PX / 4 + 6]) context.fillRect(edge, 0, 6, PX);
    }
  },
  diamonds: (context) => {
    context.strokeStyle = "#b08d5b";
    context.lineWidth = 7;
    const [w, h] = [PX / 8, PX / 4];
    for (const x of [PX / 8, (PX * 3) / 8, (PX * 5) / 8, (PX * 7) / 8]) {
      for (const y of [PX / 4, (PX * 3) / 4]) {
        for (const scale of [1, 0.45]) {
          context.beginPath();
          context.moveTo(x, y - h * scale);
          context.lineTo(x + w * scale, y);
          context.lineTo(x, y + h * scale);
          context.lineTo(x - w * scale, y);
          context.closePath();
          context.stroke();
        }
      }
    }
  },
  scallops: (context) => {
    // Rows of overlapping fans, from the top down so that each row covers the one above.
    const radius = PX / 8;
    for (let row = -1; row <= 9; row++) {
      for (let column = -1; column <= 4; column++) {
        const x = column * 2 * radius + (row % 2 ? radius : 0);
        const y = row * radius + radius / 2;
        for (const [size, fill] of [[1, "#7f9f97"], [0.92, "#ffffff"], [0.66, "#7f9f97"], [0.58, "#d5e3de"]] as const) {
          context.fillStyle = fill;
          context.beginPath();
          context.arc(x, y, radius * size, 0, Math.PI * 2);
          context.fill();
        }
      }
    }
  },
  leaves: (context) => {
    for (const [x, y, lean] of [[PX * 0.28, PX * 0.47, 0.25], [PX * 0.78, PX * 0.97, -0.25]]) {
      repeated(context, x, y, () => {
        context.rotate(lean);
        context.strokeStyle = "#6d8564";
        context.lineWidth = 5;
        context.beginPath();
        context.moveTo(0, 0);
        context.lineTo(0, -PX * 0.33);
        context.stroke();
        for (let i = 0; i < 4; i++) {
          for (const side of [-1, 1]) {
            context.save();
            context.translate(0, -PX * (0.05 + 0.075 * i));
            context.rotate(side * 0.95);
            context.fillStyle = side < 0 ? "#8fa883" : "#a9bd9c";
            leaf(context, PX * (0.15 - 0.015 * i));
            context.restore();
          }
        }
        context.translate(0, -PX * 0.32);
        context.fillStyle = "#8fa883";
        leaf(context, PX * 0.1);
      });
    }
  },
};

export function patternTexture(scene: Scene, pattern: Exclude<WallPattern, "none">): DynamicTexture {
  const texture = new DynamicTexture(`pattern:${pattern}`, { width: PX, height: PX }, scene, true, Texture.TRILINEAR_SAMPLINGMODE);
  const context = texture.getContext() as CanvasRenderingContext2D;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, PX, PX);
  PATTERNS[pattern](context);
  context.fillStyle = "#ffffff";
  for (const x of [0, PX - 3]) for (const y of [0, PX - 3]) context.fillRect(x, y, 3, 3);
  texture.update();
  texture.wrapU = texture.wrapV = Texture.WRAP_ADDRESSMODE;
  texture.uScale = texture.vScale = 1 / PATTERN_SIZE;
  texture.coordinatesIndex = 1; // its own coordinates: walls outdoors and in doorways stay blank
  texture.anisotropicFilteringLevel = 8;
  return texture;
}
