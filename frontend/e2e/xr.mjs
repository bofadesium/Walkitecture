// Headset test (PICO / WebXR) on an emulated headset: Meta's Immersive Web Emulation Runtime (iwer) stands in for
// the PICO Browser's WebXR, so VR and MR can be checked without a headset. No backend needed (public fixture).
//
//   npm run e2e:xr -- <baseUrl>                  e.g. npm run e2e:xr -- http://localhost:5173
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag), E2E_SHOTS=<dir> to save screenshots.
// Checks: Enter VR / Enter MR buttons, thumbstick walking at walking speed, walls stop you, snap turn, trigger opens
// a door within reach only, A toggles the tabletop model, B leaves, MR shows passthrough (no sky, no ceiling),
// the onboarding card shows in front of you on entering and goes away once you walk.
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { build } from "vite";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("usage: npm run e2e:xr -- <baseUrl>");
  process.exit(2);
}
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.E2E_SHOTS;
const log = (...a) => console.log("•", ...a);
const problems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, message) => {
  if (!ok) problems.push(message);
};

// iwer as one script for the page, bundled with the project's own Vite.
const bundled = await build({
  configFile: false,
  logLevel: "silent",
  build: {
    write: false,
    lib: { entry: fileURLToPath(import.meta.resolve("iwer")), formats: ["iife"], name: "IWER", fileName: "iwer" },
  },
});
const iwer = [bundled].flat()[0].output[0].code;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--window-size=1200,800",
    ...(process.env.CHROME_ARGS ? [process.env.CHROME_ARGS] : []),
  ],
  defaultViewport: { width: 1200, height: 800 },
});
const page = await browser.newPage();
page.on("pageerror", (e) => {
  const message = e?.message ?? String(e);
  // Controller 3D models come from Babylon's CDN; without internet the controllers still work (gamepad input).
  if (!/controllers\.babylonjs\.com|webxr-input-profiles|LoadFileError/.test(message)) problems.push(`pageerror: ${message}`);
});
const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());
await page.evaluateOnNewDocument(
  `${iwer};
  try { localStorage.setItem("walkitecture.e2e", "1"); } catch {}
  window.__xrDevice = new IWER.XRDevice(IWER.metaQuest3);
  window.__xrDevice.installRuntime({ forceInstall: true });`,
);

async function clickButton(label) {
  const handle = await page.waitForSelector(`::-p-xpath(//button[normalize-space(.)="${label}"])`, { timeout: 30000 });
  await handle.evaluate((button) => button.click());
}
const state = () =>
  page.evaluate(() => {
    const viewer = window.__viewer;
    const camera = viewer.xr.camera;
    const scene = viewer.scene;
    const visible = (kind) => scene.meshes.find((m) => m.metadata?.kind === kind)?.isVisible ?? null;
    return {
      status: viewer.xr.current,
      position: camera ? camera.position.asArray() : null,
      yaw: camera ? camera.rotationQuaternion.toEulerAngles().y : null,
      scale: camera ? camera._xrSessionManager.worldScalingFactor : 1,
      clearAlpha: scene.clearColor.a,
      sky: visible("sky"),
      ceiling: visible("ceiling"),
    };
  });
const stick = (hand, x, y) => page.evaluate((h, a, b) => window.__xrDevice.controllers[h].updateAxes("thumbstick", a, b), hand, x, y);
async function press(hand, button) {
  await page.evaluate((h, b) => window.__xrDevice.controllers[h].updateButtonValue(b, 1), hand, button);
  await sleep(300);
  await page.evaluate((h, b) => window.__xrDevice.controllers[h].updateButtonValue(b, 0), hand, button);
  await sleep(500);
}
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

