// The three modes (story, creative, demo) in a browser, without a backend.
//
//   npm run e2e:play -- <baseUrl> [part]         e.g. npm run e2e:play -- http://localhost:5173 story
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag), E2E_SHOTS=<dir> to save screenshots.
// Checks:
//   story     every job can be played from the start to the stamp without a correction, passes on hard and is paid.
//   mistakes  wrong answers never block and leave their corrections, too many cost a life but not a second try, "Show the
//             way" lays dots to the right room; on a phone the questions fit and the answers are large enough for a finger.
//   career    a client's plan fails without what is on the list, and is paid once it is drawn; the last life ends the
//             career and another level begins a new one; levels and money on the page with the modes; a phone.
//   creative  walls are drawn, moved and refused where a door is, doors go into them, furniture is dragged off the
//             template, turned and removed, rooms get their names, undo and redo, the plan is there after a reload, and
//             things can be built while walking and with a finger; doors keep their clear floor, and open for whoever
//             walks through.
//   demo      the walls stand on their drawing, the tour lands and walks through open doors, Space pauses, W takes over,
//             the tour goes on and the next preset follows; the dollhouse changes; a phone, and less motion.
//   modes     pointing at a room opens its door and brings the walker there, a click walks in, leaving a mode comes out
//             of its door, done jobs carry their stamp; on a phone, scrolling walks down the hall; a page whose files
//             don't arrive says so, and can be loaded again.
//   headset   (emulated) a whole job is played on the board that hangs in front of you, answered with the trigger;
//             entering a tour in mid-air or creative mode from above puts you on the floor, and you can walk, through doors
//             too; doors of the model on the table open another way, with the trigger or from a keyboard; a whole job from a
//             keyboard; a plan goes along to another browser.
import puppeteer from "puppeteer-core";
import { frames, letGo, lookAt, modelMissing, pullTrigger, wearHeadset } from "./headset.mjs";

const [base, only] = process.argv.slice(2);
if (!base) {
  console.error("usage: npm run e2e:play -- <baseUrl> [story|mistakes|career|creative|fingers|demo|modes|headset]");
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
async function open(path, { width = 900, height = 560, phone = false, calm = false, headset = false, career = null } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height, isMobile: phone, hasTouch: phone });
  if (calm) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  if (headset) await wearHeadset(page);
  page.on("pageerror", (error) => {
    const message = error?.message ?? String(error); // a failed download may be a mere string
    if (!(headset && modelMissing(message))) problems.push(`${path}: ${message}`);
  });
  await page.evaluateOnNewDocument((career) => {
    localStorage.setItem("walkitecture.e2e", "1");
    localStorage.setItem("walkitecture.units", "metric");
    if (career && !sessionStorage.getItem("began")) localStorage.setItem("walkitecture.career", JSON.stringify(career));
    sessionStorage.setItem("began", "1");
  }, career);
  await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded" });
  const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());
  return { page, shot, close: () => context.close() };
}

/** Waits for the plan, then draws it with a third of the pixels each way: these checks don't look at the picture. */
const loaded = async (page) => {
  await page.waitForFunction(() => !!window.__viewer?.spec && window.__viewer.scene.isReady(), { timeout: 60000 });
  await page.evaluate(() => window.__viewer.engine.setHardwareScalingLevel(3));
};
/** The career as it is remembered. */
const careerOf = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("walkitecture.career")));
const PAID = { dollars: 3928, points: 100, stamp: "returned" };
const text = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent.trim() ?? null, selector);
const press = async (page, label) => {
  const handle = await page.waitForSelector(`::-p-xpath(//button[starts-with(normalize-space(.),"${label}") and not(@disabled)])`, { timeout: 15000 });
  await handle.evaluate((button) => button.click());
};
const stand = async (page, [x, z], [tx, tz] = [x, z + 1]) => {
  await page.evaluate(
    ([x, z, tx, tz]) => {
      const { walker } = window.__viewer.cameras;
      walker.position.x = x;
      walker.position.z = z;
      walker.setTarget(new walker.position.constructor(tx, walker.position.y, tz));
    },
    [x, z, tx, tz],
  );
  await frames(page, 3);
};
/** A door of the plan: 1.6 m in front of it, far beyond it, and whether it is open and they are through. */
const doorAhead = (page, id = null) =>
  page.evaluate((id) => {
    const { openings } = window.__viewer.spec;
    const door = id ? openings.find((opening) => opening.id === id) : openings.find(({ leaf }) => leaf);
    const [x, , z] = door.position;
    const [nx, nz] = [Math.sin(door.rotationY), Math.cos(door.rotationY)]; // out of the wall
    const spot = (away) => [x + nx * away, z + nz * away];
    return { id: door.id, before: spot(1.6), beyond: spot(-4) };
  }, id);
/** Whether someone who walks (`walk`, until it is called with false) gets through a door that nobody opened, and it shuts behind them. */
const goesThrough = async (page, { id, before, beyond }, walk, who) => {
  const isOpen = () => page.evaluate((id) => window.__viewer.isDoorOpen(id), id);
  const until = (test, args, problem) => page.waitForFunction(test, { timeout: 15000 }, ...args).catch(() => problems.push(`${who}: ${problem}`));
  await sleep(400);
  check(!(await isOpen()), `${who}: a door opens for someone who only stands there`);
  await walk(true);
  await until((id) => window.__viewer.isDoorOpen(id), [id], "the door doesn't open for someone who walks towards it");
  await until(
    ([ax, az], [bx, bz]) => {
      const { x, z } = window.__viewer.scene.activeCamera.globalPosition;
      const length = Math.hypot(bx - ax, bz - az);
      return ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / length > 2.6; // a meter behind the door
    },
    [before, beyond],
    "the door can't be walked through",
  );
  await sleep(300);
  await walk(false);
  await until((id) => !window.__viewer.isDoorOpen(id), [id], "the door stays open behind someone");
};
const waitFor = async (page, selector, wanted, what) => {
  try {
    await page.waitForFunction((s, w) => document.querySelector(s)?.textContent.includes(w), { timeout: 15000 }, selector, wanted);
  } catch {
    throw new Error(`${what}: "${selector}" says "${await text(page, selector)}", not "${wanted}"`);
  }
};

