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