try {
  await page.goto(`${base}/viewer?fixture=call-center-offices`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !!window.__viewer?.scene?.meshes?.length, { timeout: 60000 });

  // VR: enter where the walker stands
  await clickButton("Enter VR");
  await page.waitForFunction(() => !!window.__viewer.xr.current, { timeout: 30000 });
  await sleep(1000);
  const start = await state();
  check(start.status?.mode === "vr" && start.sky && start.ceiling, `VR entered with sky and ceiling: ${JSON.stringify(start)}`);
  log("entered VR at", start.position.map((n) => n.toFixed(2)).join(", "));
  const guide = await page.evaluate(() => {
    const plane = window.__viewer.scene.getMeshByName("xr-guide");
    return { showing: window.__viewer.xr.guideShowing, ahead: plane ? Math.hypot(plane.position.x - window.__viewer.xr.camera.position.x, plane.position.z - window.__viewer.xr.camera.position.z) : null };
  });
  check(guide.showing && guide.ahead > 1 && guide.ahead < 1.6, `onboarding card in front on entering: ${JSON.stringify(guide)}`);
  await shot("xr-00-guide");
  log(`onboarding card ${guide.ahead?.toFixed(2)} m ahead`);

  // Walk: left stick forward for 1 s (about 1.4 m/s), then on into a wall, which must stop you
  await stick("left", 0, -1);
  await sleep(1000);
  const walked = await state();
  const speed = flat(walked.position, start.position);
  check(speed > 0.7 && speed < 2.5, `walking speed ${speed.toFixed(2)} m/s`);
  await sleep(10000);
  await stick("left", 0, 0);
  const stopped = await state();
  const reached = flat(stopped.position, start.position);
  check(reached < 11 * 1.4 * 0.8, `walls did not stop the walk: ${reached.toFixed(2)} m in 11 s`);
  check(Math.abs(stopped.position[1] - start.position[1]) < 0.01, "head height changed while walking");
  log(`walked ${speed.toFixed(2)} m/s; stopped by walls after ${reached.toFixed(2)} m`);
  check(!(await page.evaluate(() => window.__viewer.xr.guideShowing)), "onboarding card still showing after walking away");
  await shot("xr-01-vr-walk");

  // Snap turn: right stick right = 30° right, the head stays in place
  await stick("right", 1, 0);
  await sleep(300);
  await stick("right", 0, 0);
  await sleep(300);
  const turned = await state();
  const turn = ((turned.yaw - stopped.yaw + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
  check(Math.abs(turn - Math.PI / 6) < 0.05, `snap turn ${((turn * 180) / Math.PI).toFixed(1)}°`);
  check(flat(turned.position, stopped.position) < 0.01, "snap turn moved the head");
  log(`snap turn ${((turn * 180) / Math.PI).toFixed(0)}°`);

  // Trigger on a door: opens within reach, ignored from far away
  const door = await page.evaluate(() => {
    const viewer = window.__viewer;
    const scene = viewer.scene;
    const leaf = scene.meshes.find((m) => m.metadata?.kind === "door" && m.isPickable && viewer.isDoorOpen(m.metadata.openingId) === false);
    if (!leaf) return null;
    const id = leaf.metadata.openingId;
    const aim = (distance) => {
      const pick = scene.pick(0, 0);
      Object.assign(pick, { hit: true, pickedMesh: leaf, distance });
      scene.simulatePointerDown(pick, { pointerId: 99 });
      scene.simulatePointerUp(pick, { pointerId: 99 });
      return viewer.isDoorOpen(id);
    };
    return { id, near: aim(1.5), far: aim(9) };
  });
  check(door && door.near === true && door.far === true, `trigger on a door: ${JSON.stringify(door)}`);
  log(`trigger opened ${door?.id} within reach, ignored it from 9 m`);

  // A: tabletop model at table height in front of you; A again: back where you stood
  await press("right", "a-button");
  const table = await state();
  check(table.status?.tabletop && table.scale > 1 && !table.ceiling && !table.sky, `tabletop: ${JSON.stringify(table)}`);
  check(await page.evaluate(() => window.__viewer.xr.guideShowing), "no tabletop hint card");
  await shot("xr-02-tabletop");
  await press("right", "a-button");
  const back = await state();
  check(!back.status?.tabletop && back.scale === 1 && flat(back.position, turned.position) < 0.05, `back to life size: ${JSON.stringify(back)}`);
  log(`tabletop at 1:${table.scale.toFixed(0)}, back to life size where you stood`);

  // B: leave; the walker continues from where the headset walked to
  await press("right", "b-button");
  await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
  await sleep(300);
  const walker = await page.evaluate(() => window.__viewer.cameras.walker.position.asArray());
  check(flat(walker, back.position) < 0.05, `walker after exit: ${walker}`);
  log("B left VR; the walker took over where the headset was");

  // MR: passthrough (transparent background), no sky, no ceiling, starts at the walker
  await clickButton("Enter MR");
  await page.waitForFunction(() => window.__viewer.xr.current?.mode === "mr", { timeout: 30000 });
  await sleep(1000);
  const mr = await state();
  check(mr.clearAlpha === 0 && mr.sky === false && mr.ceiling === false, `MR passthrough: ${JSON.stringify(mr)}`);
  check(flat(mr.position, walker) < 0.05, `MR start ${mr.position} vs walker ${walker}`);
  await shot("xr-03-mr");
  await page.evaluate(() => window.__viewer.xr.exit());
  await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
  const after = await state();
  check(after.clearAlpha === 1 && after.sky === true, "sky not restored after MR");
  log("MR: passthrough, no sky or ceiling; sky restored after exit");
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
console.log("XR OK");
