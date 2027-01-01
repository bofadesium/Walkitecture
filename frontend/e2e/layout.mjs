// Layout test of the viewer, the front page and the list of plans on a desktop, a phone and small phones. No backend needed:
// the plans' API answers come from committed fixtures.
//
//   npm run e2e:layout -- <baseUrl>              e.g. npm run e2e:layout -- http://localhost:5173
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag), E2E_SHOTS=<dir> to save screenshots.
// Checks: the public sample opens on a view with furniture in it, and both leaves of its double door open and shut; from above,
// no panel covers the plan; the keys show until someone has walked; on a phone the view stays clear until a menu or the sheet
// is opened, touch instructions show until the first drag, a drag walks and turns, and a tap selects; room sizes show in the
// rooms and in the list, and switch between meters and feet; Log in shows at every phone width; the line between the drawing
// and the 3D picture on the front page follows the mouse, a finger and the keys, but not a finger that scrolls the page; the
// list of plans shows their drawings and what became of an upload, and keeps the place for whoever goes back to it; every page
// has a title.
import { readFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { openDrawer } from "./panel.mjs";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("usage: npm run e2e:layout -- <baseUrl>");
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

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.scene.json`, import.meta.url)));
const plan = {
  id: "p1", filename: "demo-apartment.dwg", status: "parsed", sourceFormat: "dwg", fileSize: 1000,
  createdAt: "2026-01-01T00:00:00Z", hasModel: true, stage: null, error: null, parseWarnings: [], report: null,
};
const ANSWERS = {
  "/api/auth/me": { id: "u1", username: "e2e" },
  "/api/health": { status: "ok", interpreter: "rules" },
  "/api/plans": [
    plan,
    { ...plan, id: "p2", filename: "a-house-from-a-very-long-file-name-2026-12-28.pdf", sourceFormat: "image", status: "processing", stage: "furniture", hasModel: false },
    { ...plan, id: "p3", filename: "holiday.jpg", sourceFormat: "image", status: "failed", hasModel: false, error: "No walls were found in this picture." },
  ],
  "/api/plans/p1": plan,
  "/api/plans/p1/scene": { ...fixture("demo-apartment"), planId: "p1" },
};
ANSWERS["/api/plans/p2"] = ANSWERS["/api/plans"][1];
ANSWERS["/api/plans/office"] = { ...plan, id: "office" };
ANSWERS["/api/plans/office/scene"] = { ...fixture("call-center-offices"), planId: "office" };

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", ...(process.env.CHROME_ARGS ? [process.env.CHROME_ARGS] : [])],
});

/** `flat`: a page without a 3D view. */
async function open(path, width, height, { phone = false, signedIn = false, flat = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height, isMobile: phone, hasTouch: phone });
  page.on("pageerror", (e) => problems.push(`${path} at ${width}: ${e.message}`));
  await page.evaluateOnNewDocument((token) => {
    localStorage.setItem("walkitecture.e2e", "1");
    if (token) localStorage.setItem("walkitecture.token", "e2e");
  }, signedIn);
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const answer = ANSWERS[new URL(request.url()).pathname];
    if (answer) void request.respond({ contentType: "application/json", body: JSON.stringify(answer) });
    else void request.continue();
  });
  await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded" });
  if (!flat) {
    await page.waitForFunction(() => !!window.__viewer?.spec && window.__viewer.scene.isReady(), { timeout: 60000 });
    await sleep(1500);
  }
  const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());
  return { page, shot, close: () => context.close() };
}

/** Clicks a button by its label (a key may be written after it). */
const click = async (page, label) => {
  const handle = await page.waitForSelector(`::-p-xpath(//button[starts-with(normalize-space(.), "${label}")])`, { timeout: 10000 });
  await handle.evaluate((button) => button.click());
  await sleep(700);
};

/** Screen box of the building in the current camera, and the boxes of the panels over it (CSS px). */
const boxes = (page) =>
  page.evaluate(() => {
    const { scene, engine, spec } = window.__viewer;
    const camera = scene.activeCamera;
    const canvas = engine.getRenderingCanvas();
    const Vector3 = camera.position.constructor;
    const matrix = scene.getTransformMatrix();
    const viewport = camera.viewport.toGlobal(canvas.clientWidth, canvas.clientHeight);
    const [lo, hi] = [spec.bounds.min, spec.bounds.max];
    const points = [lo[0], hi[0]].flatMap((x) =>
      [0, hi[1]].flatMap((y) => [lo[2], hi[2]].map((z) => Vector3.Project(new Vector3(x, y, z), matrix.constructor.Identity(), matrix, viewport))),
    );
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const panels = [...document.querySelectorAll(".hud, .overlays, .sheet-open")].map((e) => {
      const r = e.getBoundingClientRect();
      return { name: e.className, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    return {
      plan: { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) },
      panels, width: innerWidth, height: innerHeight,
    };
  });

async function planIsClear(page, name) {
  // Software rendering can take a few seconds to draw the new framing: look until it is right, for up to 10 s.
  let seen;
  let wrong;
  for (let attempt = 0; attempt < 20; attempt++) {
    seen = await boxes(page);
    const { plan: p, panels, width, height } = seen;
    const off = p.left < 0 || p.top < 0 || p.right > width || p.bottom > height;
    const over = panels.find((b) => p.left < b.right && p.right > b.left && p.top < b.bottom && p.bottom > b.top);
    wrong = off ? "plan off the screen" : over ? `"${over.name}" covers the plan` : null;
    if (!wrong) break;
    await sleep(500);
  }
  check(!wrong, `${name}: ${wrong} ${JSON.stringify(seen)}`);
  if (wrong) return;
  const { plan: p } = seen;
  log(`${name}: plan ${Math.round(p.right - p.left)} × ${Math.round(p.bottom - p.top)} px, clear of the panels`);
}

/** Height of the view no panel covers, on a phone (panels span its width). */
const clearHeight = async (page) => {
  const { panels, height } = await boxes(page);
  const top = Math.max(...panels.filter((b) => b.top < height / 3).map((b) => b.bottom));
  return Math.min(height, ...panels.filter((b) => b.top >= height / 3).map((b) => b.top)) - top;
};

async function sample() {
  const { page, shot, close } = await open("/viewer?fixture=call-center-offices", 1440, 900);
  const seen = await page.evaluate(() => {
    const { scene, engine } = window.__viewer;
    const canvas = engine.getRenderingCanvas();
    const found = new Set();
    for (let x = 0.05; x < 1; x += 0.03)
      for (let y = 0.05; y < 1; y += 0.03) {
        const meta = scene.pick(canvas.clientWidth * x, canvas.clientHeight * y, (m) => !!m.metadata && m.isEnabled())?.pickedMesh?.metadata;
        if (meta?.kind === "furniture") found.add(meta.objectId);
      }
    return found.size;
  });
  check(seen >= 3, `sample opens on ${seen} pieces of furniture`);
  log(`sample opens on ${seen} pieces of furniture`);
  await shot("layout-sample");

  // The keys show until someone has walked; then only how to look around again
  const howTo = () => page.$eval(".how-to", (e) => e.innerText.replace(/\s+/g, " ")).catch(() => null);
  check(/W A S D Walk/.test(await howTo()), `the keys don't show at first: ${await howTo()}`);
  await page.keyboard.down("w"); // without a click on the view first
  const taught = await page.waitForFunction(() => !document.querySelector(".how-to .wasd"), { timeout: 20000 }).then(() => true, () => false);
  await page.keyboard.up("w");
  check(taught && (await howTo()) === "Click the view to look around", `after walking: ${await howTo()}`);

  await click(page, "From above");
  await planIsClear(page, "sample from above");
  await shot("layout-sample-top");
  await openDrawer(page, "Materials");
  await planIsClear(page, "sample from above, materials open");
  await close();
}

/** The way from the reception into the offices is a double door: both leaves open and shut together. */
async function doubleDoor() {
  const { page, shot, close } = await open("/viewer?fixture=call-center-offices", 1000, 700);
  const door = await page.evaluate(() => {
    const { id, position: [x, , z], rotationY: yaw, leaf, secondLeaf } = window.__viewer.spec.openings.filter((o) => o.secondLeaf).sort((a, b) => b.width - a.width)[0];
    return { x, z, yaw, leaves: [leaf, secondLeaf].map(({ rotationY, swing }, i) => ({ name: `${id}${i ? ":second" : ""}:pivot`, shut: rotationY, swing })) };
  });
  /** Puts the walker 1.3 m in front of the door, `aside` of its middle (m), and waits until they stand still there. */
  const stand = (aside = 0) =>
    page.evaluate(({ x, z, yaw }, aside) => {
      const { scene, cameras: { walker } } = window.__viewer;
      const [nx, nz] = [Math.sin(yaw), Math.cos(yaw)];
      [walker.position.x, walker.position.z] = [x - 1.3 * nx + aside * nz, z - 1.3 * nz - aside * nx];
      walker.rotation.set(0, yaw, 0);
      return new Promise((rests) => {
        let last;
        const eachFrame = scene.onAfterRenderObservable.add(() => {
          const now = `${walker.position}`;
          if (now === last) rests(void scene.onAfterRenderObservable.remove(eachFrame));
          last = now;
        });
      });
    }, door, aside);
  /** How far behind the door the walker is (m), once it is at least `least` or a while has gone by. */
  const behind = (least) =>
    page.evaluate(async ({ x, z, yaw }, enough) => {
      const { position } = window.__viewer.cameras.walker;
      const now = () => (position.x - x) * Math.sin(yaw) + (position.z - z) * Math.cos(yaw);
      for (let i = 0; i < 200 && now() < enough; i++) await new Promise((r) => setTimeout(r, 100));
      return now();
    }, door, least);
  /** Waits until both leaves have opened (1) or shut (0). */
  const both = (open, problem) =>
    page
      .waitForFunction(
        (leaves, part) => leaves.every(({ name, shut, swing }) => Math.abs(window.__viewer.scene.getTransformNodeByName(name).rotation.y - shut - part * swing) < 0.02),
        { timeout: 10000 }, door.leaves, open,
      )
      .catch(() => problems.push(`the double door: ${problem}`));

  await stand();
  await page.waitForFunction(() => window.__viewer.doorFocus, { timeout: 10000 });
  await page.keyboard.press("e");
  await both(1, "E doesn't open both leaves");
  await shot("layout-double-door");
  await page.keyboard.press("e");
  await both(0, "E doesn't shut both leaves");
  await page.evaluate(() => (window.__viewer.doors.letThrough = () => {})); // a shut door stays shut
  for (const aside of [0.45, -0.45]) {
    await stand(aside);
    await page.keyboard.down("w");
    await behind(-0.5);
    await sleep(1500);
    const before = await behind(-Infinity);
    await page.keyboard.up("w");
    check(before > -0.5 && before < -0.2, `a shut leaf of the double door leaves the walker ${before.toFixed(2)} m behind it`);
  }
  await page.evaluate(() => delete window.__viewer.doors.letThrough);
  await stand();
  await page.keyboard.down("w");
  await both(1, "its leaves don't open for someone who walks up to it");
  const after = await behind(1.3);
  await page.keyboard.up("w");
  check(after > 1.2, `nobody gets through the double door: ${after.toFixed(2)} m behind it`);
  await both(0, "its leaves stay open behind someone");
  log("both leaves of a double door open and shut with E, stop the walker while they are shut, and open for whoever walks through");
  await close();
}

async function desktopEditor() {
  const { page, shot, close } = await open("/plans/p1", 1440, 900, { signedIn: true });
  await click(page, "From above");
  await planIsClear(page, "desktop editor from above");
  await shot("layout-editor-top");
  await click(page, "Edit"); // puts the panels away
  await planIsClear(page, "desktop editor, panels hidden");
  await page.setViewport({ width: 1100, height: 700 });
  await sleep(1000);
  await planIsClear(page, "desktop editor, smaller window");
  await close();
}

/** What the room labels in the 3D view say right now. */
const labels = (page) =>
  page.evaluate(() => {
    window.__viewer.scene.render();
    return window.__viewer.scene.meshes.filter((m) => m.metadata?.kind === "room_label" && m.isEnabled()).map((m) => m.metadata.lines.join(" | "));
  });

/** The names and sizes written on the plan seen from above. */
const written = (page) =>
  page.$$eval(".room-names:not([hidden]) .room-name", (names) => names.filter((name) => name.checkVisibility()).map((name) => name.innerText.split("\n").join(" | ")));

async function roomSizes() {
  const { page, shot, close } = await open("/plans/p1", 1440, 900, { signedIn: true });
  const unitsOf = (units) => `.hud input[name="units"][value="${units}"]`;
  const pick = async (units) => {
    await page.click(unitsOf(units));
    await sleep(500);
  };
  await openDrawer(page, "Sizes");
  const same = (seen, wanted, what) => check(JSON.stringify(seen) === JSON.stringify(wanted), `${what}: ${JSON.stringify(seen)}`);
  const metric = ["Living room | 7.85 × 5.85 m", "Bedroom 1 | 3.85 × 3.85 m", "Bedroom 2 | 3.85 × 3.85 m"].map((l) => `${l} | Height 3.05 m (assumed)`);
  const feetFromAbove = ["Living room | 25′ 9″ × 19′ 2″", "Bedroom 1 | 12′ 8″ × 12′ 8″", "Bedroom 2 | 12′ 8″ × 12′ 8″"];
  const feet = feetFromAbove.map((l) => `${l} | Height 10′ 0″ (assumed)`);
  await pick("metric");
  same(await labels(page), metric, "labels while walking, metric");
  await pick("imperial");
  same(await labels(page), feet, "labels while walking, imperial");
  await click(page, "From above");
  await sleep(500);
  same(await labels(page), [], "labels hanging in the rooms, seen from above");
  same(await written(page), feetFromAbove, "names on the plan from above");

  const list = () => page.$eval(".room-sizes", (e) => e.innerText.replace(/\s+/g, " "));
  check((await list()).includes("Living room 25′ 9″ 19′ 2″ 10′ 0″*") && (await list()).includes("Assumed"), `list in feet: ${await list()}`);
  await planIsClear(page, "from above with the list open");
  await shot("layout-room-sizes");

  // The edit panel follows, with no measurement left in the other unit; U switches back
  const panel = () => page.$eval(".overlays", (e) => e.innerText);
  check(/10′ 0″/.test(await panel()) && !/\d (m|cm)\b/.test(await panel()), `edit panel in feet: ${await panel()}`);
  await page.keyboard.press("KeyU");
  await sleep(500);
  check((await list()).includes("Living room 7.85 m 5.85 m 3.05 m*"), `list in meters: ${await list()}`);
  check(/3\.05 m/.test(await panel()) && !/[′″]/.test(await panel()), `edit panel in meters: ${await panel()}`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await openDrawer(page, "Sizes");
  check(await page.$eval(unitsOf("metric"), (e) => e.checked), "the units were not remembered");
  log("room sizes in the rooms, the list and the edit panel, in meters and in feet; the choice is remembered");
  await close();
}

async function phoneEditor(width, height) {
  const at = `phone ${width} × ${height}`;
  const { page, shot, close } = await open("/plans/p1", width, height, { phone: true, signedIn: true });
  const clear = await clearHeight(page);
  check(clear > height * 0.55, `${at}: only ${clear} px of the view is clear`);
  check(!!(await page.$(".touch-hint")), `${at}: no touch instructions`);
  await shot(`layout-phone-${width}`);

  const pose = () => page.evaluate(() => ({ ...window.__viewer.cameras.walker.position, yaw: window.__viewer.cameras.walker.rotation.y }));
  const drag = async (dx, dy, [x, y] = [width / 2, height * 0.6]) => {
    await page.touchscreen.touchStart(x, y);
    for (let i = 1; i <= 5; i++) {
      await page.touchscreen.touchMove(x + (dx * i) / 5, y + (dy * i) / 5);
      await sleep(100);
    }
    await sleep(700);
    await page.touchscreen.touchEnd();
    await sleep(500);
  };
  const start = await pose();
  await drag(0, -100);
  const walked = await pose();
  // The walker's own heading: forward is (sin yaw, cos yaw).
  const ahead = (walked._x - start._x) * Math.sin(start.yaw) + (walked._z - start._z) * Math.cos(start.yaw);
  check(ahead > 0.1, `${at}: dragging up walked ${ahead.toFixed(2)} m forward`);
  await drag(100, 0);
  const turned = (await pose()).yaw - walked.yaw;
  check(turned > 0.2, `${at}: dragging right turned ${turned.toFixed(2)} rad`);
  check(!(await page.$(".touch-hint")), `${at}: touch instructions still showing after dragging`);

  // In front of a door: a tap on its button opens it, and a finger that only begins on the button walks
  await page.evaluate(() => {
    const { cameras, spec } = window.__viewer;
    const { position: [x, , z], rotationY: yaw } = spec.openings.find(({ type, id }) => type === "door" && id !== "door_1");
    [cameras.walker.position.x, cameras.walker.position.z] = [x - 2 * Math.sin(yaw), z - 2 * Math.cos(yaw)];
    cameras.walker.rotation.set(0, yaw, 0);
  });
  const doorSays = (text) => page.waitForFunction((t) => document.querySelector(".door-button")?.innerText === t, { timeout: 10000 }, text).then(() => true, () => false);
  check(await doorSays("Open the door"), `${at}: no button for the door 2 m ahead`);
  const button = await page.$eval(".door-button", (e) => {
    const { left, top, width, height } = e.getBoundingClientRect();
    return [left + width / 2, top + height / 2];
  });
  await page.touchscreen.tap(...button);
  check(await doorSays("Close the door"), `${at}: a tap on its button did not open the door`);
  const there = await pose();
  await drag(0, -100, button);
  const { _x, _z } = await pose();
  check(Math.hypot(_x - there._x, _z - there._z) > 0.1, `${at}: a finger that began on the door's button did not walk`);

  await click(page, "From above");
  await planIsClear(page, `${at} from above`);
  await click(page, "Edit this plan");
  await planIsClear(page, `${at} with the sheet open`);
  await shot(`layout-phone-${width}-sheet`);
  await click(page, "Close");

  // Tap a window: it is selected, and the sheet opens with its controls
  const target = await page.evaluate(() => {
    const { engine } = window.__viewer;
    const canvas = engine.getRenderingCanvas();
    for (let y = 0; y < canvas.clientHeight; y += 3)
      for (let x = 0; x < canvas.clientWidth; x += 3) {
        if (document.elementFromPoint(x, y) !== canvas) continue;
        if (["sill", "glass"].includes(window.__viewer.pick(x, y)?.kind)) return { x, y };
      }
    return null;
  });
  if (target) await page.touchscreen.tap(target.x, target.y);
  await sleep(700);
  check(await page.evaluate(() => document.querySelector(".selection")?.innerText.includes("Window")), `${at}: tapping a window did not open its controls`);
  await shot(`layout-phone-${width}-selected`);

  await openDrawer(page, "Materials");
  check(!(await page.$(".overlays")) && !!(await page.$('select[aria-label="Surroundings"]')), `${at}: "Materials" did not replace the sheet`);
  await shot(`layout-phone-${width}-materials`);
  log(`${at}: ${Math.round(clear)} px clear; a drag up walked ${ahead.toFixed(2)} m, sideways turned ${turned.toFixed(2)} rad; a tap selects`);
  await close();
}

/** The sizes of many rooms on a phone: the button at the bottom doesn't lie over the end of the list. */
async function manyRooms() {
  const { page, shot, close } = await open("/plans/office", 360, 640, { phone: true, signedIn: true });
  await openDrawer(page, "Sizes");
  const covered = await page.evaluate(() => {
    const panel = document.querySelector(".hud");
    panel.scrollTop = panel.scrollHeight;
    return panel.querySelector(".room-sizes").getBoundingClientRect().bottom - document.querySelector(".sheet-open").getBoundingClientRect().top;
  });
  await shot("layout-phone-sizes");
  check(covered <= 0, `on a phone, "Edit this plan" covers the last ${Math.round(covered)} px of "Sizes"`);
  await close();
}

async function landing() {
  for (const width of [320, 360, 390, 420]) {
    const { page, shot, close } = await open("/", width, 800, { phone: true, flat: true });
    await page.waitForSelector(".site-nav");
    await page.evaluate(() => document.fonts.ready);
    const nav = await page.evaluate(() => ({
      logIn: [...document.querySelectorAll(".site-nav a")].some((a) => a.textContent.trim() === "Log in" && a.checkVisibility()),
      right: document.querySelector(".site-nav").getBoundingClientRect().right,
      wide: document.documentElement.scrollWidth,
      overlap: document.querySelector(".site-header .logo").getBoundingClientRect().right > document.querySelector(".site-nav").getBoundingClientRect().left,
    }));
    check(nav.logIn && nav.right <= width && nav.wide <= width && !nav.overlap, `landing at ${width}: ${JSON.stringify(nav)}`);
    await shot(`layout-landing-${width}`);
    await close();
  }
  log("Log in shows and fits at 320, 360, 390 and 420 px");
}

/** What the browser's tab says. A page has another title than the one before it, also when no page is loaded for it. */
async function titles() {
  const { page, close } = await open("/", 1280, 800, { signedIn: true, flat: true });
  const said = async (path, title) => {
    if (path) await page.evaluate((path) => [...document.querySelectorAll("a")].find((a) => a.getAttribute("href") === path).click(), path);
    await page.waitForFunction((title) => document.title === title, { timeout: 30_000 }, title).catch(async () => {
      check(false, `the title of ${path ?? "the front page"} is "${await page.title()}", not "${title}"`);
    });
  };
  await said(null, "Walkitecture");
  await page.waitForSelector('a[href="/plans"]');
  await said("/plans", "Your plans – Walkitecture");
  await page.waitForSelector('a[href="/plans/p1"]');
  await said("/plans/p1", "demo-apartment – Walkitecture");
  await said("/plans", "Your plans – Walkitecture");
  await said("/play", "Play – Walkitecture");
  await said("/play/creative", "Creative mode – Walkitecture");
  log("every page has a title of its own");
  await close();
}

/** The front page's cabin: the line between its drawing and its 3D picture. */
async function drawnAndBuilt(phone) {
  const at = phone ? "a phone" : "a desktop";
  const { page, shot, close } = await open("/", phone ? 390 : 1280, 800, { phone, flat: true });
  await page.waitForSelector(".both input");
  await page.evaluate(() => document.querySelector(".both-pictures").scrollIntoView({ block: "center" }));
  await sleep(2600); // it is built once by itself
  const look = () =>
    page.evaluate(() => {
      const box = document.querySelector(".both-pictures").getBoundingClientRect();
      const line = document.querySelector(".both-line").getBoundingClientRect();
      const x = line.x + line.width / 2;
      const right = /calc\((.*)px\)|([\d.]+)px/.exec(getComputedStyle(document.querySelector(".both-built")).clipPath.split(" ")[1]);
      return { x, y: box.y + box.height / 2, left: box.x, width: box.width, hidden: Number(right?.[1] ?? right?.[2]), value: document.querySelector(".both input").valueAsNumber };
    });
  const first = await look();
  check(Math.abs((first.x - first.left) / first.width - 0.72) < 0.03, `cabin on ${at}: the line begins at ${JSON.stringify(first)}`);
  const to = first.left + first.width * 0.3;
  const steps = Array.from({ length: 8 }, (_, i) => first.x + ((to - first.x) * (i + 1)) / 8);
  if (phone) {
    await page.touchscreen.touchStart(first.x, first.y);
    for (const x of steps) await page.touchscreen.touchMove(x, first.y);
    await page.touchscreen.touchEnd();
  } else {
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    for (const x of steps) await page.mouse.move(x, first.y);
    await page.mouse.up();
  }
  await sleep(200);
  const dragged = await look();
  check(Math.abs(dragged.x - to) < first.width * 0.02, `cabin on ${at}: dragged to ${to.toFixed()} px, the line is at ${dragged.x.toFixed()} px`);
  await shot(`layout-cabin-${phone ? "phone" : "desktop"}`);
  if (phone) {
    const x = first.left + first.width * 0.9;
    await page.touchscreen.touchStart(x, first.y);
    for (let up = 25; up <= 150; up += 25) await page.touchscreen.touchMove(x, first.y - up);
    await page.touchscreen.touchEnd();
    await sleep(300);
    const scrolled = await look();
    check(scrolled.y < first.y - 60 && scrolled.value === dragged.value, `cabin on ${at}: a finger that scrolls the page takes the line along, ${JSON.stringify({ dragged, scrolled })}`);
  }
  await page.focus(".both input");
  await page.keyboard.press("End");
  await sleep(200);
  const { value } = await look();
  check(value === 100, `cabin on ${at}: the End key leaves it at ${value}`);
  log(`the front page's cabin on ${at}: the line follows ${phone ? "a finger" : "the mouse"} and the keys`);
  await close();
}

/** A person's own plans. */
async function plans() {
  for (const width of [1280, 320]) {
    const { page, shot, close } = await open("/plans", width, 800, { phone: width < 700, signedIn: true, flat: true });
    await page.waitForSelector(".plan-thumb svg path", { timeout: 10000 });
    const cards = await page.$$eval(".plan", (all) => all.map((card) => card.innerText.replace(/\s+/g, " ")));
    check(cards.length === 3 && /Walk through it Delete$/.test(cards[0]), `plans at ${width}: ${JSON.stringify(cards)}`);
    check(/Finding walls.* See how far it is/.test(cards[1]), `plans at ${width}: one that is being built says "${cards[1]}"`);
    check(/No walls were found.* Try again/.test(cards[2]), `plans at ${width}: one that failed says "${cards[2]}"`);
    check((await page.evaluate(() => document.documentElement.scrollWidth)) <= width, `plans at ${width}: wider than the screen`);
    await shot(`layout-plans-${width}`);
    // Anywhere on a plan is the way in, except on Delete.
    const [go, remove] = await page.evaluate(() =>
      [".plan-thumb", ".quiet"].map((part) => {
        const { x, y, width, height } = document.querySelector(`.plan ${part}`).getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2)?.textContent;
      }),
    );
    check(go === "Walk through it" && remove === "Delete", `plans at ${width}: a click on the drawing meets "${go}", one on Delete "${remove}"`);
    await close();
  }
  const { page, shot, close } = await open("/plans", 390, 800, { phone: true, signedIn: true, flat: true });
  await page.waitForSelector('.plan a[href="/plans/p2"]');
  const place = () => page.evaluate(() => Math.round(scrollY));
  await page.evaluate(() => document.querySelector('.plan a[href="/plans/p2"]').scrollIntoView({ block: "end" }));
  const at = await place();
  await page.evaluate(() => document.querySelector('.plan a[href="/plans/p2"]').click());
  await page.waitForSelector(".stages .active", { timeout: 30000 });
  const [before, active] = [await page.$$eval(".stages .done", (steps) => steps.length), await page.$eval(".stages .active", (step) => step.textContent)];
  check(before === 1 && active.startsWith("Finding walls"), `an upload on its way: ${before} steps done, now "${active}"`);
  await shot("layout-processing");
  await page.goBack();
  await page.waitForSelector(".plan");
  await sleep(500);
  check(at > 100 && (await place()) === at, `going back to the list of plans ends ${await place()} px down in it, not ${at} px`);
  log("the list of plans: drawings, uploads on their way and failed ones, at 1280 and 320 px; going back keeps the place");
  await close();
}

try {
  await Promise.all([landing(), drawnAndBuilt(false), drawnAndBuilt(true), plans(), titles()]);
  await Promise.all([sample(), desktopEditor(), phoneEditor(390, 844)]);
  await Promise.all([roomSizes(), phoneEditor(360, 640), doubleDoor()]);
  await Promise.all([phoneEditor(667, 375), manyRooms()]); // the first one on its side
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
console.log("LAYOUT OK");