/** What doesn't fit a phone: a page that is wider, and buttons that are off the screen or too small for a finger. */
const misfits = (page, when, phone = "a phone") =>
  page
    .evaluate(() => {
      const wide = document.documentElement.scrollWidth - innerWidth;
      const buttons = [...document.querySelectorAll(".play button, .play a.button")].filter((button) => button.offsetParent && !button.closest(".stencil"));
      const bad = buttons.filter((button) => {
        const { left, right, top, bottom } = button.getBoundingClientRect();
        return left < 0 || top < 0 || right > innerWidth || bottom > innerHeight || bottom - top < 43.5;
      });
      return [...(wide > 0 ? [`${wide} px too wide`] : []), ...bad.map((button) => `"${button.textContent.trim()}"`)];
    })
    .then((found) => check(!found.length, `on ${phone}, ${when}: ${found.join(", ")} doesn't fit`));

/** Plays a job by standing where it wants you and pressing what it asks. */
async function playJob(page, moves) {
  for (const move of moves) {
    if (move.goal) await waitFor(page, ".play-now", move.goal, "goal");
    if (move.at) await stand(page, move.at, move.look);
    if (move.also) await stand(page, move.also);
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
  log("story: three perfect jobs, on hard");
  await Promise.all(
    Object.entries(PLAYS).map(async ([job, moves]) => {
      const { page, shot, close } = await open(`/play/story/${job}`, { career: { level: "hard", lives: 3, paid: {} } });
      try {
        await loaded(page);
        await shot(`story-${job}-brief`);
        await press(page, "Start walking");
        await playJob(page, moves);
        await page.waitForSelector(".stamp", { timeout: 15000 });
        check((await text(page, ".no-corrections")) === "Not a single correction.", `${job}: corrections in a perfect job: ${await text(page, ".corrections")}`);
        check((await text(page, ".paycheck strong")) === "$3,928", `${job}: it pays ${await text(page, ".paycheck strong")}`);
        await sleep(2500);
        await shot(`story-${job}-result`);
        const { lives, paid } = await careerOf(page);
        check(lives === 3 && paid[job]?.points === 100, `${job}: not remembered (${lives} lives, ${JSON.stringify(paid)})`);
      } catch (error) {
        problems.push(`${job}: ${error.message}`);
        await shot(`story-${job}-stuck`);
      }
      await close();
    }),
  );
}

async function mistakes() {
  await Promise.all([wrong(), storyOnPhone("a phone", 360, 640), storyOnPhone("a phone on its side", 667, 330)]);
}

async function wrong() {
  log("story: the way to a room, and a job with everything wrong");
  const { page, shot, close } = await open("/play/story/the-bigger-bedroom");
  /** Where the dots on the floor lead to, and how many there are; null without any. */
  const way = () =>
    page.evaluate(() => {
      const { trail, scene } = window.__viewer;
      const { x, z } = scene.getMeshByName("trail:end").position;
      return trail.visible ? { x, z, dots: scene.getMeshByName("trail:dots").thinInstanceCount } : null;
    });
  try {
    await loaded(page);
    await press(page, "Medium");
    await waitFor(page, ".play-now", "Bedroom 1", "goal");
    check(!(await way()), "story: the way shows before anybody asks");
    await press(page, "Show the way");
    await page.waitForFunction(() => window.__viewer.trail.visible, { timeout: 5000 });
    const there = await way();
    check(Math.hypot(there.x - 8, there.z - 2) < 0.6 && there.dots > 8, `story: the way to Bedroom 1 is ${JSON.stringify(there)}`);
    await shot("story-way");
    await page.keyboard.press("g");
    await sleep(300);
    check(!(await way()), "story: G doesn't hide the way");
    await playJob(page, [
      { goal: "Bedroom 1", at: [8, 2] },
      { goal: "Bedroom 2", at: [8, 6] },
      { key: "1", reply: "I had them measured" },
      { goal: "living room", at: [3, 2.7] },
      { guess: 11, reply: "It's 7.85 m." },
      { key: "1", reply: "Planks." },
      { press: "Approve it" },
    ]);
    await page.waitForSelector(".stamp.approved", { timeout: 15000 });
    const corrections = await page.$$eval(".corrections li", (items) => items.map((item) => item.textContent));
    const wanted = ["−20 The bedrooms are the same size, 3.85 × 3.85 m each.", "−30 The living room is 7.85 m long, not 11.00 m.", "−50 There's no bathroom and no kitchen."];
    check(corrections.join() === wanted.join(), `story: wrong answers leave these corrections: ${corrections.join(" / ")}`);
    await waitFor(page, ".life-lost", "You lost a life. 3 are left.", "story: 0 points on medium");
    await sleep(2500);
    await shot("story-corrections");
    check(JSON.stringify(await careerOf(page)) === JSON.stringify({ level: "medium", lives: 3, paid: {} }), `story: a failed job leaves ${JSON.stringify(await careerOf(page))}`);

    await press(page, "Walk it again");
    await loaded(page);
    await press(page, "Start walking");
    await playJob(page, PLAYS["the-bigger-bedroom"]);
    await page.waitForSelector(".paycheck", { timeout: 15000 });
    const saved = await careerOf(page);
    check(saved.lives === 3 && saved.paid["the-bigger-bedroom"].points === 100, `story: the second try leaves ${JSON.stringify(saved)}`);
  } catch (error) {
    problems.push(`story, wrong answers: ${error.message}`);
    await shot("story-wrong-stuck");
  }
  await close();
}

async function storyOnPhone(phone, width, height) {
  log(`story: on ${phone}`);
  const name = `story-phone-${width}`;
  const { page, shot, close } = await open("/play/story/monday-nine-oclock", { width, height, phone: true });
  try {
    await loaded(page);
    if (height > width) await misfits(page, "a job to pick a level for", phone); // on its side it scrolls
    await shot(`${name}-brief`);
    await press(page, "Easy");
    await waitFor(page, ".play-now", "Count the seats", "goal");
    await misfits(page, "walking", phone);
    await shot(`${name}-walk`);
    await press(page, "I counted them");
    await page.waitForSelector(".play-answers");
    await misfits(page, "a question", phone);
    await shot(`${name}-question`);
    await press(page, "Four");
    await waitFor(page, ".play-reply", "that's the receptionist's.−15 points", "reply");
    await misfits(page, "the reply", phone);
    await press(page, "Go on");
    await stand(page, [14.1, 8.9]);
    await page.waitForSelector(".ruler input", { timeout: 15000 });
    await misfits(page, "the ruler", phone);
    await shot(`${name}-ruler`);
  } catch (error) {
    problems.push(`story on ${phone}: ${error.message}`);
    await shot(`${name}-stuck`);
  }
  await close();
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
    const door = now.walls[4].openings[0].id;
    const ways = [await wayOf(page, door)];
    const arc = await onArc(page, door);
    for (let i = 0; i < 4; i++) {
      await click(arc, 3); // where the arc was at first: they click again without moving the mouse
      ways.push(await wayOf(page, door));
    }
    check(new Set(ways).size === 4 && ways[4] === ways[0], `creative: clicks into a door's arc open it like this: ${ways.join(", ")}`);
    const [x, z] = await onArc(page, door, 1, 0.8); // on the open leaf
    await drag([x, z], [x, 6 - z], 3);
    check((await wayOf(page, door)) !== ways[0], "creative: a door's leaf can't be pulled through to the other side of the wall");
    await point(await onArc(page, door), 3);
    check((await tag()).includes("open it another way"), `creative: a door's arc says "${await tag()}"`);
    await shot("creative-door");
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

    // The clear floor of the two doors: shown to whoever holds something, and in red where it would stand
    const zones = () => page.evaluate(() => JSON.parse(window.__viewer.zones.shown || "[[]]")[0].map(({ crowded }) => crowded));
    check((await zones()).length === 0, "creative: the doors' clear floor shows although nobody holds anything");
    await page.click('.cut[data-symbol="bed_king"]');
    await point([1.4, 1]);
    check((await tag()) === "The door needs this space.", `creative: a bed in front of the door says "${await tag()}"`);
    const red = await zones();
    check(red.length === 4 && red.includes(true) && red.includes(false), `creative: in red, with a bed in front of a door: ${red}`);
    await shot("creative-door-zones");
    await point([1.4, 1]);
    await page.mouse.down();
    await page.mouse.up();
    await press("Escape");
    check((await plan(page, "true")).furniture.length === 1, "creative: a bed can be put in front of a door");

    const facing = JSON.stringify(now.furniture[0].facing);
    await point([4.9, 1.2]);
    await press("r");
    now = await plan(page, `JSON.stringify(plan.furniture[0].facing) !== ${JSON.stringify(facing)}`, "R doesn't turn the bed");
    await press("Delete");
    now = await plan(page, "plan.furniture.length === 0", "Delete doesn't remove the bed");
    await drag([5.5, 3], [5.5, 2.5], 3);
    now = await plan(page, "Math.abs(plan.walls[4].start[1] - 2.5) < 0.01 && Math.abs(plan.walls[5].start[1] - 2.5) < 0.01", "a moved wall doesn't take the one on it along");
    for (let i = 0; i < 2; i++) {
      await page.keyboard.down("Control");
      await press("z");
      await page.keyboard.up("Control");
    }
    // On a German keyboard, Z lies where Y is on this one, and Ctrl + Y does it all again.
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyY", ctrlKey: true })));
    now = await plan(page, `plan.walls[4].start[1] === 3 && JSON.stringify(plan.furniture[0]?.facing) === ${JSON.stringify(facing)}`, "undo doesn't bring it all back");
    await page.reload({ waitUntil: "domcontentloaded" });
    await loaded(page);
    check(!(await page.$(".starts")), "creative: a reload asks again what to build on");
    check((await page.evaluate(() => window.__viewer.spec.furniture.length)) === 1, "creative: the bed is gone after a reload");

    await page.waitForSelector(".cut");
    await sleep(500);
    await drag([6, 1.2], [8, 1.2], 3);
    now = await plan(page, "plan.walls.some(({ start, end }) => start[0] === 8 && end[0] === 8)", "the outer wall doesn't move");
    await page.mouse.wheel({ deltaY: 400 });
    await (await page.waitForSelector('::-p-xpath(//button[normalize-space(.)="Straighten"])')).click();
    await sleep(600);
    const off = await page.evaluate(() => {
      const { min, max } = window.__viewer.spec.bounds;
      const { left, top, width, height } = document.querySelector("[data-stage]").getBoundingClientRect();
      const [x, y] = window.__viewer.project([(min[0] + max[0]) / 2, (min[2] + max[2]) / 2], max[1]);
      return Math.hypot(x - left - width / 2, y - top - height / 2);
    });
    check(off < 5, `creative: "Straighten" leaves a plan that has grown ${Math.round(off)} px off the middle`);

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

    log("creative: through a door without a key");
    await press("Escape");
    const ahead = await doorAhead(page, door);
    await stand(page, ahead.before, ahead.beyond);
    await goesThrough(page, ahead, (on) => (on ? page.keyboard.down("w") : page.keyboard.up("w")), "creative");
  } catch (error) {
    problems.push(`creative: ${error.message}`);
    await shot("creative-stuck");
  }
  await close();
}

