"""FloorPlanCAD SVG -> YOLO boxes. Run: pip install svgelements cairosvg pillow pytest && pytest detector/tests"""

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import floorplancad_to_yolo as fpc


def test_furniture_instances_become_boxes_and_the_rest_is_left_out(tmp_path):
    for split in ("train", "val", "test"):
        (tmp_path / "images" / split).mkdir(parents=True)
        (tmp_path / "labels" / split).mkdir(parents=True)
    counts = fpc.convert(HERE / "sample_floorplancad.svg", tmp_path, 400, "train")
    assert counts == {"bed": 1, "toilet": 1}  # the wall and the door are not furniture
    lines = (tmp_path / "labels" / "train" / "fpc_sample_floorplancad.txt").read_text().splitlines()
    boxes = {fpc.CLASSES[int(cls)]: tuple(float(v) for v in rest) for cls, *rest in (ln.split() for ln in lines)}
    # Two strokes of instance 3 (a 50 x 30 rectangle and a line inside it) make one bed box.
    assert boxes["bed"] == (0.175, 0.25, 0.25, 0.3)
    assert boxes["toilet"] == (0.55, 0.7, 0.1, 0.4)
    image = tmp_path / "images" / "train" / "fpc_sample_floorplancad.png"
    from PIL import Image

    assert Image.open(image).size == (400, 200)


def test_official_test_archive_is_the_test_split_and_names_keep_their_archive():
    assert fpc.split_of("fpc_test-00_0001", "test-00") == "test"
    assert {fpc.split_of(f"fpc_train-00_{i:04d}", "train-00") for i in range(50)} == {"train", "val"}


def test_doors_and_windows_are_never_furniture():
    for sem in (3, 4, 5, 6, 8, 9, 10, 11):
        assert sem not in fpc.FPC_TO_OURS
