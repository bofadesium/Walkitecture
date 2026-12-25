import { HOLES } from "./catalogue.ts";

/**
 * How a thing is drawn on a floor plan, as SVG path data in meters around its middle: x along its width, y from its
 * back (up) to its front (down).
 */
export interface Symbol {
  /** What the drawing template has cut out. */
  hole: string;
  /** Lines inside it. */
  lines: string;
}

const n = (value: number) => Math.round(value * 1000) / 1000;

function box(x0: number, y0: number, x1: number, y1: number, r = 0): string {
  const [x, y, w, h] = [n(x0), n(y0), n(x1 - x0), n(y1 - y0)];
  if (r <= 0) return `M${x} ${y}h${w}v${h}h${-w}z`;
  const [a, b] = [n(w - 2 * r), n(h - 2 * r)];
  return `M${n(x + r)} ${y}h${a}a${r} ${r} 0 0 1 ${r} ${r}v${b}a${r} ${r} 0 0 1 ${-r} ${r}h${-a}a${r} ${r} 0 0 1 ${-r} ${-r}v${-b}a${r} ${r} 0 0 1 ${r} ${-r}z`;
}

const oval = (cx: number, cy: number, rx: number, ry = rx) =>
  `M${n(cx - rx)} ${n(cy)}a${n(rx)} ${n(ry)} 0 1 0 ${n(2 * rx)} 0a${n(rx)} ${n(ry)} 0 1 0 ${n(-2 * rx)} 0z`;
const line = (x0: number, y0: number, x1: number, y1: number) => `M${n(x0)} ${n(y0)}L${n(x1)} ${n(y1)}`;

/** By the catalogue's ids. `w`, `d`: half the width and half the depth (m). */
const DRAWN: Record<string, (w: number, d: number) => Symbol> = {
  couch_medium: (w, d) => ({
    hole: box(-w, -d, w, d, 0.12),
    lines: `M${n(-w + 0.2)} ${n(d)}V${n(-d + 0.24)}H${n(w - 0.2)}V${n(d)}${line(0, -d + 0.24, 0, d)}`,
  }),
  couch_small: (w, d) => ({
    hole: box(-w, -d, w, d, 0.12),
    lines: `M${n(-w + 0.18)} ${n(d)}V${n(-d + 0.22)}H${n(w - 0.18)}V${n(d)}`,
  }),
  // Its backs are up and to the right.
  lounge_sofa_corner: (w, d) => ({
    hole: `M${n(-w)} ${n(-d)}H${n(w)}V${n(d)}H${n(w - 0.95)}V${n(-d + 0.9)}H${n(-w)}z`,
    lines: `M${n(-w + 0.18)} ${n(-d + 0.9)}V${n(-d + 0.24)}H${n(w - 0.24)}V${n(d - 0.18)}H${n(w - 0.95)}`,
  }),
  coffee_table: (w, d) => ({ hole: box(-w, -d, w, d, 0.06), lines: "" }),
  sideboard: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, d - 0.07, w, d - 0.07) + line(-w / 3, d - 0.07, -w / 3, d) + line(w / 3, d - 0.07, w / 3, d) }),
  bookcase_wide: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, -d, w, d) + line(-w, d, w, -d) }),
  bookcase_narrow: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, -d, w, d) + line(-w, d, w, -d) }),
  kitchen_sink: (w, d) => ({ hole: box(-w, -d, w, d), lines: box(-w + 0.1, -d + 0.16, w - 0.1, d - 0.08, 0.05) + oval(0, 0.04, 0.03) + line(0, -d + 0.05, 0, -d + 0.24) }),
  kitchen_cabinet: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, d - 0.05, w, d - 0.05) }),
  kitchen_bar: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, 0, w, 0) }),
  kitchen_fridge: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, d - 0.09, w, d - 0.09) + line(-w, -d, w, d - 0.09) + line(w, -d, -w, d - 0.09) }),
  table_by_kenney: (w, d) => ({ hole: box(-w, -d, w, d, 0.03), lines: "" }),
  table_round: (w) => ({ hole: oval(0, 0, w), lines: "" }),
  chair: (w, d) => ({ hole: box(-w, -d, w, d, 0.07), lines: line(-w + 0.02, -d + 0.09, w - 0.02, -d + 0.09) }),
  office_chair: (w, d) => ({ hole: oval(0, 0, w, d), lines: `M${n(-w * 0.72)} ${n(-d * 0.3)}Q0 ${n(-d * 1.15)} ${n(w * 0.72)} ${n(-d * 0.3)}` }),
  bed_king: (w, d) => ({
    hole: box(-w, -d, w, d, 0.05),
    lines: box(-w + 0.12, -d + 0.1, -0.06, -d + 0.48, 0.08) + box(0.06, -d + 0.1, w - 0.12, -d + 0.48, 0.08) + `M${n(-w)} ${n(-d + 0.66)}H${n(w)}M${n(-w)} ${n(-d + 0.98)}L${n(w)} ${n(-d + 0.66)}`,
  }),
  bed_single: (w, d) => ({
    hole: box(-w, -d, w, d, 0.05),
    lines: box(-w + 0.14, -d + 0.1, w - 0.14, -d + 0.46, 0.08) + `M${n(-w)} ${n(-d + 0.62)}H${n(w)}M${n(-w)} ${n(-d + 0.88)}L${n(w)} ${n(-d + 0.62)}`,
  }),
  night_stand: (w, d) => ({ hole: box(-w, -d, w, d), lines: oval(0, 0, 0.12) }),
  // The rail with its hangers.
  closet: (w, d) => ({
    hole: box(-w, -d, w, d),
    lines: line(-w, 0, w, 0) + [-0.72, -0.5, -0.2, 0.1, 0.32, 0.66].map((at, i) => line(at * w - (i % 2 ? 0.03 : -0.02), -d + 0.09, at * w, d - 0.09)).join(""),
  }),
  drawer: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, d - 0.07, w, d - 0.07) + line(0, d - 0.07, 0, d) }),
  toilet: (w, d) => ({ hole: `${box(-w, -d, w, -d + 0.2)}${oval(0, -d + 0.2 + (2 * d - 0.2) / 2, w * 0.86, (2 * d - 0.2) / 2)}`, lines: oval(0, 0.1, w * 0.52, d * 0.42) }),
  bathroom_sink: (w, d) => ({ hole: `M${n(-w)} ${n(-d)}H${n(w)}V${n(d * 0.2)}Q${n(w)} ${n(d)} 0 ${n(d)}Q${n(-w)} ${n(d)} ${n(-w)} ${n(d * 0.2)}z`, lines: oval(0, 0.03, w * 0.62, d * 0.55) + line(0, -d + 0.03, 0, -0.02) }),
  shower: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, -d, w, d) + line(-w, d, w, -d) + oval(0, 0, 0.07) }),
  bathtub: (w, d) => ({ hole: box(-w, -d, w, d, 0.04), lines: box(-w + 0.09, -d + 0.09, w - 0.09, d - 0.09, 0.22) + oval(w - 0.3, 0, 0.035) }),
  desk: (w, d) => ({ hole: box(-w, -d, w, d), lines: box(-0.24, -0.02, 0.24, 0.14) + box(-0.3, -d + 0.08, 0.3, -d + 0.14) }),
  file_cabinet: (w, d) => ({ hole: box(-w, -d, w, d), lines: line(-w, d - 0.06, w, d - 0.06) + line(-w * 0.3, d - 0.14, w * 0.3, d - 0.14) }),
};

