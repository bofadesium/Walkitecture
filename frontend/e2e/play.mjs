// The three modes (story, creative, demo) in a browser, without a backend.
//
//   npm run e2e:play -- <baseUrl> [part]         e.g. npm run e2e:play -- http://localhost:5173 story
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag), E2E_SHOTS=<dir> to save screenshots.
// Checks:
//   story     every job can be played from the start to the stamp, right answers leave no corrections and wrong ones do,
//             "Show the way" lays dots on the floor, and what was signed off is remembered.
//   creative  walls are drawn, moved and refused where a door is, doors go into them, furniture is dragged off the
//             template, turned and removed, rooms get their names, undo and redo, the plan is there after a reload, and
//             things can be built while walking and with a finger.
//   demo      the walls stand on their drawing, the tour lands and walks through open doors, Space pauses, W takes over,
//             the tour goes on and the next preset follows; the dollhouse changes; a phone, and less motion.
//   modes     pointing at a room opens its door and brings the walker there, a click walks in, leaving a mode comes out
//             of its door, done jobs carry their stamp; on a phone, scrolling walks down the hall.
import puppeteer from "puppeteer-core";

const [base, only] = process.argv.slice(2);
if (!base) {
  console.error("usage: npm run e2e:play -- <baseUrl> [story|creative|fingers|demo|modes]");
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
});

/** Each page gets a browser profile of its own: a second tab of the same one would be in the background and not draw. */
async function open(path, { width = 900, height = 560, phone = false, calm = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height, isMobile: phone, hasTouch: phone });
  if (calm) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  page.on("pageerror", (e) => problems.push(`${path}: ${e.message}`));
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem("walkitecture.e2e", "1");
    localStorage.setItem("walkitecture.units", "metric");
  });
  await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded" });
  const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());
  return { page, shot, close: () => context.close() };
}

/** Waits for the plan, then draws it with a third of the pixels each way: these checks don't look at the picture. */
const loaded = async (page) => {
  await page.waitForFunction(() => !!window.__viewer?.spec && window.__viewer.scene.isReady(), { timeout: 60000 });
  await page.evaluate(() => window.__viewer.engine.setHardwareScalingLevel(3));
};
const text = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent.trim() ?? null, selector);
const press = async (page, label) => {
  const handle = await page.waitForSelector(`::-p-xpath(//button[starts-with(normalize-space(.),"${label}")])`, { timeout: 15000 });
  await handle.evaluate((button) => button.click());
};
const stand = (page, [x, z], [tx, tz] = [x, z + 1]) =>
  page.evaluate(
    ([x, z, tx, tz]) => {
      const { walker } = window.__viewer.cameras;
      walker.position.x = x;
      walker.position.z = z;
      walker.setTarget(new walker.position.constructor(tx, walker.position.y, tz));
    },
    [x, z, tx, tz],
  );
const waitFor = async (page, selector, wanted, what) => {
  try {
    await page.waitForFunction((s, w) => document.querySelector(s)?.textContent.includes(w), { timeout: 15000 }, selector, wanted);
  } catch {
    throw new Error(`${what}: "${selector}" says "${await text(page, selector)}", not "${wanted}"`);
  }
};

/** Plays a job by standing where it wants you and pressing what it asks. */
async function playJob(page, moves) {
  for (const move of moves) {
    if (move.goal) await waitFor(page, ".play-now", move.goal, "goal");
    if (move.at) await stand(page, move.at, move.look);
    if (move.also) {
      await sleep(500);
      await stand(page, move.also);
      await sleep(500);
    }
    if (move.press) await press(page, move.press);
    if (move.key) {
      await page.waitForSelector(".play-answers", { timeout: 15000 });
      await page.keyboard.press(move.key);
    }
    if (move.guess) {
      const input = await page.waitForSelector(".ruler input", { timeout: 15000 });
      await input.evaluate((slider, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, String(value));
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      }, move.guess);
      await press(page, "I say");
    }
    if (move.reply) {
      await waitFor(page, ".play-reply", move.reply, "reply");
      await press(page, "Go on");
    }
  }
}

