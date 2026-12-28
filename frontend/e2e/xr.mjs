// Headset test (PICO / WebXR) on an emulated headset (headset.mjs). No backend needed (public fixture).
//
//   npm run e2e:xr -- <baseUrl>                  e.g. npm run e2e:xr -- http://localhost:5173
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag), E2E_SHOTS=<dir> to save screenshots.
// Checks: Enter VR / Enter MR buttons, thumbstick walking at walking speed, walls stop you, snap turn, trigger opens
// a door within reach only, A toggles the tabletop model (on a table), B leaves, MR shows passthrough (no sky, no
// ceiling). Comfort: the vignette darkens the edges only while the stick moves you, and a left-stick click turns it
// off; a seated player (head at 1.1 m) walks without floating up; leaving from the tabletop puts the walker back
// where you stood; the controller lasers skip furniture models (boxes only); a controller at your eyes is not drawn.
// Keyboard in the headset (for the PICO Emulator): W walks, arrows turn, T tabletop, V vignette, Esc leaves. Height
// presets (average woman / man) on the desktop and in VR, H cycles them in the headset, MR keeps your real height.
// Room sizes are readable in VR and on the tabletop model, and a right-stick click switches meters and feet.
// The onboarding card shows in front of you on entering and goes away once you walk.
import puppeteer from "puppeteer-core";
import { lookAt, modelMissing, wearHeadset } from "./headset.mjs";
import { openDrawer } from "./panel.mjs";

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
  if (!modelMissing(message)) problems.push(`pageerror: ${message}`);
});
const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());
await page.evaluateOnNewDocument(() => localStorage.setItem("walkitecture.e2e", "1"));
await wearHeadset(page);

