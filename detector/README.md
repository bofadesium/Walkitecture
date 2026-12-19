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

## 2. Train on the Jetson Orin Nano

JetPack 6 with NVIDIA's PyTorch wheel for Jetson, then:

```bash
pip install -r detector/requirements.txt
sudo nvpmodel -m 0 && sudo jetson_clocks   # full power while training
python detector/train.py /path/to/dataset/data.yaml --epochs 100 --batch 4
```

At 1024 px, batch 4 fits the Nano's 8 GB. Results land in `detector/runs/furniture/v1/`: `best.pt`, `best.onnx`
and `best.engine` (TensorRT FP16), plus test-split accuracy per class.