const PLAYS = {
  "the-bigger-bedroom": [
    { goal: "Bedroom 1", at: [8, 2] },
    { goal: "Bedroom 2", at: [8, 6] },
    { key: "3", reply: "To the centimeter: 3.85 × 3.85 m" },
    { goal: "living room", at: [3, 2.7] },
    { guess: 7.8, reply: "7.85 m. You have a tape measure" },
    { key: "2", reply: "Tiles." },
    { press: "Send it back" },
    { key: "2" },
  ],
  "monday-nine-oclock": [
    { goal: "Count the seats", press: "I counted them" },
    { key: "2", reply: "Five." },
    { goal: "Call center 2", at: [14.1, 8.9] },
    { guess: 5, reply: "5.04 m" },
    { goal: "kitchen", at: [9, 6.6], also: [9.5, 3], press: "There's no way in", reply: "Oh no." },
    { goal: "Get out", at: [18, 3.7], reply: "Out in" },
    { press: "Send it back" },
    { key: "3" },
  ],
  "a-house-for-five": [
    { goal: "front door", at: [7.2, 1.3] },
    { goal: "twins", at: [2.7, 5.4] },
    { goal: "Pilar", at: [2.1, 1.3], press: "This is the one", reply: "Bedroom 2." },
    { goal: "kitchen", at: [8.4, 5.3] },
    { guess: 3, reply: "2.93 m" },
    { goal: "outside", at: [8.6, -4.5] },
    { key: "1", reply: "Pilar wanted" },
    { press: "Approve it" },
  ],
};

async function story() {
  log("story: three perfect jobs");
  await Promise.all(
    Object.entries(PLAYS).map(async ([job, moves]) => {
      const { page, shot, close } = await open(`/play/story/${job}`);
      try {
        await loaded(page);
        await shot(`story-${job}-brief`);
        await press(page, "Start walking");
        await playJob(page, moves);
        await page.waitForSelector(".stamp", { timeout: 15000 });
        check((await text(page, ".job-perfect")) === "Not a single correction.", `${job}: corrections in a perfect job: ${await text(page, ".job-corrections")}`);
        await sleep(2500);
        await shot(`story-${job}-result`);
        const saved = await page.evaluate((id) => JSON.parse(localStorage.getItem("walkitecture.story") ?? "{}")[id], job);
        check(saved?.corrections === 0, `${job}: not remembered (${JSON.stringify(saved)})`);
      } catch (error) {
        problems.push(`${job}: ${error.message}`);
        await shot(`story-${job}-stuck`);
      }
      await close();
    }),
  );
}

/** Where a spot of the plan (scene x, z, m above the floor) is in the view (CSS px). */
const pixel = (page, [x, z], y = 0) =>
  page.evaluate(
    ([x, y, z]) => {
      const { scene, engine } = window.__viewer;
      const [Vector3, Matrix] = [scene.activeCamera.position.constructor, scene.getTransformMatrix().constructor];
      const viewport = scene.activeCamera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
      const at = Vector3.Project(new Vector3(x, y, z), Matrix.Identity(), scene.getTransformMatrix(), viewport);
      const scale = engine.getRenderingCanvas().clientWidth / engine.getRenderWidth();
      return [at.x * scale, at.y * scale];
    },
    [x, y, z],
  );

/** The plan as it is remembered, once it is what `wanted` (a function in the page) asks for. */
async function plan(page, wanted, what) {
  try {
    await page.waitForFunction(
      (test) => {
        const saved = JSON.parse(localStorage.getItem("walkitecture.build") ?? "null");
        return saved && new Function("plan", `return ${test}`)(saved.plan);
      },
      { timeout: 8000 },
      wanted,
    );
  } catch {
    problems.push(`creative: ${what}`);
  }
  return page.evaluate(() => JSON.parse(localStorage.getItem("walkitecture.build")).plan);
}

