# Changelog

What changed recently, in plain language. Newest first. Every commit adds an entry here (see `CLAUDE.md`).

## 2027-01-02 — Each training, score and export of the detector runs in a fresh process

This is about training the furniture detector on the Jetson. Nothing changes in the app.

- **`train_loop.py` trains, scores and exports each in a process of its own,** which gives its memory back when it
  ends. On the Jetson, the GPU's memory is the computer's. Round 5's second round was trained in the process that
  had just scored the round before and exported it as the new champion. In each of its first two validations, the
  GPU's driver refused memory, and swap reached 6.8 of 8.2 GB. The training went on each time, but the next refusal
  could end it. The round before, trained in a process of its own, had none.
- **The loop itself no longer loads PyTorch.** It only waits for its steps.
- **Killing the loop still stops its training:** the kernel ends the step that runs with it.
- **A training starts its data loaders as before,** forked from it, as a program does on Linux. A process that
  was started to run a step would have started them the same way as itself, each with its own PyTorch.
- How it works: `apart`, `_step_begins` and `yolo` in `detector/train_loop.py`.
- Tested: 123 detector tests, 4 of them new. One runs steps in real new processes and gets their results and errors
  back, one kills a loop and checks that its step ends, one checks how a step starts processes of its own, and one
  that the loop loads no model itself: the stand-in for Ultralytics fails outside a step. ruff finds nothing new.
- On the Jetson, with Ultralytics, round 5's second round went on from epoch 4 in a fresh process. Its swap peaked
  at 4.3 GB, where it had reached 6.8, and the least memory free was 222 MB instead of 143. The driver still refused
  memory in 1 of its first 2 validations there, against 2 of 3 before, and the training went on each time.

## 2027-01-02 — The detector's training goes on where it was stopped

This is about training the furniture detector on the Jetson. Nothing changes in the app.

- **`train_loop.py --resume` finishes the round that was cut short,** from its last epoch, with the settings and optimizer
  state that it had. Then it scores that round like any other and goes on with the next one. Before, a loop that started
  again began a new round from the best model so far, and the epochs of the stopped round were lost.
- **Rounds are numbered on from the last one,** so a loop that starts again writes over none of them. Its first round was
  called loop001 every time, the folder of a round that was there already.
- On the Jetson, round 5's first round, stopped after 15 of its 20 epochs, trains on from epoch 16 with Ultralytics' own
  resume, which is what `--resume` does.
- How it works: `cut_short`, `finish` and `settle` in `detector/train_loop.py`; the commands are in `detector/README.md`.
- Tested: 119 detector tests, 6 of them new, with a stand-in for Ultralytics. 5 of the new ones fail with the loop as it
  was. ruff.

## 2027-01-01 — A Raspberry Pi with 2 GB of memory is enough, and GitHub builds the app for it

- **The Pi no longer builds the app,** because one step of that needs 1.3 GB of memory by itself. GitHub builds it from `main`, when all
  checks have passed, and puts it on `ghcr.io`, where the Pi downloads it. The owner of the repository has to make that package public
  once. `LIBREDWG_JOBS` is gone again.
- **It fits 2 GB.** On a Pi, the app reads one drawing at a time and gets 1.2 GB of memory. With more, `PARSE_WORKERS` and
  `BACKEND_MEMORY_LIMIT` in `.env` raise that.
- How it works: the job `publish` in `ci.yml`, and `docker-compose.pi.yml`.
- Tested with 1.2 GB for the app, on a PC: three of the example drawings, the example picture and a scan of 70 megapixels were read,
  with at most 1.1 GB. With 1 GB, the scan failed with a message, and the app went on. The job `publish` only runs on `main`, so it hasn't
  run yet. Not tried on a real Raspberry Pi.

## 2027-01-01 — The site can run on a Raspberry Pi, behind a Cloudflare Tunnel

- **New guide, [`docs/raspberry-pi.md`](docs/raspberry-pi.md).** Visitors come through a Cloudflare Tunnel, at an address of one's own.
  Whoever runs the site gets to the Pi over Tailscale, to look at it privately and to update it. No port is opened in the router. The
  live site stays where it is until somebody moves it.
- **First private, then public.** The tunnel only starts with `COMPOSE_PROFILES=public` in `.env`. It reaches the app, but not the
  database.
- **Raspberry Pi OS leaves out two protections** for files that strangers upload: Docker's memory limit, which can be turned on, and
  Landlock, which can't. The guide says what that means. Ubuntu Server on the Pi has both.
- **A Pi with 4 GB of memory can compile the DWG converter,** one file at a time, with `LIBREDWG_JOBS=1`.
- GitHub now builds and checks the Docker image on ARM, the kind of processor in a Raspberry Pi, too, and starts it the way it runs
  there.
- How it works: `docker-compose.pi.yml` (new), and the job `image` in `ci.yml`.
- Tested: on GitHub's ARM computers the image builds, starts with the Pi's setup, and reads the example drawings as the tests expect
  (29 tests, those of the sandbox among them). Some lengths differ by about a centimeter from a PC's. The setup was also started twice on a PC. An account with an uploaded plan went from one to the other as the guide says.
  The app only listens on the computer itself, the database isn't reachable from the tunnel's network, and the limit on logins holds
  when the visitor's address is made up. Not tried on a real Raspberry Pi or with a real tunnel.

## 2027-01-01 — Scan your home into a floor plan and a 3D model, and a place for the video on the front page

- **Scan your home** (`/scan`, and **Scan** at the top of the front page). It says how to record a house with RealityScan and turn
  the pictures into a Gaussian splat (COLMAP export, then Brush, LichtFeld Studio or Postshot). A splat (PLY or SPLAT) or the
  RealityScan app's own model (GLB, glTF or OBJ) dropped there is shown in 3D, stood up the right way and in meters. A splat's
  ceiling can be taken off to look in from above.
- **A floor plan from the scan.** Walls, open doorways and the floor's area, with a scale bar. The room height sets the scale, and
  "Upside down?" turns a scan whose floor was taken for its ceiling. The plan can be downloaded, or sent to the usual upload with
  **Walk it in 3D** to become a building to walk.
- **A video on the front page**, from YouTube's privacy-enhanced player, under the cabin: [the Walkitecture video](https://youtu.be/jf48NZezYP8).
  Another one goes in as `VIDEO_ID` in `landing/youtube.ts`.
- The page is called "Scan your home" on the browser's tab.
- The scan is read in the browser and is not uploaded. Only the plan goes to the server, and only with **Walk it in 3D**.
- How it works: `scan/floorPlan.ts`, `scan/clouds.ts`, `scan/drawPlan.ts`, `scan/SplatView.tsx` and `scan/ScanPage.tsx` (all new);
  Babylon.js's own Gaussian splat loader.
- Tested: 162 unit tests, 9 of them new: a made-up two-room house, turned 23°, upside down and in another unit, comes out 10 × 7 m
  with all its walls, an open door and 70 m² of floor. A PLY splat of the same house loads with Babylon.js and gives the same plan.
  ESLint, type check and build. Not yet tried in a browser.

## 2027-01-01 — A shower corner that is open stays open

- **The checks after an upload no longer wall off a part of a bathroom.** In `examples/floor-plan-darkmode.png`, the shower corner
  of the lower right bathroom was behind a solid wall that nobody drew, with no way in. A room without a name of its own is called
  "Room 12", and the check took that for another room that the bathroom was open to.
- **An opening that is the only way into what is behind it is never walled up,** whatever the room is called. A bathroom with a door
  that is open to a bedroom with a door of its own is still closed, as before.
- A plan that is there already gets rid of the wall when it is uploaded again, or when one deletes the wall.
- How it works: `_bathroom_findings` and `_has_door` in `guardrails/wall_findings.py`.
- Tested: 1,830 server tests, 3 of them new, which fail without the change, and ruff. One that reads the example picture also checks
  this now. The 51 tests that need a database run on the pull request. The example was looked at in 3D from above.

## 2027-01-01 — The furniture detector v4 and the new way of reading pictures, together

- **v4 finds 25 of the 39 pieces of furniture in `examples/floor-plan-darkmode.png`, and v3 17,** now that the
  detector sees an upload clean, straight and at 80 pixels per meter. Read the way it was before, v4 found 28 and v3
  18. v4's one wrong box is the great room's second sofa, taken for a bed. The washer and dryer are no longer a
  shower. The example's 3D plan has 34 pieces with v4 and 21 with v3, all three toilets among them.
- **One way of making one piece of what a tile's edge cuts in two.** Both changes brought one: `join_cut` stays, and
  `_without_halves` goes. On 120 large generated plans, v4 with `join_cut` gets 20,983 pieces right and 1,749 boxes
  wrong, with `_without_halves` 20,977 and 1,765, and with neither 20,911 and 1,837. `join_cut` also joins a piece
  larger than the overlap of two tiles, which neither tile sees whole. The joined piece keeps the score of the box
  that it joins.
- **A "fridge" with a side shorter than 50 cm is a sink** where the boxes get their size in meters (`_sized` in
  `furniture_detector.py`), so `eval_detector.py` counts it the way an upload has it.
- How it works: `join_cut` and `detect_in_plan` in `furniture_detector.py`; the scores are in `detector/models/README.md`.
- Tested: 1,823 backend tests (55 skipped here: no database and no `dwg2dxf`) and ruff, on both changes together.
  The two tests that run v4 on the example ask for what it does there now. The test of the small fridges runs
  `detect_in_plan` and fails without the rule.

## 2026-12-31 — More furniture is found in plans drawn to sell a house, and a piece cut by the detector's tiles is one piece

- **The new detector, v4, finds 28 of the 39 pieces of furniture in `examples/floor-plan-darkmode.png`, where v3
  found 18,** with 1 wrong box instead of 3: 10 of its 14 chairs (v3: 4), among them 5 dining chairs, all 3 beds,
  both tables, a shower and a sink. Its 3D plan has 34 pieces instead of 21: the dining table with its chairs, the
  bed of the middle bedroom, where a table stood, and two washbasins in the primary bath, where a fridge stood. It
  still misses the closets, the cooktop, the kitchen's double sink, both double vanities, 3 of the 4 bar stools and
  the primary bath's shower, and it takes the washer and dryer for a shower.
- **On plain line drawings it is a little behind:** 0.865 mAP50 on the 1,538 real test drawings, against 0.873 for
  v3 and 0.886 for v1. Sofas lost most (0.834 against 0.864 mAP50-95): none of the generated houses it learned from
  had one. Those of the next round do.
- **v4** (`detector/models/furniture-v4.onnx`) is v3 trained for one more round of 20 epochs on 9,809 pictures,
  among them 1,500 generated houses drawn the way American presentation plans are and 1,200 shaded copies of them.
  It is the default of the backend and the Docker image now. `DETECTOR_MODEL_PATH` still picks another one.
- **A piece of furniture that the edge of a tile cuts in two is one piece.** The detector looks at a picture in
  overlapping squares of 1,024 pixels. A bed across the edge of one square was found whole in the other one and as
  its lower half in this one, and the plan got two beds there. On 120 large generated plans, this takes away 1,301
  of v4's 3,065 wrong boxes and finds 8 more pieces; for v3, 1,227 of 4,817 wrong boxes, and 2 pieces fewer.
- **A "fridge" with a side shorter than 50 cm is a sink.** v4 took the primary bath's two basins for fridges.
- How it works: `join_cut` in `furniture_detector.py`, `FRIDGE_MIN` in `furniture_catalog.py`; the scores are in
  `detector/models/README.md`.
- Tested: 1,070 backend tests (55 skipped here: no database and no `dwg2dxf`) and ruff. 6 tests are new and 2 now
  ask for what v4 does; all 8 fail without these changes. `eval_detector.py` gives v4 the same scores here as on the
  Jetson. The example was uploaded with v3 and with v4 and looked at from above in the viewer.

## 2026-12-31 — Generated houses have sofas, and bathrooms with a sink, a toilet and a shower or tub

This is about the pictures the furniture detector trains on. Nothing changes in the app.

- **Living rooms have sofas.** None of the 1,500 houses drawn for the next round of training had one: the generator had
  no drawing of a sofa. Now every living room gets one, often with a second one across from it or at a right angle, or
  armchairs, some of them turned 45° as presentation plans draw them, around a coffee table, and now and then side
  tables. A room too small for that gets a sofa against a wall, some with a chaise at one end. Sofas and armchairs are
  labeled sofa, which the app makes an armchair up to 1.3 m. In the same 150 houses there are 271 of them where there
  were none, and all 164 living rooms have one.
- **Bathrooms have a toilet, a sink and a shower or a bathtub.** The sink and the shower were left out of some, and
  didn't fit in others. Of 344 bathrooms, 328 have a sink now (232 before), 323 a shower or bathtub (203) and 336 a
  toilet (344). A house's pieces get more tries to find a place, also in the corners of a room.
- **A vanity is one sink**, the whole counter, as `detector/eval/` counts a double vanity. Each basin was one.
- **In shaded copies, one rug lies under a living room's seats,** not one under each sofa.
- **An oval table no longer stops the generator.** When its round ends came less than 2 px apart, Pillow failed: on the
  Jetson's 10.2, and on 13 too. Such a shape is drawn with its ends meeting now; every other one as before.
- Without `--whole-house`, `synth_furniture.py` draws exactly what it drew before: 30 plans came out byte for byte the
  same, with Pillow 10.2 and 13.
- How it works: `make_sofagroup`, `_couch`, `draw_sofa`, `place_free`, `ALWAYS` and `_Draw.rounded_rectangle` in
  `synth_furniture.py`; `rug_spots` in `shade_aug.py`.
- Tested: 113 detector tests on Pillow 13 and on the Jetson's 10.2, 44 of them new. They and the changed test of whole
  houses fail with the code before. Looked at 200 sofa groups and at a house and its shaded copies.

## 2026-12-31 — Generated houses are planned as a whole, and their shaded copies look more like real ones

This is about the pictures the furniture detector trains on. Nothing changes in the app.

- **A generated house has the rooms a house has.** Each room's kind was picked by its size alone: of 150 houses, 77
  had no bathroom and 55 had two kitchens or more, and 40 had a room of over 60 m², up to 252 m², with little in it.
  Now a house of three rooms or more has one kitchen and one living room among its largest rooms, a bathroom for
  about every five rooms, a dining room in most, and bedrooms and offices for the rest. No room is longer than 6 to
  8 m, so the largest of 1,564 rooms has 45 m². 150 houses now hold 330 toilets instead of 142, and 139 showers
  instead of 68.
- **A kitchen has its stove.** Its counter goes along a long wall, or another one where a door is in the way, and
  holds at least the stove when the sink doesn't fit too. 150 houses have 139 stoves, where they had 84. Kitchens
  and great rooms may have a dining table.
- **Room names in bold keep their letters apart.** They were drawn so bold that the letters ran together.
- **In shaded copies, beds and other pieces are grey all over.** When only a part of a piece's outline was closed,
  such as the pillows of a bed drawn without its foot, only that part was filled.
- **Rugs and floors end at the walls.** A rug under a bed that stands against a wall went on in the next room, and
  a room could have two floors, which met in its middle. Walls, and doors drawn with their swing, part them now.