/** A spot in the quarter circle a door goes through: `part` of the way from shut to open, `out` of the way along its leaf. */
const onArc = (page, id, part = 0.5, out = 0.6) =>
  page.evaluate(
    (id, part, out) => {
      const { hinge, rotationY, swing, size } = window.__viewer.spec.openings.find((opening) => opening.id === id).leaf;
      const angle = -(rotationY + swing * part);
      return [hinge[0] + Math.cos(angle) * size[0] * out, hinge[2] + Math.sin(angle) * size[0] * out];
    },
    id,
    part,
    out,
  );
/** Where a door's hinge is, and which way it opens. */
const wayOf = (page, id) =>
  page.evaluate((id) => {
    const { hinge, swing } = window.__viewer.spec.openings.find((opening) => opening.id === id).leaf;
    return `${hinge[0].toFixed(1)} ${hinge[2].toFixed(1)} ${swing > 0 ? "+" : "-"}`;
  }, id);

async function career() {
  await Promise.all([paidWork(), lastLife(), paidWorkOnPhone()]);
}

/** What stands in the wish list: "−45" for what is missing or not checked yet, "Done" for what is there. */
const wishes = (page) => page.$$eval(".wishes li", (items) => items.map((item) => item.querySelector("svg")?.getAttribute("aria-label") ?? item.querySelector(".wish-points").textContent).join(" "));