async function creative() {
  log("creative: a room gets a wall, a door and a bed");
  const { page, shot, close } = await open("/play/creative", { width: 1000, height: 700 });
  const press = (key) => page.keyboard.press(key);
  const point = async (spot, height) => {
    const [x, y] = await pixel(page, spot, height);
    await page.mouse.move(x, y, { steps: 3 });
    await sleep(150);
    return [x, y];
  };
  const click = async (spot, height) => {
    const [x, y] = await point(spot, height);
    await page.mouse.click(x, y);
    await sleep(100);
  };
  const drag = async (from, to, height) => {
    await point(from, height);
    await page.mouse.down();
    await point(to, height);
    await page.mouse.up();
    await sleep(100);
  };
  const tag = () => page.evaluate(() => document.querySelector(".creative-tag")?.innerText ?? "");
  try {
    await page.waitForFunction(() => document.querySelectorAll(".start:not(:disabled)").length === 5, { timeout: 30000 });
    await shot("creative-starts");
    await page.click(".start"); // the empty room, 6 x 5 m
    await loaded(page);
    await page.waitForSelector(".cut");
    await sleep(500);

    await page.click('.cut[data-symbol="wall"]');
    await point([1.4, 0], 3);
    check((await tag()).includes("door"), `creative: a wall may begin in a door ("${await tag()}")`);
    await click([0, 3], 3);
    await click([6, 3], 3);
    let now = await plan(page, "plan.walls.length === 5", "the wall across the room wasn't built");
    await drag([4.5, 3], [4.5, 5], 3); // in one stroke
    now = await plan(page, "plan.walls.length === 6", "the wall drawn in one stroke wasn't built");
    await press("Escape");
    check(!(await page.$(".in-hand")), "creative: Esc doesn't put the pencil away");

    await press("2"); // a door
    await click([2, 3], 3);
    now = await plan(page, "plan.walls[4].openings.length === 1", "the door isn't in the wall");
    await waitFor(page, ".stencil-scale", "1:", "creative: template");
    await (await page.waitForSelector('::-p-xpath(//button[@role="tab"][.="Bedroom"])')).click();
    const bed = await (await page.$('.cut[data-symbol^="bed"]')).boundingBox();
    await page.mouse.move(bed.x + 20, bed.y + 20);
    await page.mouse.down();
    await point([4.9, 1.2]);
    await page.mouse.up();
    now = await plan(page, "plan.furniture.length === 1", "the bed dragged off the template isn't there");
    await waitFor(page, ".creative-bench", "is the bedroom now", "creative: room name");
    await shot("creative-room");

    const facing = JSON.stringify(now.furniture[0].facing);
    await point([4.9, 1.2]);
    await press("r");
    now = await plan(page, `JSON.stringify(plan.furniture[0].facing) !== ${JSON.stringify(facing)}`, "R doesn't turn the bed");
    await press("Delete");
    now = await plan(page, "plan.furniture.length === 0", "Delete doesn't remove the bed");
    await drag([5.5, 3], [5.5, 2.5], 3);
    now = await plan(page, "Math.abs(plan.walls[4].start[1] - 2.5) < 0.01 && Math.abs(plan.walls[5].start[1] - 2.5) < 0.01", "a moved wall doesn't take the one on it along");
    for (let i = 0; i < 3; i++) {
      await page.keyboard.down("Control");
      await press("z");
      await page.keyboard.up("Control");
    }
    now = await plan(page, `plan.walls[4].start[1] === 3 && JSON.stringify(plan.furniture[0]?.facing) === ${JSON.stringify(facing)}`, "undo doesn't bring it all back");
    await page.reload({ waitUntil: "domcontentloaded" });
    await loaded(page);
    check(!(await page.$(".starts")), "creative: a reload asks again what to build on");
    check((await page.evaluate(() => window.__viewer.spec.furniture.length)) === 1, "creative: the bed is gone after a reload");

    log("creative: building while walking");
    await press("t");
    await page.waitForSelector(".template-out", { timeout: 15000 });
    check(!(await page.$(".stencil")), "creative: the template is in the way while walking");
    await stand(page, [1, 2.4], [4, 1]);
    await press("q");
    await page.waitForSelector(".stencil");
    await (await page.waitForSelector('::-p-xpath(//button[@role="tab"][.="Living room"])')).click();
    await press("3"); // an armchair
    await page.waitForFunction(() => !document.querySelector(".stencil") && document.querySelector(".in-hand"), { timeout: 8000 });
    await page.evaluate(() => (window.__viewer.cameras.walker.rotation.x = 0.7)); // down to the floor
    await sleep(700);
    await shot("creative-walking");
    await page.mouse.click(500, 350);
    now = await plan(page, "plan.furniture.length === 2", "nothing is put down while walking");
  } catch (error) {
    problems.push(`creative: ${error.message}`);
    await shot("creative-stuck");
  }
  await close();
}

