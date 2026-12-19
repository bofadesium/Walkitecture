# Changelog

What changed recently, in plain language. Newest first. Every commit adds an entry here (see `CLAUDE.md`).

## 2026-12-19 — Furniture models: all public domain, true proportions, more variants

- **Every furniture model is now public domain (CC0)**, with its author and source listed in
  `frontend/public/furniture/CREDITS.md`. Seven models whose licence we couldn't confirm were replaced: the desk,
  the sideboard, both tables, the bookshelf and the filing cabinet now come from Kenney's Furniture Kit or are
  made in this repo (`backend/scripts/make_furniture_models.py` builds the round table and the filing cabinet).
- **The kitchen sink is a sink.** It used to be a stove and sink on a metal table. It is now a kitchen unit with a
  sink, and small sinks (or blocks named lavabo, basin, vanity) get a bathroom wash basin.
- **New variants:** coffee table (shallow tables 0.8–1.4 m long), narrow bookcase, wash basin, filing cabinet for
  small unnamed cabinets. Showers are a square glass cabin: the round one was picked whenever a tray had a drain
  circle, which every tray has.
- **Nothing squashed or stretched.** Each model's typical size now keeps the model's own proportions (chairs,
  armchairs, beds, toilets and dressers were up to 1.75x off). A test checks every model stays within 25%.
- **Every detector class** (the 16 classes of the image detector) gets a model from its box alone, with no block
  name; a test checks this for small to large boxes.
- **Old plans still work.** Plans saved with a retired model draw its replacement, and every plan gets the
  corrected heights.
- Re-exported the scene fixtures. 426 backend tests pass, including the real example drawings, and all 26 models
  load in the viewer's furniture library with no errors.
- Still open: the door leaf (`door_by_wesley_thompson.glb`, not furniture) has no confirmed licence yet.

## 2026-12-16 — PICO WebSpatial: the viewer as a PICO OS 6 spatial web app

- **PICO's WebSpatial SDK** (`@webspatial/react-sdk` 2.0) is now part of the frontend. On PICO OS 6, when the site
  runs as a web app, the viewer's info panel (stats, help, Enter VR / MR) floats in front of the 3D view as its own
  glass panel. Other browsers look exactly as before, and if WebSpatial fails to start the page still opens flat.
- **Installable on PICO OS 6:** the site now has a web app manifest (`/app.webmanifest`) with app icons, so PICO
  can run it as a standalone spatial web app. The server sends the manifest with the right file type.
- **README:** how to try it in the PICO Emulator with `pico-cli`, including the two gotchas found while testing
  (start the dev server on 127.0.0.1, and allow PICO Browser's one-time permission prompt).
- **Checked in PICO's own emulator** (PICO Emulator 6.3.1 via `pico-cli`): the walkthrough opens in PICO Browser,
  Enter VR and Enter MR both work there, and the spatial panel shows when it runs as a web app.

## 2026-12-15 — PICO headsets: VR and mixed reality

- **Walk a plan in a PICO headset.** In PICO Browser (PICO 4, 4 Ultra, Neo3, and other WebXR headsets such as
  Quest), the viewer shows **Enter VR** and **Enter MR** buttons. Nothing to install.
- **VR**: the life-size walkthrough with the sky and landscape. **MR**: the building over your real room through
  passthrough, with no sky and no ceiling.
- **Controllers:** left stick walks where you look, grip runs, right stick turns in 30° steps, trigger opens the door
  you point at (within 3 m), A / X shows the building as a model on a table in front of you and back, B / Y leaves.
  Walls, closed doors and furniture stop you as on the desktop, and the "never stuck" and "never off the map"
  guardrails also apply in the headset.
- You start where the walker stands, facing the same way, and when you leave the walker continues from where you
  walked to.
- **Headset test without a headset:** `npm run e2e:xr -- <url>` checks all of the above on an emulated headset
  (Meta's `iwer`, a new dev dependency). README has the PICO setup, including `adb reverse` for a local dev server.

## 2026-11-08 — Pitch deck notes kept off GitHub

- `PRESENTATION.md` (the pitch deck content) is no longer in the repository. It stays only on its author's
  computer and is git-ignored, so it won't be committed again by accident.

## 2026-11-08 — Pitch deck content and team notes

- **Pitch deck content** (`PRESENTATION.md`): the text, footer and picture for each of the 12 slides, in the
  same order as the Capital Hacks template. Each slide says which page of our `Walkitecture.pdf` draft to reuse
  or rebuild. It also has a cleanup list for the draft, a scoring map, a time budget per slide, a backup slide
  for questions and the submission rules (Google Slides, editor access for the judges, due 9 am). It leads with
  our main advantage: affordable ($0.25–1.00 per house), fast (minutes) and no extra input needed.
- **This changelog** and **`CLAUDE.md`**, the house rules for AI coding assistants: log every commit here,
  combine conflicting pushes instead of overwriting them, and run the tests before calling a feature done.
- Merged Chris's "Accuracy Fixes" and "Last minute fixes" from GitHub (summarised below). Everything passes
  after the merge: 353 backend tests, the drawing tests on the real example DWGs and the browser smoke test.

## 2026-11-08 — Accuracy fixes (Chris)

- **Doors stay usable.** Furniture is pushed out of the floor in front of every door, on both sides, or
  removed when there's no room for it. Every room keeps a 0.9 m walking path between its doors, also after
  manual and chat edits.
- **Door leaves never block anything.** An open door never stands across a hallway or in front of another
  doorway. Doors at a corner pick swings that never hit each other. If nothing works, the narrower door is
  left as an open doorway.
- **Hallways that are too narrow get widened.** If the only way between two doors is narrower than 0.9 m,
  one wall moves out by the shortfall, up to 60 cm, and the walls that meet it stretch to follow.
- **Furniture belongs in its labelled room.** On upload, things that clearly don't fit the room's label are
  removed, such as a bed in a room labelled kitchen or a toilet in a bedroom. Labels in English and Spanish
  are understood. Open-plan, unlabelled and storage rooms are left alone.
- **Never stuck in the 3D walk.** If a door swings shut onto you, or an edit or undo puts a wall or furniture
  where you stand, it stops blocking you until you step out of it. The floor and the map's edge always stay
  solid.
- **Better start point.** The walk starts in the roomiest room you can actually leave through a door, never
  inside a wall or furniture.
- **Fewer sealed doorways.** Overlapping pieces of one wall are now merged into a single wall. Before, a door
  could be cut into only one of the pieces while the other still filled the doorway (this sealed the call
  center's starting room).
