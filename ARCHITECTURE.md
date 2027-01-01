# Walkitecture — Architecture

> **Status (2026-11-07):** feature-complete MVP, live at **https://walkitecture.severyn.xyz**. Backend: pipeline,
> accounts, editing, LLM classification (§4.2) and review (§4.3), contracts, auth hardening (see
> [`backend/README.md`](backend/README.md)). Frontend: login/register, plan list + DWG upload, first-person/top-down
> walkthrough with GLB furniture, click-to-select, sliders, chat edits, undo, AI clean-up buttons (§7). Build order and
> remaining polish: [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md).

## 1. Goals and non-goals

**Goal:** A logged-in user uploads a **DWG** floor plan. The server turns it into a semantic building model (walls,
doors, windows, rooms, furniture) and a render-ready Babylon.js scene spec, both stored in PostgreSQL. The browser
renders the spec as a walkable, first-person 3D scene. The user can change the building (window width, ceiling
height, …) with sliders or natural language **without reloading**.

**Non-goals (MVP):** photorealism, BIM/IFC export, building-code checks, LLM-generated geometry or code, PDF/image
uploads. (DXF uploads work too, but DWG is the product's input format.)

## 2. Decision log

| # | Decision | Choice | Why | Rejected alternatives |
| --- | --- | --- | --- | --- |
| D1 | How DWG is read | **LibreDWG 0.14 `dwg2dxf` → DXF → `ezdxf`**, compiled into the Docker image | ezdxf cannot parse DWG natively; `ezdxf.addons.odafc` (see `helper/read_dwg.py`) *also* converts to DXF under the hood. LibreDWG is open source, headless, and **reads both `/examples` DWGs correctly** (2018+ format) | ODA File Converter (proprietary, Qt + xvfb in Docker). Kept only as a fallback idea if a future DWG fails |
| D2 | What is stored per plan | Original upload, the converted DXF (cache, so re-parsing skips conversion), the **descriptive drawing JSON**, the **canonical building model**, and the **Babylon scene spec** | Every stage can be inspected and re-run; the DXF is an internal cache, never something the user has to provide | Re-converting the DWG on every re-parse |
| D3 | What the browser receives | **JSON only:** `{model, babylon}`. `model` = canonical building (source of truth for edits); `babylon` = render-ready boxes, glass panes, furniture placements, camera spawn, computed by the backend from `model`. One generic frontend loader turns the spec into meshes | No generated or stored code is ever executed in the browser; all geometry rules live in one tested Python module; the frontend stays thin | Generating Babylon.js *code* per DWG; computing wall sections in the frontend |
| D4 | LLM in ingestion | Rules first, LLM only for what rules cannot decide, and LLM output is always data validated by code. **Runs automatically on every upload, before the 3D model is built:** (1) classify layers/blocks from the drawing JSON inventory into parse options (§4.2); (2) category of unidentified furniture blocks; (3) one review pass: allowlisted patches for suspects + a decision per guardrail finding (§4.3, §4.4) | Raw drawings have thousands of entities — too big and noisy for an LLM to fix geometry directly. Names, counts, and sizes are small and are where an LLM adds most | LLM rewriting raw entity JSON; LLM placing geometry |
| D5 | Units & heights | **Meters.** All walls 10 ft = **3.048 m**; doors 0 → 7 ft (**2.134 m**); windows 2.5 → 6.5 ft (**0.762 → 1.981 m**) | Existing schema is metric; the UI can display feet | Storing feet |
| D6 | Furniture placement | **Rule-based:** match block → GLB by name (then footprint), size it from the drawing, align it to the INSERT's own axes, and turn its **back to the wall it stands against**; free-standing items face away from the nearest wall; **chairs near a table/desk face it**. LLM only names unknown blocks | DWG blocks have no shared "front" convention, so the wall rule is more reliable than trusting block rotation alone; rotation still gives the axes | Trusting the INSERT rotation as the facing; LLM placing furniture |
| D7 | Auth | **Username + password** (argon2id), **JWT bearer** tokens (HS256, one day, ended by logging out, `JWT_SECRET`), `plans.owner_id` FK; every plan route scoped to the caller | Simple for a SPA; implemented | Session cookies (needs CSRF) |
| D8 | Hosting | **One app container** (FastAPI serves `/api/*` *and* the built SPA) + one PostgreSQL container, behind the VPS's existing **Traefik** on `walkitecture.severyn.xyz` | Same origin ⇒ no CORS, one image, one Traefik router | Separate frontend container (Nginx/Vite) |
| D9 | LLM provider | **OpenAI** (`OPENAI_MODEL`, default `gpt-5-mini`), structured outputs, rule-based fallback when no key | Implemented in `interpreter.py` and `furniture_llm.py` | Switching providers mid-hackathon |
| D10 | Where edits execute | **Server-authoritative.** Frontend sends an allowlisted edit command; backend validates, applies, stores an undo snapshot, and returns `{model, babylon, affectedIds, version}` | One validation path for sliders, chat, and LLM review; persistent undo | Client-side edits |
| D11 | What the 3D scene may never show | **Guardrails (§4.4):** code finds every violation and precomputes the possible fixes as validated edits; the AI only *chooses* among them (defaults without AI); a final deterministic pass enforces the hard rule (no furniture inside walls or other furniture), also after every manual edit. Corrections are stored in the building model, so re-rendering keeps them | The AI judges *which* mistake the drawing has; code guarantees the geometry. Nothing the AI says can produce an impossible scene | Free-form LLM geometry fixes; checking only in the frontend; asking the user to press "review" |
| D12 | Upload latency | **Background job** (`services/jobs.py`): the upload returns `status=processing` at once, the plan page shows the pipeline stage, and the job ends in `parsed` or `failed` (Retry: `POST /plans/{id}/process`). No DB transaction stays open during LLM calls; CPU-heavy steps run in worker processes | With three LLM calls at high reasoning effort a fresh drawing takes 1–4 minutes | Holding the upload request open for minutes; a separate queue service (overkill for one container) |
| D13 | The map's end | The scene spec closes the world: open **ground** to `MAP_MARGIN` (6 m) around the building, four solid **boundary** walls and a **sky** lid on top. The viewer keeps them invisible (the ground and walls still stop the walker) and, in first person, shows the plan on a fenced lot, on a suburban street or in the countryside (`viewer/surroundings.ts` and `viewer/outdoors/`, picked under **Surroundings**). The fence stands exactly on the map's end. All of it is 3D, with real blades of grass near the walker; only the sky and the horizon are a photo. A plan has no property lines, so the lot is an assumption: the open ground around the building, with the street on the side of the widest outside door. The viewer also respawns a walker who falls or leaves the map | Walking out of a door must never mean falling out of the world or seeing a void | Infinite ground plane (still a void at the horizon); skybox only (no collision); a landscape photo on the boundary walls with a sky box (the first version: up close it looked like a painted wall); a 360° photo projected onto the ground (the second: sharp, but the grass stayed a flat picture) |
| D14 | Finishes and the roof | The scene spec stays plain boxes with one floor and one ceiling rectangle; how the building looks is the viewer's choice, remembered in the browser (`viewer/finishes.ts`). The viewer works out the real outline (`viewer/footprint.ts`: every cell that can't be reached from outside, closing gaps up to 4 m if it has to, for the whole building or only for a hallway behind an entrance without a door) and gives it a floor, a ceiling and a roof (`viewer/roof.ts`: gables over the largest rectangles, each wing running into the roof before it). Dividers (`viewer/dividers.ts`) go between rooms in one space: along drawn outlines, else on the shortest cut between the two names, which is a guess. None of it is solid; the spec's boxes still stop the walker | Drawings carry no materials, roof or, mostly, room outlines, and edits must keep working without the server knowing about looks | Finishes stored per plan (needs a database change; can be added later); a hip roof over the bounding rectangle (covers the notch of an L) |
| D15 | Story, creative and demo mode | Three modes under `/play` that run entirely in the browser: on plans of their own, without an account or the backend. Three of those were read from the sample drawings once (`play/plans/samples/`) and don't change when the server reads drawings better, because the jobs are about them; the others are drawn in code. They put their own panels over the same viewer (`ViewerPage`'s `overlay` and `look`) instead of having one of their own. Story mode is data (`play/story/jobs.ts`) and one pure function that plays it (`run.ts`: `act(run, event)`), so the page and the board in a headset ask the same things, and tests can play whole jobs. Creative mode builds the scene spec in the browser (`play/plans/build.ts`, a port of `services/babylon_scene.py`; a test compares the two). Demo tours are worked out from the plan (`play/demo/tour.ts`), so any plan can have one | Before an upload there was only one sample office to walk through. A game gives people a reason to walk, judge and change a plan, and without the backend a drag shows at once and nothing is lost when the server is down | Creative mode through `POST /edits` (an account, and a round trip for every drag); recorded camera paths (wrong as soon as a plan changes); a separate page with its own renderer (two viewers to keep alike) |
| D16 | Reading uploaded files | `dwg2dxf`, OpenCV and PDFium run in a **sandbox** (`services/sandbox.py`): one short-lived process per file that starts without the server's environment, locks itself with Linux's **Landlock** (reads only system libraries and its temp folder, no view of other processes and, from Linux 6.7, no TCP) and has limits on memory, CPU time and file size. Results come back as plain files, checked before use | They are C and C++ code reading files from strangers, next to the OpenAI key and the database password. A picture of 1.6 MB could also fill the server's memory. This needs no extra container or rights; without Landlock (Linux before 5.13, Docker before late 2022) the empty environment, the hidden server process and the limits remain | A second container without network or secrets: stronger, since not even the kernel's process list is shared, but another service to deploy and a protocol to keep; the next step if this grows beyond a demo. The parse workers alone: they inherit the secrets, and answer with pickles, which can run code in the server |
| D17 | The career: money, levels and lives | One set of rules over story and creative mode (`play/career/career.ts`, pure functions): a plan starts with 100 points, corrections cost points, and the level says how many must be left (easy 60, medium 75, hard 90) and how many lives there are (5, 4, 3). A plan that passes pays once, one that doesn't costs a life. What it pays is a month of a real starting salary (`pay.ts`: U.S. Bureau of Labor Statistics, May 2025, 10th percentile, each with its source). In creative mode three clients (`play/creative/clients.ts`, data like story mode's jobs) hand over a wish list; `survey.ts` measures the drawn plan (rooms, doors, windows, ways, what stands where) and `check.ts` compares the two. The same input always gives the same points, and every point lost has a sentence that says why. Kept in localStorage, next to the plans | Points need something to be measured against: a list of wishes is that, and a player can read it before drawing. Fixed rules can be tested: `npm test` draws a plan with 100 points for every client | An AI as the judge (costs money, needs the backend, and two tries at one plan could get two scores); points for the plans people draw for themselves (nobody asked for anything there); accounts and a leaderboard on the server (needs a database change, and scores from a browser can't be trusted) |
| D18 | The plan seen from above | It looks like a floor plan on paper. Every door shows its open leaf and the quarter circle it swings through (`viewer/swings.ts`), and the rooms' names are ordinary text on the page, laid on the free floor of their room (`viewer/nameSpots.ts`: the picture in squares of a few pixels, and the spot that covers the least, away from the floor in front of doors; of rooms that are open to each other, each has the floor that the drawing gives it). They are in English like the page (`viewer/roomWords.ts`), and a name the drawing wrote beside its room goes into it (`roomLabels` in `viewer/roomSizes.ts`). In creative mode a click on a door takes the next of its four ways to open (`play/plans/doors.ts`). A way in which something is hit is drawn in red and named, not refused. The model on the table in a headset shows the doors too, and its walls are cut at 1.1 m (`viewer/cut.ts`) | People read a plan by its doors, and testers looked for a way to turn them. Names on boxes covered the furniture. Whoever turns a door in the wrong direction first wants to see why it doesn't work there | Names hanging in the 3D scene, as while walking (blurred, and in the way); choosing the way on a menu (it names what one could point at); full walls on the model (from the side, they hide everything) |
| D19 | A drawn plan in PICO's app | The app shows the site in a panel, and hands the page to PICO Browser for VR (`pico-app/`). The two don't share their storage, so a plan that is being drawn travels in the address, after `#`, where no server sees it (`play/creative/address.ts`). Anyone can write an address, so that plan is only taken if the view can show it, its furniture and doors can only come from our own library, and Undo leads back to the plan that was there | Creative mode works without an account, and in the app it should lead into VR in one step | Saving it on the server (needs an account); passing it through the app's own web server (only there when the site is packed into the app) |
| D20 | The clear floor at doors | One definition of the floor a door needs on both sides (`viewer/doorZones.ts`): as wide as the door and as deep as its leaf reaches, or 0.8 m at doors wider than 1.2 m. The server has kept it free for uploads and edits all along (`door_clearances`; in front of a double door, as much as one of its leaves needs). Creative mode keeps it too: furniture is nudged out of it up to 0.6 m or refused, walls are refused, and a held door slides to where both sides are free. It is shown dashed (`viewer/zones.ts`) while someone holds something, and red where something stands in it. Whoever walks into it on their way through finds the door open, and it shuts behind them; only a shut leaf stops people | Testers found the many doors hard to get through: every one had to be aimed at and opened with E, and a leaf left open could block the next door. Creative mode kept only 0.3 m free | Always showing every zone (a plan full of dashed boxes); the walker opening every door they pass (opens doors along a hallway); no leaves at all (a plan is read by its doors); refusing plans from before that have something in a zone (they show it in red instead) |

## 3. System overview

```mermaid
flowchart LR
    subgraph Browser
        UI[React app<br/>auth · plans · edit panel · chat]
        R[Babylon.js loader<br/>scene spec → meshes]
        UI <--> R
    end

    subgraph VPS
        T[Traefik<br/>TLS · subdomain]
        subgraph APP[app container]
            API[FastAPI /api/*]
            SPA[Static SPA files /]
            ING[Ingestion pipeline]
            EDT[Edit engine + undo]
        end
        DB[(PostgreSQL 17<br/>internal network only)]
    end

    OAI[OpenAI API]

    UI -- HTTPS, JWT --> T --> API
    T --> SPA
    API --> ING --> DB
    API --> EDT --> DB
    ING -. furniture categories, layer classification .-> OAI
    EDT -. interpret text .-> OAI
```

The browser downloads the SPA from the same origin it calls for `/api`, so there is no cross-origin traffic in
production. React and Babylon.js run in the user's browser; they reach the backend through Traefik like any client.

## 4. Ingestion pipeline (implemented)

```
upload ─► [1 convert] ─► DXF ─┬─► [2 describe]  ─► drawing JSON ─► [AI classify] ─► layer roles ─┐ (rebuild)
                              │        ▲ same classifier                                         │
                              └─► [3 build] ───► building model ─► [check] ─► findings ─► [AI review] ─► decisions
                                       └─ furniture: catalog match → LLM fallback → wall-rule placement     │
                                                                  [fix + enforce] ◄─────────────────────────┘
                                                                        └─► checked model ─► [4 scene] ─► Babylon spec
```

An upload (`POST /api/plans`) returns at once with `status=processing`; a background job (`services/jobs.py`) runs the
stages (`plans.stage`: `queued → converting → reading → classifying → rebuilding → furniture → checking → rendering →
reviewing → fixing → saving`) and stores every result through `services/plan_store.py`. `plans.status`: `uploaded → processing →
parsed | failed`. The orchestration is `services/pipeline.py`; CPU-heavy steps (describe + build, checks) run in worker
processes (`services/workers.py`, `PARSE_WORKERS`, `PARSE_TIMEOUT_S`) so a huge drawing can't freeze the server.
AI steps need `OPENAI_API_KEY`; any AI failure falls back to the rule-based result and the findings' defaults, and is
noted in the plan's `report`. `POST /plans/{id}/process` re-runs everything (Retry); `POST /plans/{id}/parse` re-runs
synchronously with explicit parse options and without the AI steps; the demo plan and the seed skip the AI steps.

| Stage | Module | Output |
| --- | --- | --- |
| 1 Convert | `services/dwg_convert.py` | Detects DWG/DXF by content; runs `dwg2dxf` in the sandbox (D16); DXF cached in `plans.dxf_file` |
| 2 Describe | `services/drawing_reader.py` (+ `classify.py`, `layers.py`) | **Descriptive drawing JSON** in `plans.drawing`: DXF version, units, extents, summary by category, layers (types + categories), blocks (insert count, category, entity types), and every model-space entity with raw geometry (drawing units), `category`, and the `reason` it was chosen |
| 3 Build | `services/dxf_parser.py` (+ `plain_lines.py`, `round_walls.py`, `window_walls.py`, `double_lines.py`, `half_open.py`, `room_labels.py`, `furniture_catalog.py`, `furniture_placement.py`, `furniture_llm.py`, `geometry.py`) | **Building model** in `plans.model`: walls (auto-detected centerline / double-line, multi-leaf walls merged, split walls re-joined, corners closed, round walls as rows of straight pieces), openings snapped onto walls, rooms from outlines + text labels, furniture. Units checked against the width of the doors (three of four examples declare wrong ones). Geometry outside the building outline is ignored. Of a picture or PDF, `raster_plan.py` makes the same model, without stage 2 (§4.6) |
| 4 Scene | `services/babylon_scene.py` | **Babylon scene spec** in `plans.scene`, regenerated after every edit |

Classification signals, strongest first (`classify.py`): block names in English, Spanish, Italian, French, German,
Portuguese and Catalan (`door/puerta/porte/tür`, `window/ventana/fenster`, `bed/cama/letto`, …; cryptic names count as
doors only if the block contains a swing arc); layer-name globs from settings in the same languages (`WALL*`, `*-WALL*`,
`MUR*`, `*WAND*`, `CARPINTERIA*`, `SUPERFICIE*`, `MUEBLE*`, …; the lists are in `config.py`); geometry (on mixed opening
layers, a block with an arc is a door). What rooms are called is in `room_names.py`, for the parser and the guardrails.
Categories:
`wall | window | door | room | room_label | furniture | annotation | hatch | other`.

Drawings from American offices, and everything that Revit exports, number their doors, windows and walls: a circle or
hexagon beside each of them, on layers such as `A-DOOR-IDEN`. Blocks named as tags and layers named after what is written
on them (`ANNOTATION_WORDS`) are therefore never doors, windows or walls, unless a layer is given by its full name. A
room's tag gives the room its name: one of the block's attributes, or a text in it.

Inspect a drawing without the API: `backend/scripts/dwg_to_json.py <file.dwg>` writes the drawing JSON and prints the
classification summary.

Results on `/examples` (from `backend/README.md`): call center → 43 walls, 11 windows, 17 doors, 13 labelled rooms,
20 furniture models; apartment → 26 walls, 6 windows, 7 doors, 8 rooms, 17 furniture models.

### 4.1 Why keep JSON between DWG and Babylon.js

Going DWG → Babylon code directly would be quick to write once, but every misclassification would be invisible and
permanent. The JSON stages give us (a) a human-readable dump to debug a new drawing convention, (b) a small, structured
surface where an LLM can correct classification mistakes, (c) a stable model with IDs for live edits and undo, and
(d) a contract that lets frontend and backend work in parallel against fixtures.

### 4.2 LLM layer/block classification — implemented (`services/llm_classify.py`, `api/ai.py`)

Runs automatically for every upload (stage `classifying`): when the proposal differs from the rules, the drawing is
read again with it (stage `rebuilding`) and kept unless it loses most of the walls (< 30 % of the rules' count). The
roles used are stored in `plans.parse_options`. The endpoint below remains for API use; its UI button is hidden.

Input: the drawing JSON **without entities** (`GET /api/plans/{id}/drawing?entities=false`: layers, blocks, counts,
categories assigned by rules, a few sample texts). Output (structured): **parse options**, i.e. layer lists
(`wallLayers`, `windowLayers`, `doorLayers`, `roomLayers`, `furnitureLayers`, …) plus per-block category overrides,
with a confidence per item. `POST /api/plans/{id}/classify[?apply=true]` returns the proposal and, when applied,
re-runs the pipeline with those options. Because `ParseOptions` already accepts layer lists, the builder does not
change; block overrides are the only new parse option (`blockOverrides: {blockName: door|window|bed|…|ignore}`,
case-insensitive, checked before every other rule). Names not in the drawing and items below `minConfidence`
(default 0.5) are dropped and listed in `dropped`. The drawing JSON is stored even when building fails, so a plan with
`status=failed` ("no walls found") can still be classified.

### 4.3 LLM review pass — implemented (`services/reviewer.py`, `api/ai.py`)

1. Compute a **suspects list** deterministically: walls shorter than 0.3 m, walls with no connected endpoint, openings
   that failed to snap, furniture outside every room outline, rooms without a label, entries in
   `parseStats.unresolvedFurnitureBlocks`.
2. Send suspects + the guardrail **findings** with their options (§4.4) + parse warnings + stats (not the whole model)
   to the LLM. During upload this is one call (stage `reviewing`); it also returns one decision per finding.
3. The LLM returns patches from a **review allowlist**: `delete_wall {wallId}`, `merge_walls {wallIds}`,
   `set_opening_type {openingId, type}`, `delete_opening {openingId}`, `set_furniture_category {furnitureId, category}`,
   `delete_furniture {furnitureId}`, `rename_room {roomId, name}`.
4. Each patch runs through the **same edit engine** as UI edits (validation, undo snapshot, `plan_edits.source =
   "review"`). `POST /api/plans/{id}/review[?apply=true]` returns applied and rejected patches with reasons.
   Without `apply`, patches are validated in sequence on a copy (`status: valid | rejected`). Review operations are
   not accepted by `POST /edits`, so the UI allowlist stays small. No suspects means no LLM call. During upload the
   patches are applied before the model is first stored (no undo entries); the endpoint's UI button is hidden.

### 4.4 Guardrails: nothing impossible reaches the 3D scene — implemented (`services/guardrails/`)

Code detects every violation and precomputes the possible fixes, each an allowlisted, validated edit; the AI picks one
option per finding with a reason (`report.findings[].decision / decidedBy / reason`); without AI the default applies. The
AI can choose, never invent geometry.

| Rule | Detection | Options (default **bold**) |
| --- | --- | --- |
| **Furniture never cuts into a wall** (doorways included), **the floor in front of a door, a room's walking path, or other furniture**; only a chair may sit up to 20 cm under a table/desk. Also enforced after every manual and chat edit | Oriented footprints as rendered vs wall boxes as rendered (joint extensions included) and door clearances (`door_clearances`: as wide as the door and as deep as it is wide on both sides, so any swing fits; 0.8 m deep for doors wider than 1.2 m), separating-axis test, 1 cm tolerance. Walking paths (`make_walkable`): on a 10 cm raster, every room's doors must be joined by a path 0.9 m wide (the walker is 0.6 m); where furniture blocks it, the way that needs the least furniture pushed aside (removal counts 25×) becomes 0.9 m boxes that `settle` keeps clear, up to 3 rounds | **accept** the gentle fix (move ≤ 35 cm and/or shrink to ≥ 85 %, cheapest clear spot; bigger, more important pieces keep their spot), remove this item, remove the other one. Moves under 3 cm are applied without asking |
| Furniture fits the drawing | `rendered_footprint`: the model fills the drawn outline exactly when its proportions allow (≤ 2.25× off), else keeps believable proportions inside the outline; never larger than drawn (a 7 ft bed is drawn 7 ft) | — |
| No window between two indoor spaces | Raster of the plan (10 cm cells): free areas = rooms; outdoors = connected to the drawing's border *and* open to the sky in ≥ 3 of 8 directions (so a building with a gap in its facade still has an inside) | turn it into a door, remove it, **keep** (glazed partition) |
| Every room has an entrance; the building has an exterior door | Room graph: rooms ≥ 1.5 m² and ≥ 0.6 m wide, joined by doors; components not reachable from the main part | turn a window on its boundary into a door, remove a 0.5–1.5 m wall closing it (a door leaf drawn on the wall layer), add a 0.8–0.9 m door on a shared wall (up to 3 candidates, circulation rooms first), **keep** (shaft, light well) |
| Furniture outside the building | Farther than 0.3 m outside the convex outline of the walls | **remove** (> 1.5 m from any wall: legend/library symbols), **keep** (closer: terrace) |
| No holes in the facade | A wall end in mid-air whose line reaches another wall (or a collinear piece) within 0.6–4 m, with the building's outline on one side only | **entrance** (wall + 0.9 m door), glazing, plain wall, keep open |
| No room misses a whole outer wall (open to the street) unless it is a balcony, terrace, veranda or yard | Two free wall ends 1–12 m apart whose connecting line runs along the building's outline and crosses no wall | **window** (a wall with a window 1.3x the building's typical window), door, plain wall, keep (**default** when the room is named balcony/terrace/patio…) |
| Furniture from contradictory contexts never shares a room | A free area (after the default seals) holding bathroom fixtures (toilet, shower, bathtub) and a kitchen unit/stove, kitchen sink, fridge, or living/sleeping furniture (a washbasin is fine, and so is a kitchen + bed or sofa) | remove the non-bathroom group or the bathroom group (**default** by the room's name, else the smaller group), keep (a wall between two rooms is missing) |
| Furniture belongs in its labelled room (upload only; manual edits may place anything) | Room type from the labels in a free area (bathroom, kitchen, bedroom, living/dining, office, studio, in seven languages; several types = open plan, a category is out of place only when every type forbids it): bath fixtures only in bathrooms; beds, nightstands, dressers not in kitchens; kitchen units, sinks, fridges not in bedrooms or bathrooms; beds not in living rooms or offices. Unlabelled rooms, halls, storage and terraces are not judged; items already in an incompatible-furniture finding are skipped | **remove** (when something else in the room fits its label), **keep** (when nothing does: the label most likely names a neighbouring room) |
| Hallways and passages are wide enough to walk (0.9 m) | The walking-path raster with furniture ignored: the only way between two doors of a room passes closer than 0.45 m to walls (but leaves the 0.6 m walker through); the narrowest pair of parallel walls flanking it | **widen** (`shift_wall`, guardrails only: the wall moves out by the shortfall, ≤ 0.6 m, and the walls meeting it at right angles stretch; into the bigger room behind it by default, outdoors last), widen the other wall, keep |
| A bathroom has doors or none, never a door plus a door-free connection (bathrooms only: other rooms may be open to each other) | Bathrooms found by their fixtures (toilet, shower, bathtub; labels are often printed beside the room); another room's label in the same free area; the hole whose closing separates them. Not a finding: a lone "Room 12" there (the bathroom's own name), or a hole that is the only way into what is behind it | **wall** (when the bathroom has a door), door, keep (only offered when it has no door) |

The parser feeds these checks better geometry first: a window or door filling the gap between a wall's end and
the next wall extends that wall; doors hang on the wall line through their swing arc's hinge and closed end (a
door block's square outline touches two walls), also when the block is mirrored or stretched, and on the wall whose
lines have a gap there; the arc also tells which way the door opens (`drawn_doors.py`); two doors whose leaves meet when
they are closed, and that open to the same side, are one double door; a door that fills a hallway or closet from side to
side gets a thin wall of its own; two lines on a layer for the wall above openings ("MURO-PROY", "A-WALL-HEAD") with no
door between them are a doorway without one, in 3D, too; an open leaf drawn as loose lines beside its arc is no door of
its own; a cryptic door-like name with an arc is not a door on a sanitary layer (shower trays).

The two faces of a wall (`double_lines.py`): of all pairs of lines 5 to 50 cm apart, the widest come first, so that a wall
with several layers stays one. Pairs shorter than 0.3 m rank after the long ones and count only when they cover most of
both lines. What is left of a wall beside an opening (a *stub*, shorter than the wall is thick) counts when it goes on
from a longer piece on the same line. The lines across a wall's ends are no faces. Lines that are left over then may be
the faces of a wall up to 1 m thick, as in old houses: here the closest ones come first, and nothing may be between them.
When nothing says that the lines are about walls, a wall has to end at such a thick one, and a closed box is none (a sofa,
the frame around a sheet).

Lines that are no faces, though they are on the layer of the walls (`wall_lines.py`): five or more that are as far from
each other, such as steps and the joints between tiles, and what stands in front of a face and ends there, such as a
handrail. The first and the last line of such a row may be faces after all, but only where no other wall wants them. Two
dashed lines beside each other show what is above, or torn down (`Dashes` in `visible.py`). One dashed line may be a face:
some plans show with it how far a wall goes that is the neighbors', too. Dashes that are too small or too large to be
seen in the whole plan don't count, and neither do any when most of the walls have some.

Round walls (`round_walls.py`): the building model has only straight walls, so two arcs around (nearly) one center, a
wall's thickness apart, become a row of straight pieces that stay within 2 cm of the arc. A door in it hangs in one
piece, and a window is cut into one window per piece. Arcs without a partner are no walls (door swings, columns),
except where walls are drawn as single lines: there, only an arc around the end of a line is a door's swing.

Walls of windows (`window_walls.py`): an outer wall that is glass from side to side has no lines of its own, so nothing
would hold its windows. Windows that stand side by side (up to 0.5 m apart, with the doors between them) are one row;
a row becomes a wall when no wall goes through it and both of its ends are at a wall or at another such row (a bay
window). It is as thick as the wall it goes on from, else as the windows are drawn. A single line on a window layer
that runs along a wall is none (curtains, an open window). Where there are short piers between the windows, these
count as wall when a window begins at their end (*stubs*, above). Two pieces of a wall join over a gap only when doors
and windows fill at least half of it: the open leaf of a door around the corner may reach into a wide opening.

What isn't drawn as lines (`plain_lines.py`): `read_dxf` puts plain lines in the place of multilines (with the gaps that
were cut into them) and of objects that ezdxf doesn't know but that have a picture saved with them (AutoCAD
Architecture's `AEC_WALL`). Objects without one are left out with a warning. Filled areas on a wall layer (hatches,
solids) count by their outline when there are hardly any lines on such layers, and a polyline with a width is a wall
as thick as that.