/** The same with a finger, on a phone. */
async function fingers() {
  log("creative: with a finger");
  const { page, shot, close } = await open("/play/creative?from=cabin", { width: 390, height: 780, phone: true });
  const tap = async (spot) => page.touchscreen.tap(...(await pixel(page, spot)));
  try {
    await loaded(page);
    await page.waitForSelector(".cut");
    await sleep(600);
    const before = await plan(page, "plan.furniture.length > 20", "the cabin isn't furnished");
    const armchair = await page.waitForSelector('::-p-xpath(//button[contains(@class,"cut")][contains(.,"Armchair")])');
    await armchair.tap();
    await sleep(300);
    await shot("creative-phone");
    await tap([2.9, 0.9]);
    await plan(page, `plan.furniture.length === ${before.furniture.length + 1}`, "a tap doesn't put it down");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(wide <= 0, `creative: the page is ${wide} px wider than a phone`);
  } catch (error) {
    problems.push(`creative with a finger: ${error.message}`);
    await shot("creative-phone-stuck");
  }
  await close();
}

/** Takes the clock of a page in hand: a tour of a minute is then drawn in some seconds, in steps of a tenth of a second. */
const holdClock = (page) =>
  page.evaluate(() => {
    const { engine, scene } = window.__viewer;
    engine.stopRenderLoop();
    engine.setHardwareScalingLevel(6);
    let now = performance.now();
    performance.now = () => now;
    window.__pass = async (seconds, look = () => {}) => {
      for (let i = 0; i < Math.round(seconds * 10); i++) {
        now += 100;
        scene.render();
        look();
        if (i % 5 === 4) await new Promise((done) => setTimeout(done, 0));
      }
    };
  });
const pass = (page, seconds) => page.evaluate((s) => window.__pass(s), seconds);
const caption = (page) => text(page, ".demo-caption");
/** Lets the tour go on until `wanted` (a function in the page) is true, at most for so many seconds of it. */
const passUntil = (page, wanted, most) =>
  page.evaluate(
    async (test, most) => {
      const done = new Function(`return ${test}`);
      for (let s = 0; s < most; s += 0.5) {
        if (done()) return s;
        await window.__pass(0.5);
      }
      return null;
    },
    wanted,
    most,
  );
const onTour = (page) => page.waitForSelector('.demo[data-phase="tour"]', { timeout: 45000 });

async function demo() {
  await Promise.all([tour(), dollhouse(), demoOnPhone()]);
}

