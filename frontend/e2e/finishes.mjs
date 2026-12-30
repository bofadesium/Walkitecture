// Test of the walls', floors' and roof's looks (the menus under "Materials"). No backend needed (committed fixtures).
//
//   npm run e2e:finishes -- <baseUrl>            e.g. npm run e2e:finishes -- http://localhost:5173
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag), E2E_SHOTS=<dir> to save screenshots.
// Checks: every choice in the menus changes the picture on the walls or floor, the pattern only shows indoors, choices are
// remembered and nonsense in the browser's storage is ignored; the roof shows while walking, and from above only when
// asked to; clicking the roof selects nothing; the L-shaped plan has no roof over its notch; the divider lies where
// two rooms meet and doesn't stop the walker; an edit that moves an outer wall moves the roof; the menus fit a phone.
import puppeteer from "puppeteer-core";
import { openDrawer } from "./panel.mjs";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("usage: npm run e2e:finishes -- <baseUrl>");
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

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", ...(process.env.CHROME_ARGS ? [process.env.CHROME_ARGS] : [])],
  defaultViewport: { width: 800, height: 500 },
});
const page = await browser.newPage();
page.on("pageerror", (e) => problems.push(`pageerror: ${e?.message ?? e}`));
page.on("response", (response) => {
  if (response.status() >= 400 && /building|outdoors/.test(response.url())) problems.push(`missing: ${response.url()}`);
});
await page.evaluateOnNewDocument(() => localStorage.setItem("walkitecture.e2e", "1"));
const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());
const ready = async () => {
  await page.waitForFunction(() => !!window.__viewer?.spec && window.__viewer.scene.isReady(), { timeout: 60000 });
  await openDrawer(page, "Materials");
};
const open = async (fixture, query = "") => {
  await page.goto(`${base}/viewer?fixture=${fixture}${query}`, { waitUntil: "domcontentloaded" });
  await ready();
};
const pick = (label, value) => page.select(`select[aria-label="${label}"]`, value);
const look = () =>
  page.evaluate(() => {
    const { scene } = window.__viewer;
    const material = (name) => scene.getMaterialByName(`mat:${name}`);
    const roof = scene.meshes.filter((mesh) => mesh.metadata?.kind === "roof");
    const ys = roof.map((mesh) => mesh.getBoundingInfo().boundingBox);
    return {
      wall: material("wall").diffuseTexture.url,
      pattern: material("wall").lightmapTexture?.name ?? null,
      floor: material("floor").diffuseTexture.url,
      roofShows: roof.length > 0 && roof.every((mesh) => mesh.isVisible),
      roofTop: Math.max(...ys.map((box) => box.maximumWorld.y)),
      roofBottom: Math.min(...ys.map((box) => box.minimumWorld.y)),
      roofRight: Math.max(...ys.map((box) => box.maximumWorld.x)),
      menus: Object.fromEntries([...document.querySelectorAll(".hud select")].map((menu) => [menu.ariaLabel, menu.value])),
    };
  });