What one sees (`visible.py`): there is more in a drawing than it shows. `read_dxf` drops what is invisible, such as the
other variants in a dynamic block, and such a block goes by its own name instead of "*U23". What is on a layer that is
off or frozen is collected apart (`_Collected.hidden`). A frozen layer hides all of a block that is put on it, one that
is off only what isn't on another layer. It counts only where one sees nothing of its kind: walls when less than a
quarter of all are visible, doors, windows, outlines and names of rooms when there are none. Hidden furniture stays
out. Warnings say so.

How large a unit is (`drawing_units.py`): `$INSUNITS` counts when the doors confirm it, or when it makes the building 2
to 300 m across and the doors don't say otherwise. A new drawing in AutoCAD is in inches, whatever is drawn in it then:
three of the four real drawings in `examples/` name a wrong unit. When at least three doors, and half of them, are 0.55
to 1.25 m wide in one unit, it is that. A drawing as large as its print gets the scale that makes its doors 0.8 m wide.
Without doors, one that shows lengths in feet and inches (`$LUNITS`) is in inches, and others go by their size. Whenever
it isn't what the header says, a warning tells. The doors are those that are known by name, or else what looks like one
(`drawn_shapes.py`): a leaf, and the arc that its end swings along, which may also be many short lines, or a part of an
ellipse in a block that was stretched.