- Without `--whole-house`, `synth_furniture.py` draws exactly what it drew before: 30 plans came out byte for byte
  the same.
- How it works: `house_kinds`, `split_rooms` (its `max_side`), `place_counter` and `bold_text` in
  `synth_furniture.py`; `enclosed_by` and `_rug` in `shade_aug.py`.
- Tested: 69 detector tests, 6 of them new, which all fail without the change. Looked at 5 houses and their shaded
  copies.

## 2026-12-31 — A generated bathroom called "BAÑO" is written without a box in its name

- **The font of the generated plans has no "Ñ"**, so it drew a box in "BAÑO", which no real plan has. The name is "BANO"
  now, as drawings in CAD fonts without that letter write it. The houses for the next round of training on the Jetson
  were made before this: about one in seven has such a box in a bathroom's name, which is labeled as nothing.
- Tested: 63 detector tests, 1 of them new, which fails without the change: every room name is checked against the
  font's letters.

## 2026-12-31 — American CAD drawings and old houses: the right size, open doors without a swing, and thick walls

- **A drawing has its real size, whatever unit it names.** Many name none or a wrong one: a new drawing in AutoCAD is in inches,
  whatever is drawn in it then. A house drawn in inches came out 2.5 times too small, one in centimeters in such a new drawing 2.5
  times too large, and one in feet 3.3 times too large. Now the doors tell, because they are all about as wide. A warning says which
  unit was taken, and why.
- **What is on layers that are off or frozen is left out,** such as walls that were torn down, or another way to furnish the rooms. If
  one would see no walls, doors or windows at all without it, it is read all the same, and a warning says so.
- **Doors that are drawn as an open leaf, without its swing, are doors.** That goes for half-open and wide-open ones, double doors and
  doors in a corner. They were in the wrong wall, half as wide, or short walls in the doorway.
- **Walls thicker than 50 cm are there, up to 1 m,** as in old houses. They were missing, with all their doors and windows. A door at
  the back of a niche leads outside now. It had a solid wall right behind it.
- **Steps, tiles and handrails are no walls** where they are drawn on the same layer. Two dashed lines beside each other aren't, either.
  They show what is above, such as a roof between two houses.
- **Rooms that only have a number are called by it,** as in offices and universities: "Room 101" is the room 101 now, and not the
  first one in the file. "UP", "OPEN TO BELOW" and the title of the plan are no rooms any more.
- **Doors that one can turn around in AutoCAD open to one side.** All their variants are in the file, and all of them counted. Such
  "dynamic" blocks also keep their names. A desk was called "*U23" once somebody had stretched it, and so it was nothing.
- **Seen from above, rooms that are open to each other all have their names.** When the drawing says where they end, the last one
  took the space of all, and the others had none.
- **A hallway behind an entrance without a door has a floor, a ceiling and a roof.** It was paved like the yard, under the open sky.
- With an AI key, the AI is told which layers are off, and these names. For the API, `maxWallThickness` is empty now if nobody asks for
  another one.
- How it works: `drawing_units.py`, `visible.py`, `half_open.py`, `drawn_shapes.py`, `wall_lines.py` and `double_lines.py` (new; the last
  one has what was in `dxf_parser.py` about walls with two faces), `numbers` and `NOT_A_NAME` in `room_labels.py`, `_with_hidden` and
  `_with_dashes` in `dxf_parser.py`. On the website, `takeIn` in `viewer/footprint.ts` and `viewer/nameSpots.ts`. ARCHITECTURE.md §4.4
  says more.
- Tested: 1,867 server tests, 292 of them new; of the 239 that can run without the change, 165 fail there. ruff, 153 unit tests, 2 of them
  new, ESLint, type check and build. Two floors of a real American building, from an open-source package, were compared with their
  drawings line by line. They came out 2.8 m wide, with walls that made no sense. Now they are 70 m wide, with 77 and 146 doors.
  Of made-up flats, 40 of 40 with half-open doors come out as drawn, 24 of 24 each with double and with wide-open ones, and 23 or 24 of
  24 with outer walls of 55 to 90 cm. Before, it was 0 each. 60 usual ones in 24 ways of drawing and the four real drawings in
  `examples/` come out as well as before. In a browser: every test without a backend, the headset test in a 740 × 300 window, and the
  smoke test with a backend, a database and an uploaded picture. The real building was uploaded, too, and looked at. No real drawing
  of an old house, or from Revit or AutoCAD Architecture, was at hand.

## 2026-12-31 — Architects' plans as pictures: hatched walls, dashed doors, and a size that is closer to the truth

- **Walls are told apart by their hatch.** Architects fill walls with slanted lines. Beside them, the boards or tiles of a floor and the
  lines of furniture became walls, too. Now a wall is what has these slanted lines in it, also in a small picture.
- **Doors whose swing is drawn with a dashed line are found,** also where one fills a hallway from wall to wall, or has a threshold.
  They are known by their dashes, which are all as long as each other. In pictures of the sample office in seven ways, 92 of 147 doors
  are there, before 71.
- **A plan comes out closer to its real size.** That is taken from the width of the doors, and the frame of a door counted as a part
  of it. In an architect's plan, all rooms were 14% too small, now 7%. And ten tiny marks that look like doors no longer make a photo of
  a plan four times too large.
- **In the sample office, the door of "Call center 1" is in its own wall.** It was in the one beside it, where nobody drew a door. In the
  sample apartments, a slit of 15 cm beside a door is closed.
- **Pieces of wall are no furniture.** The new detector takes dark ends of walls beside windows for shelves and fridges, which then stood
  in the middle of a room or in front of the house. What it sees in a wall is left out now. And it sees every plan at 80 pixels per
  meter, where it is wrong least often: in the example picture, 17 of 39 pieces are found and 2 are wrong.
- **Pictures are read about a fifth faster,** with the same results.
- **Every line about what changed after an upload is a sentence.** All but the last one said "Moved bed 0.10 m to clear walkway a door-a
  door." Now it is "to clear the way between two doors."
- How it works: `raster_hatch.py` (new) finds hatched walls. `raster_swings.py` and `raster_lines.py` (new) have what was in
  `raster_gaps.py` about swings and lines; `evenly` and `exact_leaf` in the first one are about dashes and leaves. For CAD drawings,
  `_door_line` and `_up_to` in `dxf_parser.py`. For furniture, `_in_walls` in `furniture_detector.py`. For the sentences,
  `edit/plainWords.ts`. ARCHITECTURE.md §4.6 says more.
- Tested: 1,575 server tests, 40 of them new here, 33 of which fail without the change; ruff, 151 unit tests, ESLint, type check and build.
  Of 120 made-up plans with hatched walls in five sizes, 114 come out as drawn, before 111, of 240 with tiles 228, before 215, and of 8
  with a herringbone floor beside hatched walls 7, before 2. None of 984 others in 41 ways of drawing is worse. In the four real CAD
  drawings as pictures, 182 of 266 doors and 140 of 210 windows are found, before 162 and 134. 200 damaged plans and 170 other pictures
  don't crash it. In a browser: every test without a backend, the headset test in a 740 × 300 window, and the smoke test with a backend,
  a database and an uploaded picture. The layout test waits until the walker stands still before the double door. On a busy computer, it
  failed now and then.
- Merged main (the furniture detector v3, the new README and the generated houses) into this work. All tests ran on both together. The
  made-up plans were compared before that. What came in from main changes nothing about walls, doors and windows.

## 2026-12-31 — Phones on their side, German keyboards, and an upload that calls nobody back

- **A phone on its side shows the plan.** In creative mode the template lay over all of it, and with "Edit this plan" open, hardly
  anything of one's own plan was left. Both stand beside the plan now. In story mode, "How long is the living room?" had its button
  below the screen, so that a job couldn't be finished without turning the phone.
- **The end of a long list of rooms can be read on a phone.** "Edit this plan" lay over it. And in creative and story mode, a finger
  that begins on a line of text walks, moves the plan or takes the symbol behind it.
- **Whoever leaves the page while an upload is on its way stays where they are.** They were pulled over to the new plan. The same
  after a login.
- **A file can be dropped anywhere on "Your plans".** Beside the box, the browser opened it instead of the site.
- **Going back from a plan finds the same place in the list of plans,** not its top.
- **Undo shows the plan as it is** when another tab has changed it, too. The 3D view went on showing walls that weren't there any more.
- **On a German keyboard, Ctrl + Z undoes in creative mode.** It did everything again, because keys counted by their place on an
  American one. On a French one, "A" walked to the left and got the template as well.
- **Every page has its name on the browser's tab.** All of them were called "Walkitecture".
- How it works: `ON_ITS_SIDE` in `viewer/useMediaQuery.ts` and the style sheets; `pageTitle.ts` (new), `keyOf` in `viewer/typing.ts`,
  `PlanListPage.tsx`, and `applyResult` in `PlanPage.tsx`.
- Tested: 151 unit tests, 3 of them new, ESLint, type check and build. In a browser: every test without a backend, with new cases for
  all of this that fail without the change, the headset test in a 740 × 300 window, and the smoke test with a backend, a database
  and an uploaded picture. Not tried on a real phone, or with a real German or French keyboard.

## 2026-12-31 — Large drawings in time, herringbone floors, and what the furniture made room for

- **A large picture with many slanted lines is read in time.** Any two of them could be the sides of a bay window, and every
  place between them had a close look. The drawing of a warehouse took more than the five minutes that an upload has. Now it takes
  one.
- **A herringbone floor is a floor.** Two boards that meet looked like the corner of two walls, and the lines between them like the
  sides of a bay. A screenshot from a floor plan editor had no room at all. All three are there now, with their doors and windows.
- **The page says what the furniture made room for.** "Moved chair 0.30 m to clear." is "Moved chair 0.30 m to clear a table." now,
  and what moved by less than a centimeter no longer moved "0.00 m".
- How it works: `_front`, `_have_faces` and `_stands_free` in `raster_bays.py`, `_crumbs` in `raster_outlines.py`; `in_the_way` in
  `guardrails/furniture.py`, `inTheWay` in `edit/plainWords.ts` and `inUnits` in `viewer/units.ts`.
- Tested: 1,533 server tests, 6 of them new, 4 of which fail without the change; ruff, 148 unit tests, ESLint, type check and build.
  Of 984 made-up plans in 41 ways of drawing, 937 come out as drawn, before 936, and the eight real pictures as before. Of 24 with
  a herringbone floor, 21 do, before 16. Beside hatched walls, such a floor still becomes walls and doors in most of them.

## 2026-12-31 — The floor plans of estate agents, with bay windows and half-open doors

- **Bay windows are there.** Their slanted sides are often drawn as lines only. In a picture, they left a hole in the outer wall, and the
  living room behind it was no room.
- **Doors that are drawn half open are doors,** and so are those that fill a hallway from wall to wall. Both were doorways or nothing.
- **An entrance with a small window beside it has both.**
- **Thin gray lines count up to their ends.** In small pictures, the lines of windows and doors fade away in places, and many of these
  were left out.
- **A wall goes on below a watermark.** It ended there, or had a window.
- **The joints of a tile floor are no doors.** One in line with a wall that ends in the room looked like a sliding door.
- **Hatched walls are found beside a tile floor, too,** as architects draw them. Tiles, words and the lines of furniture became walls.
- **Small marks that look like doors no longer make a building several times too large.** In tiles and words, there can be more of
  them than doors. With only one door in the plan, its size is closer to the truth, too.
- **A black bar with writing** along the edge of the picture is no outer wall.
- How it works: `raster_posts.py` and `raster_bays.py` (new), `_ajar` and `_in_pattern` in `raster_gaps.py`, `_with_lines`, `_hatched`
  and `_about` in `raster_plan.py`, `_bars` in `raster_page.py`. ARCHITECTURE.md §4.6 says more.
- Tested: 1,527 server tests, 49 of them new, 35 of which fail without the change; ruff, 147 unit tests, ESLint, type check and build.
  Eight real pictures of plans from open-source packages were compared with what is drawn in them: all 53 doors, all 56 windows and
  59 of 79 rooms are found, before 34, 33 and 35. Most of the missing rooms are closets. The pictures aren't in this repository. Of
  984 made-up plans in 41 ways of drawing, 936 come out as drawn, before 924, and of 240 with tiles 215, before 165. In the four real
  CAD drawings as pictures, 162 of 266 doors and 134 of 210 windows are found, before 141 and 103. 200 damaged plans and 170 other
  pictures don't crash it. In a browser: the smoke test with an uploaded picture, and the layout, finishes and outdoors tests. Doors
  drawn with dashed lines and windows in hatched walls are still missed now and then, and tiles of 10 cm beside hatched walls
  become walls.

## 2026-12-31 — Photos, blueprints and scans of floor plans

- **A photo of a plan is read wherever the paper lies:** on a dark, black or patterned table, taken from the side, with a cup beside
  it or a hand's shadow on it, and when the paper is a bit bent. The table became a wall before, or no walls were found at all.
- **Blueprints, scans with black edges and plans that are cut out right at their outer walls** are read, too. So are plans of only one
  or two rooms.
- **Thin lines count also where they are no more than gray,** as in a small picture. The sample office lost all its windows in one.
- **In a plan that is nothing but walls with gaps, every window was an open doorway to the street.** Now one gap is the way in, and
  the others in outer walls are windows.
- **How much furniture is recognized no longer depends on how large the picture is.** The detector sees every plan straight, clean and
  at the size that it learned from. In small pictures it found hardly anything.
- How it works: `raster_page.py` (new) finds the page in a picture. `detect_in_plan` in `furniture_detector.py` comes after the walls
  now, when the scale is known. `_empty_windows` in `raster_rooms.py` is about the gaps. ARCHITECTURE.md §4.6 says more.
- Tested: 1,478 server tests, 49 of them new, 35 of which fail without the change; ruff. Of 24 made-up flats with solid walls, 24 come
  out as drawn from a blueprint, 21 on a dark table, 23 from the side, 23 with black edges and 24 cut out at the walls. Before, it
  was 0, 0, 0, 3 and 0 of 8. Of 60 pieces of furniture in pictures of the four real drawings, the detector finds 25 in small ones,
  before 2, and 20 to 28 in larger ones, before 24 to 31. 80 damaged plans and 170 other pictures don't crash it. A photo takes 1.1
  seconds, before 3.7. In a browser: the smoke test with an uploaded picture, and the outdoors test. All these photos, blueprints
  and scans are made up; no real one was at hand. Hatched walls on a photo, outlined ones on a dark table, strongly bent paper, and
  one or two rooms on a dark page still fail now and then.

## 2026-12-31 — Doors open the way they are drawn, and double doors have two leaves

- **The doors of an uploaded plan have their hinges where the drawing has them, and open to the side that it shows.** That goes for
  CAD drawings, pictures and PDFs. A rule of our own picked both before, and only one door in four opened as drawn. A door still
  opens another way if nobody could get past its open leaf, as in a narrow hallway. A plan that is there already gets its doors
  right when it is uploaded again.
- **Double doors have both leaves,** which open and close together, also by themselves for whoever walks through. They were only a
  hole in the wall, or two separate doors if they are drawn as two. The sample office has three double doors.
- **Pictures with double doors come out at the right size.** With hardly any other doors in it, a plan became too large or too small,
  and a smaller door beside double ones was left out.