try {
  // 1. The menus
  await open("call-center-offices");
  const first = await look();
  check(/plaster/.test(first.wall) && first.pattern === null && /planks/.test(first.floor), `first look: ${JSON.stringify(first)}`);
  check(first.roofShows && first.roofBottom > 3.048 && first.roofTop > 5, `triangle roof: ${JSON.stringify(first)}`);
  await pick("Walls", "wood");
  await pick("Floor", "tiles");
  for (const pattern of ["stripes", "diamonds", "scallops", "leaves"]) {
    await pick("Wall pattern", pattern);
    check((await look()).pattern === `pattern:${pattern}`, `pattern ${pattern} isn't on the walls`);
  }
  await pick("Roof", "flat");
  await page.reload({ waitUntil: "domcontentloaded" });
  await ready();
  const kept = await look();
  check(/wood/.test(kept.wall) && /tiles/.test(kept.floor) && kept.pattern === "pattern:leaves" && kept.roofTop < 3.6, `after a reload: ${JSON.stringify(kept)}`);
  check(kept.menus.Walls === "wood" && kept.menus.Roof === "flat" && kept.menus.Floor === "tiles", `menus after a reload: ${JSON.stringify(kept.menus)}`);
  await shot("finishes-inside");
  log("walls, patterns, floor and roof switch and are remembered");

  // 2. The pattern stays indoors: which faces of the walls get pattern coordinates, by what is in front of them
  const sides = await page.evaluate(() => {
    const { scene, footprint } = window.__viewer;
    let [wrong, indoors, outdoors] = [0, 0, 0];
    for (const mesh of scene.meshes.filter(({ metadata }) => metadata?.kind === "wall")) {
      const [at, normals, uv2] = ["position", "normal", "uv2"].map((kind) => mesh.getVerticesData(kind));
      const world = mesh.getWorldMatrix();
      const V = scene.activeCamera.position.constructor;
      for (let i = 0; i < at.length / 3; i += 4) {
        if (normals[i * 3 + 1]) continue;
        const middle = [0, 1, 2].map((axis) => (at[i * 3 + axis] + at[(i + 2) * 3 + axis]) / 2 + normals[i * 3 + axis] * 0.07);
        const p = V.TransformCoordinates(new V(...middle), world);
        const patterned = [0, 1, 2, 3].some((k) => uv2[(i + k) * 2] || uv2[(i + k) * 2 + 1]);
        const there = footprint.at(p.x, p.z);
        if (there !== "wall" && patterned !== (there === "room")) wrong++;
        if (patterned) indoors++;
        else outdoors++;
      }
    }
    return { wrong, indoors, outdoors };
  });
  check(sides.wrong === 0 && sides.indoors > 50 && sides.outdoors > 20, `pattern on the wrong side of walls: ${JSON.stringify(sides)}`);
  log(`pattern on ${sides.indoors} faces indoors, not on ${sides.outdoors} outdoors and in openings`);

  // 3. From above: no roof until asked for, and nothing under it is picked
  await page.keyboard.press("t");
  await sleep(500);
  check(!(await look()).roofShows, "the roof hides the plan from above");
  await page.click('.hud input[type="checkbox"]');
  await sleep(500);
  check((await look()).roofShows, `"Show the roof from above" doesn't show it`);
  const under = await page.evaluate(() => {
    const canvas = window.__viewer.engine.getRenderingCanvas();
    const { shift, overhead } = window.__viewer.cameras;
    const perPixel = (2 * Math.tan(overhead.fov / 2)) / canvas.clientHeight;
    return window.__viewer.pick(canvas.clientWidth / 2 + shift.x / perPixel, canvas.clientHeight / 2 - shift.y / perPixel);
  });
  check(under === null, `a click on the roof picked ${JSON.stringify(under)}`);
  await shot("finishes-roof-from-above");
  log("roof hidden from above unless asked for");

  // 4. Broken storage, and the roof of an L
  await page.evaluate(() => localStorage.setItem("walkitecture.finishes", '{"walls":"gold","roof":7}'));
  await open("orientation");
  check(/plaster/.test((await look()).wall), "nonsense in storage isn't ignored");
  const overNotch = await page.evaluate(() => {
    const { scene } = window.__viewer;
    const Ray = scene.activeCamera.getForwardRay().constructor;
    const V = scene.activeCamera.position.constructor;
    const covered = (x, z) => !!scene.pickWithRay(new Ray(new V(x, 0.5, z), new V(0, 1, 0), 20), (m) => ["roof", "ceiling"].includes(m.metadata?.kind))?.hit;
    return { room: covered(1.5, 1.5), notch: covered(5, 4.3) };
  });
  check(overNotch.room && !overNotch.notch, `the L's roof: ${JSON.stringify(overNotch)}`);

  // 5. An outer wall moves: the roof follows
  const before = (await look()).roofRight;
  await page.evaluate(() => {
    const viewer = window.__viewer;
    const spec = structuredClone(viewer.spec);
    const right = spec.bounds.max[0];
    for (const box of spec.meshes) {
      if (box.kind !== "wall" && box.kind !== "header" && box.kind !== "sill" && box.kind !== "glass") continue;
      const upright = Math.abs(Math.sin(box.rotationY)) > 0.9;
      if (upright && box.position[0] > right - 0.3) box.position[0] += 1;
      else if (!upright && box.position[0] + box.size[0] / 2 > right - 0.3) {
        box.size[0] += 1;
        box.position[0] += 0.5;
      }
    }
    spec.bounds.max[0] += 1;
    spec.mapBounds.max[0] += 1;
    viewer.applyUpdate(spec, [spec.meshes[0].wallId]);
  });
  const after = await look();
  check(Math.abs(after.roofRight - before - 1) < 0.1 && after.roofShows, `the roof after moving a wall: ${before} to ${after.roofRight}`);
  log("the L's notch stays open, and the roof follows a moved wall");

  // 6. A divider: there where two rooms are open to each other (in the house of story mode), low, and no obstacle
  await page.goto(`${base}/play/story/a-house-for-five`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__viewer?.spec && window.__viewer.scene.isReady(), { timeout: 60000 });
  const strip = () =>
    page.evaluate(() => {
      const mesh = window.__viewer.scene.getMeshByName("dividers");
      const box = mesh?.getBoundingInfo().boundingBox;
      return box && { x: box.centerWorld.x, height: box.maximumWorld.y, collides: mesh.checkCollisions, visible: mesh.isVisible };
    });
  const divider = await strip();
  check(divider && Math.abs(divider.x - 8.27) < 0.1 && divider.height < 0.02 && !divider.collides && divider.visible, `divider: ${JSON.stringify(divider)}`);
  await open("apartments-140202");
  check(!(await strip()), "a divider in a plan whose rooms all have walls");
  await page.evaluate(() => {
    const viewer = window.__viewer;
    viewer.setDividers([{ from: [7, 2.49], to: [7, 3.74], rooms: ["here", "there"] }]);
    const { walker } = viewer.cameras;
    walker.position.set(8.3, walker.position.y, 3.1);
    walker.setTarget(new walker.position.constructor(0, walker.position.y, 3.1));
  });
  check(Math.abs((await strip())?.x - 7) < 0.1, "no divider across the hallway");
  await shot("finishes-divider");
  await page.focus("canvas");
  await page.keyboard.down("w");
  const crossed = await page
    .waitForFunction(() => window.__viewer.cameras.walker.position.x < 6.5, { timeout: 20000 })
    .then(() => true, () => false);
  await page.keyboard.up("w");
  check(crossed, "the walker can't step over the divider");
  log("a divider where two rooms are open to each other, walked over; none where walls separate the rooms");

  // 7. A phone
  await page.setViewport({ width: 360, height: 740, isMobile: true, hasTouch: true });
  await open("call-center-offices", "&view=top");
  const menus = await page.evaluate(() =>
    [...document.querySelectorAll(".hud select, .hud label")].map((e) => [e.ariaLabel ?? e.textContent.slice(0, 20), e.getBoundingClientRect().right, e.getBoundingClientRect().height]),
  );
  const heights = await page.$$eval(".hud button, .hud select, .hud-back", (all) => all.map((e) => Math.round(e.getBoundingClientRect().height)));
  check(menus.length === 11 && menus.every(([, right]) => right <= 360), `menus on a phone: ${JSON.stringify(menus)}`);
  check(heights.every((height) => height >= 44), `buttons and menus on a phone are ${heights.join(", ")} px high`);
  await shot("finishes-phone");
  log("menus fit a 360 px phone");
} catch (error) {
  problems.push(String(error?.stack ?? error));
  await shot("finishes-failed").catch(() => {});
} finally {
  await browser.close();
}
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log("\nfinishes test passed");