Doors without a swing (`half_open.py`): many American plans only show the leaf, half open. A line of 0.55 to 1.3 m that
begins where a wall ends, 15 to 80° from its direction, is one when the wall goes on, or another one is across, behind
a gap as wide as the line is long. For two leaves that face each other, the gap is twice as wide. They are looked for on
the layers for doors and among the lines of the walls. Those on a layer for doors may be open up to 93°. Among the lines
of the walls, one that is open that far, or that has its hinge in a corner of the room, has to have more that speaks for
it: the end of a wall across looks the same.

Rooms' names (`room_labels.py`): a text belongs to the room that its middle is in, and only when that is in a wall, to
the one where it starts. How wide a text is, is a guess from its letters. Texts of one height and layer that are closely
under each other, with no wall between them, are lines of one name when they name a room together and the lower one is a
part of that ("LIVING" / "ROOM", not "KITCHEN" / "TILE FLOOR"). More than three are a list. In a mirrored block, some
entities are seen from their back, so their points and angles go through `ocs().to_wcs()`. A room without a name goes by
its number ("Room 101"), if that is on a layer for rooms or in a room's tag. Notes on stairs and holes ("UP", "OPEN TO
BELOW") and the title of the plan are no names.

### 4.5 Visual review — implemented (`services/plan_images.py`)