async function paidWork() {
  log("career: a client's plan, handed in empty and then drawn");
  const { page, shot, close } = await open("/play/creative?for=a-place-to-brush-your-teeth", { width: 1100, height: 760 });
  const put = async (spot, height = 0) => {
    const [x, y] = await pixel(page, spot, height);
    await page.mouse.move(x, y, { steps: 3 });
    await sleep(150);
    await page.mouse.click(x, y);
    await sleep(100);
  };
  const tab = async (name) => (await page.waitForSelector(`::-p-xpath(//button[@role="tab"][.="${name}"])`)).click();
  const take = (symbol) => page.click(`.cut[data-symbol="${symbol}"]`);
  try {
    await press(page, "Medium");
    await loaded(page);
    await page.waitForSelector(".cut");
    check((await wishes(page)) === "−45 −45 −15 −10 −5 −20 −10", `career: the list says ${await wishes(page)}`);
    await press(page, "Hand it in");
    await waitFor(page, ".life-lost", "You lost a life. 3 are left.", "career: an empty flat");
    await page.waitForSelector(".stamp.returned");
    await shot("career-sent-back");
    await press(page, "Back to the drawing board");
    check((await wishes(page)) === "−45 −45 −15 Done −5 Done Done", `career: after the check the list says ${await wishes(page)}`);
    await sleep(500);

    await take("wall");
    for (const corner of [[3.5, 0], [3.5, 2.25], [6, 2.25]]) await put(corner, 3);
    await page.keyboard.press("Escape");
    await take("door");
    await put([3.5, 1.2], 3);
    await tab("Bathroom");
    for (const [symbol, spot] of [["shower", [5.5, 1.7]], ["toilet", [4.9, 0.4]], ["bathroom_sink", [4.2, 0.3]]]) {
      await take(symbol);
      await put(spot);
    }
    await tab("Kitchen");
    for (const [symbol, spot] of [["kitchen_fridge", [0.5, 7.5]], ["kitchen_sink", [0.4, 6.85]], ["kitchen_cabinet", [0.4, 6.2]], ["kitchen_cabinet", [0.4, 5.6]]]) {
      await take(symbol);
      await put(spot);
    }
    await page.waitForFunction(
      () => JSON.parse(localStorage.getItem("walkitecture.build.a-place-to-brush-your-teeth"))?.plan.furniture.length === 7,
      { timeout: 8000 },
    );
    await shot("career-drawn");
    await press(page, "Hand it in");
    await page.waitForSelector(".stamp.approved", { timeout: 8000 });
    check((await text(page, ".score strong")) === "80", `career: a bathroom and a kitchen, but no bed and no sofa, is worth ${await text(page, ".score strong")} points`);
    check((await text(page, ".paycheck strong")) === "$3,892", `career: it pays ${await text(page, ".paycheck strong")}`);
    await sleep(1500);
    await shot("career-paid");
    const saved = JSON.stringify(await careerOf(page));
    check(saved === JSON.stringify({ level: "medium", lives: 3, paid: { "a-place-to-brush-your-teeth": { dollars: 3892, points: 80, stamp: "approved" } } }), `career: remembered as ${saved}`);
    check(await page.evaluate(() => !localStorage.getItem("walkitecture.build")), "career: paid work takes the place of the person's own plan");

    await press(page, "Keep drawing");
    await press(page, "Hand it in");
    await waitFor(page, ".job-text", "You were paid for this one before", "career: handed in once more");
    check(JSON.stringify(await careerOf(page)) === saved, "career: a job is paid twice");
  } catch (error) {
    problems.push(`career: ${error.message}`);
    await shot("career-stuck");
  }
  await close();
}

async function lastLife() {
  log("career: the last life");
  const { page, shot, close } = await open("/play/creative?for=coffee-by-nine", { career: { level: "hard", lives: 1, paid: { "monday-nine-oclock": PAID } } });
  try {
    await waitFor(page, ".stakes-lives", "Your last life", "career: the brief");
    await press(page, "Start drawing");
    await press(page, "Hand it in");
    await waitFor(page, ".life-lost", "That was your last life. This career ends with $3,928.", "career: no lives left");
    check(!(await page.$(".job-sheet .primary")), "career: it goes on without lives");
    await sleep(600);
    await shot("career-over");
    await press(page, "Easy");
    await page.waitForSelector(".wishes", { timeout: 8000 });
    check(JSON.stringify(await careerOf(page)) === JSON.stringify({ level: "easy", lives: 5, paid: {} }), `career: a new one begins with ${JSON.stringify(await careerOf(page))}`);
  } catch (error) {
    problems.push(`career, last life: ${error.message}`);
    await shot("career-over-stuck");
  }
  await close();
}

async function paidWorkOnPhone() {
  log("career: on a phone");
  const { page, shot, close } = await open("/play/creative?for=a-little-house-for-pilar", { width: 360, height: 640, phone: true });
  try {
    await page.waitForSelector(".level:not(:disabled)", { timeout: 30000 });
    await misfits(page, "paid work to pick a level for");
    await shot("career-phone-brief");
    await press(page, "Hard");
    await page.waitForSelector(".cut", { timeout: 15000 });
    await misfits(page, "drawing for a client");
    await press(page, "Wish list");
    await misfits(page, "the wish list");
    await shot("career-phone-list");
    await press(page, "Hand it in");
    await waitFor(page, ".life-lost", "2 are left", "career: four walls");
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "career: the sheet is wider than a phone");
    await sleep(1500);
    await shot("career-phone-sent-back");
  } catch (error) {
    problems.push(`career on a phone: ${error.message}`);
    await shot("career-phone-stuck");
  }
  await close();
}

