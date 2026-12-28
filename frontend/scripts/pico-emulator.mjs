// One command to walk a plan in the PICO Emulator (no headset needed), on Windows or macOS:
//
//   npm run pico                                   call-center plan in PICO Browser
//   npm run pico -- --fixture demo-apartment       another plan (contracts/fixtures/*.scene.json)
//   npm run pico -- --page play                    any page of the site: story, creative and demo mode are on this one
//   npm run pico -- --webapp                       also open it as a PICO OS 6 spatial web app (pico-cli url launch)
//   npm run pico -- --dry-run                      only print the commands
//
// Needs `pico-cli` (PICO Spatial Toolkit) and `adb` on PATH. It starts the emulator (creating the
// "Walkitecture_Test" device the first time), waits for it to boot, starts the dev server on 127.0.0.1 (IPv4, so the
// emulator can reach it) unless one already answers, forwards the port with `adb reverse`, and opens the page in
// PICO Browser on http://localhost (a secure origin, so Enter VR / Enter MR show). Leave it running: Ctrl+C stops
// the dev server it started.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] && !args[at + 1].startsWith("--") ? args[at + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);
const fixture = option("fixture", "call-center-offices");
const port = Number(option("port", "5173"));
const avd = option("avd", "Walkitecture_Test");
const dryRun = flag("dry-run");
const frontend = fileURLToPath(new URL("..", import.meta.url));
const page = option("page", `viewer?fixture=${encodeURIComponent(fixture)}`);
const url = `http://localhost:${port}/${page.replace(/^\//, "")}`;
const windows = process.platform === "win32";
const log = (...a) => console.log("•", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs a command to the end; returns its output (trimmed), or null when it failed. */
function run(command, commandArgs, { quiet = false } = {}) {
  if (dryRun) {
    console.log(`  $ ${command} ${commandArgs.join(" ")}`);
    return "";
  }
  const result = spawnSync(command, commandArgs, { encoding: "utf8", shell: windows });
  if (result.error || result.status !== 0) {
    if (!quiet) console.error(`  ${command} ${commandArgs.join(" ")} failed: ${result.error?.message ?? result.stderr?.trim()}`);
    return null;
  }
  return (result.stdout ?? "").trim();
}

function need(command, hint) {
  if (dryRun) return;
  const probe = spawnSync(windows ? "where" : "which", [command], { encoding: "utf8" });
  if (probe.status !== 0) {
    console.error(`✗ ${command} not found on PATH. ${hint}`);
    process.exit(1);
  }
}

const booted = () => run("adb", ["shell", "getprop", "sys.boot_completed"], { quiet: true }) === "1";

async function serverUp() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`);
    return response.ok;
  } catch {
    return false;
  }
}

need("adb", "Install Android platform-tools (it comes with the PICO Spatial Toolkit).");
need("pico-cli", "Install the PICO Spatial Toolkit: https://developer.picoxr.com/resources/#emulator");

// 1. Emulator
if (dryRun || !booted()) {
  log(`starting the PICO Emulator (${avd})`);
  if (dryRun) {
    run("pico-cli", ["emulator", "create", "--avd", avd, "-y"]);
    run("pico-cli", ["emulator", "start", "--avd", avd]);
  } else {
    const start = () => {
      const child = spawn("pico-cli", ["emulator", "start", "--avd", avd], { shell: windows, detached: true, stdio: "ignore" });
      child.unref();
      return child;
    };
    let child = start();
    const exited = await Promise.race([new Promise((r) => child.once("exit", (code) => r(code))), sleep(8000).then(() => null)]);
    if (exited !== null && exited !== 0) {
      log(`creating the emulator device "${avd}" (first run)`);
      if (run("pico-cli", ["emulator", "create", "--avd", avd, "-y"]) === null) process.exit(1);
      child = start();
    }
    run("adb", ["wait-for-device"]);
    for (let waited = 0; !booted(); waited += 3) {
      if (waited > 300) {
        console.error("✗ The emulator did not finish booting within 5 minutes.");
        process.exit(1);
      }
      await sleep(3000);
    }
  }
  log("emulator ready");
} else {
  log("emulator already running");
}

// 2. Dev server on IPv4 (the emulator can't reach Vite's default IPv6 localhost)
let server = null;
if (dryRun) {
  console.log(`  $ npx vite --host 127.0.0.1 --port ${port}   (in ${frontend})`);
} else if (await serverUp()) {
  log(`dev server already answers on 127.0.0.1:${port}`);
} else {
  log(`starting the dev server on 127.0.0.1:${port}`);
  server = spawn("npx", ["vite", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: frontend,
    shell: windows,
    stdio: "inherit",
  });
  for (let waited = 0; !(await serverUp()); waited += 1) {
    if (waited > 60 || server.exitCode !== null) {
      console.error("✗ The dev server did not start.");
      process.exit(1);
    }
    await sleep(1000);
  }
}

// 3. Port forwarding and PICO Browser
run("adb", ["reverse", `tcp:${port}`, `tcp:${port}`]);
run("adb", ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `"${url}"`, "com.picoxr.browser"]);
log(`opened ${url} in PICO Browser`);
if (flag("webapp")) {
  run("pico-cli", ["url", "launch", "--manifest-url", `http://localhost:${port}/app.webmanifest`]);
  log("opened it as a spatial web app too (Enter VR / MR only show over HTTPS there: use PICO Browser for VR and MR)");
}

console.log(`
In PICO Browser press Enter VR or Enter MR (allow the permission prompt the first time). Keyboard in the headset view:
  W A S D / ↑ ↓  walk          Shift  run           ← →  turn 30°
  E  open / close the door you look at              T  the plan as a model on a table
     (in creative mode, on the model: open it another way)
  V  comfort vignette on / off                      H  height: yours → average woman → average man
  Esc  leave VR / MR
Controllers, if the emulator shows them: left stick walks, right stick turns, trigger opens doors, A / X tabletop,
B / Y leaves, left-stick click toggles the vignette.`);

if (server) {
  log("dev server running; Ctrl+C stops it");
  process.on("SIGINT", () => {
    server.kill();
    process.exit(0);
  });
}