Before the review (stage `rendering`, in a worker process), two pictures are drawn at the same scale and crop
(the building + 0.6 m, 1600 px on the long side): the **original drawing** (every layer, grey levels on white,
via ezdxf + matplotlib) and the **model** built from it (walls grey, doors orange and windows blue with their IDs,
furniture footprints with ID, category and facing arrow, room names). They go into the same review call as the
suspects and findings (a vision model, `detail: high`), so it costs no extra call. The answer adds `rooms`: for
every room, what the drawing shows, what the model has, whether they match, and a note; mismatches are fixed with
the same allowlisted patches (IDs only; no new geometry except through finding options), and the pictures ground
the decisions on findings. The comparison is stored in `report.visual` and summarised in the plan's activity log.
If rendering fails, the review runs without pictures and a note says so.

`resolve` applies the review patches, then the chosen options, then `settle` (the furniture rule) on the result, so the
hard rule holds whatever was decided. A corrected item keeps its drawn footprint in `drawn`. The same `settle` runs after
every manual edit and scene replacement (a wall moved into a sofa pushes the sofa out, listed in `affectedIds`).
Everything is stored in the building model, so re-rendering keeps the corrections; `plans.report` (`PlanDetail.report`)
records the AI use, the classification summary, findings with decisions, changes, and notes, and the plan page shows a
summary in its activity log.

### 4.6 Pictures and PDFs — implemented (`services/raster_plan.py`)

A picture has no layers and no lines, only dark and light. The building model is made with classic image processing; only
the furniture comes from a trained model (`furniture_detector.py`, `detector/`). All later stages are the same as for a
drawing. In pixels until the scale is known:

1. **The page** (`raster_page.py`). The file is decoded in the sandbox (D16), as shades of gray. Ink is what is narrower,
   the dark or the light, so blueprints and dark mode are inverted. A table around the paper or the black edges of a scan
   are what touches the edge of the picture and is darker than the paper, unless many lines go on from there. They become
   white, as does a dark bar with writing along an edge, and shadows are evened out. Most lines of a plan have one of two
   directions: that tells how a page is turned (up to 20°), and from where a photo was taken. Below 1600 px, the picture
   is enlarged, up to three times. Ink is what is much darker than the paper, and also a thin line that is no more than
   gray, as in a small picture. Such a line is followed to where it is hardly gray any more (`_with_lines`).
2. **Walls** (`raster_walls.py`) are thick strokes, gray areas, two lines each (`raster_outlines.py`), or areas with a
   pattern of lines in them. `_find_walls` tries these one after the other, and what gives the most of a plan counts: the
   area of the rooms (`plan_area`), and how many of the gaps between the walls make sense (`looks_right`). How thick
   walls are is read from the ink: strokes are grouped by their thickness, and there may be several kinds, such as outer
   walls and partitions. Of two lines each, walls are what goes around corners and is equally thick everywhere, and what
   goes on from there. In a herringbone floor, any two boards that meet are such a corner, so small ones only count in
   line with a larger piece (`_crumbs`). To find walls with a pattern (`raster_hatch.py`), the gaps between its lines are
   closed, wider and wider ones, until the plan gets no better. That also joins the lines of windows, tiles, words and
   furniture. But the lines in walls are slanted in nearly every plan, and hardly any others are, so walls are what has
   as much of such edges in it as most of it has (`_hatched`). Only where that finds no plan, any pattern counts
   (`_patterned`). The search ends early only with walls that are right for sure (`_Found.is_plan`). Then once more with
   only the plan in the picture (`_closer`), because a page may be much larger.
3. **What is no wall** (`raster_strays.py`): the leaves of open doors, the back of a bed along a wall, a sofa, a frame
   around the page with its title block, a logo.
4. **Gaps** (`raster_gaps.py`). From every end of a wall it goes straight ahead to the next one. A quarter circle around
   a hinge at either side, with or without the leaf, is a door that opens that way (`raster_swings.py`), and two that
   meet in the middle are a double door; if the leaf isn't drawn wide open, the circle ends where the leaf does. A dashed
   circle is told by its dashes, which are equally long and equally far apart (`evenly`), and as soon as one door has
   them, the others are looked at again with the same distance (`more_doors`). A line across the gap, inside the wall, is
   glass, and so is a gray box; where there is nothing, it is a doorway. With lines along both faces of the wall, but none
   between them, a door has a threshold. The joints of a tile floor look like all of these, but there are more of them
   beside the wall, equally far apart (`_in_pattern`), or beside the circle (`_is_a_line`). Some gaps don't go from one
   wall to the next: a door may fill a hallway from side to side, or have a window beside it. There a short post is put in
   (`raster_posts.py`), which also makes a wall longer that is only gray for a while, below a watermark. And the slanted
   sides of a bay window are found by the two faces of the wall, which lead from one side to the next (`raster_bays.py`).
   Any two slanted lines may be such sides, so the faces are looked for at all positions at once, and only what has both
   gets a closer look. In the end, each leaf is measured where its circle is darkest (`exact_leaf`).
5. **Rooms** (`raster_rooms.py`) tell what a gap itself doesn't: a window leads outside, and there is a way into every
   room. So a line across a gap between two rooms is a sliding door if there is no other way in; an empty gap in an outer
   wall is a window, if doors are drawn with their swing, and otherwise all but one are, the way into the building; and
   lines along the inner side of the wall only are the back of a sofa.
6. **Scale.** At the right one, most doors are 0.7, 0.8 or 0.9 m wide (`_by_doors`): 2 to 3 % off on average, more in a
   small flat with few doors. `_about` tells before that what is a door: tiles and words have many small quarter circles,
   but not in a wall that is longer than the door is wide, and if they were doors, the walls would be half a meter thick.
   Without doors, walls are 0.15 m thick. It can also be given.
7. **Furniture.** The detector finds much less in a picture with twice or half as many pixels per meter as the ones it
   learned from. So it comes last, when the scale is known, and sees the plan clean, straight, without its surroundings,
   and at 80 pixels per meter (`detect_in_plan`). What it sees in the walls is left out: a dark end of a wall beside a
   window looks like a shelf.

`is_no_plan` refuses pages of text and photos, where the pieces are short, enclose nothing and end anywhere. Rooms have
no names, unless the AI review reads them in the picture. Round walls are not found, nor are slanted ones of two lines
each, unless they are the windows of a bay.

## 5. Canonical building model

Source of truth: `backend/app/schemas/building.py` (Pydantic, camelCase on the wire). All lengths in meters, plan
coordinates `(x, y)`.

```json
{
  "schemaVersion": 1,
  "units": "meters",
  "ceilingHeight": 3.048,
  "walls": [
    {
      "id": "wall_12", "start": [0, 0], "end": [5, 0], "thickness": 0.15, "height": 3.048,
      "openings": [
        { "id": "door_2",   "type": "door",   "offset": 0.4, "width": 0.91, "height": 2.134, "sillHeight": 0,
          "swing": { "atStart": true, "side": 1 }, "leaves": 1 },
        { "id": "window_3", "type": "window", "offset": 2.5, "width": 1.2,  "height": 1.219, "sillHeight": 0.762 }
      ]
    }
  ],
  "rooms": [
    { "id": "room_1", "name": "Call center 1", "polygon": [[0, 0], [5, 0], [5, 4], [0, 4]], "labelPosition": [2.5, 2] }
  ],
  "furniture": [
    {
      "id": "furniture_7", "category": "chair", "model": "chair_by_quaternius.glb",
      "sourceBlock": "SILLA", "matchedBy": "block_name",
      "position": [10.4, 6.2], "facing": [0, -1],
      "width": 0.6, "depth": 0.6, "height": 0.9
    }
  ]
}
```