/** The same with a finger, on a phone. */
async function fingers() {
  log("creative: with a finger");
  const { page, shot, close } = await open("/play/creative?from=cabin", { width: 390, height: 780, phone: true });
  const tap = async (spot, height = 0) => page.touchscreen.tap(...(await pixel(page, spot, height)));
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
    const door = await page.evaluate(() => window.__viewer.spec.openings.find(({ leaf }) => leaf).id);
    const was = await wayOf(page, door);
    await tap(await onArc(page, door), 3);
    await sleep(200);
    check((await wayOf(page, door)) !== was, "creative: a tap on a door's arc doesn't open it another way");
    const lying = await page.evaluate(() => Math.abs(window.__viewer.cameras.turned + Math.PI / 2) < 0.01);
    check(lying, "creative: a wide plan isn't turned on its side on an upright phone");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(wide <= 0, `creative: the page is ${wide} px wider than a phone`);

    await press(page, "Walk through it");
    await page.waitForFunction(() => window.__viewer.cameras.mode === "first-person", { timeout: 8000 });
    await sleep(600);
    const ahead = await doorAhead(page);
    await stand(page, ahead.before, ahead.beyond);
    const walk = async (on) => {
      if (!on) return page.touchscreen.touchEnd();
      await page.touchscreen.touchStart(80, 560); // beside the button that opens the door
      for (let up = 30; up <= 150; up += 30) await page.touchscreen.touchMove(80, 560 - up);
    };
    await goesThrough(page, ahead, walk, "creative with a finger");
  } catch (error) {
    problems.push(`creative with a finger: ${error.message}`);
    await shot("creative-phone-stuck");
  }
  await close();
  await onItsSide();
}

/** Creative mode on a small phone that lies on its side: the template stands beside the plan. */
async function onItsSide() {
  const { page, shot, close } = await open("/play/creative?from=cabin", { width: 568, height: 320, phone: true });
  try {
    await loaded(page);
    await page.waitForSelector(".cut");
    await sleep(600);
    await shot("creative-phone-side");
    const [stage, template] = await page.evaluate(() => ["[data-stage]", ".stencil"].map((part) => document.querySelector(part).getBoundingClientRect().toJSON()));
    check(stage.width > 250 && stage.height > 120 && stage.right <= template.left, `creative on its side: the plan has ${Math.round(stage.width)} × ${Math.round(stage.height)} px, up to ${Math.round(stage.right - template.left)} px of them behind the template`);
    await page.touchscreen.touchStart(template.left + 60, 260); // on a symbol
    for (let up = 30; up <= 150; up += 30) await page.touchscreen.touchMove(template.left + 60, 260 - up);
    await page.touchscreen.touchEnd();
    await sleep(300);
    check(await page.evaluate(() => document.querySelector(".stencil-cuts").scrollTop > 50), "creative on its side: a finger doesn't scroll the template");
    const before = await plan(page, "plan.furniture.length > 20", "the cabin isn't furnished");
    await (await page.waitForSelector('::-p-xpath(//button[contains(@class,"cut")][contains(.,"Armchair")])')).tap();
    await sleep(300);
    await page.touchscreen.tap(...(await pixel(page, [2.9, 0.9], 0)));
    await plan(page, `plan.furniture.length === ${before.furniture.length + 1}`, "a tap doesn't put it down on a phone on its side");
    await press(page, "Materials");
    const end = await page.evaluate(() => {
      const panel = document.querySelector(".materials");
      panel.scrollTop = panel.scrollHeight;
      return innerHeight - Math.max(...[...panel.querySelectorAll("input, select")].map((one) => one.getBoundingClientRect().bottom));
    });
    check(end >= 0, `creative on its side: the last of the materials ends ${-end} px below the screen`);
  } catch (error) {
    problems.push(`creative on its side: ${error.message}`);
    await shot("creative-phone-side-stuck");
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
    await waitFor(page, ".demo-caption", "Office", "demo: the next drawing");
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
      const [[x, y], [dx, dy]] = [middle(".mode-walker .walker-dot"), middle(`[data-to="${m}"] .mode-gap`)];
      return Math.hypot(dx - x, dy - y);
    }, mode);
  try {
    await page.waitForSelector(".mode-walker");
    await shot("modes");
    const pays = await page.$$eval(".job-pay", (pays) => pays.map((pay) => pay.textContent).join(" "));
    check(pays === "$3,928 $3,928 $3,928 $3,892 $3,452 $5,192", `modes: the jobs pay ${pays}`);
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
    await page.mouse.click(room.x + room.width / 2, room.y + room.height / 2);
    await page.waitForFunction(() => location.pathname === "/play/story/the-bigger-bedroom", { timeout: 15000 });
    await loaded(page);
    await page.evaluate((paid) => localStorage.setItem("walkitecture.career", JSON.stringify({ level: "medium", lives: 2, paid: { "monday-nine-oclock": paid } })), PAID);
    await (await page.waitForSelector('::-p-xpath(//a[.="Back"])', { timeout: 30000 })).evaluate((link) => link.click());
    await page.waitForSelector(".mode-walker", { timeout: 15000 });
    check((await awayFrom("story")) < 60, "modes: whoever leaves story mode doesn't come out of its door");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".jobs .stamp.returned", { timeout: 15000 });
    const block = async () => (await page.$$eval(".career-block dd", (cells) => cells.map((cell) => cell.querySelector("svg")?.getAttribute("aria-label") ?? cell.textContent))).join(", ");
    check((await block()) === "Medium, 2 of 4 lives, 1 of 6, $3,928", `modes: the career is "${await block()}"`);
    await press(page, "Start over");
    await press(page, "Go on with this career");
    check(!(await page.$(".career .level")), "modes: starting over can't be called off");
    await press(page, "Start over");
    await press(page, "Hard");
    await page.waitForFunction(() => !document.querySelector(".career .level"), { timeout: 5000 });
    check((await block()) === "Hard, 3 of 3 lives, 0 of 6, $0" && !(await page.$(".jobs .stamp")), `modes: after starting over the career is "${await block()}"`);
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

  log("modes: a page whose files don't arrive");
  const lost = await open("/play");
  try {
    let gone = true;
    await lost.page.setRequestInterception(true);
    lost.page.on("request", (request) => (gone && request.url().includes("CreativePage") ? request.abort() : request.continue()));
    await (await lost.page.waitForSelector('[data-mode="creative"] .mode-go')).click();
    await waitFor(lost.page, ".loading", "Trying again", "modes: a page without its files");
    await lost.page.goBack();
    await lost.page.waitForSelector(".mode-walker", { timeout: 15000 });
    await lost.page.evaluate(() => (window.stayed = true));
    await sleep(2500);
    check(await lost.page.evaluate(() => window.stayed), "modes: a page that isn't there any more was loaded again");
    // As after several times in a row, when it's up to the visitor.
    await lost.page.evaluate(() => sessionStorage.setItem("walkitecture.loaded-again", JSON.stringify({ times: 5, at: Date.now() })));
    await lost.page.goForward();
    await waitFor(lost.page, ".loading", "This page didn't load.", "modes: back at the page without its files");
    await lost.shot("modes-lost");
    gone = false;
    await press(lost.page, "Load it again");
    await waitFor(lost.page, "#starts-title", "What do you want to build on?", "modes: loaded again");
  } catch (error) {
    problems.push(`modes, a page without its files: ${error.message}`);
    await lost.shot("modes-lost-stuck");
  }
  await lost.close();
}

