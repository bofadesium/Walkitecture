// Test of what is around the house: the lot, its fence, the 3D grass and the two settings. No backend needed (the plans
// are the committed fixtures).
//
//   npm run e2e:outdoors -- <baseUrl>            e.g. npm run e2e:outdoors -- http://localhost:5173
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag), E2E_SHOTS=<dir> to save screenshots.
// Checks: both settings load, the picker switches them and the choice is remembered (an old photo's name falls back to the
// first one); around every sample plan, a fence stands on all four sides of the lot, grass grows in the yard but not in
// the house, on paths or in front of outside doors, no tree stands in a door's way and no piece of ground is a hair-thin
// strip; there are real blades of grass near the walker, fewer on a slow device; the walker is stopped at the fence and
// by a tree; everything is hidden from above; an edited outer wall moves the fence.
import { readdirSync, readFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { openDrawer } from "./panel.mjs";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("usage: npm run e2e:outdoors -- <baseUrl>");
  process.exit(2);
}
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.E2E_SHOTS;
const log = (...a) => console.log("•", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
const check = (ok, message) => {
  if (!ok) problems.push(message);
};

const folder = new URL("../../contracts/fixtures/", import.meta.url);
const plans = readdirSync(folder)
  .filter((file) => file.endsWith(".scene.json"))
  .map((file) => [file.replace(".scene.json", ""), JSON.parse(readFileSync(new URL(file, folder))).babylon]);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", ...(process.env.CHROME_ARGS ? [process.env.CHROME_ARGS] : [])],
  defaultViewport: { width: 800, height: 500 },
});
const page = await browser.newPage();
page.on("pageerror", (e) => problems.push(`pageerror: ${e?.message ?? e}`));
page.on("console", (message) => {
  // A shader that doesn't compile is only reported here.
  if (message.type() === "error" && /shader|effect|WebGL/i.test(message.text())) problems.push(`console: ${message.text().slice(0, 300)}`);
});
await page.evaluateOnNewDocument(() => localStorage.setItem("walkitecture.e2e", "1"));

const shown = (id) => page.waitForFunction((id) => window.__viewer?.surroundings.shown === id, { timeout: 60000 }, id);
const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());

/** Everything about the lot around the plan now shown that can be checked without looking at it. */
const survey = () =>
  page.evaluate(() => {
    const { scene, surroundings } = window.__viewer;
    const { landscape } = surroundings;
    const { lot, map, root } = landscape;
    const Ray = scene.activeCamera.getForwardRay().constructor;
    const Vector3 = scene.activeCamera.position.constructor;
    const world = (x, y, z) => Vector3.TransformCoordinates(new Vector3(x, y, z), root.getWorldMatrix());
    const picture = map.texture.getContext().getImageData(0, 0, map.texture.getSize().width, map.texture.getSize().height);
    /** Height of the grass (0 to 255) at a point of the lot. */
    const grassAt = (x, z) => {
      const pixel = (v) => Math.floor((v / map.size + 0.5) * picture.width);
      return picture.data[(pixel(z) * picture.width + pixel(x)) * 4 + 1];
    };
    const solids = landscape.meshes.filter((mesh) => /^outdoors:(boards|plain):/.test(mesh.name));
    // From 1 m inside the property line, straight out at the height of a rail: how far to the fence? (Two tries next to
    // each other: one could look through the slit beside a gate or between two boards.)
    const rail = surroundings.id === "rural" ? 0.88 : 0.74;
    const [w, d] = [lot.width / 2, lot.depth / 2];
    const sides = { front: [[1, 0], [0, -1], w, d], back: [[1, 0], [0, 1], w, d], right: [[0, 1], [1, 0], d, w], left: [[0, 1], [-1, 0], d, w] };
    const gaps = [];
    for (const [side, [along, out, half, away]] of Object.entries(sides)) {
      for (let t = -half + 0.7; t < half - 0.5; t += 1.7) {
        const fence = [0, 0.16].some((shift) => {
          const [x, z] = [0, 1].map((axis) => along[axis] * (t + shift) + out[axis] * (away - 1));
          const from = world(x, rail, z);
          const ray = new Ray(from, world(x + out[0], rail, z + out[1]).subtract(from), 1.3);
          const hit = scene.pickWithRay(ray, (mesh) => solids.includes(mesh));
          return hit?.hit && Math.abs(hit.distance - 1) < 0.2;
        });
        if (!fence) gaps.push(`${side} at ${t.toFixed(1)} m`);
      }
    }
    const { x0, x1, z0, z1 } = lot.house;
    let indoors = 0;
    for (let x = x0 + 0.1; x < x1 - 0.1; x += 0.25) for (let z = z0 + 0.1; z < z1 - 0.1; z += 0.25) indoors = Math.max(indoors, grassAt(x, z));
    const yard = [];
    for (let x = -w + 0.5; x < w; x += 0.5) for (let z = -d + 0.5; z < d; z += 0.5) if (x < x0 - 0.2 || x > x1 + 0.2 || z < z0 - 0.2 || z > z1 + 0.2) yard.push(grassAt(x, z));
    // The narrowest piece of ground: hair-thin ones flicker far away, and can even shine through walls.
    let narrowest = Infinity;
    for (const mesh of landscape.meshes.filter(({ name }) => name.startsWith("outdoors:ground:"))) {
      const at = mesh.getVerticesData("position");
      for (let i = 0; i < at.length; i += 12) narrowest = Math.min(narrowest, at[i + 6] - at[i], at[i + 8] - at[i + 2]);
    }
    const trunks = landscape.meshes.filter((mesh) => mesh.name === "outdoors:trunk");
    const steps = lot.doors.map(({ x, z, out }) => [x + out[0] * 0.6, z + out[1] * 0.6]);
    return {
      doors: lot.doors.length,
      entranceTowardStreet: lot.entrance ? lot.entrance.out[1] === -1 : null,
      gaps,
      indoors,
      lawn: yard.filter((height) => height > 0).length / yard.length,
      grassAtDoors: Math.max(0, ...steps.map(([x, z]) => grassAt(x, z))),
      trunksAtDoors: trunks.filter(({ position: p }) => steps.some(([x, z]) => Math.hypot(p.x - x, p.z - z) < 1.2)).length,
      trunksIndoors: trunks.filter(({ position: p }) => p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1).length,
      trunks: trunks.length,
      narrowest,
      meshes: landscape.meshes.length,
      triangles: Math.round(landscape.meshes.filter((mesh) => mesh.isVisible && !mesh.name.includes(":grass:")).reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0)),
    };
  });