- **A doorway that is drawn without a door has none in 3D.** In the sample office, one can walk right into the kitchen now.
- **In demo mode, the walk no longer jerks around a tight corner.**
- How it works: `drawn_doors.py` (new) notes the `swing` of a door and how many `leaves` it has in the plan's data, and `doors.py`
  goes by it. `_other_halves` in `dxf_parser.py` joins a double door that is drawn as two. Its other leaf is the `secondLeaf` of the
  scene. For the walk: `smooth` in `play/paths.ts`.
- Tested: 1,423 server tests, 129 of them new; of the 105 that can run without the change, 93 fail there. 139 unit tests, ESLint, type
  check and build. In 60 made-up flats, 357 of 384 doors open as drawn, before 99, and as many in sixteen ways of drawing. When half of
  them are double doors, 190 of 202 do. The others would stand in the way. In the four real drawings and the example picture, 37 of
  39 do; the other two are front doors that open into a hallway. In a browser: every test without a backend, the headset test in a
  740 × 300 window, and the smoke test with a backend, a database and an uploaded picture. The layout test walks through a double
  door now.
- Merged main (doors that open for whoever walks through) into this work. On both together, 147 unit tests, ESLint, type check, build
  and every browser test without a backend pass. The layout test also checks that each shut leaf of a double door stops the walker.

## 2026-12-31 — A walk starts where there is something to see, and a finger on a door's button can walk

- **A walk through your own plan starts where one sees most of a room,** its furniture and its windows. It started in the middle of
  a room, where half of it is behind one's back, and often there was only a bare wall to see. This goes for plans that are there
  already, for creative mode and in a headset, too. The sample office and story mode keep the views that were chosen for them.
- **On a phone, a finger that starts on "Open the door" can walk.** Whenever a door is near, that button is in the middle of the
  screen, and a drag that began on it did nothing. A tap still opens the door.
- How it works: `viewer/firstView.ts` (new), `letWalk` in `viewer/ViewerPage.tsx`.
- Tested: 138 unit tests, 16 of them new, ESLint, type check and build. In 60 made-up flats, one sees 4.4 m far at the start (the
  median), before 2.5 m, and can walk out of every spot. In a browser: every test without a backend, the headset test in a
  740 × 300 window, and the smoke test with a backend, a database and an uploaded picture. The layout test has a new check for the
  button, which fails without the change. Not tried on a real phone or headset.

## 2026-12-31 — Floor plans in pictures and PDFs are read the way they are drawn

- **A plan uploaded as a picture, a photo or a PDF keeps its walls, doors and windows.** In most plans, the walls between the rooms are
  thinner than the outer ones. One of the two kinds was left out, and windows became doors.
- **Walls don't have to be black.** Gray ones, hatched ones and those of two lines with nothing in between are walls, too.
- **Doors and windows are known in all the usual ways to draw them:** a window as three lines, one line, a box or only a gap, a door
  with its swing or without, in a frame or as a sliding door. What a gap doesn't tell, the rooms do: a window leads outside, and
  there is a way into every room.
- **What else is on the page is left out,** such as a frame, a title block, a logo, or a sofa with thick lines.
- **A page of text no longer ends with "Unexpected error".** For what isn't a plan, the message says how walls can be drawn.
- **The example picture has all its 16 doors, 9 windows and 12 rooms now.** It had 12, 13 and 10.
- How it works: `raster_walls.py`, `raster_outlines.py`, `raster_gaps.py`, `raster_rooms.py` and `raster_strays.py` (new), which
  `raster_plan.py` puts together. ARCHITECTURE.md §4.6 (new) says how.
- Tested: 1,294 server tests, 64 of them new, 60 of which fail without the change. Of 60 made-up flats as pictures, all come out as
  drawn with solid, gray and outlined walls, 54 to 58 of them as blurry photos, and nine of ten with hatched walls. Before, one of
  30 did. 280 damaged plans and 510 other pictures don't crash it. Round walls aren't found in pictures. No real scan or phone
  photo of a plan was at hand, only the example and four drawings that were turned into pictures.

## 2026-12-31 — Generated houses with bathrooms, kitchens and dining tables, to train the detector on

- **`synth_furniture.py --whole-house` draws houses the way American presentation plans do,** which is where v3 misses
  most: bathrooms with toilets, vanities, and showers drawn as a box with an X, kitchens with a stove and a sink in the
  counter and an island with bar stools, dining tables with their chairs as plain boxes, closets with a dashed rod and
  folding doors, and room names with their size in feet written across the bed or the table. All of it is labeled
  but counters and islands, which have no class.
- **v3 hardly knows these.** On 40 such houses it finds 9% of the sinks, 5% of the showers, 18% of the stoves, 65% of
  the toilets and 63% of the tables. The training loop on the Jetson gets them next, line-drawn and shaded.
- Without `--whole-house` it draws exactly what it drew before. Nothing changes in the app.
- How it works: `make_diningset`, `make_island`, `make_vanity`, `draw_shower`, `draw_stove` and `write_room_name` in
  `synth_furniture.py`; the commands are in `detector/README.md`.
- Tested: 62 detector tests, 22 of them new: the boxes of 10 houses fit what they label, and chairs pushed under a
  table are labeled by the part one sees. Without `--whole-house`, 30 plans came out byte for byte as before.

## 2026-12-31 — Furniture in plans drawn to sell a house is found

- **Uploads of such plans get three times as much furniture.** These plans draw furniture as grey shapes on a wood or
  tile floor. On `examples/floor-plan-darkmode.png` the detector now finds 18 of its 39 pieces of furniture, where it
  found 6: both sofas, all 6 nightstands, 2 of the 3 beds and 4 armchairs. Its 3D plan has 21 pieces instead of 4. The
  detector still misses the dining chairs, the dining table, the closets and the bathrooms' showers and sinks, and 3 of
  its boxes are wrong: a bedroom's bed becomes a table, for example.
- **One piece of furniture where the detector sees two.** When it calls one spot two things, such as a sofa and a bed,
  only the likelier one stays. In the example, the great room had a bed in the middle instead of its sofa. On 300
  generated plans this takes away 52 wrong boxes and 24 right ones, where the wrong one was the likelier.
- **The new detector, v3** (`detector/models/furniture-v3.onnx`), is v2 trained for 40 more epochs on 7,374 pictures:
  2,587 real drawings, 2,680 generated plans and 2,107 shaded copies of them. On shaded copies of the 1,538 real test
  drawings it scores 0.890 mAP50, against 0.692 for v1. Those copies come from the same tool as its training pictures,
  so they flatter it. On the drawings as they are it scores 0.873, against 0.886 for v1, which is still better on tables.
- It is the default of the backend and the Docker image now. `DETECTOR_MODEL_PATH` still picks another one.
- `train.py` saves its final test under `detector/runs/`. It went to Ultralytics' global folder, which on the Jetson
  belongs to another project.
- How it works: `BUNDLED_DETECTOR_MODEL` in `config.py`, `one_per_object` in `furniture_detector.py`; the scores are in
  `detector/models/README.md`.
- Tested: 1,062 backend tests (55 skipped here: no database and no `dwg2dxf`) and ruff, 40 detector tests. Of the two
  that run the bundled model, one now scores it against the hand-made boxes, the other checks the example's 3D plan.
  Without one piece per spot, 3 tests fail: 2 new ones, and the one on the example, which now allows fewer wrong boxes.
  Before that change, `eval_detector.py` gave v1, v2 and v3 the same scores here as on the Jetson. The example was
  uploaded with v1, with v3 and with v3 and one piece per spot, and looked at from above in the viewer.

## 2026-12-30 — One object of another program no longer fails a drawing, and walls that aren't drawn as lines are walls

- **A CAD drawing with a single object that only another program can read ended with "Unexpected error",** whatever else was in it.
  The walls, doors and rooms of AutoCAD Architecture are such objects. When a picture of them is saved in the file, it is read now.
  Otherwise they are left out, and a warning beside the plan says so. If there is nothing else, the message says how to save the
  drawing so that it can be read (in AutoCAD, "EXPORTTOAUTOCAD").
- **Walls drawn as "multilines" are walls.** That is AutoCAD's way to draw both sides of a wall in one go. A plan drawn like that
  failed with "No wall geometry found".
- **Walls that are only filled areas are walls, too,** and one that is a thick line is as thick as that line. They were left out, or
  15 cm thick.
- How it works: `plain_lines.py` (new); `_left_out`, `_wall_candidates` and `_line_width` in `dxf_parser.py`.
- Tested: 1,230 server tests, 23 of them new, 20 of which fail without the change. 60 made-up flats come out as well as with walls drawn
  as lines. The objects of other programs are made up, too: no real drawing from AutoCAD Architecture was at hand.

## 2026-12-30 — Outer walls that are all windows

- **A wall that is one window from side to side is there now,** and so is one with only short posts between its windows. Nothing
  is drawn of such a wall but the glass, so its windows were left out. The checks after an upload then closed the room with a wall
  and a window of their own. This goes for balcony doors between windows, glass corners and bay windows, too.
- **A wide opening between two rooms stays open.** When a door around the corner opens into it, it was walled up.
- **A glass front keeps its door, and a door its window.** One of the two was left out when they touch.
- Plans with large open rooms are checked in less than half the time.
- How it works: `window_walls.py` (new); `_Openings` and `beside_opening` in `_pair_double_lines`, `_try_bridge` and `_merge_spans` in
  `dxf_parser.py`; `is_clear` in `guardrails/boxes.py`.
- Tested: 101 new server tests, 94 of which fail without the change. In 60 made-up flats, one outer side is all windows. Before, none of
  them came out as drawn, with posts or without, and now 59 do. So does the wall with four windows of one of the real Italian
  drawings. The sample house and office stay as they are.

## 2026-12-30 — Training pictures with shaded furniture, and a score on a real plan picture

- **The furniture detector can learn shaded plans.** Plans made to sell a house draw furniture as grey shapes on a wood
  or tile floor. Both detectors learned from line drawings: on `examples/floor-plan-darkmode.png` they find 6 (v1) and 4
  (v2) of its 39 pieces of furniture, and none of its beds, sofas, chairs and tables. `detector/shade_aug.py` (new) makes
  shaded copies of labeled line drawings to train on: furniture filled with grey, its lines light, dark or gone, floors
  with planks or tiles, and rugs. The next round of training uses them.
- **A score on a real picture.** `detector/eval/floor-plan-darkmode.json` (new) has hand-made boxes for the furniture in
  that picture, which we may not train on. `backend/scripts/eval_detector.py` (new) runs a model as an upload does and
  counts what it found, missed and got wrong, per class.
- `detector/mix_dataset.py` (new) puts datasets together for one training run, a share of each, without copying images.
  `detector/score.py` (new) compares models on one split. Nothing changes in the app.
- How it works: `enclosed_by`, `floor_of` and `shade_piece` in `shade_aug.py`; `app/services/detector_eval.py`.
- Tested: 40 detector tests, 19 of them new, and 4 new backend tests, ruff. 300 random shadings of a test plan keep the
  furniture darker than the floor around it, the walls black and the paper outside the house white.
- **The training loop's rounds now use the lower learning rate they were meant to.** Ultralytics ignores `lr0` when it
  picks the optimizer itself, so every round trained at AdamW 0.0005, as a first training does. They name AdamW at 0.0002
  now (`train_loop.py`). A champion whose TensorRT export fails for lack of memory is kept with its ONNX file, which is
  all the server needs; before, the loop stopped there.
- On the Jetson, round 3 is training on 7,374 pictures: 2,587 real drawings, 2,680 generated plans and 2,107 shaded copies.
  On shaded copies of the 1,538 real test drawings, v1 scores 0.692 mAP50 and v2 0.680 (0.886 and 0.872 on the drawings
  as they are). Tables (0.46 and 0.37), sofas and showers suffer most.

## 2026-12-30 — The sample house and office as they were drawn, and GitHub's `image` check is green again

- **The two samples show what the server reads now.** The office's kitchen, bathroom and call center have the doorways that the drawing
  has. In the house, the hallway ends at the living room with a door, both bathrooms have their washbasins, and three doors that
  were over a meter wide have their 80 cm. The `image` check on GitHub compares the saved samples with what the server reads. It
  was red because the saved ones were older.
- **Story, career, creative and demo mode keep the plans they were made for.** They have copies of their own now, so nothing changes
  there. The office's kitchen without a way in, for example, is what "Monday, nine o'clock" is about.
- **A bathroom's name leaves the hallway also when it is the only name there,** if the hallway has three doors or more. "Bathroom 2" of
  the sample house was the name of the hallway otherwise.
- How it works: `play/plans/samples/` (new) and `samples.ts`; `HALLWAY` in `viewer/roomSizes.ts`.
- Tested: 122 unit tests, 3 of them new, ESLint, type check and build. In a browser: every part of `npm run e2e:play`, the finishes,
  layout and outdoors tests, and the headset test. The part `headset` no longer fails on a computer that is busy.

## 2026-12-30 — Rooms keep their names in mirrored flats, and names in two lines are one

- **A flat drawn as a mirrored block keeps its rooms' names.** Every other flat of a building is drawn that way. All its rooms were
  without a name, or had the name of another one. Furniture that is mirrored the way some programs do it stood at a wrong angle.
- **"LIVING" above "ROOM" is one room.** Each line is a text of its own in many drawings. It became two rooms, and "STANZA DA" above
  "LETTO" none.
- **A name belongs to the room it is written in,** also when it is wider than the room and begins in the next one. Only the point where
  the text begins counted.
- **All desks of a row are there** when the drawing puts them in with one command (in AutoCAD, "MINSERT"). Only the first one was.
- How it works: `room_labels.py` (new) has what was in `dxf_parser.py` about names; `describe_geometry` in `drawing_reader.py` tells the
  AI where mirrored things are.
- Tested: 1,106 server tests, 89 of them new, 79 of which fail without the change. 40 made-up flats were read as they are and inside a
  mirrored block: before, none kept all its names, and all 40 do now, also when the block is turned.

## 2026-12-30 — Round walls, and walls that don't stick out at slanted corners

- **Round walls are walls.** A rounded corner, a round bay or a round tower was left out of an uploaded drawing, or it became one
  straight wall from end to end. Now it is a row of short straight walls that follow the curve within 2 cm. Doors in it are as wide
  as they were drawn, and a window goes around with the wall. That works for CAD drawings, but not for pictures and PDFs.
- **Walls that meet at a slant end where their outer faces meet.** At the corners of a bay window, for example, 10 cm or more of each
  wall stuck out in 3D. Creative mode builds them the same way.
- How it works: `round_walls.py` (new), `_wall_arcs` and `_outline` in `dxf_parser.py`; `_end_extension` in `babylon_scene.py` and `reach` in
  `play/plans/build.ts`.
- Tested: 1,017 server tests, 35 of them new, 31 of which fail without the change. Of 60 made-up flats with rounded and cut corners and
  round bays, 2 came out as drawn before, and all 60 do now. In 4,000 random plans, the browser joins all 32,000 walls as the server does.

## 2026-12-30 — Doorways without a door are open, and a door across a hallway stands across the hallway