| Field | Rule |
| --- | --- |
| `offset` | Distance along the wall from `start` to the opening's left edge |
| `swing` | Which way a door is drawn to open, seen along the wall from `start` to `end`: the hinge at the near side of the doorway (`atStart`) or the far one, and to the left (`side` 1) or right (-1). `null` when the drawing doesn't tell |
| `leaves` | How many leaves a door is drawn with: 1, 2 (a double door, with a hinge on both sides of the doorway), or 0 (a doorway without a door). `null` when the drawing doesn't tell |
| Heights (settings) | wall = ceiling = `10 ft`; door sill 0, height `7 ft`; window sill `2.5 ft`, height `4 ft` (top at 6.5 ft) |
| Furniture `category` | `bed`, `chair`, `sofa`, `desk`, `table`, `closet`, `toilet`, `bathtub`, `shower`, `sink` (a kitchen's or a washbasin: its `model` says which, `kind_of`), `kitchen` (counter/cabinet unit), `fridge`, `cabinet` (low or filing), `dresser`, `nightstand`, `bookshelf` (`schemas/parse.py FURNITURE_CATEGORIES`) |
| Furniture `model` | GLB file name from the catalog (`furniture_catalog.py`) |
| Furniture `matchedBy` | `block_name`, `layer`, `size`, `llm`, `manual` |
| Furniture `facing` | Unit vector (plan coordinates) the model's front points to |
| `width` / `depth` | Footprint across / along `facing`, from the drawing (or the corrected size, §4.4); `height` from the model's typical size |
| Furniture `drawn` | The footprint as drawn (`position`, `width`, `depth`) when the guardrails moved or resized the item, else absent |
| IDs | Stable across edits; regenerated only on re-parse |

When the model's shape changes incompatibly, bump `schemaVersion` and update the fixtures (see the implementation
plan).

## 6. Babylon scene spec

Source of truth: `backend/app/schemas/babylon.py`, generated by `services/babylon_scene.py`. Babylon world space,
meters, **y up; plan x → x, plan y → z**.

| Element | Spec |
| --- | --- |
| `meshes[]` | Boxes `{id, kind, wallId, openingId, position (center), size [along wall, height, thickness], rotationY}`; `kind ∈ wall, header, sill, glass, floor, ceiling, ground, boundary, sky` |
| Map end (D13) | `ground` box to `mapBounds` (+ under the walls), four `boundary` walls (10 m, solid), one `sky` box on top. The viewer keeps them invisible and draws a fenced lot and a neighborhood in their place |
| Walls | One height (10 ft). Split into `wall` boxes around openings; connected ends are extended to where the outer faces meet, so corners close at any angle (`_end_extension`, and `reach` in the browser's copy) |
| Doors | Open from 0 to 7 ft; a `header` box of the wall's thickness from 7 ft to the wall top |
| Windows | Open from 2.5 to 6.5 ft; a `sill` box below, a `header` above, a thin `glass` pane in between |
| `openings[]` | Opening centers, sizes, and rotation (for picking and highlighting); doors of up to 1.2 m carry a `leaf`, double doors of up to 2.4 m a `secondLeaf`, too |
| Door `leaf` | `{url, hinge, rotationY, swing, modelPosition, modelRotationY, scaling, size}`: the door GLB on a pivot at the hinge; `rotationY + swing` = open (88°). `services/doors.py` tries both jambs × both sides and keeps the swing that sweeps through no furniture or other wall; ties go to the way the door is drawn (`swing`), then to the hinge nearer a corner. An open leaf must never cut the 0.9 m walking path between two doors of the room it opens into (so it never stands across a hallway or in front of another doorway): that comes before everything else, and a door that would block whichever way it opens gets no leaf. For the way a door is drawn, it is enough that the 0.6 m walker gets past it. Doors whose swings can meet choose together so no two leaves sweep the same floor; when no combination works, the narrower door gets no leaf (an open doorway). The two leaves of a double door open to the same side, and count as one door in all of this |
| `furniture[]` | `{id, category, model, url, position, rotationY, scaling, footprintCenter, footprint, facing}`; `url` is `/furniture/<file>`, served from `frontend/public/furniture/` |
| `rooms[]` | Label positions |
| `camera` | First-person spawn point at eye height (6 ft walker: 1.709 m), `bodyHeight`, plus a target. The roomiest room label (≥ 0.5 m clear); without one, the roomiest spot on a 0.5 m grid over the rooms' floor, never inside a wall or furniture. The viewer starts a walk where there is more to see (§7, "Loading") |
| `materials` | Color + alpha per mesh `kind` |
| `bounds` · `mapBounds` | Building extents · the walkable map (building + `MAP_MARGIN`) |

Furniture: the GLBs have inconsistent native scales and origins, so the catalog stores each model's measured native
size and center, and the spec always carries an explicit per-axis `scaling`. Each model's `front` (the side its seat,
doors or drawers face once loaded: `+z` for most; the corner shower `-z`, the filing cabinet `+x`) was checked by
rendering it; the spec turns that side toward `facing` (and swaps width/depth for sideways fronts). The frontend parents
the imported glTF `__root__` to a `TransformNode` and applies `position`, `rotationY`, and `scaling` to it.

## 7. Frontend

React 19 + TypeScript 5 + Vite, React Router, `@babylonjs/core` + `@babylonjs/loaders` (glTF). For uploaded plans the
frontend does **no geometry reasoning**: it loads the backend's scene spec, builds meshes, handles input, and sends
allowlisted edit commands. Creative mode is the exception (D15): its plans never leave the browser. The 3D pages are
lazy-loaded so Babylon.js (~1.7 MB gzip) is not in the login/plan-list bundle. All of it is one file: in the 270 pieces it
comes in, a 3D page would ask for 228 scripts at once, and a Cloudflare Quick Tunnel refuses more than 200 requests at a time.
The build fails when a page needs more than 40 (`vite.config.ts`).

```
frontend/
  vite.config.ts            dev proxy: /api → VITE_API_TARGET (default http://localhost:8000); which scripts share a file
  public/furniture/         23 furniture GLBs + the door leaf → served at /furniture/*.glb
  public/outdoors/          skies and materials of the neighborhood (CC0, see CREDITS.md) (D13), made from the original
                            photos by scripts/make_outdoor_images.py
  public/landing/           the cabin on the front page, drawn and built (scripts/make-landing-pictures.mjs)
  e2e/smoke.mjs             browser smoke test (puppeteer-core + local Chrome), see §12; layout.mjs, outdoors.mjs,
                            finishes.mjs, play.mjs and xr.mjs need no backend; headset.mjs is their emulated headset, panel.mjs
                            opens the viewer's menus
  test/                     unit tests of the modules that need no browser (`npm test`)
  src/
    App.tsx                 routes: /login /register /plans /plans/:id /viewer /play /play/story/:job? /play/creative
                            (?for=<client> for paid work) /play/demo/:preset?; RequireAuth
    LoadAgain.tsx           what shows instead of a page that didn't load: it is loaded again, at last by a button
                            (`window.loadAgain` in index.html, which also asks again for the first script, styles and pictures)
    api/client.ts           fetch wrapper: JWT header, ApiError {status, code, message, problems}, 401 → logout
    api/endpoints.ts        one typed function per route used; api/schema.ts aliases over api/types.ts
    api/types.ts            generated from contracts/openapi.json (`npm run gen:types`)
    auth/                   AuthContext (token in localStorage, /me on start), AuthPage (login + register)
    styles.css              what all pages share; every part of the site has its own style file next to its components
    landing/                the front page; DrawnAndBuilt.tsx: a cabin as a drawing and in 3D, with a line to drag between them
    plans/PlanListPage.tsx  "Your plans": upload (button or drag & drop), sample, PlanCard with every plan's drawing (PlanThumb)
    plans/PlanPage.tsx      processing screen → viewer + edit panel + chat; applies edit results, handles 409/422
    plans/Processing.tsx    the pipeline's stages in five steps (steps.ts) while processing (polls GET /plans/{id}), error +
                            Retry when failed
    edit/                   EditPanel (selection editor, ceiling + all-windows), ChatBox (activity log), AiPanel; plainWords.ts
                            says the server's summaries without IDs
    viewer/
      ViewerPage.tsx        canvas, crosshair, click-to-select, overlay slot; loads once per `loadKey`
      Hud.tsx               the panel: view, and one drawer at a time: Materials.tsx or Sizes.tsx (units, height, room list)
      HowTo.tsx             how to walk, until someone has
      swings.ts             how doors swing, seen from above and on the model in a headset (D18)
      doorZones.ts          the clear floor a door needs, and who is about to walk through it; zones.ts draws it (D20)
      RoomNames.tsx         names and sizes on the plan from above, where nameSpots.ts finds free floor (D18)
      roomSizes.ts          measures the rooms, and finds which room a name in the drawing belongs to
      roomWords.ts          room names in English, from Spanish, Catalan, Italian, French, Portuguese and German
      cut.ts                low walls for the model on the table
      engine.ts             Viewer: load(spec, {keepCamera}), applyUpdate(spec, affectedIds), pick, select,
                            cameraForward; HighlightLayer selection
      firstView.ts          where a walk starts: the spot from which one sees most
      registry.ts           objectId (wallId / furniture id / room id) → nodes, for partial rebuilds
      load/boxes.ts         spec.meshes → boxes; collisions on wall/header/sill/glass/floor/ground/boundary
                            (ground and boundary walls invisible, no sky box)
      load/materials.ts     shared per-kind materials
      surroundings.ts       what is around the plan in first person: Surroundings presets (suburban street, countryside),
                            remembered in localStorage; built when first shown, again when the lot changes
      outdoors/             lot.ts (the assumed lot: fence line, street side, outside doors), suburban.ts and rural.ts
                            (what stands where), site.ts + groundMap.ts (paving; shadows and grass heights painted once
                            into one texture), geometry.ts (merges everything into ~50 meshes), fences.ts, houses.ts,
                            trees.ts, grass.ts (instanced blades around the walker, fewer on slow devices),
                            materials.ts (their shaders), landscape.ts (puts one setting together, with its sky)
      load/furniture.ts     one AssetContainer per GLB, instances under a TransformNode, invisible footprint colliders
      load/doors.ts         door leaves on hinge pivots (animated open/close, solid when shut), invisible doorway targets; opens
                            doors for whoever walks through (D20)
      load/labels.ts        room names that hang in the rooms while walking and in the headset
      cameras.ts            first-person UniversalCamera (WASD/arrows, pointer lock, gravity) ⇄ top-down ArcRotate
      fixtures.ts           contracts/fixtures/*.scene.json as lazy chunks for /viewer?fixture=<name>[&view=top]
      trail.ts, ghost.ts    dots on the floor that show the way; the thing someone is about to put down
      xr.ts                 the headset: sticks, keys, doors, the model on the table; xrComfort.ts (vignette, table),
                            xrCard.ts + xrGuide.ts (the card with the controls)
      xrBoard.ts            a page's words and questions in the headset, answered with the trigger
    play/                   story, creative and demo mode (D15)
      modes/                /play: the modes as a floor plan to walk into, also on the landing page
      career/               career.ts (levels, points, lives and pay), pay.ts (starting salaries and their sources), work.ts
                            (the jobs that pay), store.ts (the career in localStorage), and what both modes show of it: the
                            job sheet, the score, the paycheck, the hearts (D17)
      story/                jobs.ts (the jobs, as data), run.ts (plays them), board.ts (the same moment for a headset),
                            StoryPage, Result
      creative/             fit.ts (where a held thing goes, or why it can't), edit.ts and history.ts (changes and undo),
                            hands.ts and useHands.ts (holding things and turning doors, with mouse, crosshair, finger or the
                            trigger), Stencil.tsx (the drawing template), skills.ts (one hint at a time), saved.ts (the plan
                            in localStorage) and address.ts (or in the address, D19), useSaved.ts; for paid work clients.ts
                            (who wants what, as data), survey.ts (measures a plan), check.ts (compares the two), Wishes,
                            ClientSheet
      demo/                 presets.ts, tour.ts (works out a tour through any plan), turntable.ts (the dollhouse)
      plans/                build.ts (plan ⇄ scene spec), doors.ts (which way doors open, what they hit, and what stands in their
                            clear floor), drawn.ts (plans drawn in code), samples/ (plans read from drawings once) and
                            changed.ts (what creative and demo mode change on them), catalogue.ts and symbols.ts (furniture,
                            and how a plan draws it), rooms.ts (names rooms by what is in them)
      floor.ts              which room every spot belongs to; PlanMap.tsx draws it, track.ts notes where someone walked
      paths.ts              ways through doors and around furniture, for tours and "Show the way"
```

