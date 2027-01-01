# Trained furniture detectors

Three YOLO11s furniture detectors trained on a Jetson Orin Nano with `detector/train.py` and
`detector/train_loop.py`, exported to ONNX for the Walkitecture backend.

| File | Trained on | Classes | Real test drawings (mAP50 / mAP50-95) | Shaded copies of them | Real shaded picture (found of 39, wrong) |
|---|---|---|---|---|---|
| `furniture-v1.onnx` | FloorPlanCAD only | 11 | **0.886 / 0.843** | 0.692 / 0.610 | 6, 0 wrong |
| `furniture-v2.onnx` | FloorPlanCAD plus 5,975 synthetic plans | 16 | 0.872 / 0.828 | 0.680 / 0.596 | 5, 0 wrong |
| `furniture-v3.onnx` | v2, then 40 epochs on 2,587 FloorPlanCAD drawings, 2,680 synthetic plans and 2,107 shaded copies | 16 | 0.873 / 0.831 | **0.890 / 0.837** | **17**, 2 wrong |

**Which one to use:** v3, the backend's default. Plans made to sell a house draw furniture as grey shapes on a
wood or tile floor, and v1 and v2 hardly see it there. On plain line drawings v3 is within 1.3 points of v1, which
is still a little better there, most of all on tables (0.735 against 0.625 AP50). v2 and v3 also find desks,
dressers, nightstands, bookshelves and fridges. Those score 0.99-1.00 mAP50, but only on synthetic validation
plans, because the real test set has none of them.

**How far to trust the shaded score:** the shaded copies come from `detector/shade_aug.py`, the tool that made
v3's training pictures, so they flatter v3. The fairer check is a real plan made to sell a house, hand-labeled and
never trained on (`detector/eval/floor-plan-darkmode.json`, scored with `backend/scripts/eval_detector.py`).
There v3 finds both sofas, 5 of the 6 nightstands, 2 of the 3 beds and 4 armchairs. It still misses the dining
chairs and bar stools (small plain grey boxes), the dining table with text over it, the closets, the stove, and the
showers and sinks on tiled floors, where v1 finds 1 shower and 2 sinks. Its 2 wrong boxes are a bed taken for a table
and a kitchen counter taken for a cabinet. In other real plans it also takes the dark ends of walls beside windows
for shelves and nightstands; the backend leaves out what it sees in the walls (`IN_WALLS` in `furniture_detector.py`).
And it calls some sofas beds as well, in the same spot: where two classes cover one spot, the backend keeps only the
likelier one (`one_per_object`).

- **The 11 classes:** bed, chair, sofa, table, closet, toilet, bathtub, shower, sink, kitchen, cabinet.
- **v2 and v3 add:** desk, dresser, nightstand, bookshelf, fridge.

The test set is FloorPlanCAD's official test split: 1,538 real drawings, never trained on. The shaded copies are
the same drawings shaded by `shade_aug.py --splits test --share 1` (v3 was scored on them on the CPU with batch 2,
v1 and v2 on the GPU with batch 4).

Per class on the real test drawings (mAP50-95):

| Class | v1 | v2 | v3 |
|---|---|---|---|
| kitchen | 0.960 | 0.962 | 0.961 |
| cabinet | 0.930 | 0.937 | 0.935 |
| toilet | 0.931 | 0.926 | 0.924 |
| closet | 0.912 | 0.913 | 0.909 |
| bed | 0.878 | 0.874 | 0.880 |
| sofa | 0.857 | 0.846 | 0.864 |
| chair | 0.849 | 0.824 | 0.858 |
| bathtub | 0.787 | 0.774 | 0.782 |
| shower | 0.747 | 0.710 | 0.738 |
| sink | 0.733 | 0.699 | 0.702 |
| table | 0.692 | 0.643 | 0.587 |

Per class on the shaded copies (AP50):

| Class | v1 | v2 | v3 |
|---|---|---|---|
| cabinet | 0.810 | 0.802 | 0.977 |
| kitchen | 0.857 | 0.859 | 0.970 |
| toilet | 0.838 | 0.872 | 0.968 |
| closet | 0.819 | 0.815 | 0.933 |
| chair | 0.740 | 0.719 | 0.920 |
| bathtub | 0.661 | 0.668 | 0.915 |
| bed | 0.704 | 0.621 | 0.894 |
| sofa | 0.547 | 0.532 | 0.881 |
| sink | 0.622 | 0.644 | 0.838 |
| shower | 0.552 | 0.574 | 0.814 |
| table | 0.461 | 0.371 | 0.675 |

## Using one

The backend uses `furniture-v3.onnx` by default (the Docker image has its own copy). To use another one, set
`DETECTOR_MODEL_PATH` to the full path of its `.onnx` file. Set it to nothing (`DETECTOR_MODEL_PATH=`) to turn
furniture detection off.

All three have the same input and output, so any of them works with `backend/app/services/furniture_detector.py`:
- **Input:** `[1, 3, 1024, 1024]`, a black-on-white plan tile in grayscale, scaled to 0-1 and repeated into 3
  channels. The backend cuts larger plans into overlapping 1024 px tiles.
- **Output:** `[1, 20, 21504]`, 4 box values plus the 16 class scores, in the class order of
  `detector/floorplancad_to_yolo.py`.

## License

All three were trained on FloorPlanCAD, which is CC BY-NC 4.0. So the weights are for **non-commercial use
only**, and work that uses them must credit:

> Fan et al., "FloorPlanCAD: A Large-Scale CAD Drawing Dataset for Panoptic Symbol Spotting", ICCV 2021.

A paid launch needs a detector trained on data that allows commercial use. The synthetic plans of v2 and v3 are
drawn by `detector/synth_furniture.py`, and some use symbols from the JotJam floor plan symbol library, which may
be used in your own drawings. v3's shaded copies are made from those plans and from FloorPlanCAD drawings by
`detector/shade_aug.py`. None of them adds license terms.