- **A doorway without a door is no longer walled up.** Some drawings show the wall above every opening with two lines on a layer
  such as "MURO-PROY". Where no door was drawn between them, they became a wall from floor to ceiling. In the sample office, nobody
  could get into the kitchen and one of the bathrooms.
- **A door that fills a hallway or a closet from wall to wall stands where it was drawn.** No wall is drawn beside such a door, so it
  became a hole in the wall that it opens against. It gets a thin wall of its own now, also when it has two halves.
- **A door beside a corner hangs in the wall that has a gap there.** In a thick outer wall beside a thin inner one, it hung on the inner
  one.
- How it works: `LINTEL_LAYER` in `classify.py`; `_passages`, `_between_walls`, `_door_line` and `_Lines` in `dxf_parser.py`.
- Tested: 982 server tests, 32 of them new, 29 of which fail without the change. Of 60 made-up flats with doors across a hallway, none
  came out as drawn before, and all 60 do now, in eight ways of drawing. The 60 usual ones are read as well as before.

## 2026-12-30 — A washing machine is no chair, and a "WC door" no toilet

This is about uploads without an AI key, where the names of a drawing's blocks tell what they are.

- **What we have no model for is left out.** A washing machine, a bidet, a plant, a TV or a column became a chair or a table because
  it is as large as one, and "Toilet partition" and "Grab bar" a toilet and a kitchen unit.
- **More names are understood.** "Mesa 6 sillas" and "Table with 4 chairs" were one giant chair, "Desk chair" was a desk, and
  "Dishwasher", "Estufa", "REFRIGERADOR" and "DOUBLE_SINK" were nothing at all.
- **"WC door", "Closet door" and "Küchentür" are doors.** A toilet, a closet or a kitchen unit stood in the doorway.
- With an AI key, a stove is a kitchen unit, too, and no longer left out.
- How it works: `ACCESSORY`, `NOT_IN_LIBRARY`, `TABLE_AND_CHAIRS` and `CATEGORY_PATTERNS` in `furniture_catalog.py`, `ROOM_WORDS` in
  `classify.py`.
- Tested: 950 server tests, 95 of them new. They have 86 names of furniture, of which 76 were read wrong before. In the two real
  Italian drawings in `examples/`, a washing machine, bidet, plant, lamp, computer and coat rack are no chairs and desks any more.

## 2026-12-30 — Doors and windows close to a corner are where they were drawn

- **A wall no longer loses its short pieces.** Between a door and a corner, or between two windows, a wall is often shorter than it is
  thick. Such a piece was left out, or its ends became a wall that closed the opening. The door or window beside it was gone, too.
- **Doors beside a corner hang on their own wall.** When a door was drawn as a mirrored block, as every other one is, it landed on the
  wall next to it. The same happened with doors whose block is stretched to their width, or whose swing is part of one line.
- **An open door drawn as single lines isn't two doors any more.** Its leaf lies along the next wall and became a second one there.
- How it works: `_pair_double_lines` (its "stubs"), `_swing_arcs`, `_parts_of_doors` and `_host_wall` in `dxf_parser.py`.
- When a change makes the example drawings look different, the log of GitHub's `image` check shows how (`ci.yml`).
- Tested: 855 server tests, 56 of them new, 47 of which fail without the change. And 60 made-up flats, drawn as offices do, were
  compared with the plan that came out: in the most common way of drawing, 45 of them were right before and 59 now. In the last one
  a bed fills its room from wall to wall, and nothing tells where its head is.

## 2026-12-30 — Washbasins stay in their bathrooms

- **Every washbasin of an uploaded plan was thrown out.** The check after an upload took it for a kitchen sink, which never stands
  beside a toilet. Where two of them stood in a bathroom without a name, it threw out the toilet instead. A plan that is there
  already gets its washbasins when it is uploaded again.
- **A sink goes with its room.** When a drawing only says "SINK", what stands in the same room tells whether it is a washbasin or a
  kitchen sink, and otherwise the room's name. Only its width counted, so a wide washbasin became a kitchen sink.
- **With an AI key,** washbasins aren't left out any more. And what the AI recognizes knows what is there already: its chairs turn to
  the tables.
- How it works: `kind_of` in `furniture_catalog.py`, `sink_hint` in `furniture_placement.py`.
- Tested: 799 backend tests, 21 of them new, and ruff. One goes all the way from a drawing to the checked plan. In a browser, a
  made-up Italian flat has the washbasin between its toilet and its shower. The AI's part was not tried with a real key.
- `npm run e2e:setbacks` waits until the plan rests before it clicks a bed. On a busy computer it clicked where the bed had been.

## 2026-12-30 — No more empty blue pages when many people come at once

- **A page whose first script is refused loads again by itself.** A free Cloudflare tunnel refuses whatever comes in while 200 requests
  are on their way. When that hit the first script, the page stayed blue and empty until somebody loaded it again. Now it says "The
  server isn't answering. Trying again…" and is there a moment later.
- **The same for pages that are opened later,** such as creative mode, where one had to press "Load it again". The button only comes
  after five times in a row.
- Styles and the front page's pictures are asked for again, too. Without its styles, a page stayed bare.
- How it works: a small script in `index.html`, because nothing else is there yet when it is needed; `LoadAgain.tsx` uses it as well.
- Tested: behind a stand-in for the tunnel, 40 visitors opened the front page at the same moment. Before, 18 of them saw an empty page,
  now none. Two new cases in `npm run e2e:setbacks`, which fail without the change, and a longer one in `e2e:play`, part `modes`.

## 2026-12-30 — Drawings from Italy, France, Germany, Portugal and Catalonia are read without AI, too

- **Their doors and windows are found.** Layers called "PORTE", "FENÊTRES", "TÜREN" or "JANELAS" meant nothing to the reader. Without
  an AI key such a plan had no doors and windows, and its steps and dimension lines became walls. The usual names of walls, doors,
  windows, furniture and rooms are known in all these languages now, next to English and Spanish.
- **A toilet stays in its "Bagno".** The checks after an upload only knew "bathroom" and "baño". In a "Badezimmer" they threw out the
  toilet and kept the washbasin that had been read as a kitchen sink. And a "Balkon" got a wall with a window along its open side.
- **Rooms with Chinese names are found,** too. Most have only two characters, which counted as too short for a name.
- Doors called "D900" or "DR-36" are doors on any layer. A French "porte-serviettes" (a towel rail) isn't one.
- When no walls are found, the message no longer lists all the patterns we look for.
- A sample plan that crashes the reader when the site starts no longer keeps the other samples out.
- How it works: the names of layers are in `config.py`, those of rooms in `services/room_names.py` (new), those of furniture in
  `furniture_catalog.py`. Whoever sets `WALL_LAYERS` or the like in `.env` still replaces the whole list.
- Tested: 778 backend tests, 120 of them new, and ruff. Without the change, 66 of the 81 new ones that can run there fail. One
  compares the server's names of rooms with those that the page translates. The drawings in these tests are made up, but GitHub
  reads two real Italian ones, `examples/Bilocale-*`: they have 11 pieces of furniture each now, before 6 and 7.

## 2026-12-30 — A finger that scrolls doesn't move a slider, and ceilings have no dots

- **On a phone, scrolling with a finger on a slider changed it.** "Ceiling height" said 5.25 m while the ceiling was still 3.05 m
  high, "Your height" really changed, and the line on the front page's cabin jumped to the finger. They go back to where they were.
- **No more row of dots across a ceiling or a floor.** They are laid in pieces, and light shone through where pieces meet. In the sample
  office one saw that right at the start.
- How it works: `Slider.tsx` (new) is every slider of the site now; `LAP` in `viewer/load/shell.ts`.
- Tested: the layout test scrolls the front page with a finger on the cabin, which fails without the change. In all rooms of three
  sample plans, looking 24 ways, 141 dots showed on floors and ceilings before, none now.

## 2026-12-30 — Furniture and walls that a busy tunnel refuses come after all

- **No more walls of red and black squares, and no more furniture that one can't see but bumps into.** A free Cloudflare tunnel
  refuses requests when it has too much to do, and phones lose their connection for a moment. A 3D page asked for its models and
  pictures only once, so they were missing until the page was loaded again. Now it asks again for about 40 seconds.
- A wall whose picture never comes is plain gray.
- The drawings in the list of plans are asked for again, too.
- How it works: `viewer/load/patience.ts` (new), and `notNow` in `api/client.ts` says which answers mean "not now".
- Tested: `npm run e2e:setbacks` refuses every model and picture of the sample office three times. Without the change, all 18 pieces
  of furniture, all 15 doors and 15 pictures stay missing. Unit tests, ESLint, type check and build pass.

## 2026-12-30 — In the career, a gap in the walls is called a gap

- **Ines no longer says "There's no bathroom" when there is one.** With a gap in an outer wall, everything behind it counted as
  outdoors: there was no bathroom, "no bed yet", and nobody could get into a bedroom that anyone could walk into. She now says what
  isn't in a closed room, and which room's walls have a gap.
- **A table beside the bed isn't "still missing" any more.** She says that it shares a room with a bed.
- Plans get the same points as before, but for one thing: two bedrooms that are both open to the street aren't equally large.
- How it works: `closed` and `inTheOpen` in `play/creative/survey.ts`, and the sentences in `check.ts`.
- Tested: 5 new cases in the career's unit tests. 385 randomly changed plans cost what they did before, except for that one thing.

## 2026-12-30 — The PICO app lets you choose a floor plan

- **"Choose a file" in the PICO app no longer greys out your files.** The page asks for ".dwg", ".pdf" and so on, but Android's file
  picker only knows MIME types, and none of them matched. All files show now; the page says so if one isn't a floor plan. The
  newest release, 1.2, still has this mistake.
- How it works: `pickerMimeTypes` in `web/FilePickerActivity.kt` of the app.
- Tested: 3 new unit tests, which run when GitHub builds the app. Not tried on a PICO or in the PICO Emulator: the mistake was found
  in our code and in that of Android's WebView and file picker.

## 2026-12-30 — Open kitchens and large floors no longer freeze the page

- **Three names in one open room could freeze a plan's page for good.** Kitchen, dining and living room in a row, at equal
  distances, were enough: the search for the wooden strips between them went around in circles.
- **Large floors open in seconds.** When a drawing's doors aren't recognized, all its rooms are one space, and that space was
  measured again for every name in it. A floor of 40 offices was still not there after 100 seconds, now it is after 2.5. With 500
  names, the browser ran out of memory.
- **The strip between two open rooms lies in the opening,** also when a room's name is written right beside the wall. Where more
  than 20 names share one space, there are no strips.
- Ordinary plans are measured three times as fast, too. That happens after every change to a plan.
- How it works: `FloorGrid.space` and `measureRooms` in `viewer/roomSizes.ts` find and measure every space once; `shortestCut` in
  `viewer/dividers.ts` finds out for all names at once which line divides them.
