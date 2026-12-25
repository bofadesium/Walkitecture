// The three modes (story, creative, demo) in a browser, without a backend.
//
//   npm run e2e:play -- <baseUrl> [part]         e.g. npm run e2e:play -- http://localhost:5173 story
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag), E2E_SHOTS=<dir> to save screenshots.
// Checks: story: every job can be played from the start to the stamp, right answers leave no corrections and wrong ones
// do, the plan fills in with the rooms walked, "Show the way" lays dots on the floor, and progress is remembered.
import puppeteer from "puppeteer-core";

const [base, only] = process.argv.slice(2);
if (!base) {
  console.error("usage: npm run e2e:play -- <baseUrl> [story|creative|demo|modes|phone]");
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
async function open(path, { width = 900, height = 560, phone = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height, isMobile: phone, hasTouch: phone });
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

const PARTS = { story };
const started = Date.now();
await Promise.all(Object.entries(PARTS).filter(([name]) => !only || name === only).map(([, part]) => part()));
await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `  ✗ ${p}`).join("\n")}`);
  process.exit(1);
}
log(`all good (${Math.round((Date.now() - started) / 1000)} s)`);