/** Puts the walker on the lot (m from its middle), facing a point; the grass is set to full. */
const stand = (at, look) =>
  page.evaluate(
    ([x, z], [x2, z2]) => {
      const { cameras, surroundings } = window.__viewer;
      const { lot } = surroundings.landscape;
      const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
      const world = (a, b) => [lot.center.x + a * cos + b * sin, lot.center.z - a * sin + b * cos];
      const { walker } = cameras;
      const [[wx, wz], [tx, tz]] = [world(x, z), world(x2, z2)];
      walker.position.set(wx, walker.position.y, wz);
      walker.setTarget(new walker.position.constructor(tx, walker.position.y, tz));
    },
    at,
    look,
  );
/** Where the walker stands on the lot, and the lot's size. */
const where = () =>
  page.evaluate(() => {
    const { cameras, surroundings } = window.__viewer;
    const { lot } = surroundings.landscape;
    const [dx, dz] = [cameras.walker.position.x - lot.center.x, cameras.walker.position.z - lot.center.z];
    const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
    return { x: dx * cos - dz * sin, z: dx * sin + dz * cos, w: lot.width / 2, d: lot.depth / 2, house: lot.house };
  });
async function walk(ms) {
  await page.focus("canvas");
  await page.keyboard.down("w");
  await sleep(ms);
  await page.keyboard.up("w");
  await sleep(300);
}