Behaviour:
- **Loading:** a walk starts where one sees farthest, and most of the furniture and the windows (`firstView.ts`). Spots every
  0.5 m are compared, in all directions, wherever one can walk to from `spec.camera`: that is the middle of a room, where a
  wall is often all there is to see. A page can also name a view of its own (`startView`, `START_VIEWS` for the public sample).
  Where walls don't close a room in, it is `spec.camera`, facing the most open direction. Edits, undo, and AI fixes call
  `applyUpdate` / `load(…, {keepCamera: true})`, so the walkthrough continues from the same spot.
- **`applyUpdate`:** disposes and recreates only the meshes of walls / furniture in `affectedIds` (an affected opening
  rebuilds its wall); `"building"` (e.g. ceiling height) rebuilds everything but keeps the camera.
- **Selection:** in first person (pointer locked) a click picks what is under the crosshair; in top-down, under the
  pointer. Openings select by `openingId`, walls by `wallId`, furniture by id (its footprint box is shown, because GLB
  instances can't be outlined). Floor/ceiling clear the selection.
- **Deleting:** a selected wall or piece of furniture has a Delete button; the Delete/Backspace key does the same
  (outside text fields). Chat understands "delete this" and "remove the sofa" (when there is exactly one). Undo
  restores it.
- **Edits:** sliders and buttons send `POST /edits` with `baseVersion`; chat sends `POST /interpret-edit` with
  `selectedId`, `cameraForward` (plan x/y of the view direction) and `apply=true`. `409 version_conflict` reloads the
  scene, `409 nothing_to_undo` and `422 problems` are shown in the activity log.
- **Processing:** after an upload the plan page shows the pipeline stages until the plan is `parsed` (then the scene
  loads and the activity log lists what the automatic checks changed) or `failed` (error + Retry).
- **AI panel:** hidden (`SHOW_AI_TOOLS = false` in `PlanPage.tsx`): classification and review run on every upload. The
  component and the `/review`, `/classify` endpoints are kept.
- **Doors:** they start closed. In first person, a door opens for whoever is about to walk through it, not for who
  walks past, and shuts 0.8 s after they have left its clear floor (D20). A door (or open doorway) under the crosshair within
  2.5 m can also be opened or closed with E; that one stays as it is, also across edits. A door swings on its hinge in 0.45 s,
  both leaves of a double door together, and blocks the walker only while it is shut.
- **The clear floor at doors** shows in creative mode while something is held, for the door under the pointer, and in red
  wherever something stands in it. Holding a thing over it says "The door needs this space."
- **Seen from above:** doors show how they swing, and names lie on the free floor (D18). In creative mode, a click on a door or
  on its quarter circle opens it another way, dragging the leaf takes the way under the pointer, and R turns a door in hand.
- **Map end:** the lot and its neighborhood are shown only in first person (top-down keeps the blueprint background,
  mixed reality your own room); the ground and the boundary walls behind the fence are invisible but solid, and so are
  the lot's tree trunks. If the walker ever falls below the floor or
  leaves `mapBounds`, it is put back at the spawn point.
- **Never stuck:** Babylon only stops the walker's own moves, so a collider overlapping its body (a door swung onto
  it, an edit or undo that put a wall or furniture where it stands) used to pin it in place. Every other frame,
  `freeTheWalker` tests a box 85 % of the walker's ellipsoid against solid colliders; one that overlaps stops
  colliding until the walker has left it. Floor, ground and the map's end always stay solid.
- First-person body: ellipsoid radius 0.3 m, 6 ft tall, eye height from `spec.camera.eyeHeight` (1.709 m), gravity on; GLB meshes
  don't collide, their footprint boxes do. Shared materials per `kind`, `freezeWorldMatrix()` on static meshes.

## 8. Backend

### 8.1 Module map

```
backend/app/
  main.py, spa.py         app factory, CORS (dev only), routers, production checks; spa.py serves STATIC_DIR
  config.py               settings: DB, JWT, seed, LibreDWG, OpenAI, layer patterns, height defaults
  db.py, models.py        async engine; users, plans, plan_edits
  api/
    auth.py               register, login, token (Swagger form), logout, me
    deps.py               SessionDep, SettingsDep, CurrentUser, the limits per visitor
    body_limit.py         refuses oversized requests before they are read
    plans.py              upload, demo, list/get/delete, parse, drawing, scene, file
    edits.py, interpret.py, ai.py (classify, review), health.py, errors.py
  schemas/                building, babylon, edits, parse, api
  services/
    dwg_convert.py        format detection + LibreDWG
    plan_image.py         decodes a picture or PDF, with a size limit; run in the sandbox
    sandbox.py            runs those two shut in (D16); sandbox_launcher.py is its Linux side
    drawing_reader.py     DXF → drawing JSON
    classify.py, layers.py  classification rules
    room_names.py         what rooms are called, in seven languages
    dxf_parser.py         DXF → building model
    double_lines.py       its walls: which two lines are the faces of one, also in old houses
    wall_lines.py         lines on the walls' layers that are none, such as steps, tiles and handrails
    round_walls.py        its round walls
    window_walls.py       its walls that are nothing but windows
    plain_lines.py        multilines, objects of other programs and filled areas as lines
    visible.py            what one sees of it: layers that are off, dynamic blocks
    drawing_units.py      how large its unit is, whatever its header says
    drawn_shapes.py       what is drawn in it, whatever that is called, and what looks like a door
    half_open.py          its doors that are drawn half open, without their swing
    drawn_doors.py        how its doors are drawn: one or two leaves or none, and which way they open (pictures, too)
    room_labels.py        its rooms' names: texts of one or several lines, tags
    raster_plan.py        picture or PDF → building model (§4.6)
    raster_page.py        the page in it: dark on white and straight, without the table it lies on
    raster_walls.py, raster_outlines.py, raster_hatch.py  its walls: thick strokes and areas, two lines each, hatched ones
    raster_lines.py, raster_swings.py    the other lines, and the swings of doors in them
    raster_gaps.py, raster_rooms.py      what is in the gaps between the walls, and what the rooms tell about that
    raster_posts.py, raster_bays.py      gaps that no wall ends at: doors across a hallway, the sides of a bay window
    raster_strays.py      what looks like a wall and is none
    furniture_detector.py furniture in a picture, by the trained model in detector/
    furniture_catalog.py, furniture_placement.py, furniture_llm.py, glb_bounds.py
    babylon_scene.py      model → scene spec (walls, openings, furniture, map end)
    doors.py              door leaves: hinge side and swing that clear furniture and each other
    edits.py, geometry.py allowlisted edits + validation
    interpreter.py        OpenAI + rule-based edit interpretation
    pipeline.py           §4 orchestration: read → AI classify → furniture → checks → AI review → fix
    guardrails/           §4.4 findings with options, decisions, the furniture rule (`settle`); modules in `__init__.py`
    jobs.py               background processing of uploads, stages, interrupted-job recovery
    workers.py            CPU-heavy steps in worker processes with a time limit
    plan_store.py         pipeline persistence, ownership, history, undo, optimistic versions
    auth.py               argon2id + JWT
    seed.py               idempotent dev account + sample plans
    llm.py                shared OpenAI client + structured calls (LLMUnavailable -> 503)
    llm_classify.py       §4.2 layer/block classification
    reviewer.py           §4.3 suspects + review patches + decisions on findings
    rate_limit.py         sliding window per visitor (IP) for logins, uploads and AI requests
    contracts.py          OpenAPI + scene fixtures for the frontend
  scripts/                dwg_to_json.py, seed.py, make_sample_dxf.py, export_openapi.py, export_fixtures.py
```