- Tested: 118 unit tests (5 new ones, of which 4 fail or don't end without the change), ESLint, type check, build, and the layout,
  finishes and outdoors tests in a browser. 8,000 rooms of random plans get the same sizes as before, and their names stay within 4 cm.

## 2026-12-30 — CAD drawings the way American offices make them

- **The numbers beside doors and windows are no openings any more.** Such drawings, and everything that Revit exports, put a circle or
  hexagon with a number next to every door, window and wall. They became extra windows, wider doors and short walls.
- **Rooms get their names from their tags.** The name inside a room's tag was lost: the plan said "Room 1", or nothing. A size,
  area or ceiling height below the name no longer belongs to it, "WC" is a name, and a note with "shall" in it is not a hall.
- **Common layer names are understood without AI:** "Walls Exterior", "INTERIOR WALLS", "Doors & Windows", "TABIQUES", and all
  layers of a drawing that was bound into another ("PLAN$0$A-WALL"). Before, steps and dimension lines became walls, and
  windows were missing or became doors.
- **An "outdoor unit" is no door, and "parking" no king-size bed.** A block's name only had to contain such a word.
- **GitHub now reads the two example DWG files on every pull request** and compares them with the scenes we show. These tests need
  the DWG converter, so they never ran automatically.
- How it works: `classify.py` (`ANNOTATION_WORDS`, `TAG_BLOCK`), `_room_tag` and `_name_in` in `dxf_parser.py`, `FALSE_FRIENDS` in
  `furniture_catalog.py`, the layer names in `config.py`.
- Tested: 56 new tests, of which 47 fail without the change. The drawings in them are made up: no real drawing from Revit or AutoCAD
  was at hand.

## 2026-12-30 — Phone photos lie the right way, and one bad upload doesn't end another

- **A photo taken with a phone is read the way it was held.** Phones save a photo the way the camera lay and only note how to turn
  it. That note was ignored, so the plan lay on its side, upside down or mirrored.
- **A plan photographed or scanned at an angle keeps all its walls.** Straightening it cut off a corner when the plan wasn't in the
  middle of its page: two of three rooms were gone.
- **One drawing that takes too long or crashes the reader no longer fails somebody else's upload** at the same moment.
- How it works: `plan_image.py` (`TURNS`), `_rotate` in `raster_plan.py`, `workers.py` (every worker is a pool of its own now).
- Tested: 20 new tests in `tests/test_workers.py` (new) and `tests/test_raster_plan.py`. Without the change 13 of them fail; the other
  7 cover what worked before.

## 2026-12-30 — Chat edits understand amounts and directions as people write them

- **More sentences do what they say, without an AI key.** "80% as wide" made a window almost twice as wide, "narrow it by 10%" widened
  it, "4 1/2 ft" was read as 2 ft and "from 1 m to 2 m" as 1 m. With a window selected, "all windows" meant only that one. "A foot",
  "half a meter" and "cut in half" work, too.
- **A wall doesn't pick a way of its own.** "Move it inward", "up" or "toward the window" moved it either way; now the chat asks.
  "Push" is away from you, "pull" toward you. With an AI key, the AI is told which way left and right are.
- **A tunnel that is busy ends no login.** A free Cloudflare tunnel refuses requests when too many come at once, and the page took
  that for the end of the login. It asks again now, and so does the page of a plan when it opens.
- How it works: `_plain`, `_amount`, `_factor` and `_direction_sign` in `services/interpreter.py`; `untilAnswered` in `api/client.ts`.
- Tested: 588 backend tests (46 new ones; 3 skipped as below), ruff, 113 unit tests, ESLint, type check and build, and
  `npm run e2e:setbacks`, where the tunnel is busy now, too. 580,000 random sentences don't crash the chat. Not tried with a real AI key.

## 2026-12-30 — The README describes the app as it is now, and says what is not live yet

- **New section "Where to see it":** the live site still shows the first version, from November 8, and the released PICO app the
  one from December 21. The README says what is missing in each. The steps for the judges no longer use the `demo` login, which
  the live site refuses, and say that drawing a plan needs app 1.3.
- **New section "In the viewer":** the keys and fingers, room names and sizes, your height, materials, surroundings and sound.
  Most of it stood under "PICO headsets", or nowhere.
- **New pictures at the top:** a cabin that goes from its drawing to a walk through it, a house from above and the list of room
  sizes. The recordings there were from November and 86 MB together; these are 3 MB. The old files are still in `examples/`.
- **Corrected:** the building model's version is 1, two edit operations were missing, a DWG's DXF is kept on the server, units
  and scale can only be changed through the API, and the door model's license isn't confirmed yet.
- **In PICO app 1.2 nobody can choose a file to upload,** so the judges' steps say to upload in a browser and then log in to the
  app, and in PICO Browser for the walk. That was found in the app's code, not tried on a headset. Version 1.3 has the fix.
- **With today's fixes in it:** number keys answer story mode's questions in a headset without a controller, the chat asks back when
  a request isn't clear, a room's tag gives it its name, phone photos are turned the right way, layers are understood in seven
  languages, round walls are walls, pages that a busy tunnel refuses load again, and there is `npm run e2e:setbacks`.
- Tested: every link and heading that the README points to exists, and the diagram draws. The site was built, and the new
  pictures were taken from it, those of the sample house and office as they are read now. Only documentation changed, so the
  other tests were not run here; they run on the pull request.

## 2026-12-30 — A bug hunt: chat edits, uploads, lost logins and changes, and the headset

- **Chat edits do what they say, also without an AI key.** "Delete the sofa" deleted the wall that happened to be selected, "50%
  taller" made a window wider, "3,5 m" was read as 5 m and "8 ft 6 in" as 8 ft, "raise the ceiling 30 cm" asked for a ceiling
  of 30 cm, and "30 cm to the left" went either way. When it isn't clear what is meant, the chat asks.
- **A drawing with one old-style letter no longer fails.** The "ó" of "Salón", as some programs write it, made the whole upload end
  with "Unexpected error". Room names lose the codes for underlining, too ("%%UKITCHEN").
- **A server that is starting again costs nobody their login.** The page forgot it whenever the server didn't answer. It tries again
  now, and so do the page of a plan that is being built and the list of plans. A proxy's own error page no longer shows as code.
- **Nothing gets lost in creative mode and in the career:** a change made right before leaving the page is kept, and two tabs
  share one career. The one with the older state overwrote money and lives.
- **A slider goes back when a change isn't possible.** It went on showing the height that had been refused.
- **In a headset:** a double click on "Enter VR" starts it, where it did nothing before. In "Monday, nine o'clock", "Keep looking" could
  leave one without a way to go on. Without a controller, as in the PICO Emulator, the number keys answer on the board, and the
  answers show their numbers; most jobs couldn't be played there.
- Smaller ones: requests with an impossible address, name or number are refused instead of crashing the server; "a armchair" and "1
  seats"; holding T no longer flickers between the views; "Another height" stayed chosen after H in the headset.
- How it works: `services/interpreter.py`, `readable` in `services/drawing_reader.py`, `auth/AuthContext.tsx`, `api/client.ts`,
  `play/creative/useSaved.ts`, `play/career/store.ts`, `viewer/xr.ts`.
- Tested: 542 backend tests (48 new ones; 3 skipped: no `dwg2dxf` here, and one can't run as root), ruff, 113 unit tests (2 new ones),
  ESLint, type check and build. In a browser: the new `npm run e2e:setbacks`, where the server's answers go wrong, every part
  of `npm run e2e:play` (`headset` now plays a job with the keys alone), the layout, outdoors and finishes tests, the headset
  test in a 740 × 300 window, and the smoke test with a backend and database. The last two of the smaller ones have no test of
  their own. Not tried on a real PICO, in the PICO Emulator or on a real phone.

## 2026-12-28 — Doors keep the floor in front of them free, and open when you walk through

- **Every door has a clear zone on both sides:** as wide as the door, and as deep as it swings. In creative mode it shows as a
  dashed outline while you hold something. Where the thing would stand in it, it turns red and says "The door needs this space."
- **Nothing can be put there.** Furniture close to a door moves aside by itself, walls can't be put up in front of one, and a
  new door slides along its wall to where people can walk up to it. Before, only 30 cm stayed free. When you move a wall with a
  door in it, the furniture makes room. In a plan from before, whatever stands in a zone shows in red.
- **Doors open by themselves when you walk through them,** and shut behind you, with keys, on a phone and in a headset. Walking
  past doesn't open them. Until now you had to aim at every door and press E. E and the trigger still work, and a door you open
  that way stays open.
- **An open door no longer stops you.** One left open could block the door next to it, as in the family house.
- Uploaded plans already kept this zone free. The kitchen door of the office shows red: the drawing has a wall right behind it.
- How it works: `viewer/doorZones.ts` (the zone, and who walks through), `viewer/zones.ts` (draws it), `Doors.letThrough` in
  `viewer/load/doors.ts`; for creative mode `play/plans/doors.ts` and `play/creative/fit.ts` (ARCHITECTURE.md, D20).
- Tested: 111 unit tests (8 new ones in `test/doors.test.mjs`), ESLint, type check and build. On the built site, all eight parts
  of `npm run e2e:play`, which now walk through a door without a key with the keyboard, a finger and the emulated headset's
  stick, and the layout, finishes and outdoors tests, and the headset test in a 740 × 300 window. The smoke test was not run
  (it needs the backend and database). Not tried on a real phone or headset yet.
- Merged main into this work three times, up to the redrawn sample house and office above. No door has furniture in its zone in
  those either. On all of it together, 130 unit tests, ESLint, type check, build and every browser test except the smoke test
  pass.

## 2026-12-28 — Room names in English, inside their rooms, that a sink doesn't change

- **Room names are in English, like the rest of the page.** The names come from the drawing, and the sample house's drawing calls
  one room "SALÓN COMEDOR". That is "Living and dining room" now. It works for the usual room names in Spanish, Catalan, Italian,
  French, Portuguese and German; a name with a word we don't know stays as it is written. Under **Sizes** the drawing's own word
  stands below the translation. The site itself has no language setting.
- **Every name lies in its own room, away from the doors.** Seen from above, names moved to free floor, and that is mostly the
  floor in front of a door. While walking in creative mode they hung there too; now they hang in the middle of the room.
- **A name that the drawing wrote beside its room goes into it.** "Bathroom 2" of the sample house stood in the hallway.
- **In creative mode, one piece from another room doesn't change what a room is.** A bed and a sink are a bedroom (it became a
  "Studio"), and a toilet and a kitchen sink a bathroom. A room that really is two things says so: "Bedroom and bathroom". The
  other rooms keep their numbers when one of them gets a name.
- **Two sizes were wrong:** where a wall ended a few centimeters before the next one, two rooms counted as one. "Bathroom 1" of the
  sample house is 3.05 × 2.87 m, not an "Open area" of 13.94 × 6.68 m.
- How it works: `viewer/roomWords.ts` (new), `roomLabels` in `viewer/roomSizes.ts`, `viewer/nameSpots.ts`, `play/plans/rooms.ts`.
- Tested: 111 unit tests (8 new ones in `test/names.test.mjs`), ESLint, type check and build. In a browser: every part of
  `npm run e2e:play`, the layout, finishes and outdoors tests, and the headset test in a 740 × 300 window. The smoke test was not
  run (it needs the backend and database).

## 2026-12-28 — "Straighten" shows a plan that has grown, and links with a plan in them are checked

- **"Straighten" shows the whole plan as it is now.** When walls were added outside the first ones, or an outer wall was moved,
  it went back to where the plan had been, and part of it stayed off the screen.
- **A bad link can't break creative mode.** A plan that comes along in the address, as from the PICO app, is only taken if it can
  be shown, and its doors come from our own library like its furniture. Otherwise the plan that is there stays.
- **After "New plan", room names start out in their own rooms,** not where the last plan had its rooms.
- How it works: `play/creative/address.ts` (new, out of `saved.ts`), `Cameras.update` in `viewer/cameras.ts`.
- Tested: 103 unit tests, ESLint, type check and build; the parts `creative` (which now straightens a plan that has grown) and
  `headset` of `npm run e2e:play`, the layout, finishes and outdoors tests, and the headset test in a 740 × 300 window.

## 2026-12-28 — The README shows the new look

- **New pictures** of "Pick a door" and of a paycheck, and a moving one of a door that opens another way with every click. The
  README and ARCHITECTURE.md (D18, D19) describe the new viewer, the doors and the PICO app. The three recordings at the top
  of the README still show the first version, from November.
- On "Pick a door", the door of creative mode no longer swings over the pay of a job.
- Tested: every part of `npm run e2e:play`, the layout, outdoors, finishes and headset tests, and for the first time on the cloud
  machine the whole smoke test, with a backend, a database and an uploaded picture.

## 2026-12-28 — The PICO app brings your plan along, and the PICO Emulator needs no controller

- **PICO app 1.3:** a **Play** button for story, creative and demo mode. A plan you are drawing in the panel comes along when you
  press **Walk in VR / MR**. PICO Browser keeps plans of its own, so it showed another one before; Undo there leads back to it.
- **GitHub packs the site into the app.** Every pull request that changes the app or the site gets an APK with exactly that
  site inside. Without that, the app shows the deployed site, which can be older.
- **The doors of the model on the table work without a controller,** as in the PICO Emulator: look at one and press E. With or
  without one, the door you point at lights up.
- **The card in the headset lists the keys** instead of the sticks when nobody holds a controller.
- `npm run pico -- --page play` opens any page of the site in the emulator.
- On browsers from before September 2023, as on older headsets, lists on "Pick a door" and in creative mode line up too.
- How it works: the plan travels in the page's address (`play/creative/saved.ts`, `useSaved.ts`; `HomePage.kt` in the app);
  `viewer/xrCard.ts` is the card.
- Tested: 102 unit tests, ESLint, type check and build. In the emulated headset, the headset test in a 740 × 300 window (its
  walking speeds no longer depend on how fast the computer is) and the part `headset` of `npm run e2e:play`: a plan changed in
  one browser arrives in a second one, and the model's doors open with E alone. The part `creative` passes too. The app itself
  is built and tested by GitHub; it hasn't run in the PICO Emulator yet.

## 2026-12-28 — In a headset: a model you can look into, and doors that open the other way

- **The model on the table has low walls,** 1.1 m instead of 3 m, like an architect's model. The full walls hid the rooms, the
  furniture and the doors. At life size nothing changes.
- **The model shows how every door opens,** as the view from above does on a screen. In creative mode, point at a door or at its
  quarter circle and pull the trigger, and the door opens another way.
- How it works: `viewer/cut.ts` cuts the walls, `Viewer.standAsModel` swaps them when the model comes out.
- Tested: 101 unit tests, ESLint and type check. In the emulated headset: the headset test in a 740 × 300 window, and the part
  `headset` of `npm run e2e:play`, which now opens three doors on the model all four ways. Not tried on a real PICO yet.

## 2026-12-28 — A front page that shows it, and plans you can recognize

- **The front page shows what Walkitecture does:** one cabin as a drawing and in 3D, one exactly on the other, with a line
  between them to drag. Under it, what to do with a plan of your own, and the cabin's living room as the yellow dot sees it.
- **"Your plans" shows every plan's drawing** instead of a table of file names, sizes and seconds. Anywhere on a plan is the way
  in. What went wrong with an upload stands in its place, with a button to try again.
- **While a plan is built, the yellow dot walks along five steps** in plain words. It was a list of ten, such as "AI: classifying
  the drawing's layers and blocks".
- **Calmer pages:** sentences instead of small capital letters, sheet numbers and arrows, nothing smaller than 14 px, a fainter
  grid behind the text, and one solid button per page. Creating an account says what a username and a password need before
  you send it.
- **"Pick a door" explains the levels** (points, pay and lives), and its pay table is easier to read.
- Creative mode shows the walking keys too, the first time you step into your plan. Glass is clearer.
- How it works: `landing/DrawnAndBuilt.tsx` (its pictures come from `scripts/make-landing-pictures.mjs`), `plans/PlanCard.tsx`,
  `PlanThumb.tsx` and `steps.ts`. Each part of the site has its own style file now.
- Tested: 100 unit tests, ESLint and type check. The layout test drags the line with a mouse, a finger and the keys, and looks at
  the list of plans on a desktop and a small phone. The parts `modes` and `career` of `npm run e2e:play` pass too.

## 2026-12-28 — A 3D viewer that is easier to use, with clean rooms

- **The viewer's panel is short.** One button switches between walking and the view from above. **Materials** has the walls,
  floors, roof and surroundings, **Sizes** has meters or feet, your height and the size of every room, and only one of them is
  open at a time. It was a column of ten menus before.
- **The walking keys are drawn as they lie on the keyboard,** until you have walked a few steps. They work at once now: before,
  nothing happened until you clicked the view, and they went dead after a choice in the panel.
- **Clean walls.** The plaster looked like stained concrete under a brown ceiling. It is evenly white now, the light reaches the
  ceiling, and doors are oak.
- **The signs in the rooms are readable.** Their colors came out almost black. On the model on the table, in a headset, they
  leave out the height, which is the same for all rooms.
- **On slow phones, a finger turns you as fast as on quick ones.** Seen from above, the button at the bottom no longer covers
  the plan, and neither does a hint.
- **Plainer words when you change a plan:** "50% wider" instead of "+50%", and "Window: width 1.50 m to 2.25 m." instead of
  "Window window_1: width 1.50 m -> 2.25 m."
- How it works: `viewer/Hud.tsx`, `Materials.tsx`, `Sizes.tsx`, `HowTo.tsx` and `viewer.css`; `edit/plainWords.ts`; the light and the
  plaster in `viewer/load/materials.ts` and `scripts/make_building_images.py`.
- Tested: 98 unit tests, ESLint and type check. In a browser: the layout and finishes tests, the headset test in a 740 × 300
  window, and the smoke test with a backend and database, up to the public sample.

## 2026-12-28 — Doors that open the other way, and a creative mode that is easier to use

- **Seen from above, every door shows how it opens:** its open leaf and the quarter circle it swings through, as on a real
  floor plan. In creative mode, click it and the door opens another way: hinges left or right, into the one room or the other.
  Dragging the leaf works too, and R for a door in hand. If something is in a door's way, it turns red and says what it is.
- **Room names no longer cover the furniture.** From above they are written on the free floor of their room, and move out of the
  way of doors and furniture. The white boxes are gone.
- **The template has larger symbols,** and every sheet of it is equally high, so the plan no longer jumps when you change the
  sheet. Each sheet has its own scale, from 1:50 to 1:75.
- **One hint at a time.** Creative mode says the next thing to try, until you have done it once.
- **The page to pick a plan** shows all five in a row at one scale, and the three clients who pay under them. On a phone all of
  it fits on about one screen.
- **"Straighten" puts the plan right again** after it was turned, moved or zoomed from above.
- **On an upright phone, a wide plan lies on its side,** so that it is larger and easier to tap.
- How it works: `play/plans/doors.ts` (which way doors open), `viewer/swings.ts` (the drawing), `viewer/nameSpots.ts` (where names
  go), `play/creative/skills.ts` (hints).
- Tested: 96 unit tests, ESLint and type check. In a browser: four clicks in one place open a door all four ways, dragging its
  leaf, and tapping it on a phone (`npm run e2e:play`, parts `creative` and `fingers`).

## 2026-12-28 — Pages no longer stay empty on a shared link

- **Behind a free Cloudflare tunnel, pages sometimes stayed blue and empty.** A 3D page asked for 228 scripts at once, and
  the tunnel refuses whatever comes in while 200 requests are on their way, those of all visitors together. On a real tunnel,
  6 of 9 pages stayed empty when three visitors came at the same moment. On localhost this never shows, because a browser
  asks for only a few files at a time there.
- **Babylon.js is one file now instead of about 270.** A 3D page needs 16 scripts at once, and has a little less to download.
  The front page still loads without Babylon.js.
- **A page that doesn't load says so**, with a button to load it again. That also helps whoever has the site open while it is
  updated: the files their browser asks for are gone then.
- The build fails if a page needs more than 40 scripts at once (`countScripts` in `frontend/vite.config.ts`).
- Tested with a stand-in for the tunnel that has the same limit: main fails there too, and with this change the drawing board
  opened for 12 visitors at once. On the built site, all eight parts of `npm run e2e:play` pass (the new check in `modes` fails
  on main), and so do the layout, outdoors and finishes tests, and the headset test in a 740 × 300 window. All 93 unit tests,
  ESLint and type check pass. The smoke test was not run (it needs the backend and database).

## 2026-12-28 — No more README pictures among the demo account's plans

- **The demo account had two plans that aren't floor plans:** `play-modes.jpg` and `play-paycheck.jpg`. When the Docker
  site starts, every picture in `examples/` becomes a plan of that account, and those two were only there for the README.
  They are in the new folder `docs/` now.
- **On a site that already ran with them, they stay until you delete them** under "Your plans". After this update they
  don't come back.
- A backend test lists the files that become sample plans, so that the next picture for the README isn't one of them.
- Tested: the seed tests pass with a real PostgreSQL, and the new one fails with a README picture in `examples/`. The site
  was started in Docker with an empty database: only the real sample plans are created. On the way, the career was played on
  that Docker site, over https on another address too (as through a tunnel): the parts `career`, `modes` and `headset` of
  `npm run e2e:play` pass there.

## 2026-12-28 — A lost life is easier to see

- The red stroke through a lost heart was drawn at half strength, because the heart around it is faded. It has its full
  color now, and the picture of `/play` in the README shows it.
- Tested: the build and the part `career` of `npm run e2e:play` pass. Only one line of CSS changed.

## 2026-12-28 — A career: money, three levels and lives

- **Plans pay.** The three jobs in story mode and three new clients in creative mode are one career. A plan that passes pays
  one month of the real starting salary of whoever does that work for a living: building inspector $3,928, drafter $3,892,
  interior designer $3,452, architect $5,192 (U.S. Bureau of Labor Statistics, May 2025). All six pay $24,320. The bureau has
  no figures for starting salaries as such, so these are what the lowest-paid tenth stays below. `/play` shows the table with
  its sources.
- **Easy, medium or hard.** Every plan starts with 100 points, and whatever is wrong with it costs some. Easy passes with 60
  points and has 5 lives, medium needs 75 and has 4, hard needs 90 and has 3. A plan below that costs a life. Without lives
  the career is over, and the next one starts from zero. Demo mode and drawing for yourself are never at stake.
- **Three clients to draw for:** a bathroom and a kitchen for Kit and Noor, a kitchen Teo's people can get into, and a little
  house for Grandma Pilar. Each has a wish list with the points on it. Hand the plan in, and it is measured: what is in which
  room, daylight, ways through doors, the walk from the bed to the toilet. Every point lost comes with a sentence that says
  why. It works the same way every time, without AI or the server.
- **On screen:** hearts and money while you work, a paycheck for a plan that passes, a crossed-out heart for one that
  doesn't, each with its sound. The same is on the board in a headset. Your own plan in creative mode stays apart from the
  clients' plans.
- **Stamps from before this update are gone.** Story mode kept your best go at each job; those jobs can be done again, for
  money. Everything is still kept in this browser only.
- In the office plan two chairs no longer stand in the way to the bathroom.
- How it works: `frontend/src/play/career/`, `play/creative/clients.ts` and `check.ts` (ARCHITECTURE.md, D17).
- Tested: all 93 unit tests, ESLint, type check and build pass. New ones draw a plan with 100 points for every client, by the
  rules the mouse follows, and check what each missing thing costs. All eight parts of `npm run e2e:play` pass, with the new
  part `career` (hand in an empty plan, lose a life, draw it with the mouse, get paid; the last life; a phone), and so do the
  layout, outdoors and finishes tests, and the headset test in a 740 × 300 window. The smoke test was not run (it needs the
  backend and database). Not tried on a real phone or headset yet.

## 2026-12-25 — The README explains how to run and share your own copy

- **New section "Run your own copy and share it":** the `.env` file, GreenPT instead of OpenAI, the demo password and a
  Cloudflare Quick Tunnel.
- The README now says that PDFs and pictures can be uploaded, and ticks off room measurements.
- Only documentation changed, so the tests were not run here; they run on the pull request.

## 2026-12-25 — Visitors can't fake their address to get around the limits

- **The limits per visitor hold behind proxies that add to `X-Forwarded-For`**, such as a Cloudflare tunnel. The server
  took the first address in that header, which the visitor can make up, so the limits on logins, uploads and AI requests
  could be dodged. It now believes only proxies on private networks and takes the last public address.
- A proxy that reaches the app from a public address must now be named in `FORWARDED_ALLOW_IPS` (in the container).
- Tested: the backend tests and ruff pass, including new ones with a made-up address.

## 2026-12-25 — Another AI service can stand in for OpenAI

- **New setting `OPENAI_BASE_URL`** in `.env`, for a service with an OpenAI-compatible API, such as GreenPT. Set
  `OPENAI_API_KEY` and `OPENAI_MODEL` to that service's, with a model that reads images and follows a JSON schema, and
  leave `OPENAI_REASONING_EFFORT=` empty if it rejects the value. Without the setting, nothing changes.
- Tested: the backend tests and ruff pass. Not tried with a real GreenPT key.

## 2026-12-25 — Every pull request is checked automatically

- **New: `.github/workflows/ci.yml`.** On every pull request and on `main`: all backend tests with a real PostgreSQL,
  ruff, the migrations against the models, ESLint, the frontend's unit tests, type check and build, and whether the API
  types match the contract. A third job builds the Docker image, starts it as `docker-compose.yml` does and checks that
  the example drawings were converted. In CI, a missing database is an error; before, its tests were silently skipped.
- **New: `npm run lint`** (ESLint). It finds effects that miss a dependency and hooks in the wrong place, which
  TypeScript can't see. There were none; two unused names in the browser tests are gone.
- The smoke test no longer looks at an uploaded plan before it is loaded, which made it fail now and then.
- Tested: all three jobs pass on the pull request that adds them. In the Docker image, the example drawings are converted
  inside the sandbox.

## 2026-12-25 — The README says that the furniture detector is not for commercial use

- **The detector has its own license.** The README said MIT for all code, but the detector for picture and PDF plans was
  trained on FloorPlanCAD (CC BY-NC 4.0): not for commercial use, and with credit. The README says both now.
- **`DETECTOR_MODEL_PATH=` in `.env` turns the detector off in Docker too.** The setting never reached the container.
- The broken row in the README's risk table is repaired.
- ARCHITECTURE.md §9.4 (new) says what would go wrong with a second app container, and what to change before adding one.

## 2026-12-25 — `guardrails.py` is a package

- The checks before the 3D scene is built were one file of 1,866 lines. They are ten modules now, the longest with about
  330 lines; `guardrails/__init__.py` says what is where. Nothing else had to change: imports stay the same.
- No line of code was changed on the way: all 126 functions, classes and constants are identical to before, and 48
  buildings (the contract fixtures and shaken-up copies) get exactly the same findings and fixes.

## 2026-12-25 — Logging out ends the login on the server too

- **Logging out makes the token useless**, also for someone who has a copy of it. Before, only the browser forgot it, and
  a copy went on working for up to seven days. Only this login ends: the demo account is shared, so others stay in.
- **A login lasts one day** instead of seven (`JWT_EXPIRE_MINUTES`).
- **After this update everyone has to log in once more**, because older tokens can't be ended one by one.
- New table `revoked_tokens` (migration `0004_revoked_tokens`, applied when the container starts).

## 2026-12-25 — Limits on what visitors can spend

- **The server makes at most 300 AI calls a day** (`LLM_DAILY_CALLS`, about 100 uploads). After that, uploads and the chat
  go on with the rules, as without a key. Anyone can make an account, so this is what protects the OpenAI bill. Please
  also set a monthly limit in the OpenAI dashboard: a restart starts the count again.
- **Per visitor and hour:** 20 uploads or retries (`UPLOAD_RATE_LIMIT`), 60 chat edits and AI requests (`AI_RATE_LIMIT`).
  They count per internet address, not per account: new accounts are free, and the demo account is shared. All addresses
  of one IPv6 network count as one visitor, also for logins.
- **Per account:** 100 plans (`MAX_PLANS_PER_USER`), as many as the list shows.
- **Per request:** 2 MB of JSON, and a limit on how much text one AI call gets. A made-up building of any size could be
  sent to the chat before.
- **Settings in `.env` reach the app in Docker.** `OPENAI_REASONING_EFFORT`, `LOGIN_RATE_LIMIT` and others from
  `.env.example` were never passed to the container, so changing them did nothing.
- **In development the backend listens on this computer only.** Others on the same Wi-Fi could log in with the demo
  account and use your OpenAI key.

## 2026-12-25 — Uploaded files are opened in a sandbox

- **A small picture can't take the server down any more.** A PNG of 1.6 MB can hold 20,000 × 20,000 pixels, which needed
  over 9 GB of memory. The size is now read from the file's header first: 100 megapixels is the most, more than an A1
  sheet scanned at 300 dpi (70). Such a scan now takes 0.6 GB instead of 2.5 GB. The pictures come out the same.
- **A crafted file can't reach the secrets.** DWG, PDF and picture files are opened by C and C++ programs. Each file now
  gets a process of its own that has no database password, JWT secret or OpenAI key, can't look into the server or other
  uploads, and is stopped when it needs too much memory, time or disk space (ARCHITECTURE.md, D16).
- **The app container may use 3 GB of memory** (`BACKEND_MEMORY_LIMIT`), so a bad upload can't take the whole machine
  down. Set it below the machine's memory.
- After a deployment, look for "decoded in a sandbox" in the log. A warning there means that Linux or Docker is too old
  for the full protection (Linux 5.13, Docker from late 2022).
- Tested with a "decoder" that tries ten ways to get at the secrets and the server: before, every one worked; now, none
  does. Also with crafted PNGs and PDFs, the example drawings, and uploads to a running server, which kept answering
  within 10 ms.

## 2026-12-25 — Demo mode: doors stay shut until someone walks up to them

- **The front door no longer opens and closes by itself at the start of a tour.** The view flies down over it, and the tour
  took that for walking through it. This showed in the family house and the cabin.
- `npm test` checks for all four plans that no door opens during the flight. All 70 unit tests, the type check and
  `npm run e2e:play -- <url> demo` pass.

## 2026-12-25 — The three modes, written up

- **README:** "Three ways to play" says what story, creative and demo mode are, with a picture of the page to pick one.
  ARCHITECTURE.md explains how they are built (D15), where everything is and what tests it.
- **On phones, room names no longer cover the small map.** A name is only written where it fits its room in height too, not
  just in width.
- Tested: 70 unit tests, type check and build pass. So do all seven parts of `npm run e2e:play`, the layout, outdoors and
  finishes tests, and the headset test in a 740 × 300 window. The smoke test was not run (it needs the backend and
  database). Not tried on a real graphics card, phone or headset yet.

## 2026-12-25 — In a headset, both hands have a laser

- **The trigger works at the first pull, with either hand.** Only one controller had a laser, and the other one's first pull
  was used up moving it over there, so a door or one of story mode's answers seemed not to react. Both controllers have
  their own laser now.
- New parts of the browser test for the three modes: `npm run e2e:play -- <url> headset` plays a whole job on the board that
  hangs in front of you, with real trigger pulls in the emulated headset, and enters demo mode in mid-air and creative mode
  from above. `npm run e2e:play -- <url> mistakes` answers everything wrong, asks for the way, and checks story mode on a
  small phone.
- The emulated headset is set up in one place for both tests that use it (`frontend/e2e/headset.mjs`).

## 2026-12-25 — Story mode checked against its plans, and a fence that always follows

- **What the story says about the plans is now tested.** `npm test` walks all three jobs on their real plans, at the walking
  speed of a headset: once with every answer right and once with every answer wrong. It also counts the seats, measures the
  rooms and the walks, and checks that every length is told in feet too.
- That found one line that wasn't true: the kitchen's door doesn't have a wall 30 cm behind it, it opens right onto one.
- **The fence and the neighborhood follow the edge of the map again** whatever an edit says it changed. Creative mode's
  shortcut for furniture skipped them when only furniture was named. In the app a moved wall is always named, so this
  showed only in the outdoors test.

## 2026-12-25 — Pick a door: the page to choose a mode

- **`/play` is a floor plan** with a room for each mode, and you are the yellow dot in the hall. Point at a room and its door
  opens, its light goes on and you walk over; click and you walk in. Leave a mode and you come out of its door.
- **Every room shows what is in it:** the three jobs, with a red stamp on those you have done, a piece of the drawing
  template, and the presets. Each of them opens directly.
- **On a phone** the hall runs down the side, and scrolling walks you down it. The keyboard works too, and with less motion
  asked for, the page opens at once.
- The same plan is on the **front page** under "Pick a door". The site's header, the sample viewer and "Your plans" link to it.
- New test: `npm run e2e:play -- <url> modes`.

## 2026-12-25 — Demo mode: presets that walk themselves

- **Demo mode** (`/play/demo`): sit back and watch. Four presets play one after the other: a family house, a country cabin,
  an office and a dollhouse. What you are building in creative mode is a fifth one, "Your plan". No account needed.
- **From drawing to building.** Every tour begins with the plan on blue paper. The walls stand up exactly where they are
  drawn, the view flies down to the front garden while the roof comes on, and then it walks in and looks around the best
  rooms, with each room's name and size at the bottom and the map filling in as in story mode.
- **The dollhouse** is the cabin as a model that turns while its walls, patterns, floor and roof change.
- **Yours at any moment:** Space pauses, W (or any walking key) and "Walk it yourself" take over where the tour is, "Go on
  with the tour" shows the rooms you haven't seen, and "Open in creative mode" opens the plan for building. Entering a
  headset takes over too. When a device asks for less motion, nothing flies and the tour waits for you to press Play.
- **Tours are worked out, not recorded**, so they work for any plan: they pick the rooms worth seeing, the shortest way
  through them and where to stand to see the most of each. See `frontend/src/play/demo/tour.ts`.
- The family house got windows to the street, and the office desks, chairs, wide windows and a glass front, here and in
  creative mode. Story mode keeps the drawings as they are, because its jobs are about them.
- New tests: `npm test` checks for four plans that tours walk through open doors and no walls, at walking speed, and end in
  every room they show; `npm run e2e:play -- <url> demo` checks pausing, taking over, going on and the phone layout.

## 2026-12-25 — Creative mode: build a plan and walk through it

- **Creative mode** (`/play/creative`): begin with an empty room, an empty flat, a cabin, a family house or an office, then
  put up walls, hang doors and windows and furnish the rooms. No account needed. The plan is kept in this browser, and
  undo goes all the way back.
- **Everything comes off a drawing template:** a sheet of green plastic with plan symbols cut out of it, all at a true
  1:100, sorted by room. Click a symbol and then the plan, or drag it there. What is in the plan already can be dragged
  too, walls included: the rooms on both sides follow, and furniture in the way is pushed along.
- **Things go where they belong.** Beds, sofas and cupboards turn their backs to the nearest wall, chairs face the
  table, doors slide along the wall to where there is room. What can't be built says why: a wall across a window, a
  sofa in front of a door.
- **Rooms are named by what is in them.** Put a bed in a room and it is the bedroom. The sizes follow every change.
- **Build while you walk.** T walks through the plan, Q gets the template, the crosshair puts things down. R turns, Del
  removes, 1 to 9 pick from the template, Shift-click puts down several. On phones: tap the symbol, tap the place.
- **For every plan in the viewer:** the names in the rooms get smaller as you come close, so the first one no longer
  fills the view. Changes to furniture no longer rebuild the roof and the garden (100 ms less per change).
- How it works: `frontend/src/play/plans/build.ts` makes the 3D scene in the browser; a test checks that it comes out the
  same as the backend's for all six sample plans. The rules for where things go are in `play/creative/fit.ts`.
- New tests: `npm test` covers building, fitting, moving walls and naming rooms; `npm run e2e:play -- <url> creative`
  builds a room with the mouse, while walking and with a finger.

## 2026-12-25 — Story mode: three plans to walk and sign off

- **Story mode** (`/play/story`): you are new at a small architecture studio. Ines draws the plans, you walk them before
  anybody builds them, and at the end you approve each one or send it back. Three jobs on the sample plans, no account needed:
  "The bigger bedroom", "Monday, nine o'clock" and "A house for five". You find rooms, count, judge lengths by eye on a ruler,
  run a fire drill and look for what is wrong with the plan. Wrong answers never block; they become corrections in red.
- **The map fills in as you walk.** The plan starts in pencil and turns to ink in every room you have been in, with your way as
  a dotted line. "Show the way" (G) lays the same dots on the floor in 3D, through doors and around furniture.
- In a headset the same words and questions hang on a board in front of you; the trigger picks an answer.
- For pages that put their own panels over the view, the viewer now takes `overlay`, `look` (without touching the person's
  remembered choices) and `roomSizes`. It can also show a trail on the floor and tell where someone stands.
- New test without a backend: `npm run e2e:play -- <url>` plays all three jobs from start to stamp.

## 2026-12-24 — Wood or plaster walls, patterns, tile or plank floors, floor dividers and a real roof

- **New menus in the viewer's panel** (in the **Menu** on phones): **Walls** (plaster or wood), **Wall pattern** (none, stripes,
  diamonds, scallops, leaves), **Floor** (wooden planks or tiles) and **Roof** (triangle or flat). They change the plan at once
  and are remembered in the browser, for every plan. The start is plaster, no pattern, planks and a triangle roof.