async function headset() {
  await Promise.all([storyInHeadset(), othersInHeadset(), doorsInHeadset(), handedOver()]);
  await storyWithKeys(); // on its own: with more views at once, a slow computer draws too few frames to walk
}

const WORN = { width: 760, height: 420, headset: true };
/** Presses the button and waits for the headset's view, and until both hands have their laser. The emulator's own picture covers the page after that. */
const enterVr = async (page) => {
  await press(page, "Enter VR");
  await page.waitForFunction(() => !!window.__viewer.xr.current, { timeout: 30000 });
  await page.waitForFunction(
    () => {
      const { controllers } = window.__viewer.xr.helper.input;
      return controllers.length === 2 && controllers.every(({ motionController }) => motionController);
    },
    { timeout: 20000 },
  );
};
/** Pushes the left stick forward, or lets go of it. */
const pushStick = (page, on) => page.evaluate((v) => window.__xrDevice.controllers.left.updateAxes("thumbstick", 0, v), on ? -1 : 0);
/** Walks with the left stick, which also puts the card with the controls away: for some seconds, or until `meters` are behind
 * one. A slow computer draws few pictures a second, and one only walks a little with each. */
const walkInVr = async (page, seconds, meters = Infinity) => {
  const head = () => page.evaluate(() => window.__viewer.xr.camera.position.asArray());
  const before = await head();
  await pushStick(page, true);
  let walked = 0;
  for (const end = Date.now() + seconds * 1000; walked < meters && Date.now() < end; await sleep(100)) {
    const now = await head();
    walked = Math.hypot(now[0] - before[0], now[2] - before[2]);
  }
  await pushStick(page, false);
  return walked;
};

async function storyInHeadset() {
  log("headset: a job played on the board");
  const { page, shot, close } = await open("/play/story/the-bigger-bedroom", WORN);
  const board = () =>
    page.evaluate(() => {
      const showing = window.__viewer.xr.boardShowing;
      return showing && { ...showing.board, targets: showing.targets.map((target) => target.asArray()) };
    });
  const says = async (title) => {
    try {
      await page.waitForFunction((title) => window.__viewer.xr.boardShowing?.board.title.includes(title), { timeout: 15000 }, title);
    } catch {
      throw new Error(`the board says "${(await board())?.title}", not "${title}"`);
    }
    return board();
  };
  /** Points at an answer and pulls the trigger. */
  const pick = async (title, answer) => {
    const { choices, targets } = await says(title);
    const place = choices.findIndex((choice) => choice.startsWith(answer));
    if (place < 0) throw new Error(`the board offers "${choices}", not "${answer}"`);
    await pullTrigger(page, targets[place]);
  };
  const standInVr = (x, z) =>
    page.evaluate(
      (x, z) => {
        const { position } = window.__viewer.xr.camera;
        [position.x, position.z] = [x, z];
      },
      x,
      z,
    );
  try {
    await loaded(page);
    await enterVr(page);
    await sleep(500);
    check(!(await board()), "headset: the job covers the card with the controls");
    await walkInVr(page, 1.2);
    await says("The bigger bedroom");
    await shot("headset-story-brief");
    await pick("The bigger bedroom", "Medium");
    check(!(await says("Walk into Bedroom 1")).choices, "headset: a walk has answers");
    await page.waitForFunction(() => window.__viewer.trail.visible, { timeout: 5000 }).catch(() => problems.push("headset: no dots on the floor, although there is no map"));
    await standInVr(8, 2);
    await says("Walk into Bedroom 2");
    await standInVr(8, 6);
    await says("Who got the bigger bedroom?");
    await shot("headset-story-question");
    await pick("Who got the bigger bedroom?", "Kit did");
    await pick("Ines", "Go on");
    await says("Walk into the living room");
    await standInVr(3, 2.7);
    await pick("How long is the living room?", "7.85 m");
    await pick("Ines", "Go on");
    await pick("What goes on the floor?", "Tiles");
    check((await page.evaluate(() => window.__viewer.finishes.floor)) === "tiles", "headset: the floor they pick doesn't show");
    await pick("Ines", "Go on");
    await pick("Does this plan go to the builder?", "Send it back");
    await pick("What's wrong with it?", "There's no bathroom");
    const { lines } = await says("Sent back");
    check(lines.includes("80 of 100 points. You earned $3,928."), `headset: the end of the job says "${lines.join(" / ")}"`);
    await page.evaluate(() => window.__viewer.xr.exit());
    await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
    const corrections = await page.$$eval(".corrections li", (items) => items.map((item) => item.textContent));
    check(corrections.length === 1 && corrections[0].startsWith("−20 The bedrooms are the same size"), `headset: the plan has these corrections: ${corrections.join(" / ")}`);
    check((await careerOf(page)).paid["the-bigger-bedroom"].points === 80, "headset: the job isn't paid");
  } catch (error) {
    problems.push(`story in a headset: ${error.message}`);
    await shot("headset-story-stuck");
  }
  await close();
}

