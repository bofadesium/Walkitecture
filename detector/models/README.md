# Trained furniture detectors

Four YOLO11s furniture detectors trained on a Jetson Orin Nano with `detector/train.py` and
`detector/train_loop.py`, exported to ONNX for the Walkitecture backend.

| File | Trained on | Classes | Real test drawings (mAP50 / mAP50-95) | Shaded copies of them | Real shaded picture (found of 39, wrong) |
|---|---|---|---|---|---|
| `furniture-v1.onnx` | FloorPlanCAD only | 11 | **0.886 / 0.843** | 0.692 / 0.610 | 6, 1 wrong |
| `furniture-v2.onnx` | FloorPlanCAD plus 5,975 synthetic plans | 16 | 0.872 / 0.828 | 0.680 / 0.596 | 4, 0 wrong |
| `furniture-v3.onnx` | v2, then 40 epochs on 2,587 FloorPlanCAD drawings, 2,680 synthetic plans and 2,107 shaded copies | 16 | 0.873 / 0.831 | **0.890 / 0.837** | 18, 3 wrong |
| `furniture-v4.onnx` | v3, then 20 epochs on the round 4 pictures: those of v3, 1,500 generated houses and 1,200 shaded copies of them (9,809 to train on) | 16 | 0.865 / 0.821 | not scored | **28**, 1 wrong |

**Which one to use:** v4, the backend's default. Plans made to sell a house draw furniture as grey shapes on a
wood or tile floor, and v1 and v2 hardly see it there. v3 learned it from shaded copies, and v4 also from whole
houses drawn the way American presentation plans are (`synth_furniture.py --whole-house`), with bathrooms,
kitchens and dining tables. On the real shaded picture v4 finds 28 of the 39 pieces where v3 finds 18, and on
plain line drawings it is 0.8 points below v3 and 2.1 below v1, which is still a little better there, most of all
on tables (0.735 against 0.625 AP50 for v3, 0.633 for v4). v2 to v4 also find desks, dressers, nightstands,
bookshelves and fridges. Those score 0.99-1.00 mAP50, but only on synthetic validation plans, because the real
test set has none of them.

**How far to trust the shaded score:** the shaded copies come from `detector/shade_aug.py`, the tool that made
v3's training pictures, so they flatter v3. The fairer check is a real plan made to sell a house, hand-labeled and
never trained on (`detector/eval/floor-plan-darkmode.json`, scored with `backend/scripts/eval_detector.py`).
There v4 finds both sofas, all 6 nightstands, all 3 beds, 10 of the 14 chairs (the 4 armchairs, 5 dining chairs
and a bar stool), both tables, the 3 toilets, a shower and a sink. It still misses 3 of the 4 bar stools and a
dining chair, the closets, the cooktop, the kitchen's double sink, both double vanities and the primary bath's
shower. Its 1 wrong box is the washer and dryer, taken for a shower. It also saw the primary bed whole in the upper
1024 px tile and only its lower half in the lower one. The backend makes that one bed (`join_cut` in
`furniture_detector.py`); without that, v4 has 2 wrong boxes.

v3 finds both sofas, all 6 nightstands, 2 of the 3 beds and the 4 armchairs, and none of the showers and sinks on
tiled floors, where v1 finds 1 shower and 2 sinks. Its 3 wrong boxes are a bed taken for a table, a table on the
foot of a bed and a sink taken for a fridge. It also called a sofa a bed and a table a bed, in the same spots, but
where two classes cover one spot the backend keeps only the likelier one (`one_per_object`); without that it has 5
wrong boxes.

- **The 11 classes:** bed, chair, sofa, table, closet, toilet, bathtub, shower, sink, kitchen, cabinet.
- **v2 to v4 add:** desk, dresser, nightstand, bookshelf, fridge.

The test set is FloorPlanCAD's official test split: 1,538 real drawings, never trained on. The shaded copies are
the same drawings shaded by `shade_aug.py --splits test --share 1` (v3 was scored on them on the CPU with batch 2,
v1 and v2 on the GPU with batch 4). v4 was not scored on them: the real shaded picture is the fairer check.

Per class on the real test drawings (mAP50-95):

| Class | v1 | v2 | v3 | v4 |
|---|---|---|---|---|
| kitchen | 0.960 | 0.962 | 0.961 | 0.955 |
| cabinet | 0.930 | 0.937 | 0.935 | 0.914 |
| toilet | 0.931 | 0.926 | 0.924 | 0.926 |
| closet | 0.912 | 0.913 | 0.909 | 0.913 |
| bed | 0.878 | 0.874 | 0.880 | 0.876 |
| sofa | 0.857 | 0.846 | 0.864 | 0.834 |
| chair | 0.849 | 0.824 | 0.858 | 0.858 |
| bathtub | 0.787 | 0.774 | 0.782 | 0.768 |
| shower | 0.747 | 0.710 | 0.738 | 0.714 |
| sink | 0.733 | 0.699 | 0.702 | 0.705 |
| table | 0.692 | 0.643 | 0.587 | 0.570 |

v4 lost most on sofas, which none of round 4's generated houses had.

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

The backend uses `furniture-v4.onnx` by default (the Docker image has its own copy). To use another one, set
`DETECTOR_MODEL_PATH` to the full path of its `.onnx` file. Set it to nothing (`DETECTOR_MODEL_PATH=`) to turn
furniture detection off.

All four have the same input and output, so any of them works with `backend/app/services/furniture_detector.py`:
- **Input:** `[1, 3, 1024, 1024]`, a black-on-white plan tile in grayscale, scaled to 0-1 and repeated into 3
  channels. The backend cuts larger plans into overlapping 1024 px tiles.
- **Output:** `[1, 20, 21504]`, 4 box values plus the 16 class scores, in the class order of
  `detector/floorplancad_to_yolo.py`.

## License

All four were trained on FloorPlanCAD, which is CC BY-NC 4.0. So the weights are for **non-commercial use
only**, and work that uses them must credit:

> Fan et al., "FloorPlanCAD: A Large-Scale CAD Drawing Dataset for Panoptic Symbol Spotting", ICCV 2021.

A paid launch needs a detector trained on data that allows commercial use. The synthetic plans of v2 to v4 are
drawn by `detector/synth_furniture.py`, and some use symbols from the JotJam floor plan symbol library, which may
be used in your own drawings. The shaded copies of v3 and v4 are made from those plans and from FloorPlanCAD drawings
by `detector/shade_aug.py`. None of them adds license terms.