- **Patterns show indoors only.** Outside, and inside doorways and windows, the walls keep the plain plaster or wood.
- **The triangle roof follows the building's shape.** The largest rectangle gets the main roof and every wing a lower one that
  runs into it, so an L or a T looks built that way. The flat roof has a raised edge. Both throw a shadow on the lawn.
- **The roof doesn't hide the plan.** It shows while you walk. The top-down view leaves it out unless you tick **Show roof**;
  the tabletop model and mixed reality never have it.
- **Dividers on the floor** where two rooms meet with no wall between them: a low wooden strip you walk over. Where the drawing
  outlines its rooms, it follows the outlines. Most drawings only have room names, so there **the place is a guess**: the
  shortest line across the floor between the two names, or halfway between them. The public sample gets none, because all
  its rooms have walls between them; `apartments-140202` has one between the living room and the hallway.
- Wall faces covered by another piece of wall are left out: their edges glinted as dotted lines at joints and corners.
- **The floor and the ceiling now have the building's outline.** They used to be rectangles, so an L-shaped plan had a ceiling
  hanging over its open corner. That corner is paved now.
- How it works (ARCHITECTURE.md D14): `footprint.ts` finds what can't be reached from outside, `roof.ts` and `dividers.ts` work
  on that, `load/shell.ts` and `load/walls.ts` draw it. The four pictures (about 0.9 MB, only the chosen ones load) are CC0
  (Poly Haven, ambientCG; `frontend/public/building/CREDITS.md`), made by `frontend/scripts/make_building_images.py`; the
  patterns are drawn by our own code.