/** As in the PICO Emulator: nobody holds a controller, so the digits answer. */
async function storyWithKeys() {
  log("headset: a job played with a keyboard only");
  const { page, shot, close } = await open("/play/story/monday-nine-oclock", { ...WORN, career: { level: "easy", lives: 5, paid: {} } });
  const title = () => page.evaluate(() => window.__viewer.xr.boardShowing?.board.title ?? null);
  const says = (wanted) =>
    page
      .waitForFunction((wanted) => window.__viewer.xr.boardShowing?.board.title.includes(wanted), { timeout: 12000 }, wanted)
      .catch(async () => {
        throw new Error(`the board says "${await title()}", not "${wanted}"`);
      });
  const stand = async (x, z) => {
    await page.evaluate((x, z) => Object.assign(window.__viewer.xr.camera.position, { x, z }), x, z);
    await frames(page, 4);
  };
  const answer = async (key) => {
    await page.keyboard.press(key);
    await frames(page, 4);
  };
  try {
    await loaded(page);
    // A second click while the headset is still starting.
    await page.waitForSelector('::-p-xpath(//button[normalize-space(.)="Enter VR"])', { timeout: 15000 }).then((button) =>
      button.evaluate((element) => {
        element.click();
        element.click();
      }),
    );
    await page.waitForFunction(() => !!window.__viewer.xr.current, { timeout: 30000 });
    await sleep(500);
    const refused = await text(page, ".xr-error");
    check(!refused, `headset: after a double click on "Enter VR" the page says "${refused}"`);
    await letGo(page);
    await page.waitForFunction(() => window.__viewer.xr.keysOnly, { timeout: 10000 });
    await page.keyboard.down("w"); // the card with the controls goes away
    await page.waitForFunction(() => !window.__viewer.xr.card.showing, { timeout: 16000 });
    await page.keyboard.up("w");
    await says("Monday, nine o'clock");
    await shot("headset-keys-brief");
    await answer("1");
    await says("Count the seats");
    await answer("1");
    await says("How many people can sit down");
    await answer("2");
    await says("Ines");
    await answer("1");
    await says("Walk to Call center 2");
    await stand(14.1, 8.9);
    await says("How long is this room?");
    await answer("1");
    await says("Ines");
    await answer("1");
    await says("Find the way into the kitchen");
    await stand(9, 6.6);
    // "Keep looking" from every spot there is: the question still comes back.
    for (const [x, z] of [[9.5, 3], [12.4, 6.6], [14.2, 4.9], [7, 5]]) {
      await stand(x, z);
      await says("Did you find a way in?");
      await answer("2");
      check((await title()) === null, `headset: after "Keep looking" the board says "${await title()}"`);
    }
    await stand(14.1, 8.9);
    await says("Did you find a way in?");
    await shot("headset-keys-search");
    await answer("1");
    await says("Ines");
    await answer("1");
    await says("Get out of the building");
    await stand(18, 3.7);
    await says("Ines");
    await answer("1");
    await says("Does this plan go to the builder?");
    await answer("2");
    await says("What's wrong with it?");
    await answer("3");
    await says("Sent back");
  } catch (error) {
    problems.push(`story with a keyboard in a headset: ${error.message}`);
    await shot("headset-keys-stuck");
  }
  await close();
}

async function othersInHeadset() {
  for (const [name, path, ready, picture] of [
    ["a tour in mid-air", "/play/demo/cabin", '.demo[data-phase="tour"]', "headset-demo"],
    ["a plan seen from above", "/play/creative?from=cabin", ".cut", "headset-creative"],
  ]) {
    log(`headset: entered from ${name}`);
    const { page, shot, close } = await open(path, WORN);
    try {
      await loaded(page);
      await page.waitForSelector(ready, { timeout: 45000 });
      await sleep(2000);
      await enterVr(page);
      await sleep(1500);
      const height = await page.evaluate(() => window.__viewer.xr.camera.position.y);
      check(height > 1.3 && height < 1.9, `headset, entered from ${name}: the head is at ${height} m`);
      const walked = await walkInVr(page, 12, 0.5);
      check(walked >= 0.5, `headset, entered from ${name}: the stick doesn't walk (${walked} m)`);
      await shot(picture);
      if (path.includes("creative")) {
        const ahead = await doorAhead(page);
        await page.evaluate(([x, z]) => Object.assign(window.__viewer.xr.camera.position, { x, z }), ahead.before);
        await lookAt(page, [ahead.beyond[0], height, ahead.beyond[1]]);
        await goesThrough(page, ahead, (on) => pushStick(page, on), "headset");
      }
      await page.evaluate(() => window.__viewer.xr.exit());
      await page.waitForFunction(() => !window.__viewer.xr.current, { timeout: 10000 });
    } catch (error) {
      problems.push(`headset, entered from ${name}: ${error.message}`);
      await shot("headset-stuck");
    }
    await close();
  }
}