async function clickButton(label) {
  const handle = await page.waitForSelector(`::-p-xpath(//button[normalize-space(.)="${label}"])`, { timeout: 30000 });
  await handle.evaluate((button) => button.click());
}
const state = () =>
  page.evaluate(() => {
    const viewer = window.__viewer;
    const camera = viewer.xr.camera;
    const scene = viewer.scene;
    const visible = (kind) => scene.meshes.some((m) => m.metadata?.kind === kind && m.isVisible && m.isEnabled());
    return {
      status: viewer.xr.current,
      position: camera ? camera.position.asArray() : null,
      yaw: camera ? camera.rotationQuaternion.toEulerAngles().y : null,
      scale: camera ? camera._xrSessionManager.worldScalingFactor : 1,
      clearAlpha: scene.clearColor.a,
      sky: visible("surroundings"), // the sky, the lot and the neighborhood around the plan
      ceiling: visible("ceiling"),
      vignette: viewer.xr.comfort.vignette,
      table: viewer.xr.comfort.table,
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
/**
 * Walks for a second and checks the speed by the viewer's own clock: there, a frame counts for 0.1 s at most. A computer that draws
 * only a few frames a second doesn't get as far, but it is no slower by that clock.
 */
async function walk(how, start) {
  await page.evaluate(() => {
    const { scene, xr } = window.__viewer;
    const walk = (window.__walk = { meters: 0, seconds: 0 });
    let last = xr.camera.position.clone();
    const watching = scene.onAfterRenderObservable.add(() => {
      const now = xr.camera.position.clone();
      const step = Math.hypot(now.x - last.x, now.z - last.z);
      if (step) walk.seconds += Math.min(scene.getEngine().getDeltaTime() / 1000, 0.1);
      walk.meters += step;
      last = now;
    });
    walk.stop = () => scene.onAfterRenderObservable.remove(watching);
  });
  await start();
  await sleep(1000);
  const { meters, seconds } = await page.evaluate(() => {
    const { stop, ...walk } = window.__walk;
    stop();
    return walk;
  });
  const speed = meters / seconds;
  check(meters > 0.1 && Math.abs(speed - 1.4) < 0.2, `${how}: ${meters.toFixed(2)} m in ${seconds.toFixed(2)} s`);
  return speed;
}

try {
  await page.goto(`${base}/viewer?fixture=call-center-offices`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !!window.__viewer?.scene?.meshes?.length, { timeout: 60000 });

  const spawn = await page.evaluate(() => ({
    position: window.__viewer.cameras.walker.position.asArray(),
    rotation: window.__viewer.cameras.walker.rotation.asArray(),
  }));

  // VR: enter where the walker stands
  await clickButton("Enter VR");
  await page.waitForFunction(() => !!window.__viewer.xr.current, { timeout: 30000 });
  await sleep(1000);
  const start = await state();
  check(start.status?.mode === "vr" && start.sky && start.ceiling, `VR entered with sky and ceiling: ${JSON.stringify(start)}`);
  log("entered VR at", start.position.map((n) => n.toFixed(2)).join(", "));
  const guide = await page.evaluate(() => {
    const plane = window.__viewer.scene.getMeshByName("xr-card");
    return { showing: !!window.__viewer.xr.card.showing, ahead: plane ? Math.hypot(plane.position.x - window.__viewer.xr.camera.position.x, plane.position.z - window.__viewer.xr.camera.position.z) : null };
  });
  check(guide.showing && guide.ahead > 1 && guide.ahead < 1.6, `onboarding card in front on entering: ${JSON.stringify(guide)}`);
  await shot("xr-00-guide");
  log(`onboarding card ${guide.ahead?.toFixed(2)} m ahead`);

  check(start.vignette === 0 && start.status?.vignette === true, `vignette at rest: ${JSON.stringify(start)}`);
  const laser = await page.evaluate(() => {
    const viewer = window.__viewer;
    const predicate = viewer.xr.helper.pointerSelection.raySelectionPredicate;
    const meshes = viewer.scene.meshes;
    const part = meshes.find((m) => m.metadata?.kind === "furniture" && !m.name.endsWith(":collider") && m.isPickable);
    const collider = meshes.find((m) => m.metadata?.kind === "furniture" && m.name.endsWith(":collider"));
    const doorway = meshes.find((m) => m.name.endsWith(":doorway"));
    const wall = meshes.find((m) => m.metadata?.kind === "wall");
    return { part: part ? predicate(part) : null, collider: predicate(collider), doorway: predicate(doorway), wall: predicate(wall) };
  });
  check(laser.part === false && laser.collider && laser.doorway && laser.wall, `laser targets: ${JSON.stringify(laser)}`);

  // Walk: left stick forward for 1 s (1.4 m/s), then on into a wall, which must stop you
  const speed = await walk("walk", () => stick("left", 0, -1));
  const walked = await state();
  check(walked.vignette > 0.9, `comfort vignette while walking: ${walked.vignette}`);
  await shot("xr-01-vr-walk-vignette");
  await sleep(10000);
  await stick("left", 0, 0);
  const stopped = await state();
  const reached = flat(stopped.position, start.position);
  check(reached < 11 * 1.4 * 0.8, `walls did not stop the walk: ${reached.toFixed(2)} m in 11 s`);
  check(Math.abs(stopped.position[1] - start.position[1]) < 0.01, "head height changed while walking");
  log(`walked ${speed.toFixed(2)} m/s; stopped by walls after ${reached.toFixed(2)} m`);
  check(!(await page.evaluate(() => !!window.__viewer.xr.card.showing)), "onboarding card still showing after walking away");
  await sleep(600);
  check((await state()).vignette === 0, "vignette still shown after stopping");
  await shot("xr-01-vr-stopped");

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

  // A controller at your eyes is not drawn: the PICO Emulator reports one nobody moves at the head's own position
  const rightDrawn = () =>
    page.evaluate(() => {
      const right = window.__viewer.xr.helper.input.controllers.find((c) => c.inputSource.handedness === "right");
      return { model: right.motionController?.rootMesh?.isEnabled() ?? null, beam: right.pointer.getChildMeshes(true)[0].isEnabled() };
    });
  const moveRight = async (x, y, z) => {
    await page.evaluate((a, b, c) => window.__xrDevice.controllers.right.position.set(a, b, c), x, y, z);
    await sleep(500);
    return rightDrawn();
  };
  const hand = await page.evaluate(() => {
    const { x, y, z } = window.__xrDevice.controllers.right.position;
    return [x, y, z];
  });
  const drawn = [await rightDrawn(), await moveRight(0, 1.6, 0), await moveRight(...hand)];
  // The 3D model is a download: null when it didn't load, and then only the laser beam is checked.
  const as = (want) => (c) => c.beam === want && (c.model === null || c.model === want);
  check(as(true)(drawn[0]) && as(false)(drawn[1]) && as(true)(drawn[2]), `controller in hand, at the eyes, in hand: ${JSON.stringify(drawn)}`);
  log(`controller at the eyes is not drawn${drawn[2].model === null ? " (laser beam only: its 3D model did not load)" : ""}`);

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

  // Room sizes: on the labels in the rooms; a right-stick click switches between meters and feet
  const roomLabels = () =>
    page.evaluate(() => window.__viewer.scene.meshes.filter((m) => m.metadata?.kind === "room_label" && m.isEnabled()).map((m) => m.metadata.lines.join(" | ")));
  const sizesBefore = await roomLabels();
  await press("right", "thumbstick");
  const sizesAfter = await roomLabels();
  const inMeters = (list) => list.length === 12 && list.every((l) => /\d × \d+\.\d\d m \| Height 3\.05 m \(assumed\)$/.test(l));
  const inFeet = (list) => list.length === 12 && list.every((l) => /″ × \d+′ \d+″ \| Height 10′ 0″ \(assumed\)$/.test(l));
  check(inFeet(sizesBefore) && inMeters(sizesAfter), `room sizes in VR: ${JSON.stringify([sizesBefore, sizesAfter])}`);
  log(`room sizes in VR: ${sizesBefore[0]}; right-stick click: ${sizesAfter[0]}`);

  // A: tabletop model at table height in front of you; A again: back where you stood
  await press("right", "a-button");
  const table = await state();
  check(table.status?.tabletop && table.scale > 1 && !table.ceiling && !table.sky && table.table, `tabletop: ${JSON.stringify(table)}`);
  check(await page.evaluate(() => !!window.__viewer.xr.card.showing), "no tabletop hint card");
  const onTable = await roomLabels();
  check(onTable.length === 12 && onTable.some((l) => l.includes(" × ")), `room labels on the tabletop model: ${JSON.stringify(onTable)}`);
  await shot("xr-02-tabletop");
  await press("right", "a-button");
  const back = await state();
  check(
    !back.status?.tabletop && back.scale === 1 && !back.table && flat(back.position, turned.position) < 0.05,
    `back to life size: ${JSON.stringify(back)}`,
  );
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

  // Leaving from the tabletop model: the walker continues where you stood at life size, not at the start
  await clickButton("Enter VR");
  await page.waitForFunction(() => window.__viewer.xr.current?.mode === "vr", { timeout: 30000 });
  await sleep(1000);
  const lifeSize = await state();
  await press("right", "a-button");
  check((await state()).status?.tabletop, "tabletop before leaving");
  await press("right", "b-button");
  await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
  await sleep(300);
  const leftFrom = await page.evaluate(() => window.__viewer.cameras.walker.position.asArray());
  check(flat(leftFrom, lifeSize.position) < 0.05, `walker after leaving the tabletop: ${leftFrom} vs ${lifeSize.position}`);
  check(!(await state()).table, "table left behind after exit");
  log("left from the tabletop model: the walker continues where you stood");

  // Seated (head at 1.1 m): walking keeps the head height (the body never reaches the floor); the left-stick
  // click turns the vignette off and on
  await page.evaluate(({ position, rotation }) => {
    window.__viewer.cameras.walker.position.fromArray(position);
    window.__viewer.cameras.walker.rotation.fromArray(rotation);
    window.__xrDevice.position.set(0, 1.1, 0);
  }, spawn);
  await clickButton("Enter VR");
  await page.waitForFunction(() => window.__viewer.xr.current?.mode === "vr", { timeout: 30000 });
  await sleep(1000);
  const seated = await state();
  await press("left", "thumbstick");
  check((await state()).status?.vignette === false, "left-stick click did not turn the vignette off");
  await walk("seated walk", () => stick("left", 0, -1));
  const seatedWalk = await state();
  await stick("left", 0, 0);
  check(
    Math.abs(seatedWalk.position[1] - seated.position[1]) < 0.01,
    `seated head height drifted: ${seated.position[1].toFixed(2)} -> ${seatedWalk.position[1].toFixed(2)}`,
  );
  check(seatedWalk.vignette === 0, `vignette shown although turned off: ${seatedWalk.vignette}`);
  await press("left", "thumbstick");
  check((await state()).status?.vignette === true, "left-stick click did not turn the vignette back on");
  await page.evaluate(() => window.__viewer.xr.exit());
  await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
  log(`seated at ${seated.position[1].toFixed(2)} m: walked at a steady height; stick click toggles the vignette`);

  // Keyboard in the headset (PICO Emulator): W walks, → snap-turns, T tabletop and back, V vignette, Esc leaves
  await page.evaluate(({ position, rotation }) => {
    window.__viewer.cameras.walker.position.fromArray(position);
    window.__viewer.cameras.walker.rotation.fromArray(rotation);
    window.__xrDevice.position.set(0, 1.6, 0);
  }, spawn);
  await clickButton("Enter VR");
  await page.waitForFunction(() => window.__viewer.xr.current?.mode === "vr", { timeout: 30000 });
  await sleep(1000);
  await walk("keyboard walk", () => page.keyboard.down("KeyW"));
  const k1 = await state();
  await page.keyboard.up("KeyW");
  check(k1.vignette > 0.9, `vignette while walking with the keyboard: ${k1.vignette}`);
  await page.keyboard.press("ArrowRight");
  await sleep(300);
  const k2 = await state();
  const kTurn = ((k2.yaw - k1.yaw + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
  check(Math.abs(kTurn - Math.PI / 6) < 0.05, `keyboard snap turn ${((kTurn * 180) / Math.PI).toFixed(1)}°`);
  await page.keyboard.press("KeyT");
  await sleep(500);
  const k3 = await state();
  check(k3.status?.tabletop && k3.table && k3.status?.mode === "vr", `keyboard tabletop: ${JSON.stringify(k3.status)}`);
  const leaf = await page.evaluate(() => {
    const { id, leaf: { hinge, rotationY, size } } = window.__viewer.spec.openings.find((opening) => opening.leaf);
    return { id, spot: [hinge[0] + (Math.cos(rotationY) * size[0]) / 2, 1.6, hinge[2] - (Math.sin(rotationY) * size[0]) / 2] };
  });
  const isOpen = () => page.evaluate((id) => window.__viewer.isDoorOpen(id), leaf.id);
  const wasOpen = await isOpen();
  await lookAt(page, leaf.spot);
  await page.keyboard.press("KeyE");
  check((await isOpen()) !== wasOpen, `E on the model left ${leaf.id} ${wasOpen ? "open" : "shut"}`);
  await page.evaluate(() => window.__xrDevice.quaternion.set(0, 0, 0, 1));
  await page.keyboard.press("KeyT");
  await sleep(500);
  check(!(await state()).status?.tabletop, "T did not go back to life size");
  await page.keyboard.press("KeyV");
  check((await state()).status?.vignette === false, "V did not turn the vignette off");
  await page.keyboard.press("KeyV");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
  check(await page.evaluate(() => window.__viewer.cameras.mode === "first-person"), "left VR in the top-down view");
  log("keyboard: W walks, → turns, T tabletop, E opens its doors, V vignette, Esc leaves");

  // Height presets: the desktop walker's eyes move to the average man's (1.75 m tall: eyes 1.63 m), feet on the
  // floor; in VR the average woman's eyes (1.613 m: 1.493 m) although the real head is at 1.6 m; H cycles presets
  const walkerY = () => page.evaluate(() => window.__viewer.cameras.walker.position.y);
  await openDrawer(page, "Sizes");
  await page.select('select[aria-label="Walker height"]', "man");
  await sleep(1500);
  const manEyes = await walkerY();
  check(Math.abs(manEyes - 1.63) < 0.03, `average man's eye level on the desktop: ${manEyes.toFixed(3)}`);
  await page.select('select[aria-label="Walker height"]', "woman");
  await sleep(1500);
  const womanEyes = await walkerY();
  check(Math.abs(womanEyes - 1.493) < 0.03, `average woman's eye level on the desktop: ${womanEyes.toFixed(3)}`);
  await clickButton("Enter VR");
  await page.waitForFunction(() => window.__viewer.xr.current?.mode === "vr", { timeout: 30000 });
  await sleep(1000);
  const vrWoman = await state();
  check(Math.abs(vrWoman.position[1] - 1.493) < 0.01, `average woman's eye level in VR: ${vrWoman.position[1].toFixed(3)}`);
  await page.keyboard.press("KeyH");
  await sleep(500);
  const vrMan = await state();
  check(Math.abs(vrMan.position[1] - 1.63) < 0.01, `H to the average man in VR: ${vrMan.position[1].toFixed(3)}`);
  await shot("xr-04-vr-height-man");
  await page.keyboard.press("KeyH");
  await sleep(500);
  const vrOwn = await state();
  check(Math.abs(vrOwn.position[1] - 1.6) < 0.01, `H back to your own height in VR: ${vrOwn.position[1].toFixed(3)}`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
  await sleep(500);
  const ownEyes = await walkerY();
  check(Math.abs(ownEyes - 1.709) < 0.03, `default eye level on the desktop after VR: ${ownEyes.toFixed(3)}`);
  await clickButton("Enter MR");
  await page.waitForFunction(() => window.__viewer.xr.current?.mode === "mr", { timeout: 30000 });
  await page.evaluate(() => window.__viewer.setPersonHeight(1.75));
  await sleep(1000);
  const mrHeight = await state();
  check(Math.abs(mrHeight.position[1] - 1.6) < 0.01, `MR must keep your real height: ${mrHeight.position[1].toFixed(3)}`);
  await page.evaluate(() => window.__viewer.setPersonHeight(null));
  await page.evaluate(() => window.__viewer.xr.exit());
  await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
  log(`height: man ${manEyes.toFixed(2)} m / woman ${womanEyes.toFixed(2)} m eyes on the desktop and in VR; MR stays real`);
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