- New tests: `npm test` also covers outlines, roofs and dividers, and `npm run e2e:finishes -- <url>` checks the menus, the
  roof and the divider in a browser without a backend.
- Tested: both, plus the layout, outdoors and headset tests (the last in a 740 × 300 window), type check and build. The smoke
  test was not run (it needs the backend and database). Not tried on a real graphics card, phone or headset yet.

## 2026-12-22 — A yard with 3D grass, fences and a neighborhood around the plan

- **The grass is 3D.** Outside you stand among real blades of grass, over 100,000 in view on a fast computer. They sway a
  little, stand taller along the fence, and leave out the house, paths and doorsteps. The viewer draws fewer blades, down to
  none, when a device can't keep up; phones and headsets start with about a third.
- **A suburban street or the countryside instead of the parks.** The **Surroundings** menu now has **Suburban street** (the
  default: neighbors' houses, drives, sidewalks, mailboxes, trees) and **Countryside** (pasture, hay bales, a barn, a gravel
  road, power poles). They are built in 3D, so they move past you as you walk; only the sky and the horizon are a photo.
- **Fences mark the property line.** On the suburban street a white picket fence in front and a cedar privacy fence around
  the back, in the countryside a farm fence, each with a gate for the walk and the drive. **A floor plan has no property
  lines, so the lot is an assumption:** the 6 m (about 20 ft) of open ground around the building where the walk has always
  ended, with the street on the side of the widest outside door.
- **Moving an outer wall now also moves the floor, the ceiling and the end of the map.** They used to stay behind until the
  plan was opened again. The fence and the neighborhood follow too.
- As before, mixed reality shows your own room, and the tabletop model and the top-down view leave the outdoors out.
- How it works (`frontend/src/viewer/outdoors/`, ARCHITECTURE.md D13): shadows and grass heights are painted once into one
  picture instead of computed every frame, and the whole neighborhood is about 50 meshes. The skies and materials are CC0
  (Poly Haven, ambientCG; `frontend/public/outdoors/CREDITS.md`), made by `frontend/scripts/make_outdoor_images.py`. The
  three park photos are gone, so the site is about 3 MB smaller.
- New test without a backend: `npm run e2e:outdoors -- <url>` lays both settings around all six sample plans and checks the
  fence on all four sides, the grass, clear doors, how much there is to draw, and that fence and trees stop the walker.
- Tested: the new test, the layout test, 129 backend scene and contract tests, type check and build pass. The headset test
  passes in a 740 × 300 window. The smoke test passes through logging out, then times out opening the public sample on the
  cloud machine, as before; its last steps (Surroundings menu, furniture library) pass when run on their own. The DWG
  upload was not run (no `dwg2dxf` there). **Not tried on a real graphics card, phone or headset yet:** the cloud machine
  has none, so how much grass each of them can show is still to be seen.
- Merged main (room sizes, in meters or feet) into this work. The only overlapping text was this changelog. Type check,
  build, `npm test`, the outdoors, layout and headset tests pass on the two together, and the smoke test as described above.

## 2026-12-22 — Room sizes, in meters or feet

- **Every room shows its length, width and height** under its name: while walking, from above, on the tabletop model and
  in VR / MR. **Room sizes** in the viewer's panel (in the **Menu** on phones) lists them all. From above, a room too small
  on the screen for its sizes shows only its name until you zoom in.
- **Metric or imperial.** The new **Units** choice changes every measurement in the viewer: room sizes, eye level, the edit
  panel and the messages about changes. It is remembered; the first time, a browser set to U.S. English starts in feet.
  U switches too, and so does a right-stick click in the headset. "Shift wall" moves 25 cm in metric and 10 in in imperial.
- **How it measures** (`frontend/src/viewer/roomSizes.ts`): between the wall faces, by filling the floor from the room's name
  until walls, doors and windows stop it, because most drawings have no room outlines. It follows edits. A room that isn't
  a rectangle says "Up to": the sizes are at its widest points. Rooms with no wall between them say "Open area" and get
  the size of the whole space. A room that walls don't close in only gets a height.