/** Creative mode as a model on the table. */
/** PICO's app shows the site in a panel, and opens the same page in PICO Browser for VR: that has a storage of its own. */
async function handedOver() {
  log("headset: a plan goes along from the app's panel to PICO Browser");
  const [panel, headset] = await Promise.all([open("/play/creative?from=cabin", { width: 1280, height: 720 }), open("/play/creative?from=empty-room", WORN)]);
  try {
    await Promise.all([loaded(panel.page), loaded(headset.page)]);
    await panel.page.waitForSelector(".cut");
    await sleep(500);
    const door = await panel.page.evaluate(() => window.__viewer.spec.openings.find(({ leaf }) => leaf).id);
    const before = await wayOf(panel.page, door);
    const [x, y] = await pixel(panel.page, await onArc(panel.page, door), 3);
    await panel.page.mouse.move(x, y, { steps: 3 });
    await sleep(150);
    await panel.page.mouse.click(x, y);
    await sleep(150);
    const way = await wayOf(panel.page, door);
    check(way !== before, `headset: a click on ${door} in the panel changes nothing`);
    await panel.shot("headset-panel");

    const address = await panel.page.evaluate(() => window.addressForHeadset());
    await headset.page.goto(`${base}/play`);
    await headset.page.goto(address, { waitUntil: "domcontentloaded" });
    await loaded(headset.page);
    check((await wayOf(headset.page, door)) === way, `headset: ${door} opens like this in the panel: ${way}, and like this in PICO Browser: ${await wayOf(headset.page, door)}`);
    check(await headset.page.evaluate(() => location.pathname + location.search + location.hash === "/play/creative"), "headset: the plan stays in the address, and a reload would bring it back as it was");
    await press(headset.page, "Undo");
    await headset.page.waitForFunction(() => !window.__viewer.spec.furniture.length, { timeout: 10000 }).catch(() => problems.push("headset: undo doesn't go back to the plan that was in PICO Browser"));

    // Once more, with this page still open there: the browser changes the address only, and loads nothing.
    await headset.page.evaluate((to) => {
      window.stillOpen = true;
      location.href = to;
    }, address);
    await headset.page.waitForFunction(() => window.__viewer.spec.furniture.length && !location.hash, { timeout: 10000 }).catch(() => problems.push("headset: the plan doesn't arrive in a page that is open already"));
    check(await headset.page.evaluate(() => window.stillOpen), "headset: the page was loaded again, so this didn't test an open one");
  } catch (error) {
    problems.push(`a plan for the headset: ${error.message}`);
    await headset.shot("headset-handed-over-stuck");
  }
  await Promise.all([panel.close(), headset.close()]);
}
async function doorsInHeadset() {
  log("headset: a door on the model opens another way");
  const { page, shot, close } = await open("/play/creative?from=cabin", WORN);
  try {
    await loaded(page);
    await page.waitForSelector(".cut");
    await enterVr(page);
    await page.keyboard.press("t");
    await page.waitForFunction(() => window.__viewer.xr.current?.tabletop, { timeout: 10000 });
    await sleep(500);
    const drawn = await page.evaluate(() => window.__viewer.scene.meshes.some((mesh) => mesh.name.startsWith("swings") && mesh.isEnabled() && mesh.isVisible));
    check(drawn, "headset: the model doesn't show how the doors swing");
    await shot("headset-model");
    const doors = await page.evaluate(() => window.__viewer.spec.openings.filter(({ leaf }) => leaf).map(({ id }) => id));
    /** Pulls the trigger on a door four times, and says which ways it opened. */
    const waysOf = async (door, spotOf) => {
      const ways = [await wayOf(page, door)];
      for (let i = 0; i < 4; i++) {
        await pullTrigger(page, await spotOf(door));
        await sleep(150);
        ways.push(await wayOf(page, door));
      }
      return ways;
    };
    const leaf = (door) =>
      page.evaluate((id) => {
        const { hinge, rotationY, size } = window.__viewer.spec.openings.find((opening) => opening.id === id).leaf;
        return [hinge[0] + (Math.cos(rotationY) * size[0]) / 2, 1.6, hinge[2] - (Math.sin(rotationY) * size[0]) / 2];
      }, door);
    const lit = () => page.evaluate(() => window.__viewer.swings.marked);
    for (const door of doors) {
      const ways = await waysOf(door, leaf);
      check(new Set(ways).size === 4 && ways[4] === ways[0], `headset: pointed at in the model, ${door} opens like this: ${ways.join(", ")}`);
      check((await lit()) === door, `headset: pointed at ${door} in the model, but ${await lit()} lights up`);
    }
    await shot("headset-model-doors");
    // The same on what is drawn on the floor. From where they stand, no wall is in front of this one.
    const arcs = await waysOf(doors[1], async (door) => {
      const [x, z] = await onArc(page, door);
      return [x, 0, z];
    });
    check(new Set(arcs).size > 1, `headset: pointed at its arc in the model, ${doors[1]} opens like this: ${arcs.join(", ")}`);
    const tops = () => page.evaluate(() => Math.max(...window.__viewer.scene.meshes.filter(({ metadata }) => metadata?.kind === "wall").map((mesh) => mesh.getBoundingInfo().boundingBox.maximumWorld.y)));
    const cut = await tops();
    await page.keyboard.press("t");
    await page.waitForFunction(() => window.__viewer.xr.current && !window.__viewer.xr.current.tabletop, { timeout: 10000 });
    await sleep(300);
    check(cut < 1.2 && (await tops()) > 2, `headset: the walls are ${cut} m high in the model and ${await tops()} m at life size`);

    log("headset: the same with a keyboard only, as in the PICO Emulator");
    await letGo(page);
    await page.keyboard.press("t");
    await page.waitForFunction(() => window.__viewer.xr.current?.tabletop && window.__viewer.xr.card.showing, { timeout: 10000 });
    const card = await page.evaluate(() => window.__viewer.xr.card.showing);
    check(card.controls.some(([key, does]) => key === "E" && does === "open a door another way"), `headset: without controllers, the card says ${JSON.stringify(card)}`);
    for (const door of doors) {
      const ways = [await wayOf(page, door)];
      for (let i = 0; i < 4; i++) {
        await lookAt(page, await leaf(door));
        if (!i) check((await lit()) === door, `headset: looked at ${door} in the model, but ${await lit()} lights up`);
        await page.keyboard.press("e");
        ways.push(await wayOf(page, door));
      }
      check(new Set(ways).size === 4 && ways[4] === ways[0], `headset: with E in the model, ${door} opens like this: ${ways.join(", ")}`);
    }
    await shot("headset-model-keys");
  } catch (error) {
    problems.push(`doors in a headset: ${error.message}`);
    await shot("headset-doors-stuck");
  }
  await close();
}

const PARTS = { story, mistakes, career, creative, fingers, demo, modes, headset };
const started = Date.now();
await Promise.all(Object.entries(PARTS).filter(([name]) => !only || name === only).map(([, part]) => part()));
await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `  ✗ ${p}`).join("\n")}`);
  process.exit(1);
}
log(`all good (${Math.round((Date.now() - started) / 1000)} s)`);