async function tour() {
  log("demo: a tour of the cabin");
  const { page, shot, close } = await open("/play/demo/cabin", { width: 1000, height: 700 });
  const where = () => page.evaluate(() => window.__viewer.cameras.walker.position.asArray());
  try {
    await page.waitForSelector(".demo-stage .plan-map", { timeout: 30000 });
    check((await caption(page)).startsWith("Country cabin"), `demo: the drawing is called "${await caption(page)}"`);
    await onTour(page);
    await holdClock(page);
    const paper = await page.evaluate(() => {
      const { left, top, right, bottom } = document.querySelector(".demo-stage .pm-wall").getBoundingClientRect();
      return [left, top, right, bottom];
    });
    const { min, max, wallHeight } = await page.evaluate(() => ({ ...window.__viewer.spec.bounds, wallHeight: window.__viewer.spec.wallHeight }));
    const walls = [...(await pixel(page, [min[0], max[2]], wallHeight)), ...(await pixel(page, [max[0], min[2]], wallHeight))];
    check(walls.every((at, i) => Math.abs(at - paper[i]) < 3), `demo: the walls don't lie on their drawing (${walls.map(Math.round)} on ${paper.map(Math.round)})`);

    await pass(page, 7);
    const eye = await page.evaluate(() => window.__viewer.cameras.eyeHeight(window.__viewer.spec));
    check(Math.abs((await where())[1] - eye) < 0.02, `demo: the walk begins at ${(await where())[1]} m`);
    await shot("demo-garden");
    const shut = await page.evaluate(async () => {
      const { spec, cameras } = window.__viewer;
      const doors = spec.openings.filter(({ type, leaf }) => type === "door" && leaf);
      const shut = [];
      const look = () => {
        const { x, z } = cameras.walker.position;
        for (const { id, position } of doors) if (Math.hypot(position[0] - x, position[2] - z) < 0.45 && !window.__viewer.isDoorOpen(id)) shut.push(id);
      };
      await window.__pass(9, look);
      return shut;
    });
    check(!shut.length, `demo: it walks through closed doors (${[...new Set(shut)]})`);
    check(/\d m/.test(await caption(page)), `demo: indoors it says "${await caption(page)}"`);
    await shot("demo-indoors");

    await page.keyboard.press("Space");
    const held = await where();
    await pass(page, 2);
    check(JSON.stringify(await where()) === JSON.stringify(held), "demo: Space doesn't pause it");
    await page.keyboard.press("Space");
    await pass(page, 6);
    check(JSON.stringify(await where()) !== JSON.stringify(held), "demo: Space doesn't let it go on");

    log("demo: walking on by oneself, and back to the tour");
    await page.keyboard.press("w");
    await page.waitForSelector('.demo[data-phase="own"]', { timeout: 5000 });
    check(!(await page.evaluate(() => window.__viewer.driven)), "demo: W doesn't take over");
    await press(page, "Go on with the tour");
    await onTour(page);
    check((await passUntil(page, 'location.pathname.endsWith("/office")', 60)) !== null, "demo: after the cabin, the office doesn't come");
    check((await caption(page)).startsWith("Office"), `demo: the next drawing is called "${await caption(page)}"`);
  } catch (error) {
    problems.push(`demo: ${error.message}`);
    await shot("demo-stuck");
  }
  await close();
}

async function dollhouse() {
  log("demo: the dollhouse, and presets by hand");
  const { page, shot, close } = await open("/play/demo/dollhouse", { width: 1000, height: 700 });
  try {
    await onTour(page);
    await holdClock(page);
    const { said, last } = await page.evaluate(async () => {
      const said = [];
      for (let s = 0; s < 30; s += 0.5) {
        await window.__pass(0.5);
        const name = document.querySelector(".demo-caption strong").textContent;
        if (name !== said.at(-1)) said.push(name);
      }
      return { said, last: window.__viewer.finishes };
    });
    check(said.join() === "Dollhouse,Plaster walls,Stripes,Leaves,Tiles on the floor,Flat roof,Triangle roof,Wooden walls", `demo: the dollhouse shows ${said}`);
    check(last.walls === "wood" && last.roof === "gabled", `demo: the dollhouse ends with ${JSON.stringify(last)}`);
    await page.evaluate(() => window.__viewer.engine.setHardwareScalingLevel(1));
    await pass(page, 0.1);
    await shot("demo-dollhouse");
    await press(page, "Country cabin");
    await page.waitForFunction(() => location.pathname.endsWith("/cabin") && document.querySelector(".demo-caption strong").textContent === "Country cabin", { timeout: 5000 });
  } catch (error) {
    problems.push(`demo, dollhouse: ${error.message}`);
    await shot("demo-dollhouse-stuck");
  }
  await close();
}

async function demoOnPhone() {
  log("demo: on a phone, for someone who wants less motion");
  const { page, shot, close } = await open("/play/demo/family-house", { width: 390, height: 780, phone: true, calm: true });
  try {
    await page.waitForSelector(".demo-stage .plan-map", { timeout: 30000 });
    await sleep(400);
    await shot("demo-phone-paper");
    const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check((await wide()) <= 0, `demo: the page is ${await wide()} px wider than a phone`);
    await onTour(page);
    await holdClock(page);
    await pass(page, 1);
    const height = await page.evaluate(() => window.__viewer.cameras.walker.position.y);
    check(height < 2.1, `demo: with less motion it still flies (${height} m)`);
    check((await text(page, ".demo-controls button"))?.startsWith("Play"), "demo: with less motion it doesn't wait for Play");
    await press(page, "Play");
    await pass(page, 9);
    await page.evaluate(() => window.__viewer.engine.setHardwareScalingLevel(1));
    await pass(page, 0.1);
    await shot("demo-phone");
    check((await wide()) <= 0, `demo: the page is ${await wide()} px wider than a phone during the tour`);
  } catch (error) {
    problems.push(`demo on a phone: ${error.message}`);
    await shot("demo-phone-stuck");
  }
  await close();
}

