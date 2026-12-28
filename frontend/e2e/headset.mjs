// An emulated headset for the browser tests (xr.mjs, play.mjs): Meta's Immersive Web Emulation Runtime (iwer) stands
// in for the PICO Browser's WebXR, so VR and MR can be checked without a headset.
import { fileURLToPath } from "node:url";
import { build } from "vite";

/** Gives a page a headset, before it loads: as `window.__xrDevice`, for the tests to move its head and controllers. */
export async function wearHeadset(page) {
  await page.evaluateOnNewDocument(await script());
}

let bundled = null;
/** iwer as one script for the page, bundled with the project's own Vite. */
function script() {
  bundled ??= build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      lib: { entry: fileURLToPath(import.meta.resolve("iwer")), formats: ["iife"], name: "IWER", fileName: "iwer" },
    },
  }).then(
    (output) => `${[output].flat()[0].output[0].code};
      window.__xrDevice = new IWER.XRDevice(IWER.metaQuest3);
      window.__xrDevice.installRuntime({ forceInstall: true });`,
  );
  return bundled;
}

/** Whether a page's error only says that the controllers' 3D models didn't load. They come from Babylon's CDN; without
 * internet the controllers still work (gamepad input). */
export const modelMissing = (message) => /controllers\.babylonjs\.com|webxr-input-profiles|LoadFileError/.test(message);

/** Points the right controller at a spot of the scene [x, y, z], at life size or in the model on the table, and pulls its trigger. */
export async function pullTrigger(page, spot) {
  await page.evaluate(([x, y, z]) => {
    const device = window.__xrDevice;
    const { camera } = window.__viewer.xr;
    const { x: ahead, z: north } = camera.getForwardRay().direction;
    const [sin, cos] = [ahead, north].map((v) => v / Math.hypot(ahead, north));
    // The hand: right of the head, below it and in front of it. WebXR looks along -z, the scene along +z.
    const hand = { right: 0.2, up: -0.25, forward: 0.25 };
    const scale = camera._xrSessionManager.worldScalingFactor; // meters of the plan in one of the room's
    const from = camera.globalPosition;
    const [dx, up, dz] = [x - from.x, y - from.y - hand.up * scale, z - from.z];
    const [right, forward] = [dx * cos - dz * sin - hand.right * scale, dx * sin + dz * cos - hand.forward * scale];
    const turn = Math.atan2(-right, forward) / 2;
    const tilt = Math.asin(up / Math.hypot(right, up, forward)) / 2;
    const { position, quaternion } = device.controllers.right;
    position.set(device.position.x + hand.right, device.position.y + hand.up, device.position.z - hand.forward);
    quaternion.set(Math.cos(turn) * Math.sin(tilt), Math.sin(turn) * Math.cos(tilt), -Math.sin(turn) * Math.sin(tilt), Math.cos(turn) * Math.cos(tilt));
  }, spot);
  const trigger = (value) => page.evaluate((v) => window.__xrDevice.controllers.right.updateButtonValue("trigger", v), value);
  await frames(page, 3); // the laser follows
  await trigger(1);
  await frames(page, 3);
  await trigger(0);
  await frames(page, 2);
}

/** Waits until the view has drawn some frames: only then does the page know that someone moved. */
export const frames = (page, count) =>
  page.evaluate(
    (count) =>
      new Promise((done) => {
        const { scene } = window.__viewer;
        const observer = scene.onAfterRenderObservable.add(() => {
          if (--count > 0) return;
          scene.onAfterRenderObservable.remove(observer);
          done();
        });
      }),
    count,
  );
