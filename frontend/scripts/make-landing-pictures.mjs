// Makes the pictures of the front page (public/landing/) with the site itself: creative mode's cabin as a drawing, the same
// cabin in 3D from straight above, so that one lies exactly on the other, and the view from inside.
//
//   node scripts/make-landing-pictures.mjs <baseUrl>          e.g. node scripts/make-landing-pictures.mjs http://localhost:5173
//
// Env: CHROME_PATH (default: macOS Google Chrome).
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/make-landing-pictures.mjs <baseUrl>");
  process.exit(2);
}
const OUT = fileURLToPath(new URL("../public/landing/", import.meta.url));
/** Paper around the building, as in the drawing (MARGIN in src/play/PlanMap.tsx) (m). */
const MARGIN = 0.7;
const PER_METER = 120; // px
/** How far the camera is above the walls (m): from farther away one sees less of their sides. */
const ABOVE = 24;
/** Where one stands in the cabin and what one looks at (m): the yellow dot in src/landing/DrawnAndBuilt.tsx. */
const INSIDE = { width: 1200, height: 900, from: [4.75, 1.62, 5.3], to: [0.6, 1.02, 2.05] };

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage();
await page.evaluateOnNewDocument(() => localStorage.setItem("walkitecture.e2e", "1"));
mkdirSync(OUT, { recursive: true });

// The drawing: the one on the page to pick a plan
await page.goto(`${base}/play/creative`, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".starts-plans .start:nth-child(3):not(:disabled) .plan-map svg", { timeout: 30000 });
const drawing = await page.evaluate(() => {
  const svg = document.querySelector(".starts-plans .start:nth-child(3) .plan-map svg");
  const lines = [...svg.querySelectorAll(".pm-ink path")].map((path) => {
    const given = ["d", "transform", "opacity"].filter((name) => path.getAttribute(name)).map((name) => `${name}="${path.getAttribute(name)}"`);
    return path.matches(".pm-wall") ? `<path fill="#eef5ff" ${given.join(" ")}/>` : `<path ${given.join(" ")}/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${svg.getAttribute("viewBox")}" fill="none" stroke="#eef5ff" stroke-width=".022">${lines.join("")}</svg>\n`;
});
writeFileSync(`${OUT}drawn.svg`, drawing.replace(/-?\d+\.\d{4,}/g, (number) => String(Number(Number(number).toFixed(3)))));

// The same cabin in 3D, without the page around it
await page.setViewport({ width: INSIDE.width, height: INSIDE.height });
await page.goto(`${base}/play/creative?from=cabin`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!window.__viewer?.spec && window.__viewer.scene.isReady(), { timeout: 60000 });
await page.addStyleTag({ content: "html, body, .viewer { background: none !important } body * { visibility: hidden } canvas { visibility: visible }" });
const size = await page.evaluate((margin) => {
  const { min, max } = window.__viewer.spec.bounds;
  window.__viewer.setFinishes({ walls: "plaster" });
  return { width: max[0] - min[0] + 2 * margin, height: max[2] - min[2] + 2 * margin };
}, MARGIN);
await page.setViewport({ width: Math.round(size.width * PER_METER), height: Math.round(size.height * PER_METER) });
await page.evaluate(() => window.__viewer.spec.openings.forEach(({ id, leaf }) => leaf && window.__viewer.doors.toggle(id))); // open, as they are drawn
await new Promise((done) => setTimeout(done, 1500));
await page.evaluate(
  (above, height) => {
    const { cameras, scene, spec, engine } = window.__viewer;
    engine.stopRenderLoop();
    for (const mesh of scene.meshes) if (mesh.name.startsWith("swings")) mesh.setEnabled(false);
    const { overhead } = cameras;
    cameras.shift = { x: 0, y: 0 };
    Object.assign(overhead, { lowerBetaLimit: 0, beta: 0, alpha: -Math.PI / 2, fov: 2 * Math.atan(height / 2 / above) });
    overhead.target.set((spec.bounds.min[0] + spec.bounds.max[0]) / 2, 0, (spec.bounds.min[2] + spec.bounds.max[2]) / 2);
    overhead.radius = above + spec.wallHeight;
    scene.clearColor.a = 0;
    for (let frame = 0; frame < 3; frame++) scene.render();
  },
  ABOVE,
  size.height,
);
await page.screenshot({ path: `${OUT}built.webp`, type: "webp", quality: 84, omitBackground: true });

// From inside
await page.goto(`${base}/play/creative?from=cabin`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!window.__viewer?.spec && window.__viewer.scene.isReady(), { timeout: 60000 });
await page.setViewport({ width: INSIDE.width, height: INSIDE.height });
await page.addStyleTag({ content: "body * { visibility: hidden } canvas { visibility: visible }" });
await page.evaluate(({ from, to }) => {
  const viewer = window.__viewer;
  viewer.setFinishes({ walls: "plaster" });
  viewer.setMode("first-person");
  viewer.driven = true;
  const [dx, dy, dz] = to.map((value, axis) => value - from[axis]);
  viewer.pose({ x: from[0], y: from[1], z: from[2], yaw: Math.atan2(dx, dz), pitch: -Math.atan2(dy, Math.hypot(dx, dz)) });
}, INSIDE);
await page.waitForFunction(() => window.__viewer.surroundings.shown && window.__viewer.scene.isReady(), { timeout: 60000 });
await new Promise((done) => setTimeout(done, 2500));
await page.evaluate(() => {
  const { scene, engine } = window.__viewer;
  engine.stopRenderLoop();
  for (const mesh of scene.meshes) if (mesh.metadata?.kind === "room_label") mesh.isVisible = false;
  scene.render();
});
await page.screenshot({ path: `${OUT}inside.webp`, type: "webp", quality: 80 });
await browser.close();
console.log(`wrote drawn.svg, built.webp and inside.webp to ${OUT}`);