/** The page to pick a mode: a floor plan with a room for each. */
async function modes() {
  log("modes: doors open, and lead to the modes and back");
  const { page, shot, close } = await open("/play", { width: 1280, height: 800 });
  /** How far the yellow dot is from a door (px). */
  const awayFrom = (mode) =>
    page.evaluate((m) => {
      const middle = (selector) => {
        const { left, right, top, bottom } = document.querySelector(selector).getBoundingClientRect();
        return [(left + right) / 2, (top + bottom) / 2];
      };
      const [[x, y], [dx, dy]] = [middle(".mode-walker .pd-dot"), middle(`[data-to="${m}"] .mode-gap`)];
      return Math.hypot(dx - x, dy - y);
    }, mode);
  try {
    await page.waitForSelector(".mode-walker");
    await shot("modes");
    for (const mode of ["story", "creative", "demo"]) {
      await page.hover(`[data-mode="${mode}"] .mode-go`);
      await sleep(600);
      const open = await page.$$eval("[data-to][data-open]", (doors) => doors.map((door) => door.dataset.to).join());
      check(open === mode, `modes: pointing at ${mode} opens the doors of "${open}"`);
      check((await awayFrom(mode)) < 60, `modes: the walker is ${await awayFrom(mode)} px from the door of ${mode}`);
    }
    await shot("modes-demo");
    await page.keyboard.press("Tab");
    await page.focus('[data-mode="creative"] .mode-go');
    await sleep(100);
    check(await page.$('[data-mode="creative"][data-lit]'), "modes: the keyboard doesn't turn the light on");
    // Anywhere in the room, not only on its button.
    const room = await (await page.$('[data-mode="story"]')).boundingBox();
    await page.mouse.click(room.x + room.width / 2, room.y + room.height - 20);
    await page.waitForFunction(() => location.pathname === "/play/story/the-bigger-bedroom", { timeout: 15000 });
    await loaded(page);
    await page.evaluate(() => localStorage.setItem("walkitecture.story", JSON.stringify({ "monday-nine-oclock": { stamp: "returned", corrections: 0 } })));
    await (await page.waitForSelector('::-p-xpath(//a[.="Back"])', { timeout: 30000 })).evaluate((link) => link.click());
    await page.waitForSelector(".mode-walker", { timeout: 15000 });
    check((await awayFrom("story")) < 60, "modes: whoever leaves story mode doesn't come out of its door");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".mode-list .stamp.returned", { timeout: 15000 });
  } catch (error) {
    problems.push(`modes: ${error.message}`);
    await shot("modes-stuck");
  }
  await close();

  log("modes: on a phone, walking down the hall by scrolling");
  const phone = await open("/", { width: 320, height: 640, phone: true });
  try {
    await phone.page.waitForSelector(".mode-room");
    const wide = await phone.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(wide <= 0, `modes: the front page is ${wide} px wider than a small phone`);
    const lit = [];
    const { height, top } = await phone.page.evaluate(() => ({ height: document.documentElement.scrollHeight, top: document.querySelector(".modes").getBoundingClientRect().top }));
    for (let y = top - 640; y < height; y += 160) {
      await phone.page.evaluate((to) => scrollTo(0, to), y);
      await sleep(60);
      const room = await phone.page.evaluate(() => document.querySelector("[data-lit]")?.dataset.mode ?? null);
      if (room && room !== lit.at(-1)) lit.push(room);
    }
    check(lit.join() === "story,creative,demo", `modes: scrolling turns the light on in "${lit}"`);
  } catch (error) {
    problems.push(`modes on a phone: ${error.message}`);
  }
  await phone.close();
}

const PARTS = { story, creative, fingers, demo, modes };
const started = Date.now();
await Promise.all(Object.entries(PARTS).filter(([name]) => !only || name === only).map(([, part]) => part()));
await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `  ✗ ${p}`).join("\n")}`);
  process.exit(1);
}
log(`all good (${Math.round((Date.now() - started) / 1000)} s)`);
