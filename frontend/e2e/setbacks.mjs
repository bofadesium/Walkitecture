// What becomes of someone's login, plans and career when something goes wrong. No backend needed: the server's answers are made
// up here, the bad ones too.
//
//   npm run e2e:setbacks -- <baseUrl>            e.g. npm run e2e:setbacks -- http://localhost:5173
//
// Env: CHROME_PATH (default: macOS Google Chrome), CHROME_ARGS (one extra flag).
// Checks: a login survives a server or a tunnel that doesn't answer for a moment, and ends when the server says so; pages whose own
// scripts, styles or pictures are refused come after all; a plan's page goes on asking, too, and so does the 3D view for its
// furniture, doors and pictures; the list of plans takes a message back once it loads again, and draws its plans; nobody gets to
// read a proxy's own error page; whoever leaves during an upload isn't called back, and a file can be dropped anywhere on the page;
// a slider goes back when a change isn't possible; a plan that is being drawn keeps a change made right before leaving; Undo also
// shows what another tab has changed; two tabs share one career.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("usage: npm run e2e:setbacks -- <baseUrl>");
  process.exit(2);
}
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const log = (...a) => console.log("•", ...a);
const problems = [];
const check = (ok, message) => {
  if (!ok) problems.push(message);
};

const sample = (name) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.scene.json`, import.meta.url)));
const scene = sample("demo-apartment");
const plan = {
  id: "p1", filename: "demo-apartment.dwg", status: "parsed", sourceFormat: "dwg", fileSize: 1000, createdAt: "2026-01-01T00:00:00Z",
  hasModel: true, stage: null, error: null, parseWarnings: [], report: null,
};
const working = { ...plan, status: "processing", stage: "furniture", hasModel: false };
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const error = (status, code, message) => json({ error: { code, message, problems: [] } }, status);
/** What Cloudflare shows while the server behind it is starting again. */
const PROXY = { status: 502, contentType: "text/html", body: "<!DOCTYPE html><html><head><title>502 Bad gateway</title></head></html>" };
/** What a Cloudflare tunnel says beyond 200 requests at a time, those of all visitors together. */
const BUSY = { status: 429, contentType: "text/html", body: "<!DOCTYPE html><html><head><title>429 Too Many Requests</title></head></html>" };
const OFFLINE = "offline";
/** An answer that takes that many milliseconds. */
const later = (answer, after) => ({ ...answer, after });
/** The server answers itself. */
const ITSELF = "itself";
/** The models and pictures of the 3D view, and the pictures of the front page. */
const FILES = /^\/(furniture|building|outdoors|landing)\//;
/** The script and styles that every page begins with, and the script of creative mode: on a built site and on a development server. */
const SCRIPTS = /^\/(assets\/(index|CreativePage)-|src\/(main|play\/creative\/CreativePage)\.tsx)/;
const ME = json({ id: "u1", username: "e2e" });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", ...(process.env.CHROME_ARGS ? [process.env.CHROME_ARGS] : [])],
});

/**
 * Opens a page. `answers`: by path, what the server says the first time, the second time …; the last one stays. `files` and `scripts`:
 * to each of FILES and SCRIPTS. On a development server, React asks for everything twice at first.
 */
async function open(context, path, answers = {}) {
  const page = await context.newPage();
  await page.setViewport({ width: 1100, height: 720 });
  page.on("pageerror", (e) => problems.push(`${path}: ${e?.message ?? e}`));
  await page.evaluateOnNewDocument((signedIn) => {
    localStorage.setItem("walkitecture.e2e", "1");
    localStorage.setItem("walkitecture.units", "metric");
    if (signedIn && !sessionStorage.getItem("began")) localStorage.setItem("walkitecture.token", "e2e");
    sessionStorage.setItem("began", "1");
  }, !!answers["/api/auth/me"]);
  const asked = {};
  const all = { "/api/health": [json({ status: "ok", interpreter: "rules" })], ...answers };
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const at = new URL(request.url()).pathname;
    const said = all[at] ?? (FILES.test(at) ? answers.files : SCRIPTS.test(at) ? answers.scripts : undefined);
    if (!said) return void request.continue();
    const answer = said[Math.min(asked[at] ?? 0, said.length - 1)];
    asked[at] = (asked[at] ?? 0) + 1;
    if (answer === ITSELF) return void request.continue();
    setTimeout(() => void (answer === OFFLINE ? request.abort("internetdisconnected") : request.respond(answer)), answer.after ?? 0);
  });
  await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

const says = (page, words, timeout = 12_000) => page.waitForFunction((words) => document.body.innerText.includes(words), { timeout }, words);
const token = (page) => page.evaluate(() => localStorage.getItem("walkitecture.token"));
const TESTS = {
  "a login survives a server that is starting again": async (context) => {
    const page = await open(context, "/plans", { "/api/auth/me": [OFFLINE, BUSY, PROXY, ME], "/api/plans": [json([plan])] });
    await says(page, "demo-apartment", 20_000);
    check((await token(page)) === "e2e", "the login is gone");
  },

  "a login ends when the server says so": async (context) => {
    const page = await open(context, "/plans", { "/api/auth/me": [error(401, "invalid_token", "Please log in again.")] });
    await page.waitForFunction(() => location.pathname === "/login", { timeout: 8000 });
    check((await token(page)) === null, "the login that ended is still there");
  },

  "a page whose first script, styles and pictures are refused at first comes after all": async (context) => {
    const page = await open(context, "/", { scripts: [BUSY, PROXY, ITSELF], files: [BUSY, OFFLINE, ITSELF] });
    await says(page, "The server isn't answering. Trying again");
    await says(page, "Don't just see the floor plan");
    const missing = () => {
      const pictures = [...document.querySelectorAll("img")].filter(({ loading }) => loading !== "lazy");
      const bare = getComputedStyle(document.body).backgroundColor === "rgba(0, 0, 0, 0)" ? ["the styles"] : [];
      return [...bare, ...(pictures.length ? [] : ["all pictures"]), ...pictures.filter(({ naturalWidth }) => !naturalWidth).map(({ src }) => src)];
    };
    await page.waitForFunction(`!(${missing})().length`, { timeout: 15_000 }).catch(() => undefined);
    const still = await page.evaluate(missing);
    check(!still.length, `the front page still misses ${still.join(", ")}`);
  },

  "a page of its own that is refused at first comes after all": async (context) => {
    const page = await open(context, "/play/creative", { scripts: [BUSY, PROXY, ITSELF] });
    await says(page, "What do you want to build on?", 30_000);
  },

  "the page of a plan that is being built goes on asking": async (context) => {
    const page = await open(context, "/plans/p1", {
      "/api/auth/me": [ME],
      "/api/plans/p1": [BUSY, BUSY, json(working), json(working), PROXY, OFFLINE, json(plan)],
      "/api/plans/p1/scene": [BUSY, json({ ...scene, planId: "p1" })],
    });
    await says(page, "The server isn't answering. Trying again");
    await says(page, "Building “");
    await page.waitForFunction(() => !!window.__viewer?.spec, { timeout: 30_000 });
  },

  "furniture, doors and pictures that are refused at first come after all": async (context) => {
    const page = await open(context, "/viewer", { files: [BUSY, OFFLINE, PROXY, ITSELF] });
    const missing = () => {
      const { scene, spec } = window.__viewer ?? {};
      if (!spec) return ["the plan"];
      const models = [...spec.furniture.map(({ id }) => id), ...spec.openings.filter(({ leaf }) => leaf).map(({ id }) => `${id}:leaf`)];
      const pictures = scene.textures.filter((picture) => picture.loadingError || !picture.isReady());
      return [...models.filter((name) => !scene.getTransformNodeByName(name)), ...pictures.map(({ name }) => name)];
    };
    await page.waitForFunction(`!(${missing})().length`, { timeout: 45_000 }).catch(() => undefined);
    const still = await page.evaluate(missing);
    check(!still.length, `still missing after the files were refused three times: ${still.join(", ")}`);
  },

  "the list of plans takes a message back": async (context) => {
    const page = await open(context, "/plans", {
      "/api/auth/me": [ME],
      "/api/plans": [PROXY, PROXY, json([working]), OFFLINE, json([plan])],
      "/api/plans/p1/scene": [BUSY, json({ ...scene, planId: "p1" })],
    });
    await says(page, "The server isn't answering right now");
    check(!(await page.evaluate(() => document.body.innerText.includes("<"))), "the proxy's own page shows");
    await says(page, "Cannot reach the server", 15_000);
    await page.waitForFunction(() => !document.querySelector(".plan-upload .error") && document.querySelector(".plan-list"), { timeout: 12_000 });
    await page.waitForSelector(".plan-thumb svg", { timeout: 8000 }).catch(() => problems.push("a plan's drawing that is refused once never shows"));
  },

  "an upload that takes its time doesn't call anyone back who has left": async (context) => {
    const page = await open(context, "/plans", { "/api/auth/me": [ME], "/api/plans": [json([]), later(json(plan, 201), 2500)] });
    const input = await page.waitForSelector('input[type="file"]');
    await input.uploadFile(fileURLToPath(new URL("../public/favicon.svg", import.meta.url)));
    await says(page, "Please choose a DWG or DXF drawing");
    await input.uploadFile(fileURLToPath(new URL("../public/icon-512.png", import.meta.url)));
    await says(page, "Uploading icon-512.png");
    await page.evaluate(() => [...document.querySelectorAll("a")].find((link) => link.textContent.trim() === "Play").click());
    await says(page, "Pick a door");
    await new Promise((done) => setTimeout(done, 3500));
    const at = await page.evaluate(() => location.pathname);
    check(at === "/play", `someone who went to /play while a plan was uploaded is on ${at} now`);
  },

  "a file that is dropped beside the box is an upload, too": async (context) => {
    const page = await open(context, "/plans", { "/api/auth/me": [ME], "/api/plans": [json([]), json(plan, 201)], "/api/plans/p1": [json(working)] });
    await says(page, "Nothing here yet");
    const dropped = await page.evaluate(() => {
      const files = new DataTransfer();
      files.items.add(new File(["x"], "flat.png", { type: "image/png" }));
      const drop = (type) => document.querySelector("h1").dispatchEvent(new DragEvent(type, { dataTransfer: files, bubbles: true, cancelable: true }));
      return [drop("dragover"), drop("drop")];
    });
    check(!dropped.includes(true), "the browser opens a file that is dropped beside the box, instead of the page");
    await page.waitForFunction(() => location.pathname === "/plans/p1", { timeout: 5000 }).catch(() => problems.push("a file that is dropped beside the box isn't uploaded"));
  },

  "a slider goes back when a change isn't possible": async (context) => {
    const page = await open(context, "/plans/p1", {
      "/api/auth/me": [ME],
      "/api/plans/p1": [json(plan)],
      "/api/plans/p1/scene": [json({ ...scene, planId: "p1" })],
      "/api/plans/p1/edits": [error(422, "edit_rejected", "The window in wall_1 is higher than that.")],
    });
    const slider = await page.waitForSelector('.panel input[type="range"]', { timeout: 30_000 });
    const before = await slider.evaluate((input) => input.value);
    await slider.focus();
    await page.keyboard.press("ArrowLeft");
    await says(page, "is higher than that");
    await page.waitForFunction((input) => !input.disabled, { timeout: 5000 }, slider);
    const after = await slider.evaluate((input) => input.value);
    check(before === after, `the ceiling is ${before} m high, and the slider says ${after}`);
  },

  "undo shows what another tab has changed, too": async (context) => {
    const { model, babylon, version } = sample("apartments-140202");
    const [gone] = babylon.furniture;
    const without = (part) => ({ ...part, furniture: part.furniture.filter(({ id }) => id !== gone.id) });
    const page = await open(context, "/plans/p1", {
      "/api/auth/me": [ME],
      "/api/plans/p1": [json(plan)],
      "/api/plans/p1/scene": [json({ planId: "p1", version, model, babylon })],
      "/api/plans/p1/undo": [
        json({
          planId: "p1", applied: true, version: version + 3, affectedIds: ["wall_1"], summary: "Undid: a wall.",
          model: without(model), babylon: without(babylon),
        }),
      ],
    });
    const stands = (id) => page.evaluate((id) => !!window.__viewer?.scene.getTransformNodeByName(id), id);
    await page.waitForFunction((id) => !!window.__viewer?.scene.getTransformNodeByName(id), { timeout: 30_000 }, gone.id);
    await page.evaluate(() => [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Undo").click());
    await says(page, "Undid: a wall.");
    check(!(await stands(gone.id)), `${gone.id} was deleted in another tab, and still stands there after Undo`);
  },

  "a change made right before leaving is kept": async (context) => {
    const page = await open(context, "/play/creative?from=cabin");
    await page.waitForSelector(".cut", { timeout: 45_000 });
    await page.waitForFunction(() => !!localStorage.getItem("walkitecture.build"), { timeout: 10_000 });
    const pieces = () => page.evaluate(() => JSON.parse(localStorage.getItem("walkitecture.build")).plan.furniture.length);
    const before = await pieces();
    const bed = () => page.evaluate(() => {
      const { scene, spec, engine } = window.__viewer;
      const camera = scene.activeCamera;
      const { clientWidth, clientHeight } = engine.getRenderingCanvas();
      const Vector3 = camera.position.constructor;
      const [bx, , bz] = spec.furniture.find(({ model }) => model.startsWith("bed_king")).footprintCenter;
      const at = Vector3.Project(new Vector3(bx, 0.5, bz), camera.getWorldMatrix().constructor.Identity(), scene.getTransformMatrix(), camera.viewport.toGlobal(clientWidth, clientHeight));
      return [at.x, at.y];
    });
    // The plan moves over when the panels appear, on a busy computer a moment later.
    let [x, y] = await bed();
    for (let still = 0; still < 3; ) {
      await new Promise((done) => setTimeout(done, 200));
      const [nextX, nextY] = await bed();
      still = Math.hypot(nextX - x, nextY - y) < 1 ? still + 1 : 0;
      [x, y] = [nextX, nextY];
    }
    await page.mouse.move(x, y, { steps: 3 });
    await new Promise((done) => setTimeout(done, 200));
    await page.mouse.click(x, y);
    await page.keyboard.press("Delete");
    await page.evaluate(() => document.querySelector('a[href^="/play"]').click());
    await page.waitForFunction(() => location.pathname === "/play", { timeout: 5000 });
    await page // the address changes a moment before the page goes
      .waitForFunction((left) => JSON.parse(localStorage.getItem("walkitecture.build")).plan.furniture.length === left, { timeout: 3000 }, before - 1)
      .catch(() => undefined);
    const after = await pieces();
    check(after === before - 1, `one of ${before} pieces of furniture was taken out, and ${after} are kept`);
  },

  "two tabs share one career": async (context) => {
    const career = { level: "easy", lives: 5, paid: {} };
    const first = await open(context, "/play");
    await first.evaluate((career) => localStorage.setItem("walkitecture.career", JSON.stringify(career)), career);
    await first.reload({ waitUntil: "domcontentloaded" });
    const second = await open(context, "/play");
    await second.evaluate((career) => localStorage.setItem("walkitecture.career", JSON.stringify(career)), {
      ...career, lives: 4, paid: { "monday-nine-oclock": { dollars: 3892, points: 100, stamp: "returned" } },
    });
    const hearts = () => first.evaluate(() => document.querySelector(".hearts")?.getAttribute("aria-label"));
    await first.waitForFunction(() => document.querySelector(".hearts")?.getAttribute("aria-label") === "4 of 5 lives", { timeout: 5000 }).catch(() => undefined);
    check((await hearts()) === "4 of 5 lives", `a life was lost in the second tab, and the first one says ${await hearts()}`);
  },
};

await Promise.all(
  Object.entries(TESTS).map(async ([name, test]) => {
    const context = await browser.createBrowserContext();
    try {
      await test(context);
      log(name);
    } catch (e) {
      problems.push(`${name}: ${e.message}`);
    }
    await context.close();
  }),
);
await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `  ✗ ${p}`).join("\n")}`);
  process.exit(1);
}
log("all good");