/** A piece of furniture `width` × `depth` m. */
export function pieceSymbol(id: string | undefined, width: number, depth: number): Symbol {
  return DRAWN[id ?? ""]?.(width / 2, depth / 2) ?? { hole: box(-width / 2, -depth / 2, width / 2, depth / 2), lines: "" };
}

export const WALL_SYMBOL = { length: 1.8, thickness: 0.16 };

/** A wall, a door or a window: the wall runs left to right, a door opens upwards. `width` × `height`: what it takes up (m). */
export function holeSymbol(id: string): Symbol & { width: number; height: number } {
  const t = WALL_SYMBOL.thickness / 2;
  if (id === "wall") return { hole: box(-0.9, -t, 0.9, t), lines: "", width: WALL_SYMBOL.length, height: 2 * t };
  const hole = HOLES.find((one) => one.id === id)!;
  const w = hole.width / 2;
  if (id === "door") {
    return { hole: `M${n(-w)} 0V${n(-hole.width)}A${n(hole.width)} ${n(hole.width)} 0 0 1 ${n(w)} 0z`, lines: line(-w + 0.045, 0, -w + 0.045, -hole.width + 0.002), width: hole.width, height: hole.width };
  }
  if (id === "doorway") return { hole: box(-w - 0.25, -t, -w, t) + box(w, -t, w + 0.25, t), lines: `M${n(-w)} 0H${n(w)}`, width: hole.width + 0.5, height: 2 * t };
  const middle = id === "glass-wall" ? line(-w / 3, -t, -w / 3, t) + line(w / 3, -t, w / 3, t) : "";
  return { hole: box(-w, -t, w, t), lines: line(-w, 0, w, 0) + middle, width: hole.width, height: 2 * t };
}