try {
  // 1. The first setting, the picker, and what it remembers
  await page.goto(`${base}/viewer?fixture=call-center-offices`, { waitUntil: "domcontentloaded" });
  await shown("suburban");
  await openDrawer(page, "Materials");
  await page.select('select[aria-label="Surroundings"]', "rural");
  await shown("rural");
  await page.reload({ waitUntil: "domcontentloaded" });
  await shown("rural");
  await page.evaluate(() => localStorage.setItem("walkitecture.surroundings", "park"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await shown("suburban");
  log("suburban street first, countryside picked and remembered, an old photo's name falls back");

  // 2. Every sample plan in both settings
  for (const setting of ["suburban", "rural"]) {
    await page.evaluate((id) => window.__viewer.setSurroundings(id), setting);
    for (const [name, spec] of plans) {
      await page.evaluate((spec) => window.__viewer.load(spec), spec);
      const found = await survey();
      const at = `${name}, ${setting}`;
      check(found.gaps.length === 0, `${at}: no fence at the ${found.gaps.join(", ")}`);
      check(found.indoors === 0, `${at}: grass in the house (${found.indoors})`);
      check(found.lawn > 0.6, `${at}: only ${(found.lawn * 100).toFixed(0)}% of the yard is grass`);
      check(found.entranceTowardStreet !== false, `${at}: the front door faces away from the street`);
      check(found.grassAtDoors === 0, `${at}: grass right in front of a door`);
      check(!found.trunksAtDoors && !found.trunksIndoors && found.trunks > 0, `${at}: trees in the way: ${JSON.stringify(found)}`);
      check(found.narrowest > 0.1, `${at}: a strip of ground only ${(found.narrowest * 100).toFixed(1)} cm wide`);
      check(found.triangles < 130000 && found.meshes < 80, `${at}: too much to draw: ${found.triangles} triangles in ${found.meshes} meshes`);
      log(`${at}: ${found.doors} outside doors, fence all around, ${(found.lawn * 100).toFixed(0)}% lawn, ${found.triangles} triangles`);
    }
  }

  // 3. Real blades of grass, fewer of them when the device is slow
  await page.goto(`${base}/viewer?fixture=call-center-offices`, { waitUntil: "domcontentloaded" });
  await shown("rural");
  await stand([-8.5, -9], [0, -14]);
  const blades = await page.evaluate(async () => {
    const { engine, scene, surroundings } = window.__viewer;
    engine.stopRenderLoop();
    const { grass } = surroundings;
    const counts = {};
    const count = (name) => {
      scene.render();
      counts[name] = grass.count;
    };
    grass.setLevel(0);
    count("full");
    for (let i = 0; i < 100; i++) grass.adapt(16, false);
    count("fast");
    for (let i = 0; i < 24; i++) grass.adapt(40, false);
    count("slow");
    for (let i = 0; i < 24; i++) grass.adapt(400, false);
    count("tooSlow");
    grass.setLevel(0);
    grass.adapt(10, true);
    counts.headsetShare = grass.share;
    grass.setLevel(5);
    engine.runRenderLoop(() => scene.render());
    return counts;
  });
  check(blades.full > 50000 && blades.fast === blades.full, `blades of grass: ${JSON.stringify(blades)}`);
  check(blades.slow < blades.full * 0.8 && blades.slow > 0 && blades.tooSlow === 0, `grass on a slow device: ${JSON.stringify(blades)}`);
  check(blades.headsetShare < 0.5, `a headset starts with as much grass as a computer: ${JSON.stringify(blades)}`);
  log(`${blades.full} blades of grass in view, ${blades.slow} on a slow device, none on a much too slow one`);

  // 4. The fence and the trees stop the walker
  const lot = await where();
  await stand([-lot.w + 2.5, 0], [-lot.w - 5, 0]);
  await walk(2500);
  const atFence = await where();
  check(atFence.x < -atFence.w + 0.6 && atFence.x > -atFence.w, `the fence did not stop the walker: ${JSON.stringify(atFence)}`);
  const tree = await page.evaluate(() => {
    const trunk = window.__viewer.surroundings.landscape.meshes.find((mesh) => mesh.name === "outdoors:trunk" && mesh.position.z > 0);
    return [trunk.position.x, trunk.position.z];
  });
  await stand([tree[0], tree[1] - 2.2], [tree[0], tree[1]]);
  await walk(2500);
  const atTree = await where();
  check(atTree.z < tree[1] - 0.3 && atTree.z > tree[1] - 1.2, `the tree at ${tree} did not stop the walker: ${JSON.stringify(atTree)}`);
  await shot("outdoors-tree");
  log("the fence and a tree stop the walker");

  // 5. Hidden from above, back in first person
  const visible = () => page.evaluate(() => window.__viewer.surroundings.landscape.meshes.some((mesh) => mesh.isEnabled()));
  await page.evaluate(() => window.__viewer.setMode("top-down"));
  check(!(await visible()), "the neighborhood shows in the top-down view");
  await page.evaluate(() => window.__viewer.setMode("first-person"));
  check(await visible(), "the neighborhood is gone after the top-down view");

  // 6. An edit that moves an outer wall moves the fence, and the invisible wall behind it; other edits rebuild nothing
  const edited = await page.evaluate(() => {
    const viewer = window.__viewer;
    const width = () => viewer.surroundings.landscape.lot.width;
    const wallAt = () => viewer.scene.getMeshByName("map:boundary:north:barrier").position.z;
    const [before, wall, landscape] = [width(), wallAt(), viewer.surroundings.landscape];
    const spec = structuredClone(viewer.spec);
    viewer.applyUpdate(spec, [spec.furniture[0].id]);
    const kept = viewer.surroundings.landscape === landscape;
    const grown = structuredClone(spec);
    grown.bounds.max[2] += 1;
    grown.mapBounds.max[2] += 1;
    for (const mesh of grown.meshes) if (mesh.id === "map:boundary:north") mesh.position[2] += 1;
    viewer.applyUpdate(grown, [grown.furniture[0].id]);
    return { kept, fence: width() - before, wall: wallAt() - wall };
  });
  check(edited.kept, "moving furniture rebuilt the neighborhood");
  check(Math.abs(edited.fence - 1) < 0.01 && Math.abs(edited.wall - 1) < 0.01, `the fence did not follow the outer wall: ${JSON.stringify(edited)}`);
  log("hidden from above; the fence follows an edited outer wall");
} catch (error) {
  problems.push(`FAILED: ${error.message}`);
} finally {
  await browser.close();
}

if (problems.length) {
  console.log("PROBLEMS:");
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log("OUTDOORS OK");
