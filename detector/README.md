# Furniture detector

A YOLO model that finds furniture (beds, sofas, toilets, tables… the 16 categories Walkitecture has 3D models
for) in floor plan images. It is trained on images that label themselves: the backend renders DWG/DXF plans
and takes the boxes from the furniture blocks the parser already recognises
(`backend/app/services/detector_dataset.py`).

## 1. Build the dataset

Two sources go into one dataset folder (same classes, same YOLO layout):

**FloorPlanCAD** ([floorplancad.github.io](https://floorplancad.github.io), 15,663 CAD drawings with labeled
symbols, CC BY-NC 4.0: non-commercial use, credit Fan et al., ICCV 2021). Download the three archives
from its page, unpack them, check the class table, then convert:

```bash
python detector/floorplancad_to_yolo.py /path/to/floorplancad --inspect
python detector/floorplancad_to_yolo.py /path/to/floorplancad /path/to/dataset
```

**Your own DWG/DXF plans**, self-labeled by the Walkitecture parser. On any machine with the backend set up, plus LibreDWG's `dwg2dxf` for DWG files
(`sudo apt install libredwg-tools` on Ubuntu/JetPack):

```bash
cd backend
uv run python scripts/make_detector_dataset.py /path/to/plans /path/to/dataset --keep-empty
```

`report.json` lists every drawing with its boxes per class, or why it was skipped. Keep the plans and
the dataset out of git: they belong to their authors.

### Desks, dressers, nightstands, bookshelves and fridges

FloorPlanCAD doesn't label these five (its "refrigerator" and "cabinet" are left out as unclear), and no large
open floor plan dataset does. Three ways to fill the gap, all into the same dataset folder:

**Synthetic plans** (`synth_furniture.py`): small apartments drawn with these five in the usual plan symbols
and many variants, plus the beds, chairs, tables and wardrobes around them, every piece labeled. Drawn by the
script itself, so no license applies. It writes only to train and val, so the test split stays real.

```bash
python detector/synth_furniture.py /path/to/dataset --count 3000
# more variety: also use the JotJam plan symbols (free for your own drawings; don't commit them)
git clone --depth 1 https://github.com/shengyustudio/floor-plan-symbols ~/data/floor-plan-symbols
# and paste furniture into the empty parts of real FloorPlanCAD pages already in the dataset (CC BY-NC like them)
python detector/synth_furniture.py /path/to/dataset --count 3000 --start 3000 \
  --symbols ~/data/floor-plan-symbols/svg/plan --backgrounds /path/to/dataset
```

**Labeled plans from Roboflow Universe** (`yolo_import.py`): download a dataset as "YOLOv8" (a free Roboflow
account is needed), unzip it, check its classes and license, then import:

```bash
python detector/yolo_import.py ~/data/floor-plan-all-objects --inspect
python detector/yolo_import.py ~/data/floor-plan-all-objects /path/to/dataset --prefix rf_allobj \
  --license "CC BY 4.0" --credit "Floor Plan Rendering (Roboflow Universe)" \
  --url https://universe.roboflow.com/floor-plan-rendering-l4ax8/floor-plan-all-objects
```

Names such as "Study Table", "Refrigerator", "Bedside drawer" and "Bookcase" are matched to our classes; doors,
walls and room names are left out; `--map "Name=class"` adds or overrides a match. Each import is recorded in
`sources.jsonl` with its license and credit, which CC BY asks for. Datasets worth importing (checked 2026-12-19):

| Dataset | Images | Classes for us | License |
|---|---|---|---|
| [Floor Plan All Objects](https://universe.roboflow.com/floor-plan-rendering-l4ax8/floor-plan-all-objects) | 220-386 | Refrigerator, Study Table (desk), Wardrobe, beds, sofa, tables, toilet, sink, shower | CC BY 4.0 |
| [Floor Plan Object Detection](https://universe.roboflow.com/floor-plan-rendering/floor-plan-object-detection-8kevo) | 30-72 | Refrigerator, Study Table, Wardrobe, beds, sofas | CC BY 4.0 |
| [Floor Plan Object Detection (test)](https://universe.roboflow.com/test-xlcvj/floor-plan-object-detection-kaqwn) | 92 | refrigerator, dresser, wardrobe, bed, chair, table | CC BY 4.0 |
| [esticore-floorplan](https://universe.roboflow.com/workspace-mivur/esticore-floorplan-68jz3) | 5,101 | Bedside drawer, Reading table, PRIVATE-DESK, Closet (mostly room labels) | CC BY 4.0 |
| [FloorPlan (BuilderFormer)](https://universe.roboflow.com/builderformer/floorplan-xveyk) | 120 | refrigerator, bed, cabinet, chair, table | says MIT, but its classes are FloorPlanCAD's: treat as CC BY-NC |

A dataset that labels only some of the furniture it shows teaches the model that the rest is background, so
prefer the ones that label everything, and use `--map "Name=-"` for labels you don't trust.

**Your own DWG/DXF plans** (above) also label these classes whenever the parser recognises their blocks.

### Shaded "presentation" plans

Plans made to sell a house often draw furniture as grey shapes on a wood or tile floor, not as lines. Models that
learned from line drawings miss most of it: on `examples/floor-plan-darkmode.png`, v1 finds 6 and v2 finds 4 of its
39 pieces of furniture, and none of its beds, sofas, chairs and tables. `shade_aug.py` makes shaded copies of
labeled line drawings, so their boxes stay right: what the lines of each piece enclose is filled with grey (its
parts in other greys), its lines turn light, dark or disappear, floors get planks or tiles, some beds, sofas and
tables a rug, and the sofas, armchairs and tables of a living room one rug under all of them. A piece whose outline
is open, such as a bed drawn without its foot, is filled whole. Rugs and the floors of rooms end at the walls, and at
doors drawn with their swing. It picks plans with beds, sofas, chairs or tables first.

```bash
python detector/shade_aug.py /path/to/dataset /path/to/shaded --share 0.4 --match 'fpc_*'
python detector/shade_aug.py /path/to/dataset /path/to/shaded --share 0.2 --match 'synth*' --seed 1
# shaded copies of the real test drawings, to score on (never to train on)
python detector/shade_aug.py /path/to/dataset /path/to/shaded-test --share 1 --match 'fpc_*' --splits test --seed 2
```

### Whole houses, drawn the American way

`synth_furniture.py --whole-house` draws houses instead of apartments, the way American presentation plans draw
them: bathrooms with a toilet, a vanity with one or two basins (labeled as one sink, as `eval/` counts it) and a
shower drawn as a box with an X from corner to corner or a bathtub, kitchens with a stove and a sink in the counter
and an island with bar stools, living rooms with sofas, armchairs (labeled sofa: the app makes a sofa of up to 1.3 m
an armchair, and some stand at 45°) and a coffee table, dining tables with 4 to 10 chairs drawn as plain boxes,
closets with a dashed rod and folding doors, and each room's name and size in feet written across whatever stands
in its middle, such as the bed or the dining table. Every piece is labeled except counters and islands, which have
no class. A house has one kitchen with its stove, one living room (a family room too in some large ones), a bathroom
for about every five rooms, a dining room in most, and bedrooms and offices for the rest, and no room is longer than
6 to 8 m. A page that holds only one or two rooms shows part of a house. v3
finds few of these: on 40 such houses, 9% of the sinks, 5% of the showers, 18% of the stoves, 65% of the toilets
and 63% of the tables (shaded: 7%, 0%, 12%, 54% and 67%). Round 4 adds 1,500 of them, line-drawn and shaded:

```bash
python detector/synth_furniture.py /path/to/houses --count 1500 --whole-house --seed 4
python detector/shade_aug.py /path/to/houses /path/to/houses-shaded --share 0.8 --seed 4
```

Round 4's houses were drawn before their rooms were planned as a whole: half of them had no bathroom, some had
several kitchens or a room of 250 m², and fewer than half of their kitchens had a stove. The first houses drawn for
round 5 had no sofas, and a third of their bathrooms no sink.

### Mixing datasets

`mix_dataset.py` lists the images of several dataset folders for one training run, a share of each, without
copying them. `DIR:SHARE:PATTERN` takes that share of the names that match the pattern (`!synth*`: all but those).
The test split is the first folder's, all of it, so that test scores compare between rounds. Round 3 used all real
drawings, about one generated plan per real one, and the shaded copies:

```bash
python detector/mix_dataset.py /path/to/round3 '/path/to/dataset:1:fpc_*' '/path/to/dataset:0.5:synth*' /path/to/shaded
# round 4: the same, and the houses
python detector/mix_dataset.py /path/to/round4 '/path/to/dataset:1:fpc_*' '/path/to/dataset:0.5:synth*' /path/to/shaded \
  /path/to/houses /path/to/houses-shaded
```

## 2. Train on the Jetson Orin Nano

JetPack 6 with NVIDIA's PyTorch wheel for Jetson, then:

```bash
pip install -r detector/requirements.txt
sudo nvpmodel -m 0 && sudo jetson_clocks   # full power while training
python detector/train.py /path/to/dataset/data.yaml --epochs 100 --batch 4
```

At 1024 px, batch 4 fits the Nano's 8 GB. Results land in `detector/runs/furniture/v1/`: `best.pt`, `best.onnx`
and `best.engine` (TensorRT FP16), plus test-split accuracy per class.

## 3. Keep training until told to stop

```bash
nohup python detector/train_loop.py /path/to/dataset/data.yaml \
  --start detector/runs/furniture/v1/weights/best.pt > ~/data/train-loop.log 2>&1 &
```

Each round fine-tunes the best model so far for 30 more epochs and keeps the result only if its validation score
improves; the test score is logged but never used to choose, so it stays honest. The best model is always in `detector/runs/furniture/champion/`, and `loop.csv` has every
round's score. To stop after the current round: `touch detector/runs/furniture/STOP`.

Rounds are numbered on from the last one in `detector/runs/furniture/`, so a loop that starts again writes over none of
them. To go on where a stopped loop left off, remove `STOP` and start the loop again with the same arguments and
`--resume`. It first trains the round that was cut short on from its last epoch, with the settings and optimizer state
that it had, scores it like any other round and then goes on with the next one.

Every training, score and export runs in a process of its own, which gives its memory back when it ends. On a Jetson,
the GPU's memory is the computer's: a round that was trained in the process that had just scored and exported the
champion ran short of it in its validations. Killing the loop ends the step that runs as well.

## 4. Check a model on a picture

`detector/eval/` has hand-made boxes for plan pictures that we may not train on, such as
`examples/floor-plan-darkmode.png`. `eval_detector.py` runs models as an upload does and counts per class what they
found, missed and got wrong. A box counts when it overlaps an object of its class by IoU 0.5 or more.

An upload is made clean and straight first, and then shown at 80 pixels per meter, however large the picture is
(`SEEN_AT` in `backend/app/services/furniture_detector.py`). That suits furniture-v3 best: at 90 it finds 85 instead of
77 of 180 pieces in pictures of the four real drawings that we have, but in the example it gets 7 boxes wrong instead of
2. At 40, the models find next to nothing. A new model may need another number there.

```bash
cd backend
uv run python scripts/eval_detector.py ../detector/eval/floor-plan-darkmode.json \
  --model ../detector/models/furniture-v1.onnx ../detector/models/furniture-v2.onnx \
  ../detector/models/furniture-v3.onnx ../detector/models/furniture-v4.onnx --draw /tmp/eval
```

`--draw` writes each picture with its boxes: green found, red wrong, orange missed. To compare models on a dataset
split instead, such as the shaded test drawings: `python detector/score.py /path/to/shaded-test/data.yaml A.pt B.pt`.