- **The height is marked "assumed"** while it is the 10 ft every plan starts with: it is never read from the drawing.
- Room names now sit in the middle of their room, no longer partly inside a wall, and a name written twice in one space
  (the sample's reception) shows once.
- New `npm test`: room sizes and units, without a browser. The layout and headset tests check the labels, the list and
  the switch. The smoke test now clicks a wall away from its middle, where another wall can meet it.

## 2026-12-22 — The viewer on phones, and a better first look

- **The sample office opens on the reception.** You start in the waiting area, looking past its chairs to the reception
  desk and window, instead of at an empty room's wall. Only the public sample has a hand-picked start
  (`START_VIEWS` in `frontend/src/viewer/fixtures.ts`); your own plans start where they did.
- **Panels no longer cover the plan seen from above.** The top-down view centers the plan in the part of the screen the
  panels leave free, and does it again when a panel or the window changes size. Once you zoom, your zoom is kept.
- **The viewer fits phones.** The top panel is a short bar with a **Menu** button, and the edit panels are a sheet at the
  bottom, opened with **Edit this plan** or by tapping an object. Buttons there are at least 44 px high.
- **Touch works and is explained.** Drag up to walk, sideways to turn, two fingers to look up or down; the
  instructions show until the first drag. Turning by touch is 10x faster (it was about 4° a second). A tap selects
  in both views, and a button opens the door in front of you.
- **Log in shows on small phones** next to Sign up, down to 320 px wide.
- New test without a backend: `npm run e2e:layout -- <url>` checks all of the above on a desktop and phone screens.
- Tested: the layout test, type check and build pass. The headset test passes in a 740 × 300 window. The smoke test
  passes through logging out, then times out opening the public sample on the cloud machine, as it did there before;
  so its last steps (Surroundings menu, furniture library) were not run. Not tried on a real phone yet.

## 2026-12-21 — No more white shape in front of your eyes in the PICO Emulator

- **The controller no longer blocks the view in VR and MR in the PICO Emulator.** The emulator reports a controller that
  nobody is moving at the position of your head, so you looked out from inside its white 3D model: a big rounded shape
  in front of the door. A controller closer than 15 cm to your eyes is now left out, with its laser beam, and shows
  again as soon as it moves away. The ring where it points stays, and the trigger still opens doors.
- Tested: the headset test has a new check for this (the controller in the hand, at the eyes and back in the hand). It
  fails without the fix, and the whole test passes with it in a 480 × 320 window. The white shape also showed with the
  PICO 4 Ultra controller in the emulated headset, and is gone with the fix. Not yet looked at in the PICO Emulator.

## 2026-12-21 — PICO app can carry the current site inside the APK

- **The APK can show the version it was built from.** The app normally opens the live site, which still serves the
  November 8 build (no Enter VR / MR, no photo landscape). Building with `-PbundledWeb=../frontend/dist` packs the
  built frontend into the APK instead; without it nothing changes.
- The app serves the packed site on `http://localhost:8377` for its panel and PICO Browser, which allows WebXR on
  localhost. Sign-in, uploads and AI requests are passed on to the live backend, so features that need the newer
  backend (picture and PDF uploads) still wait for a redeploy. A small foreground service keeps the app awake
  while PICO Browser is in front.
- Tested: the APK builds and its 4 new server tests pass. The headset test passes against the packed site in a
  480 × 320 window. In its normal 1200 × 800 window one check failed on the cloud machine (the seated walk covered
  0.60 m in a second instead of 0.7 m): it draws only about 7 frames a second there, and each frame moves you by at
  most 0.1 s of walking. At 35 frames a second the same walk covers 1.38 m.
- Checked in the PICO Emulator 6.3.1 on Windows: the APK installs and opens the sample office with the photo landscape,
  API calls reach the live backend, **Walk in VR / MR** opens the page in PICO Browser and Enter VR works. The app still
  serves the site after 100 seconds in the background. Signing in and uploading a plan were not tried there.
- The app is now version 1.2, so it can be told apart from the 1.0 APK. Installing over a 1.0 that was built on another
  computer needs `adb uninstall com.walkitecture.pico` first, because debug builds are signed with that computer's key.

## 2026-12-21 — A real 360° photo landscape around the plan

- **The plan now stands in a real photo landscape.** In first person you see a 360° photo around the building
  instead of the cornfield picture on 10 m walls and the tiled sky: a meadow by default, or a park or a suburban
  garden, picked under the new **Surroundings** menu in the viewer (remembered for next time). The photo's grass is
  the ground you walk on, the trees, houses and sky stay far away, and the landscape shows through the windows.
  Each photo is turned so its sun matches the scene's sunlight.
- How it works (`frontend/src/viewer/surroundings.ts`): the photo is drawn on a dome around the plan whose lower half
  is flattened onto the ground. The dome is sized for each plan, so wherever you can walk the ground under you
  comes from the photo's clean near ground, not from trees, fences or their shadows smeared in from its horizon.
- The map's end works as before: the ground and the four boundary walls are invisible but still solid. The
  landscape is hidden in the top-down view, in mixed reality and around the tabletop model.
- Removed the old pictures (`map-end-background.jpg`, `sky.avif`) and the scene spec's `texture` field that pointed
  at them (backend, `contracts/openapi.json`, `api/types.ts`, scene fixtures). ARCHITECTURE.md (D13) describes the
  new landscape, and the README credits the photos.
- The browser smoke test now checks that the photo loads and that the Surroundings menu switches it and remembers
  the choice. The headset test checks the landscape instead of the old sky.
- Tested: type check and build pass, the headset test passes (`npm run e2e:xr`), and the new smoke-test lines pass on
  their own against the dev server (the full smoke test needs the backend and database, not run here). 412 backend
  tests pass (41 database and DWG tests skipped here), ruff is clean. Looked at all three photos from the corners of
  two sample plans, from inside through the windows and from the top-down view.

## 2026-12-21 — Real photo panoramas for the outdoor backgrounds

- Three CC0 360-degree photo panoramas from Poly Haven are in `frontend/public/backgrounds/` (`meadow.jpg`, `park.jpg`, `suburb.jpg`; credits in `CREDITS.md`); the viewer starts using them in the next commit.

## 2026-12-20 — Furniture detection is on by default

- **Picture and PDF uploads get furniture from the trained detector with no setup.** The backend uses
  `detector/models/furniture-v1.onnx` unless `DETECTOR_MODEL_PATH` names another model, and the Docker image
  includes it. v1 is the default because it scores best on real plans. Set `DETECTOR_MODEL_PATH=` (empty) to
  turn detection off.
- On `examples/floor-plan-darkmode.png` it finds 7 items, and 4 end up in the 3D plan: 2 toilets, the kitchen
  sink and the double sink in the bathroom. The shower and a third toilet are taken out by the rule that keeps
  doorways clear, because the picture reader sees a doorway next to them.
- Docker builds leave out the detector's training data and runs (`.dockerignore`).
- The backend tests keep the detector off, except the new tests that run the real v1 model on the example.
- Tested: 451 backend tests pass (2 DWG tests skipped: no `dwg2dxf` here), including 3 new ones with the real
  v1 model. In the browser, the example picture uploaded with no setting now opens with 4 furniture instead
  of 0. The Docker image was not built here: Docker is not running in this environment.

## 2026-12-20 — Furniture detector reads dark-mode plans

- **Dark-mode plans are flipped to dark-on-white before furniture detection**, the way the detector was trained.
  On `examples/floor-plan-darkmode.png` the boxes drop from 21 to 7 with v1 and from 46 to 5 with v2; the extra
  ones were mostly on the room names. v2's 5 are 3 toilets, a shower and a sink. v1 finds the same plus the
  kitchen sink and the bathroom's double sink, and also marks the whole kitchen counter as a sink. Beds and sofas
  drawn as shaded shapes, as in that picture, are still missed: the training plans are line drawings.

## 2026-12-20 — Trained furniture detectors are in the repo

- **Two ready-to-use furniture detectors** in `detector/models/`, trained on the Jetson Orin Nano. Set
  `DETECTOR_MODEL_PATH` to one of them to turn on furniture detection for picture and PDF plans.
- `furniture-v1.onnx` is trained on FloorPlanCAD only and finds 11 kinds of furniture (beds, chairs, sofas,
  tables, closets, toilets, bathtubs, showers, sinks, kitchens, cabinets). On 1,538 real test drawings it scores
  0.886 mAP50 (0.843 mAP50-95). Tables are the weakest at 0.735.
- `furniture-v2.onnx` adds 5,975 synthetic plans and also finds desks, dressers, nightstands, bookshelves and
  fridges (0.99-1.00 mAP50, but only measured on synthetic plans). On real plans it is slightly behind v1: 0.872
  (0.828), with tables, showers and sinks a few points lower.
- **Non-commercial only:** both are trained on FloorPlanCAD (CC BY-NC 4.0), so they need its credit and can't
  be used in a paid product. `detector/models/README.md` has the details, per-class scores and how to use them.

## 2026-12-20 — Synthetic plan generator works on the Jetson's Pillow

- `detector/synth_furniture.py` crashed on Pillow 10.2 (what Ubuntu 24.04 and JetPack ship) with "y1 must be
  greater than or equal to y0": older Pillow rejects boxes with fractional corners or line widths that newer
  versions accept. Boxes are now drawn in whole pixels with corners in order, and line widths are at least 1 px.
- Tested: all 21 detector tests pass on Pillow 10.2 (Python 3.12) and Pillow 10.4 (Python 3.13). Checked a
  generated plan by drawing its labels: every box sits on its desk, dresser, nightstand, bookshelf or fridge.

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
- Re-exported the scene fixtures. Merged main (picture and PDF uploads, the furniture detector): 449 backend
  tests pass, including the real example drawings and detected furniture from pictures, and all 26 models
  load in the viewer's furniture library with no errors.
- Still open: the door leaf (`door_by_wesley_thompson.glb`, not furniture) has no confirmed licence yet.

## 2026-12-19 — PICO VR and MR: comfort and fixes

- **Comfort vignette.** While the left stick moves you in the headset, the edges of the view darken, which keeps
  motion sickness down; it clears as soon as you stop. Click the left stick to turn it off or on (remembered).
- **Seated players no longer float up.** The headset's collision body reached the floor when your head was low
  (sitting, or a shorter person), and every step pushed you a little higher. It now fits your real head height.
- **The tabletop model stands on a table.** A / X used to show the model floating in the sky; it now sits on a round
  table, and in VR there is a floor under your feet.
- **Leaving from the tabletop** puts the walker back where you stood at life size, not at the start of the plan.
- **Doors in the headset:** pointing the trigger into an open doorway closes the door, as on the desktop.
- **Performance:** the controller lasers no longer test every triangle of every furniture model each frame (only
  simple boxes), and fixed foveation is on where the headset supports it.
- **Eye level presets.** A new **Eye level** picker in the viewer: see the plan as an average woman (161 cm) or an
  average man (175 cm) (U.S. adult averages, CDC), or any custom height. It works on the desktop and in VR; mixed
  reality keeps your real height so the building stays on your floor.
- **Ready for the PICO Emulator.** `npm run pico` starts the emulator, the dev server and the port forwarding, and
  opens the plan in PICO Browser. Inside VR / MR the keyboard works too: WASD walk, arrows turn, E doors,
  T tabletop, V vignette, H height, Esc leaves, so no controllers are needed.
- The emulated headset test (`npm run e2e:xr`) checks all of the above.
- Merged the latest main (picture and PDF uploads, furniture detector, backend docstrings) into this work; no
  overlapping code.

## 2026-12-19 — Furniture detector: training data for desks, dressers, nightstands, bookshelves and fridges

- **Synthetic floor plans** (`detector/synth_furniture.py`): draws small apartments (rooms, walls, doors, room
  names, dimensions) furnished with desks and their chairs, dressers, nightstands beside beds, bookshelves and
  fridges in kitchen counters, in the usual plan symbols and many variants, at real sizes. Every piece of
  furniture it draws is labeled. It can also use the JotJam plan symbols, and paste furniture into empty parts
  of real FloorPlanCAD pages. Output goes only to training and validation, so the test score stays on real plans.
  3,000 plans take about a minute on 4 cores.
- **Importer for labeled datasets** (`detector/yolo_import.py`): brings in YOLO exports such as Roboflow
  Universe datasets, matches their class names to ours ("Study Table" is a desk, "Refrigerator" a fridge,
  "Bedside drawer" a nightstand), leaves out doors, walls and room names, and records each dataset's license
  and credit in `sources.jsonl`.
- **README:** how to use both, and the floor plan datasets found with these classes, with their licenses.
- Tested: 21 detector tests pass, including a check that every box fits the drawing it labels.
- Merged the latest detector work (backend inference, champion picked by validation score, picture and PDF uploads) into this branch.

## 2026-12-19 — Backend code documented

- **About 190 backend functions and classes now say what they do.** Short docstrings were added across the
  geometry helpers, the furniture and room checks (`guardrails.py`), the edit engine, the DXF parser, the image
  reader, plan storage, door swings, the 3D scene builder, the AI reviewer, the chat interpreter and the API
  error handlers. One commit per function, so each is easy to review. No behaviour changed.
- The API schema classes were left alone on purpose: their docstrings would change `contracts/openapi.json`.
- Tested: 340 backend tests pass (41 database and DWG tests skipped here); ruff lint and format are clean.

## 2026-12-19 — Upload a picture or PDF of a floor plan

- **Uploads now take PDFs and pictures** (PNG, JPEG, WebP) as well as DWG and DXF. The upload page, its file
  picker and the landing page say so. The server recognises the file by its content, not its name.
- **Pictures use the new image reader and the furniture detector.** Walls, doors, windows and rooms come from the
  image (see the entry below), and furniture comes from the trained detector when `DETECTOR_MODEL_PATH` is set.
  If the detector fails, the plan is still built, without detected furniture. Re-processing works the same way.
- The sample plans now include pictures from `examples/` too, such as `floor-plan-darkmode.png`.
- Asking for the "DXF" of a picture upload now says there is none, instead of returning the picture.
- Tested: 379 backend tests pass, including a PNG uploaded through the API and built into a 3-room plan, and
  detector boxes ending up as furniture. Checked in the browser: `examples/floor-plan-darkmode.png` uploads
  and opens as a walkable 3D plan with 25 walls and 10 rooms.

## 2026-12-19 — Furniture detector in the backend

- **The server can now run the trained furniture detector** (`backend/app/services/furniture_detector.py`) on a
  floor plan image. Large plans are cut into overlapping 1024 px tiles like the training images, and boxes
  found twice in an overlap are merged. It runs on the CPU with ONNX Runtime (a new backend dependency).
- Set `DETECTOR_MODEL_PATH` to the trained `best.onnx` to turn it on. Without it, image plans still build,
  only without detected furniture.
- Tested with a stand-in model: boxes come back in the image's own pixels, duplicates from overlapping tiles
  are merged, low scores are dropped. 323 backend tests pass; the database and DWG tests were skipped here.

## 2026-12-19 — Furniture detector: FloorPlanCAD labels checked on the real download

- **Corrected FloorPlanCAD class numbers.** On the real files the class numbers are the published list moved
  up by 2, with the kitchen classes in another order. Checked by drawing the boxes of three examples per class.
  The old table would have labeled doors as beds and windows as sofas. Now: sofa, bed, chair, table, TV
  cabinet, wardrobe, gas stove, sink, shower, bathtub and both toilet types are kept. The "cabinet" and
  "refrigerator" classes are left out for now, because their examples were unclear.
- **No overwritten drawings.** FloorPlanCAD's archives reuse 378 file names, so each image is now named
  after its archive too.
- **Training output stays in Walkitecture.** `detector/train.py` now always saves to `detector/runs/`, even
  when the machine has a global Ultralytics setting from another project that pointed elsewhere (this happened
  on the Jetson).
- **6x faster conversion.** The FloorPlanCAD converter now uses every CPU core (`--jobs`); on the Jetson that's
  about an hour instead of six.
- **Training that keeps going** (`detector/train_loop.py`): round after round, it fine-tunes the best model
  so far and keeps the new one only if its validation score improves, until a STOP file appears. The test
  score is logged for every round but never used to pick a model, so it stays an honest measure. The best model is
  always in `detector/runs/furniture/champion/`, with a log of every round.
- **Official test set.** FloorPlanCAD's own test archive is the test split, so accuracy can be compared with
  published results; its training archives are split 90/10 into training and validation.

## 2026-12-18 — Furniture detector, part 1: training images that label themselves

- **Self-labeling training data.** A new tool turns any folder of DWG or DXF floor plans into training images
  for a furniture detector: each plan is drawn black on white at 40 pixels per meter, cut into 1024 px tiles,
  and every bed, sofa, toilet and so on that the parser recognises becomes a labeled box. No hand-labeling.
  Run it with `backend/scripts/make_detector_dataset.py`; it also writes `data.yaml` for YOLO and a report of
  what each drawing gave.
- **Training script for the Jetson Orin Nano** (`detector/train.py`): fine-tunes a small YOLO model with
  settings that fit the Nano, reports accuracy per furniture type, and exports ONNX and TensorRT versions.
  `detector/README.md` has the setup.
- **FloorPlanCAD converter** (`detector/floorplancad_to_yolo.py`): turns the open FloorPlanCAD research set
  (15,663 labeled CAD drawings, non-commercial license) into the same training format. Beds, sofas, chairs,
  tables, wardrobes, cabinets, stoves, sinks, fridges, baths and toilets are kept and mapped to our furniture
  types; doors, windows and walls are left out. `--inspect` checks the class numbers on the real download first.
- Training data and runs are git-ignored, because the plans belong to their authors.
- Tested: boxes line up with the drawn furniture on a rendered plan, large plans are tiled, and plans
  without furniture are skipped.

## 2026-12-19 — Floor plan pictures and PDFs become walkable plans

- **Walls, doors, windows and rooms from a picture.** A photo, scan, screenshot or PDF of a floor plan is
  turned into the same building model as a DWG (`backend/app/services/raster_plan.py`), so it gets the same
  checks, AI review and 3D walkthrough. Thick strokes become walls; gaps with a door swing become doors, gaps
  with glazing lines become windows, empty gaps between wall pieces become doorways; enclosed spaces become
  rooms (named Room 1, Room 2…). Works with dark-mode plans, uneven phone-photo lighting, slightly rotated
  scans and walls drawn as outlines.
- **Real sizes without a scale bar:** the scale is measured from the doors (about 0.8 m each). On the dark-mode
  example plan the house comes out 10.95 × 16.02 m; its drawn size is 10.97 × 15.95 m.
- **Ready for the furniture detector and the upload:** `pipeline.build_image_model` takes the file plus,
  optionally, the detector's furniture boxes and a known scale. Detected furniture is placed with the same rules
  as DWG furniture (`matchedBy: "detector"`). The upload endpoint and the detector are being added separately.
- **New fixture** `floor-plan-darkmode` (from `examples/floor-plan-darkmode.png`), open it at
  `/viewer?fixture=floor-plan-darkmode`. New backend dependencies: `opencv-python-headless`, `pypdfium2`.
- **Tests:** 12 new (synthetic plans in normal, dark-mode rotated JPEG, outlined-wall, PDF and transparent PNG
  form, detected furniture, the example picture, and the pipeline with and without the AI review). All 366
  backend tests pass.
## 2026-12-18 — Ready for the PICO Space Program judges

- **In the headset, a card explains the controls.** On Enter VR or Enter MR a panel floats in front of you with
  walking, turning, doors, tabletop and leaving. It goes away after 15 seconds or once you walk. Switching to the
  tabletop model and back shows a short reminder.
- **Hand tracking:** on headsets with tracked hands, point at a door and pinch to open or close it.
- **Sound:** doors click and swing open or thud shut, and footsteps follow you as you walk, on the desktop and in
  the headset. The sounds are made in the browser (no audio files). Press M on the desktop to mute.
- **MIT license** (`LICENSE`), so GitHub shows it in the repository's About box, as the hackathon requires.
- **APK builds on GitHub:** a new workflow (`.github/workflows/pico-apk.yml`) builds `pico-app/` and, for a pushed
  tag such as `v1.0-pico`, attaches the APK to that GitHub release. `gradlew` is now executable.
- **README:** a "For PICO Space Program judges" section at the top: track, how to install and test, what existed
  before November 18 and what was added since, and how it was built with AI (Claude Code with `pico-cli`, and
  GPT-5 inside the app). Also a credits section for the furniture models.
- The headset test (`npm run e2e:xr`) now also checks the onboarding card.
- Brought in the latest main (picture and PDF uploads, furniture detector). Both `.gitignore` blocks and all
  changelog entries are kept. The headset test still passes after the merge.
- Merged main again, this time with the VR/MR comfort and height work: the onboarding card, hand pinch and sounds now
  sit alongside the comfort vignette, the tabletop stand, keyboard controls in the headset and height presets. The
  card also mentions the stick click for the vignette. The full headset test passes.
- README credits now point to the furniture `CREDITS.md` (all models CC0) instead of the old list of authors.

## 2026-12-17 — Walkitecture as an installable PICO app (APK)

- **New `pico-app/`: an Android app for PICO OS 6**, made with PICO's own tools (`pico-cli` and the PICO Spatial
  SDK 6.3, Kotlin + SpatialUI). Install the APK and Walkitecture opens as a floating panel with the sample office
  already loaded in 3D. A toolbar has Back, My plans, Sample office, Reload and **Walk in VR / MR**.
- The panel shows the live site (https://walkitecture.severyn.xyz). Uploading a floor plan works from inside the
  app (the system file picker opens).
- **Walk in VR / MR** opens the same page in PICO Browser, where Enter VR and Enter MR work (the panel's built-in
  web view can't do VR). For a local dev server, build with `-PwalkitectureUrl=http://localhost:5173`.
- **Checked in the PICO Emulator 6.3.1:** the app installs and opens with the walkthrough, the hand-off to PICO
  Browser works, and Enter VR starts the immersive walk (against the current code; the live site needs a redeploy
  first to show the VR buttons). Two launch tests pass on the emulator.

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
