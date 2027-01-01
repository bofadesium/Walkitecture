# Walkitecture 🏠🎮

**Don't just see the floor plan. Walk it.**

<h3 align="center">⬇️ Walkitecture turns a floor plan into a space you can walk ⬇️</h3>

**First-person walkthrough** — approach the building from outside, walk through doors that open for you, and see the bedrooms,
hallway, and living room at human scale.

![A cabin's floor plan on blue paper becomes a wooden house on a fenced lot, and the view flies down to its front door and walks in](docs/drawing-to-walk.webp)

**From above** — press T to see the whole layout at once, with the name and size of every room and the way every door swings.

![A house from the sample drawing apartments-140202.dwg, seen from above: named rooms with their sizes in feet, furniture, and a quarter circle at every door](docs/viewer-from-above.jpg)

> **Hackathon project · Work in progress.** Started as a one-day MVP at **Capitol Hacks 5.0** at the Carlsen Center,
> Sacramento State University, and grown since then for the **PICO Space Program**.
>
> Design: [`ARCHITECTURE.md`](ARCHITECTURE.md) · Build order: [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md) ·
> Backend details: [`backend/README.md`](backend/README.md)

**Walkitecture** turns an architectural floor plan (a **DWG** or **DXF** drawing, a **PDF** or a **picture**) into a
**walkable, human-scale 3D experience in the browser**. Clients can explore rooms with game-style controls, understand how large spaces actually feel, and
experiment with changes—such as widening windows or raising the ceiling—**without restarting the walkthrough**. It also runs
in **VR and mixed reality** on PICO headsets, and without a plan of your own you can [play](#three-ways-to-play).

**Pitch:** *Upload a floor plan. Walk through it. Tell the AI what to change. See the difference immediately.*

## Where to see it

This README describes the code on `main`. The live site and the released app are older (as of December 30, 2026):

| Where | What you get there |
| --- | --- |
| **This repository** | Everything described here. [Run your own copy](#run-your-own-copy-and-share-it) with Docker. |
| **[Live site](https://walkitecture.severyn.xyz)** | The first version, from November 8: upload a DWG or DXF, walk through it, change it. **Not there yet:** VR and MR, PDFs and pictures, the three modes, room sizes, materials and surroundings. |
| **PICO app 1.2**, under [Releases](../../releases) | The site of December 21, packed into the app, with VR and MR. **Not there yet:** the **Play** button and the three modes, room sizes, materials, 3D grass and fences. Choosing a file to upload doesn't work in it either. |
| **PICO app 1.3** | The current site, with **Play**. Not released yet: GitHub builds it for pull requests, and [`pico-app/README.md`](pico-app/README.md#get-the-apk) says how to get it. |

In app 1.2, the file picker greys out every file (a mistake in the app, fixed in 1.3). Upload in a browser instead, on the live
site, and log in to the app with the same account. App 1.3 sends uploads to the live site's server, so it takes only DWG and
DXF until that is updated too.

## For PICO Space Program judges

**Track:** Best Native Spatial SDK Track (PICO Spatial SDK / Kotlin). **Platform:** PICO OS 6 (tested in the official
PICO Emulator 6.3.1, not yet on a real headset). **License:** MIT ([`LICENSE`](LICENSE)).

| | |
| --- | --- |
| **Install** | Download the APK from [Releases](../../releases) and run `adb install -r walkitecture-pico-*.apk` (headset in developer mode, or the PICO Emulator). Or build it: [`pico-app/README.md`](pico-app/README.md). |
| **Open** | **Walkitecture** in the app library. A floating SpatialUI panel opens on a sample office, already in 3D. No login needed. |
| **Walk** | **Walk in VR / MR** hands the plan to PICO Browser. Press **Enter VR** (life size, with sky) or **Enter MR** (the building over your real room, through passthrough). A card in front of you explains the controls. |
| **Draw** | Needs [app 1.3](#where-to-see-it): **Play** → **Start building**: put up walls, hang doors, furnish the rooms, then **Walk in VR / MR** to stand in it. No login needed. |
| **Controls** | Left stick walks where you look · grip runs · right stick turns 30° · trigger (or pinch, with hand tracking) at a door opens it · A / X: the plan as a model on a table, where the trigger works on the doors too · B / Y: leave. |
| **Your own plan** | In a browser, on a computer or in PICO Browser: **Sign up** on the [live site](https://walkitecture.severyn.xyz) (a username and a password) and upload a DWG from [`examples/`](examples/). It reads DWG and DXF only so far and takes one to four minutes. Then log in under **My plans** in the app, and once more in PICO Browser when you walk in VR or MR. Uploading from the app itself needs [app 1.3](#where-to-see-it). The `demo` login exists only on a copy that you run yourself. |
| **Emulator, step by step** | [PICO Emulator (pico-cli)](#pico-headsets-vr-and-mixed-reality) below. |

**What existed before the submission period, and what was added during it.** Walkitecture started as a one-day
browser MVP at Capitol Hacks 5.0 (November 7–8, 2026): DWG upload, AI classification and checks, and a desktop
first-person walkthrough. Everything PICO was built during the PICO Space Program (from November 18, 2026):

- **PICO Spatial SDK app** (`pico-app/`, Kotlin + SpatialUI, scaffolded and built with `pico-cli`): the installable
  APK with a floating panel and a hand-off to the immersive walk. From version 1.3, you can also upload a file from the panel,
  and a plan you are drawing comes along to the walk.
- **WebXR VR and mixed reality** for PICO Browser: thumbstick walking with collisions, snap turning, doors, a
  tabletop model you can walk around for real, passthrough MR without sky or ceiling.
- **PICO WebSpatial SDK**: as a PICO OS 6 spatial web app, the viewer's info panel floats in front of the 3D view as
  its own window.
- **Spatial onboarding, hands and sound**: a controls card in the headset, pinch to open doors with tracked hands,
  and synthesized door and footstep sounds.
- **More to walk through**, in a headset and on a screen: [story, creative and demo mode](#three-ways-to-play), a fenced lot
  with 3D grass, wood or plaster walls, a roof, and the size of every room in meters or feet.
- The APK, VR, MR and the spatial panel were tested in PICO Emulator 6.3.1; version 1.3 of the app has not run there yet. An
  automated headset test (`npm run e2e:xr`) checks the immersive controls, onboarding card and tabletop view on an emulated
  device, and `npm run e2e:play -- <url> headset` the three modes.

**How it was built with AI.** The PICO work was written with **Claude Code** (Anthropic's coding agent)
working with **`pico-cli`**: `pico-cli project create` scaffolded the Spatial SDK app and installed PICO's
agent skills for Claude Code, `pico-cli setup` / `doctor` set up the SDK and JDK, and `pico-cli emulator` ran the
PICO Emulator that the agent installed, launched and screenshotted the app in. The agent read the PICO docs, wrote the
code, ran the tests and opened the pull requests; the team decided what to merge. Commits made this way carry a
`Co-Authored-By: Claude` line that names the model. Inside the product, **OpenAI GPT-5 mini** (structured outputs, vision)
classifies the drawing's layers, reviews the generated model against a picture of the original plan, and turns typed
requests ("make this window 50% wider") into validated edit operations.

## The problem

2D architectural drawings communicate measurements, but they're hard for non-architects to experience. A client might
be unsure whether a hallway is too narrow, a bedroom feels too small, or a window provides enough visual openness.
Conventional CAD and 3D modeling tools can require specialized software and expertise, even when all a client wants is
to walk around the proposal.

## Our solution

1. **Reading the plan:** Read the shapes in a DWG or DXF (lines, polylines, arcs, circles, block inserts, text) into a
   descriptive JSON dump. In a PDF, photo or scan, find the walls, doors, windows and rooms in the image, and the furniture with
   a detector we trained.
2. **Semantic classification:** Decide which layers and blocks are walls, windows, doors, rooms, and furniture—with
   rules first, then an LLM pass over every fresh drawing.
3. **Checks before 3D:** Nothing impossible reaches the scene. Furniture never cuts into walls or other furniture (it is
   nudged, shrunk a little, or removed). The floor in front of every door stays free, and so does a path 0.9 m wide from door to
   door. Windows between two rooms and rooms without an entrance are caught, and stray symbols outside the building are dropped. Code finds each problem and the safe fixes; the AI picks the fix,
   looking at a picture of the original drawing next to a picture of the model and comparing them room by room.
4. **Procedural 3D generation:** The backend turns the building JSON into a render-ready Babylon.js scene spec—walls
   with real openings, doors that open, floors, and furniture placements at real-world scale—and one generic browser
   loader draws it, on a fenced lot with 3D grass on a suburban street or in the countryside. Pick that under
   **Materials**, and plaster or wood walls, a wall pattern, a plank or tile floor and a triangle or flat roof.
5. **Browser walkthrough:** Explore with WASD + mouse, walk through doors that open for you, step outside; switch to an overhead
   view to see the whole layout.
6. **Live editing:** Change a supported property while walking; only the affected meshes are rebuilt—**no reload, no
   camera reset**.
7. **Natural-language edits:** An LLM turns a request into a **predefined, validated edit operation**—never into
   arbitrary 3D-engine code.

The goal is **spatial understanding and rapid design iteration**, not photorealism or construction-ready BIM.

<details>
<summary><b>Watch the whole flow</b> — log in, upload a DWG, follow the processing steps, walk inside (sped up, recorded in November)</summary>

The steps are the same today, but the pages and the 3D view look different now.

![Walkitecture end to end: log in, upload a DWG floor plan, watch the AI-checked processing steps, then walk through the generated 3D apartment](examples/gif-dwg-to-3D-conversion.gif)

</details>

## In the viewer

Every plan opens in the same viewer: an uploaded one, one you drew, or a sample such as `/viewer?fixture=call-center-offices`.

| | Keyboard and mouse | Phone |
| --- | --- | --- |
| **Look around** | Click the view, then move the mouse. Esc gives the mouse back | Drag sideways to turn, two fingers to look up or down |
| **Walk** | W A S D or the arrow keys, Shift to run | Drag up |
| **Open a door** | E, up to 2.5 m away | The button that comes up at a door |
| **See it from above** | T, or the **From above** button | The **From above** button |
| **Pick something to change**, in a plan you uploaded | Aim the crosshair at it and click; from above, just click it | Tap it |

![The sample office from inside, with the list of room sizes open: length, width and height of every room in feet, and the walker's height](docs/viewer-room-sizes.jpg)

- **Room names:** Every room has its name on it, in its own room and in English. The usual names in Spanish, Catalan, Italian,
  French, Portuguese and German are translated ("SALÓN COMEDOR" is "Living and dining room"), and **Sizes** shows the drawing's
  own word too. A name with an unknown word stays as it is written.
- **Room sizes:** Every room shows its length and width, and while you walk its height. **Sizes** lists them all, and switches
  every measurement between meters and feet (or press U). Lengths are measured between the wall faces. A room that isn't a
  rectangle says "Up to", and rooms with no wall between them say "Open area". The wall height is an assumed 10 ft until you
  change it, because floor plans don't give one.
- **Your height:** Also under **Sizes**. See the plan through the eyes of an average woman (161 cm / 5′4″) or an average man
  (175 cm / 5′9″), U.S. adult averages from the [CDC](https://www.cdc.gov/nchs/fastats/body-measurements.htm), or at any height
  from 100 to 210 cm. The default is 6 ft.
- **Materials:** Plaster or wood walls; stripes, diamonds, scallops or leaves on them, indoors only; a plank or tile floor; a
  triangle or flat roof. A wooden strip on the floor divides two rooms that have no wall between them. Its place is a guess where
  the drawing has no room outlines.
- **Surroundings:** A suburban street or the countryside, also under **Materials**. The house stands on a lot with 3D grass and
  a fence, and you can walk up to the fence. A floor plan has no property lines, so the lot is an assumption: 6 m (about 20 ft)
  of open ground on every side.
- **Sound:** Doors click and swing, and footsteps follow you. All of it is synthesized, without audio files. M mutes it.

Your browser remembers the units, your height, the materials and the surroundings, for every plan.

## Three ways to play

![The page to choose a mode: a floor plan with a room each for story, creative and demo mode around one hall](docs/play-modes.jpg)

`/play` is a floor plan with a room for each mode. Point at a room and its door opens; click and you walk in. There is
nothing to upload, and you don't need an account.

- **Story mode:** You are new at a small architecture studio. Ines draws the plans, and you walk them before anybody builds
  them. Find the rooms, count the seats, judge a length by eye, get everybody out in a fire drill, then approve the plan or
  send it back. There are three jobs, on plans from our sample drawings. A wrong answer never stops you; it ends up on the plan in red and
  costs points.
- **Creative mode:** Build a plan of your own, from an empty room or from a cabin, a family house or an office. Walls, doors,
  windows and furniture come off a drawing template. Furniture turns its back to the wall, and a room with a bed in it
  becomes the bedroom. From above, every door shows how it opens: click it, and it opens another way. While you hold something,
  dashed lines show the floor that doors need, and nothing can be put there. Press T to walk through what you have so far. The plan stays in your browser. Or draw for one of three clients, who hand you a wish list and pay.
- **Demo mode:** Sit back and watch. A house, a cabin and an office rise from their drawings and show you around, and a
  dollhouse turns while its walls and roof change. What you are building in creative mode is a preset too. Press W at any
  moment to walk on by yourself.

![Creative mode from above: with every click, the bedroom door opens another way, into the one room or the other, hinges left or right](docs/play-doors.gif)

All three work with a mouse and keyboard and on phones. In a headset you can walk through all of them, and story mode's
questions hang in front of you: point at an answer and pull the trigger, or press its number on a keyboard. With your plan as a
model on the table, the trigger also opens its doors another way. The rest of building needs a screen.

### A career: money, lives and three levels

![A client's plan that was handed in: 95 points, one correction in red, the stamp "Approved" and a paycheck of $3,892](docs/play-paycheck.jpg)

The three jobs in story mode and the three clients in creative mode are one career. Every plan starts with 100 points, and
whatever is wrong with it costs some. You pick a level, and it decides how many must be left for the plan to pass:

| Level | Points to pass | Lives |
| --- | --- | --- |
| Easy | 60 | 5 |
| Medium | 75 | 4 |
| Hard | 90 | 3 |

A plan that passes is paid, once. One that doesn't costs a life, and you can try again. Without lives the career is over, and
the next one starts from zero. Drawing for yourself and demo mode are never at stake.

**What a plan pays is a month of a real starting salary**, that of whoever does this work for a living:

| You work as | Starting salary (U.S.) | A plan pays | Plans |
| --- | --- | --- | --- |
| Building inspector | [$47,140](https://www.bls.gov/ooh/construction-and-extraction/construction-and-building-inspectors.htm) | $3,928 | the three in story mode |
| Drafter | [$46,700](https://www.bls.gov/ooh/architecture-and-engineering/drafters.htm) | $3,892 | A place to brush your teeth |
| Interior designer | [$41,420](https://www.bls.gov/ooh/arts-and-design/interior-designers.htm) | $3,452 | Coffee by nine |
| Architect | [$62,300](https://www.bls.gov/ooh/architecture-and-engineering/architects.htm) | $5,192 | A little house for Pilar |

The numbers are from the U.S. Bureau of Labor Statistics, May 2025. It has no figures for starting salaries as such, but
[tells newcomers](https://www.bls.gov/oes/earnings.htm) to expect pay near the 10th or 25th percentile. These are the 10th:
one in ten people in that profession earns less.

The wish lists are part of a game, not a building-code check, although two of their numbers come from the International
Residential Code 2024: a bedroom of at least 6.5 m² (70 ft²), and windows of at least 8% of the floor.

## What makes Walkitecture different?

- **Experience-first:** A plan becomes a first-person, game-like space instead of only an orbitable 3D model.
- **No client installation:** The walkthrough runs in a modern web browser, including a PICO headset's browser in
  VR or mixed reality.
- **Editable while exploring:** Stand in a room, request a change, and see it happen in place.
- **AI with guardrails:** Geometry stays structured and deterministic. The AI proposes classifications, fixes, and
  commands; application code validates and executes them.
- **Designed for quick comparisons:** Keep the same viewpoint while trying a wider window or a higher ceiling.

## Tech stack

| Layer | Technology | Responsibility |
| --- | --- | --- |
| Web UI | **React + TypeScript + Vite** | Auth, upload, plan list, edit panel, chat, viewport |
| 3D engine | **Babylon.js** | Procedural meshes, GLB furniture, cameras, picking, collisions |
| Headsets | **WebXR**, PICO's **WebSpatial SDK** and **Spatial SDK** (Kotlin) | VR and MR in the browser, the floating panel, the installable app |
| Backend | **Python 3.12 + FastAPI** | Auth (JWT), uploads, ingestion pipeline, edits, undo, LLM calls |
| CAD reading | **LibreDWG + ezdxf** | Read DWG entities, layers, blocks, and units (converted to DXF on the server) |
| Pictures and PDFs | **OpenCV + PDFium**, a **YOLO11** detector on ONNX Runtime | Find walls, openings and rooms in an image, and the furniture |
| AI | **OpenAI API**, or a compatible service (structured outputs) | Layer/block classification, plan review patches, edit interpretation |
| Database | **PostgreSQL 17** | Users, plans (upload, raw JSON, classification, building JSON), edit history |
| Hosting | **Docker Compose + Traefik** | One app container (API + built SPA) and one database container on a VPS |

**Why not regenerate everything through an LLM, or generate Babylon.js code per plan?** Deterministic geometry and a
single renderer are faster to validate, cheaper to run, safer (no stored code is executed), and they make live
editing a matter of updating JSON.

## Architecture

```mermaid
flowchart TD
    A[Upload DWG or DXF] --> B[LibreDWG + ezdxf reader]
    A2[Upload PDF or picture] --> I2[Image reader + furniture detector]
    I2 --> D
    B --> C[Raw entity JSON]
    C --> K[Classifier: rules + LLM]
    K --> D[Semantic building JSON]
    D --> GR[Guardrail checks → findings with safe fixes]
    GR --> RV[LLM review: patches + one decision per finding]
    RV --> EN[Apply + enforce: no furniture in walls or furniture]
    EN --> P[(PostgreSQL)]
    P --> E[React + Babylon.js renderer]
    E --> F[First-person walkthrough]

    U[User selects an object and types a request] --> L[LLM: constrained edit JSON]
    S[Buttons / sliders] --> G
    L --> G[Schema and geometry validation]
    G --> H[Update building model + undo history]
    H --> P
    H --> I[Rebuild only affected meshes]
    I --> E

    PL[Story, creative and demo mode: plans built in the browser] --> E
```

**Core design rule:** never treat a Babylon.js mesh as the source of truth. Editable architectural objects live in
JSON with stable IDs; the renderer converts that model to meshes; edits mutate the **model**, then the renderer updates
the affected meshes.

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the full pipeline, schemas, API, data model, and deployment.

## Input: drawings, PDFs and pictures

Uploads can be DWG, DXF, PDF, PNG, JPEG or WebP, up to 25 MB. Walls, doors, windows and rooms in a PDF or picture are
read from the image. The walls may be thick lines, gray or hatched areas, or two lines each. The sizes are estimated
from the doors, so a CAD drawing is the more exact input. Rooms from a picture are called Room 1, Room 2 and so on. A phone
photo is turned the way you held the phone, and the paper may lie on a table.

A DWG stores precise endpoints, polygon vertices, block references with position and rotation, layer names, and
drawing units—no pixel-based estimation needed. But a DWG is **not automatically a semantic building model**:

- Two parallel lines may be a wall; physical thickness is inferred from the gap. They may also be steps, tiles, a handrail or the
  edge of a roof above.
- A door may be drawn with its swing, or only as an open leaf.
- `lineweight` is a display property, not wall thickness.
- A wall may be round. A rounded corner or a bay becomes a row of short straight walls that follow the curve, but only from a CAD
  drawing, not from a picture.
- A rectangle may be a room, a table, or a symbol; layer and block names help identify it. The usual ones are understood without
  AI in English, Spanish, Italian, French, German, Portuguese and Catalan. What we have no 3D model for, such as a washing machine
  or a plant, is left out.
- A circle or hexagon with a number beside a door or window is only its tag. A room's tag gives the room its name, or its number
  if it has no name.
- Units may be missing or wrong, so the server looks at how wide the doors are, or at the size of the building if there are none.
  The API takes another unit or scale (`POST /api/plans/{id}/parse`).
- What is on layers that are off or frozen is left out, unless there would be no walls, doors or windows without it.

That's why ingestion keeps two inspectable JSON stages (raw entities → semantic building) and lets an LLM correct
classification mistakes through validated operations.

## Scan your home: a floor plan and a 3D model from RealityScan

No drawing? **`/scan`** (the **Scan** button on the front page) makes a floor plan and a 3D model from a scan of a home.

1. **Record it** with the free RealityScan app on a phone: room by room, along the walls, the floor and walls in view.
2. **For a Gaussian splat**, align the pictures in RealityScan on a Windows PC and export the cameras as COLMAP (RealityScan 2.1.1
   and later). Train the splat in Brush, LichtFeld Studio or Postshot and export it as **PLY**.
3. **Or skip the PC:** export the RealityScan app's own model, OBJ on iPhone or GLB on Android.
4. **Drop the file on `/scan`.** It is read in the browser and stays on the device. The page shows the scan in 3D (with the ceiling
   off, if it is a splat) and draws a floor plan from it. **Walk it in 3D** sends that plan, as a picture, to the usual upload, which
   builds a walkable building from it.

How the plan is made (`frontend/src/scan/floorPlan.ts`): up is the direction the points spread least in; the floor and the ceiling
are the two crowded layers at the bottom and the top, and their distance (2.5 m unless the room height is set) gives the scale; the
walls are turned to run along the plan's sides. Points between about 0.9 m and 1.85 m are counted in 5 cm cells, and crowded cells
are wall, so doors stay open. Splats fainter than 25% are left out.

## Building model (excerpt)

```json
{
  "schemaVersion": 1,
  "units": "meters",
  "ceilingHeight": 3.048,
  "walls": [
    {
      "id": "wall_12", "start": [0, 0], "end": [5, 0], "thickness": 0.15, "height": 3.048,
      "openings": [
        { "id": "window_3", "type": "window", "offset": 1.5, "width": 1.2, "height": 1.219, "sillHeight": 0.762 }
      ]
    }
  ],
  "rooms": [{ "id": "room_1", "name": "Open Office", "polygon": [[0, 0], [5, 0], [5, 4], [0, 4]] }],
  "furniture": [{ "id": "furniture_7", "category": "chair", "model": "chair_by_quaternius.glb",
                  "position": [2.1, 1.4], "facing": [0, -1], "width": 0.6, "depth": 0.6, "height": 0.9 }]
}
```

`offset` is the distance along the wall from its start point to the opening's left edge. All values are meters.

## Live editing

1. **Select** an object by clicking it in the scene.
2. **Describe** a change ("Make this window 50% wider") or use a slider.
3. The server **interprets** text into an allowlisted operation (`resize_selected_window`, `resize_windows`,
   `set_ceiling_height`, `move_selected_wall`, `delete_wall`, `delete_furniture`). Without an AI key, rules read the usual
   sentences. When it isn't clear what you mean, the chat asks.
4. The server **validates** it, stores the previous state for Undo, and returns the new model plus `affectedIds`.
5. The browser **rebuilds only those meshes** and their colliders, keeping the camera where it is.

The LLM never executes JavaScript, mutates meshes, or rewrites the whole scene.

## Running locally

Live deployment: **https://walkitecture.severyn.xyz** (API docs at `/docs`; a sample office without logging in:
`/viewer?fixture=call-center-offices`). It is [older than this code](#where-to-see-it).

```bash
docker compose up --build          # app + Postgres: http://localhost:8000 (login demo / walkitecture-demo)
cd frontend && npm install && npm run dev   # SPA with hot reload: http://localhost:5173 (proxies /api)
cd frontend && npm run e2e -- http://localhost:5173  # browser smoke test (needs Google Chrome)
cd frontend && npm test                                     # room sizes, roofs, the rules of the three modes and the career (no browser needed)
cd frontend && npm run lint                                 # ESLint, with the rules for React hooks
cd frontend && npm run e2e:layout -- http://localhost:5173  # desktop and phone layout (no backend needed)
cd frontend && npm run e2e:outdoors -- http://localhost:5173  # the lot, fence and grass around every sample plan (no backend needed)
cd frontend && npm run e2e:finishes -- http://localhost:5173  # wall, floor and roof choices, floor dividers (no backend needed)
cd frontend && npm run e2e:play -- http://localhost:5173    # story, creative and demo mode, and the career (no backend needed)
cd frontend && npm run e2e:setbacks -- http://localhost:5173  # logins, plans, 3D models and the career when the server fails (no backend needed)
cd frontend && npm run e2e:xr -- http://localhost:5173      # VR and MR on an emulated headset (no backend needed)
```

The browser tests look for Google Chrome where macOS has it; elsewhere, set `CHROME_PATH`. GitHub runs the backend's tests, the
unit tests, the linters and the Docker build on every pull request, and reads two of the example DWGs there
([`ci.yml`](.github/workflows/ci.yml)). The backend's own commands are in [`backend/README.md`](backend/README.md).

Put `OPENAI_API_KEY=...` in a top-level `.env` (git-ignored) to enable the LLM features (for another OpenAI-compatible
service, also set `OPENAI_BASE_URL` and `OPENAI_MODEL`; see `.env.example`). Production deployment
behind Traefik: see [`ARCHITECTURE.md` §9](ARCHITECTURE.md#9-deployment). On a Raspberry Pi: see
[`docs/raspberry-pi.md`](docs/raspberry-pi.md).

### PICO headsets (VR and mixed reality)

The walkthrough is also made for **PICO 4 / 4 Ultra / Neo3** (and other WebXR headsets such as Quest), in the headset's
built-in browser. Nothing to install: open the site in **PICO Browser**, open a plan, and press **Enter VR** or
**Enter MR**. The buttons only appear in a browser that supports them, and on a copy of the site that is
[new enough](#where-to-see-it). It has been tested in the PICO Emulator and on an emulated headset, not on a real one yet.

- **VR**: walk through the building at real scale, with the sky and landscape around it.
- **MR** (passthrough): the building over your real room. No sky and no ceiling, so the real room shows through.
- **Tabletop**: press A / X in either mode to shrink the building to a model on a table in front of you, and walk
  around it for real. Its walls are low, so you can see into the rooms, and every door shows how it opens. Press again to go
  back to life size where you stood.

**Controllers:** left stick walks where you look · hold grip to run · right stick turns in 30° steps · doors open when you walk
up to them, and the trigger on a door (or into an open doorway) opens or closes it, also on the model · A / X tabletop
model · B / Y leaves the headset view ·
click the left stick to turn the comfort vignette off or on. Walls, closed doors and furniture stop you, as on the desktop,
standing or seated. With **hand tracking**, point at a door and pinch to open it. In **creative mode**, the trigger on a door of
the model makes it open another way: hinges left or right, into the one room or the other.

**Sizes and height:** names and sizes hang in the rooms here too, and a click on the right stick switches between meters and
feet. In VR you see the plan from your own height, and **Your height** in the viewer lifts or lowers the view to an average
woman's, an average man's or any other (with a keyboard, H goes through them). Mixed reality always keeps your real height, so
the building stays on your real floor.

**Comfort:** while the stick moves you, the edges of the view darken (a comfort vignette, which reduces motion
sickness); it clears as soon as you stop. Turning is in 30° snaps rather than smooth. Where the headset supports it,
fixed foveation renders fewer pixels at the lens edges for a steadier frame rate.

**Onboarding:** on entering, a card floats in front of you with the controls, or with the keys when you hold no controller; it goes
away after 15 s or once you walk.

WebXR needs HTTPS (or `localhost`). To try a local dev server on the headset, connect it by USB with developer mode
on and forward the port: `adb reverse tcp:5173 tcp:5173`, then open `http://localhost:5173` in PICO Browser.
Without a headset: `cd frontend && npm run e2e:xr -- http://localhost:5173` checks VR and MR on an emulated headset
(Meta's `iwer`).

**PICO OS 6 spatial web app (WebSpatial).** The frontend uses PICO's [WebSpatial SDK](https://webspatial.dev)
(`@webspatial/react-sdk`). Opened as a PICO web app (PICO Browser: "Run as a standalone app", or from its manifest
`/app.webmanifest`), the viewer's info panel leaves the page and floats in front of the 3D view as its own glass
panel. In other browsers nothing changes.

**PICO Emulator (pico-cli, Windows or macOS), no headset needed.** One command starts the emulator (creating the
device the first time), the dev server on 127.0.0.1, the port forwarding, and opens a plan in PICO Browser:

```bash
cd frontend && npm run pico                       # or: npm run pico -- --fixture demo-apartment [--webapp] [--dry-run]
cd frontend && npm run pico -- --page play        # story, creative and demo mode
```

Then press **Enter VR** or **Enter MR**. In the emulator, the keyboard drives the headset view: **WASD** / ↑ ↓ walk ·
**Shift** runs · **← →** turn 30° · **E** opens the door you look at, and does what the trigger does with the doors of the model ·
**T** tabletop model · **V** comfort vignette · **H** height (yours → average woman → average man) · the **number keys** answer
story mode's questions · **Esc** leaves. The same steps by hand:

```bash
pico-cli emulator create --avd Walkitecture_Test -y && pico-cli emulator start --avd Walkitecture_Test
cd frontend && npx vite --host 127.0.0.1                      # IPv4, so the emulator can reach it
adb reverse tcp:5173 tcp:5173
adb shell am start -a android.intent.action.VIEW -d "http://localhost:5173/viewer?fixture=call-center-offices" com.picoxr.browser
pico-cli url launch --manifest-url http://localhost:5173/app.webmanifest   # as a spatial web app
```

The first Enter VR / Enter MR in PICO Browser asks for permission once (Allow). `pico-cli url launch` rewrites
`localhost` to `10.0.2.2`, which is not a secure origin, so the Enter VR / MR buttons only show in the web app when
it is served over HTTPS (as in production); use PICO Browser on `localhost` for VR and MR in the emulator.

**PICO app (APK).** [`pico-app/`](pico-app/README.md) is an installable PICO OS 6 app built with the PICO Spatial SDK:
a SpatialUI panel with the web app inside, and a **Walk in VR / MR** button that hands the plan to PICO Browser for
the immersive walkthrough, also one that you are drawing (from version 1.3). GitHub builds the APK for every pull request that
changes the app or the site, with that site inside; its README says where to get it, and how to build it yourself. A plain
`./gradlew assembleDebug` makes an app that shows the live site, which has no VR yet: add `-PbundledWeb=../frontend/dist` to pack
in your own build of the site.

## Run your own copy and share it

You need Docker. On Linux, put `sudo` in front of the `docker` commands if you get "permission denied".

1. Make a `.env` file next to `docker-compose.yml` (never commit it):

   ```bash
   JWT_SECRET=          # the output of: openssl rand -hex 32
   SEED_PASSWORD=       # your own password for the demo account
   OPENAI_API_KEY=      # optional; without a key the app uses its built-in rules
   ```

   To use [GreenPT](https://greenpt.ai) instead of OpenAI, put your GreenPT key in `OPENAI_API_KEY` and add:

   ```bash
   OPENAI_BASE_URL=https://api.greenpt.ai/v1
   OPENAI_MODEL=glm-5.3-flash
   OPENAI_REASONING_EFFORT=
   ```

2. Start the app with `docker compose up --build -d` and open http://localhost:8000. The default demo password is
   public, so set `SEED_PASSWORD` **before** sharing. It only applies when the account is first made: to change it
   later, run `docker compose down -v`, which **deletes all accounts and plans**, then start again.

3. To let others visit, install [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
   and run `cloudflared tunnel --url http://localhost:8000`. It prints a temporary `trycloudflare.com` address. The site
   is up while that command runs and the computer is awake, and each start gives a new address. This is for trying it
   out, not for production: Cloudflare lets 200 requests through at a time, those of all visitors together. That is enough
   for about a dozen people who open a 3D page at the same moment. When there are more, their pages ask again by themselves and take
   a little longer.

For an address that stays, with the site running all the time, put it on a Raspberry Pi or any other Linux computer at home:
[`docs/raspberry-pi.md`](docs/raspberry-pi.md) sets up a Cloudflare Tunnel for visitors and Tailscale for you.

Anyone with the address can make an account and use your AI credit, up to the limits in `.env.example`. Set a
spending limit, or turn off automatic top-up, at your AI provider.

To update your copy: `git pull`, then `docker compose up --build -d`.

## Known risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Messy or unfamiliar DWG conventions | Layer and block names in seven languages, raw JSON dump for inspection, LLM layer/block classification, other layers and blocks through the API |
| LibreDWG misreads a DWG version | All four examples parse today; ODA File Converter remains a possible fallback |
| Missing or wrong scale | `$INSUNITS` checked against the width of the doors, a guess with a warning otherwise, another unit or scale through the API |
| AI invents geometry | LLM outputs classifications, allowlisted commands, and choices among precomputed fixes only; validation and the furniture rule are enforced by code afterwards |
| Furniture faces the wrong way | Back-to-the-wall rule aligned to the block's own axes; chairs face tables; measured per-model sizes |
| Stale collisions after an edit | Rebuild colliders for affected objects; whatever lands on the walker stops blocking until they step out of it |
| AI endpoint slow or down | Sliders and the rule-based interpreter use the same edit operations |
| Strangers run up the AI bill | A daily limit on AI calls for the whole server, hourly limits per visitor; the rules take over after that |
| A crafted upload attacks the server | Files are decoded in a sandbox that can't reach the server or its secrets, with memory and size limits |

## Future possibilities

- A volumetric PICO window with the building as a 3D model beside the panel, and an immersive walk inside the app.
- Voice instructions while navigating.
- Before/after comparison toggle.
- Accessibility clearances, such as turning circles for a wheelchair.
- Multiplayer architect–client walkthroughs.
- glTF/GLB export and CAD/BIM interoperability.

### P2 — Stretch goals
- [ ] Classification review screen for humans.
- [x] Room measurements; PDF and picture plans.
- [ ] Shareable links, GLB export.

**Out of scope:** redesigning an uploaded plan freely (creative mode is for plans you draw), checking which walls carry a load,
building-code validation, photorealistic furnishing.


## Credits and license

Code: MIT ([`LICENSE`](LICENSE)). **Not for commercial use:** the furniture detector in
[`detector/models`](detector/models/README.md), which the app uses for picture and PDF plans, was trained on
FloorPlanCAD (Fan et al., ICCV 2021), which is CC BY-NC 4.0. To use Walkitecture commercially, train your own model or
turn the detector off (`DETECTOR_MODEL_PATH=`). The 3D furniture models are public domain (CC0); authors and sources are in
[`frontend/public/furniture/CREDITS.md`](frontend/public/furniture/CREDITS.md). The door is a model by Wesley Thompson, whose
license we haven't confirmed yet. The sky photos and the materials of the neighborhood, the walls and the floors are CC0 too, from
Poly Haven and ambientCG, credited in [`outdoors/CREDITS.md`](frontend/public/outdoors/CREDITS.md) and
[`building/CREDITS.md`](frontend/public/building/CREDITS.md). Built with Babylon.js, React, FastAPI,
LibreDWG, ezdxf, the PICO Spatial SDK and the PICO WebSpatial SDK.

## Limitations and disclaimer

Walkitecture is a **prototype for experiential architectural visualization**. It does not verify building codes,
structural safety, accessibility compliance, construction tolerances, or permit requirements. AI-inferred geometry and
dimensions must be reviewed against the original drawings before being used for real-world decisions.

---

**Walkitecture** — *Real estate, but playable.*