### 8.2 API

All `/api/plans*` and `/api/interpret-edit` routes require `Authorization: Bearer <jwt>`. A plan that belongs to
another user is treated as not found.

| Method & path | Purpose | Status |
| --- | --- | --- |
| `POST /api/auth/register` · `POST /api/auth/login` | `{username, password}` → `{accessToken, tokenType, expiresIn, user}` | done |
| `POST /api/auth/token` · `GET /api/auth/me` | OAuth2 form login (Swagger "Authorize") · current user | done |
| `POST /api/auth/logout` | End this login on the server; the account's other logins go on | done |
| `GET /api/health` | DB status, `dwg2dxf` availability, active interpreter (public) | done |
| `POST /api/plans` | Upload `.dwg` (or `.dxf`); returns `status=processing` and processes it in the background (`?parse=false` to only store) | done |
| `POST /api/plans/{id}/process` | Process again from scratch like an upload (Retry); `409 plan_processing` while running | done |
| `POST /api/plans/demo` | Built-in sample apartment for the caller | done |
| `GET /api/plans` · `GET/DELETE /api/plans/{id}` | Own plans | done |
| `POST /api/plans/{id}/parse` | Re-run now with explicit parse options (no AI steps, guardrails apply); clears edit history | done |
| `GET /api/plans/{id}/drawing[?entities=false]` | Descriptive drawing JSON | done |
| `GET /api/plans/{id}/scene` · `PUT …` | `{planId, version, model, babylon}` · replace the model (validated, undoable) | done |
| `GET /api/plans/{id}/file?kind=original\|dxf` | Download the upload or the converted DXF | done |
| `POST /api/plans/{id}/edits[?dryRun=true]` · `GET …` | Apply/preview one allowlisted edit · history | done |
| `POST /api/plans/{id}/undo` | Revert the latest edit | done |
| `POST /api/interpret-edit` | Text + `selectedId` + `planId` → typed command, validation, optional apply | done |
| `POST /api/plans/{id}/classify[?apply=true]` | LLM layer/block classification → parse options (§4.2) | done |
| `POST /api/plans/{id}/review[?apply=true]` | LLM review patches (§4.3) | done |

Edit allowlist: `resize_selected_window`, `resize_windows`, `set_ceiling_height` (2.1–6.0 m), `move_selected_wall`
(free-standing walls), `delete_wall` (with its doors and windows), `delete_furniture`. Every edit is undoable, and the
furniture rule (§4.4) is enforced on its result. Edit responses include `affectedIds`, the new `version`, `model`, and `babylon`. Sending
`baseVersion` returns `409` on conflicts. Rejected edits return `422` with machine-readable `problems`.

### 8.3 Auth

- Usernames 3–64 chars (`[A-Za-z0-9_.@-]`), stored lower-case; passwords 8–128 chars, hashed with argon2id. Login
  verifies against a dummy hash for unknown users so timing doesn't reveal which accounts exist.
