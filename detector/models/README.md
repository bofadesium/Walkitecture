# Trained furniture detectors

Two YOLO11s furniture detectors trained on a Jetson Orin Nano with `detector/train.py` and
`detector/train_loop.py`, exported to ONNX for the Walkitecture backend.

| File | Trained on | Classes it finds | Real test set (mAP50 / mAP50-95) |
|---|---|---|---|
| `furniture-v1.onnx` | FloorPlanCAD only | 11 | **0.886 / 0.843** |
| `furniture-v2.onnx` | FloorPlanCAD plus 5,975 synthetic plans | 16 | 0.872 / 0.828 |

**Which one to use:** v1 is better on real plans for the 11 classes FloorPlanCAD labels. v2 also finds
desks, dressers, nightstands, bookshelves and fridges. Those score 0.99-1.00 mAP50, but only on synthetic
validation plans, because the real test set has none of them. So use v2 when those five matter, v1 otherwise.

- **The 11 classes:** bed, chair, sofa, table, closet, toilet, bathtub, shower, sink, kitchen, cabinet.
- **v2 adds:** desk, dresser, nightstand, bookshelf, fridge.

The test set is FloorPlanCAD's official test split: 1,538 real drawings, never trained on.

Per class on the real test set (mAP50-95, v1 → v2):

| Class | v1 | v2 |
|---|---|---|
| kitchen | 0.960 | 0.962 |
| cabinet | 0.930 | 0.937 |
| toilet | 0.931 | 0.926 |
| closet | 0.912 | 0.913 |
| bed | 0.878 | 0.874 |
| sofa | 0.857 | 0.846 |
| chair | 0.849 | 0.824 |
| bathtub | 0.787 | 0.774 |
| shower | 0.747 | 0.710 |
| sink | 0.733 | 0.699 |
| table | 0.692 | 0.643 |

## Using one

The backend uses `furniture-v1.onnx` by default (the Docker image has its own copy). To use v2 instead, set
`DETECTOR_MODEL_PATH` to the full path of `furniture-v2.onnx`. Set it to nothing (`DETECTOR_MODEL_PATH=`) to
turn furniture detection off.

Both models have the same input and output, so either works with `backend/app/services/furniture_detector.py`:
- **Input:** `[1, 3, 1024, 1024]`, a black-on-white plan tile in grayscale, scaled to 0-1 and repeated into 3
  channels. The backend cuts larger plans into overlapping 1024 px tiles.
- **Output:** `[1, 20, 21504]`, 4 box values plus the 16 class scores, in the class order of
  `detector/floorplancad_to_yolo.py`.

## License

Both models were trained on FloorPlanCAD, which is CC BY-NC 4.0. So the weights are for **non-commercial use
only**, and work that uses them must credit:

> Fan et al., "FloorPlanCAD: A Large-Scale CAD Drawing Dataset for Panoptic Symbol Spotting", ICCV 2021.

A paid launch needs a detector trained on data that allows commercial use. v2's synthetic plans are drawn by
`detector/synth_furniture.py`, and some use symbols from the JotJam floor plan symbol library, which may be used
in your own drawings. Neither adds license terms.
