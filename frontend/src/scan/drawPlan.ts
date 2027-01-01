import { floorArea, type FloorPlan } from "./floorPlan";

/** How a plan is drawn: in blueprint colors on the page, or black on white to download or to build from. */
export type PlanStyle = "blueprint" | "paper";

const COLORS = {
  blueprint: { paper: "#0b3260", floor: "rgba(170, 205, 255, 0.16)", wall: "#eef5ff", text: "#eef5ff" },
  paper: { paper: "#ffffff", floor: "#ffffff", wall: "#111111", text: "#111111" },
};

/** Pixels per cell: a 5 cm cell is 3 pixels, so that a 10 m house is about 600 pixels across. */
const PIXELS = 3;

/** Draws the plan on a canvas, sized to fit, with a scale bar and the floor's area under it. */
export function drawPlan(canvas: HTMLCanvasElement, plan: FloorPlan, style: PlanStyle = "blueprint") {
  const colors = COLORS[style];
  const pixels = Math.max(1, Math.round((PIXELS * plan.cell) / 0.05));
  const foot = 56;
  canvas.width = plan.width * pixels;
  canvas.height = plan.height * pixels + foot;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.fillStyle = colors.paper;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const image = context.createImageData(plan.width, plan.height);
  const [floor, wall] = [colors.floor, colors.wall].map(rgba);
  for (let i = 0; i < plan.walls.length; i++) {
    const color = plan.walls[i] ? wall : plan.floor[i] ? floor : null;
    if (!color) continue;
    image.data.set(color, i * 4);
  }
  // Drawn small and then scaled up without smoothing: crisp cells, and the paper shows through where nothing is.
  const small = document.createElement("canvas");
  small.width = plan.width;
  small.height = plan.height;
  small.getContext("2d")?.putImageData(image, 0, 0);
  context.imageSmoothingEnabled = false;
  context.drawImage(small, 0, 0, plan.width * pixels, plan.height * pixels);

  // A scale bar of whole meters, and the area.
  const meter = pixels / plan.cell;
  const meters = plan.width * plan.cell > 6 ? 2 : 1;
  const y = plan.height * pixels + 22;
  context.strokeStyle = colors.text;
  context.fillStyle = colors.text;
  context.lineWidth = 2;
  context.beginPath();
  context.moveTo(16, y);
  context.lineTo(16 + meters * meter, y);
  for (let m = 0; m <= meters; m++) {
    context.moveTo(16 + m * meter, y - 6);
    context.lineTo(16 + m * meter, y + 6);
  }
  context.stroke();
  context.font = "15px Futura, Jost, sans-serif";
  context.fillText(`${meters} m`, 24 + meters * meter, y + 5);
  const area = `Floor about ${Math.round(floorArea(plan))} m²`;
  context.fillText(area, Math.max(140 + meters * meter, canvas.width - context.measureText(area).width - 16), y + 5);
}

/** The plan as a PNG file, black on white, to download or to build a walkable house from. */
export function planFile(plan: FloorPlan, name: string): Promise<File> {
  const canvas = document.createElement("canvas");
  drawPlan(canvas, plan, "paper");
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(new File([blob], name, { type: "image/png" })) : reject(new Error("The plan could not be saved."))), "image/png"),
  );
}

function rgba(color: string): [number, number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255, 255];
  }
  const parts = /rgba?\(([^)]+)\)/.exec(color)?.[1].split(",").map((p) => parseFloat(p)) ?? [0, 0, 0, 1];
  return [parts[0], parts[1], parts[2], Math.round((parts[3] ?? 1) * 255)];
}