- JWT HS256, claims `sub` (user id), `jti` (the token's own id), `iat`, `exp` (default one day, `JWT_EXPIRE_MINUTES`),
  no refresh tokens. Logging out stores the `jti` in `revoked_tokens` until the token would have expired, and every
  request checks it. It ends that one login, not the account's others: the demo account is shared.
  Without `JWT_SECRET` the backend uses a random per-process secret, so tokens die on restart. **Production must set
  it.**
- `CurrentUser` dependency in `api/deps.py`; `plan_store.get_plan(session, plan_id, owner_id)` enforces ownership.
- Register returns a token right away. The frontend keeps the token in `localStorage`, which is acceptable for the
  MVP because the app never renders user-supplied HTML.
- Rate limits: `LOGIN_RATE_LIMIT` (10) and `REGISTER_RATE_LIMIT` (5) attempts per minute per client IP → `429`
  with `Retry-After` (`/login` and `/token` share a bucket). An IPv6 /64 network counts as one client. In-process,
  which is fine for the single app container (§9.4).
- `APP_ENV=production` refuses to start without a `JWT_SECRET` of ≥ 32 characters or with the default seed password.
- Dev seed (`scripts/seed.py`, run on container start): account `demo` / `walkitecture-demo` owning the sample
  apartment and both `/examples` drawings. **Disable in production** with `SEED_USERNAME=` (empty) or set strong
  credentials.

### 8.4 Data model (PostgreSQL 17)

```mermaid
erDiagram
    users ||--o{ plans : owns
    plans ||--o{ plan_edits : has
    users {
        uuid id PK
        varchar username UK
        varchar password_hash
        timestamptz created_at
    }
    plans {
        uuid id PK
        uuid owner_id FK
        varchar filename
        varchar source_format
        int file_size
        bytea original_file
        bytea dxf_file
        varchar status
        varchar stage
        text error
        jsonb drawing
        jsonb model
        int model_version
        jsonb scene
        jsonb parse_warnings
        jsonb parse_stats
        jsonb parse_options
        jsonb report
        timestamptz created_at
        timestamptz updated_at
    }
    revoked_tokens {
        uuid id PK "the token's jti"
        timestamptz expires_at
    }
    plan_edits {
        bigint id PK
        uuid plan_id FK
        int version
        jsonb command
        jsonb previous_model
        jsonb affected_ids
        text summary
        varchar source
        timestamptz created_at
    }
```

Migrations (Alembic, run on container start): `0001_initial`, `0002_users_drawing_scene` (users, `plans.owner_id`,
`drawing`, `scene`), `0003_processing_checks` (`plans.stage`, `parse_options`, `report`). Plans created before 0002
have no owner and are invisible. `0004_revoked_tokens` adds logged-out tokens. New migrations continue from it; if two PRs add one in parallel, the second adds an `alembic merge heads` revision.
`plan_edits.source` values: `api | ui | openai | rules | review`.

## 9. Deployment

Live at **https://walkitecture.severyn.xyz** (VPS stack in `/opt/stacks/walkitecture`, Traefik network `web`).

### 9.1 Image

One root `Dockerfile` (compose build context = repo root):

1. `libredwg` stage — builds `dwg2dxf`.
2. `frontend` stage — `node:22-alpine`, `npm ci && npm run build` → `/web/dist` (includes `public/furniture/*.glb`).
3. `runtime` stage — Python 3.12 + uv + LibreDWG + `backend/` + `COPY --from=frontend /web/dist /app/static`.

With `STATIC_DIR` set (the image sets `/app/static`), `app/spa.py` serves real files from it (hashed `/assets/*`
cached as immutable) and `index.html` for any other non-API GET (client-side routing). Unknown `/api/*` paths keep
the JSON 404. Without `STATIC_DIR` (local `uvicorn`), `/` redirects to `/docs`. Runs as non-root user `app`;
startup = migrate → seed (if enabled) → uvicorn with `--proxy-headers`, trusting `X-Forwarded-For` from private networks only (`FORWARDED_ALLOW_IPS`).

### 9.2 Compose

- `docker-compose.yml` — local dev: `db` on `localhost:5433`, `backend` on `localhost:8000` (this computer only: the
  seeded login is public), at most `BACKEND_MEMORY_LIMIT` of memory, `/examples` mounted for the seed
  (dev seed defaults `demo` / `walkitecture-demo`). Frontend dev runs on the host: `cd frontend && npm run dev`
  (Vite, hot reload, proxies `/api` to `:8000`).
- `docker-compose.prod.yml` — VPS override: no published ports, `POSTGRES_PASSWORD` / `JWT_SECRET` / `APP_DOMAIN`
  required (compose fails fast without them), seeding **off unless `SEED_USERNAME` and `SEED_PASSWORD` are set in
  `.env`**, backend joins the external Traefik network (`TRAEFIK_NETWORK`, default `web`) with router labels for
  `Host(${APP_DOMAIN})`, entrypoint `websecure`, certresolver `letsencrypt`.
- `docker-compose.pi.yml` — Raspberry Pi override, without Traefik and without an open port: the app stays on
  `127.0.0.1:8000`, where `tailscale serve` picks it up, and the profile `public` adds `cloudflared`, which shares a network with
  the app but not with the database. The Pi downloads the image that CI puts on `ghcr.io` from `main` (job `publish`), and one drawing
  is read at a time within 1.2 GB, which fits 2 GB of memory. Same required secrets and seeding as above. Set up as [`docs/raspberry-pi.md`](docs/raspberry-pi.md) says.

Deploy / update on the VPS:

```bash
cd /opt/stacks/walkitecture && git pull --ff-only
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

`APP_ENV=production` (set by the prod override) makes the app refuse to start without a `JWT_SECRET` of ≥ 32
characters or with the default seed password; login/register are rate-limited per client IP (real IPs thanks to
`--forwarded-allow-ips`: private networks only, so an address a visitor makes up is skipped).

### 9.3 Environment variables

| Variable | Used by | Notes |
| --- | --- | --- |
| `POSTGRES_USER/PASSWORD/DB` | db, backend | strong password in production |
| `JWT_SECRET`, `JWT_EXPIRE_MINUTES` | backend | secret required in production (`openssl rand -hex 32`) |
| `SEED_USERNAME`, `SEED_PASSWORD`, `SEED_SAMPLE_PLANS` | backend | dev defaults `demo` / `walkitecture-demo`; empty username disables |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | backend | optional; rules-only without a key |
| `OPENAI_BASE_URL` | backend | empty = OpenAI. Another OpenAI-compatible service (images and JSON schemas needed); set the key and model to match, and leave `OPENAI_REASONING_EFFORT` empty if the model rejects it |
| `OPENAI_REASONING_EFFORT`, `OPENAI_TIMEOUT_S`, `OPENAI_MAX_RETRIES` | backend | default `high`, 300 s, 1 retry. Measured whole-plan classify on the apartment example: `high` 67–74 s, `medium` (model default) ~35 s, `low` ~22 s, `minimal` ~15 s. The old 30 s timeout made `medium` fail with `APITimeoutError` |
| `LLM_DAILY_CALLS` | backend | default 300: LLM calls per day (UTC) for the whole server, then rules only. This bounds the OpenAI bill whoever asks; an upload makes about 3 calls. A failed call may be retried once (`OPENAI_MAX_RETRIES`) |
| `AI_RATE_LIMIT`, `UPLOAD_RATE_LIMIT` | backend | per hour per visitor (IP): 60 chat edits, classify and review; 20 uploads and retries (0 disables). Not per account: new accounts are free, and the demo account is shared |
| `MAX_PLANS_PER_USER` | backend | default 100, as many as the plan list shows |
| `MAX_UPLOAD_MB` | backend | default 25 |
| `DECODER_MEMORY_MB` | backend | default 1536: memory for reading one DWG, picture or PDF in the sandbox (D16) |
| `BACKEND_MEMORY_LIMIT` | compose | default `3g` for the app container; keep it below the machine's memory. A big scan needs about 0.8 GB in each worker |
| `PROCESS_IN_BACKGROUND` | backend | default `true`: uploads return at once and are processed by a background job (tests set `false`) |
| `PARSE_WORKERS`, `PARSE_TIMEOUT_S` | backend | worker processes for CPU-heavy steps (default 2) and the time limit per step (300 s), after which the drawing fails as "too complex" instead of freezing the server |
| `APP_ENV` | backend | `production` (set by the prod override) enables the startup checks |
| `LOGIN_RATE_LIMIT`, `REGISTER_RATE_LIMIT` | backend | per-IP attempts per minute (0 disables) |
| `*_LAYERS` | backend | layer-name globs (see `backend/.env.example`) |
| `APP_DOMAIN`, `TRAEFIK_NETWORK`, `TRAEFIK_ENTRYPOINT`, `TRAEFIK_CERTRESOLVER` | prod compose | `walkitecture.severyn.xyz`, `web`, `websecure`, `letsencrypt` on our VPS |
| `COMPOSE_FILE`, `COMPOSE_PROFILES`, `TUNNEL_TOKEN` | compose on a Raspberry Pi | `docker-compose.yml:docker-compose.pi.yml`; `public` starts the Cloudflare Tunnel that the token belongs to |

### 9.4 One app container, for now

Some state lives in the memory of the server process. That is simple and right for one container, but a second one
(or `uvicorn --workers 2`) would break it without an error:

| What | With two containers | Before scaling |
| --- | --- | --- |
| Background jobs (`services/jobs.py`) | Each start marks every plan in `processing` as failed, also those the other container is working on | A queue in PostgreSQL (`SELECT … FOR UPDATE SKIP LOCKED`) or Redis, with the owner of a job stored |
| Limits per visitor (`services/rate_limit.py`) and the daily AI budget (`services/llm.py`) | Every container counts for itself, so the limits double | Count in Redis or PostgreSQL |
| `JWT_SECRET` left empty | Each has a random secret: logins work on one and fail on the other | Set it (production requires it) |

A restart also empties the counts, so the monthly limit in the OpenAI dashboard remains the last line of defense.

## 10. Security notes

- Uploaded files are untrusted input to C and C++ code (LibreDWG, OpenCV, PDFium), so they are decoded in a sandbox
  (D16): no secrets, no other files or processes, limited memory, CPU time and output. The server log says at
  startup whether Landlock is active. Test it with a hijacked decoder: `tests/test_sandbox.py`.
- Requests are refused by size before they are read: 2 MB for JSON, `MAX_UPLOAD_MB` for files (`api/body_limit.py`).
  A picture may have 100 megapixels, checked in its header: 20,000 × 20,000 empty pixels are a 1.6 MB PNG.
- Anyone can make an account, so spending is limited per day and per visitor, not only per account (§9.3).
- LLM output is **data**: always parsed against a schema and executed only through allowlisted, validated operations.
  No stored or generated code is executed in the browser.
- Ownership is enforced in one place (`plan_store.get_plan` with the caller's id).
- Secrets only via environment / git-ignored `.env`; Postgres is not reachable from the internet; the default seed
  credentials must never reach a public deployment.

## 11. Error handling

| Situation | Behaviour |
| --- | --- |
| Not a DWG/DXF / too large | `415` / `413`, nothing stored |
| Too many uploads or AI requests / plans | `429` with `Retry-After` / `409 too_many_plans` |
| Today's AI calls used up | like "LLM unavailable" below, until midnight UTC |
| Picture with too many pixels, or a file that unpacks to too much | plan saved with `status=failed` and what to do about it |
| Converter fails or times out | plan saved with `status=failed` and an `error` message; re-parse or delete |
| No walls found | fallback: layer `0` linework when wall layers are sparse; warning; `failed` if still empty. For a picture: `failed`, with the ways in which walls may be drawn |
| Furniture block not identified | LLM category if a key is set, otherwise listed in `parseStats.unresolvedFurnitureBlocks` |
| LLM unavailable | rules only; edits use the rule-based interpreter; classify/review return `503 llm_unavailable` |
| Invalid edit | `422` with `problems[]`; model unchanged |
| Version conflict | `409`; frontend refetches the scene |
| Some of a page's scripts don't arrive (busy connection, or the site was updated since) | the page says so and is loaded again once the server answers, up to five times in a row; after that there is a button (`index.html`, `LoadAgain.tsx`) |
| A tunnel refuses a page's styles, pictures or 3D models | they are asked for again, later each time (`index.html`, `viewer/load/patience.ts`) |

## 12. Testing

- **Backend (exists):** parser, edits, interpreter, furniture (every catalog model lands on its footprint front-first in
  all four directions), scene, doors, guardrails/pipeline/background job (`test_checks.py`, fake LLM), auth, seed,
  and API tests (`uv run pytest`).
  API tests need the compose database; the `/examples` end-to-end tests need `dwg2dxf` on the `PATH`.
- **Contract:** `tests/test_contracts.py` fails when `contracts/openapi.json` is stale, validates every
  `contracts/fixtures/*.scene.json` against `SceneResponse`, and checks the orientation fixture's semantics (plan
  y → z, glTF +z front, chair faces table); the frontend type-checks against the generated types.
- **Frontend:** `npm run build` type-checks against the generated contract types.
- **On every pull request** (`.github/workflows/ci.yml`): all of the above and the unit tests, ruff, ESLint
  (`npm run lint`), the migrations against the models, and the Docker image: built, started, converting `/examples` and
  running the tests that need `dwg2dxf`, on a PC's processor and on ARM, where it is also started as on a Raspberry Pi. The two example DWGs must be read as their scenes in `contracts/fixtures` show them. When the
  site or the app changes, `pico-apk.yml` also builds PICO's app with that site inside and runs its tests.
- **Browser smoke test:** `cd frontend && npm run e2e -- <baseUrl> [dwgFile]` (puppeteer-core driving the local
  Chrome): login redirect → register → sample plan → click a window in 3D → 50% wider → undo → look at a door, its hint
  appears, E opens and closes it → chat ceiling edit → AI panel hidden → (optional) upload a DWG, follow the processing
  stages, walk it, check the map end and the respawn guard → plan list → logout → public sample viewer → the
  `furniture-library` fixture loads and places every GLB. Fails on any step, 5xx, or page error. Needs a
  dev build (`npm run dev`) or a production URL; against production it registers a throwaway `e2e_*` account.
- **Unit tests:** `cd frontend && npm test` (node's own runner, no browser): room sizes, outlines, roofs and dividers;
  creative mode builds the same scene as the backend for every contract fixture, and its rules for where things go; demo
  tours walk through open doors and no walls; doors open all four ways and say what they hit; names find free floor; story
  mode's jobs can be walked to the end on their plans, and what is said about the plans is true; the career's rules, and for every client a plan that is drawn by the same rules as with the mouse
  and reaches 100 points, and what each missing thing costs.
- **Play test:** `npm run e2e:play -- <baseUrl> [part]` plays all three modes with the mouse, the keyboard and a finger, and
  in an emulated headset (Meta's `iwer`), where a whole job is answered with the trigger, and another with the keys. In the part `career` it hands in an
  empty plan, loses a life, draws what is missing with the mouse and gets paid. No backend needed. The parts are listed at the
  top of `e2e/play.mjs`.
- **Outdoors test:** `npm run e2e:outdoors -- <baseUrl>` lays both settings around every contract fixture and checks the
  fence on all four sides, grass in the yard but not in the house or on paths, clear doors, how much there is to draw,
  how the grass follows the device's speed, and that the fence and trees stop the walker. No backend needed.
- **Layout test:** `npm run e2e:layout -- <baseUrl>` opens the viewer, the plans and the front page on a desktop and on phones,
  upright and on their side: nothing covers the plan, buttons are large enough for a finger, dragging walks, turns and moves the
  line on the front page, and going back to the list of plans finds the same place. No backend needed.
- **Setbacks test:** `npm run e2e:setbacks -- <baseUrl>` answers for the server, badly: a login, the page of a plan that is
  being built and the list of plans get over an outage, nobody is called back by an upload that they left, a slider goes back
  when a change isn't possible, a change made right before leaving is kept, Undo shows what another tab has changed, and two
  tabs share one career. No backend needed.
- **Headset test:** `npm run e2e:xr -- <baseUrl>` walks a plan in an emulated headset, in VR and mixed reality, with controllers
  and with the keyboard alone, and checks the card, the vignette, the doors and the model on the table. No backend needed.
