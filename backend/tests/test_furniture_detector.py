"""Tiling, decoding and merging of furniture detections (services/furniture_detector.py), with a fake model,
and the bundled trained model on the dark-mode example picture."""

from collections import Counter
from pathlib import Path

import numpy as np
import pytest

from app.config import BUNDLED_DETECTOR_MODEL, Settings
from app.services import furniture_detector as fd
from app.services.raster_plan import load_plan_image

EXAMPLE = Path(__file__).resolve().parents[2] / "examples" / "floor-plan-darkmode.png"


def _raw(boxes: list[tuple[float, float, float, float, int, float]], classes: int = 16) -> np.ndarray:
    """A fake YOLO ONNX output (1, 4 + classes, anchors) holding the given (cx, cy, w, h, class, score)."""
    out = np.zeros((1, 4 + classes, max(1, len(boxes))), dtype=np.float32)
    for i, (cx, cy, w, h, c, s) in enumerate(boxes):
        out[0, :4, i] = (cx, cy, w, h)
        out[0, 4 + c, i] = s
    return out


def test_boxes_from_overlapping_tiles_are_merged_into_image_coordinates():
    gray = np.full((1100, 2000), 255, dtype=np.uint8)
    gray[500:600, 900:1000] = 0  # a "bed" inside the overlap of the first two tile columns

    def run_tile(x):  # a fake model that finds the dark square wherever it is fully inside the tile
        assert x.shape == (1, 3, 1024, 1024) and x.dtype == np.float32
        ys, xs = np.nonzero(x[0, 0] < 0.5)
        if not len(xs) or xs.min() == 0 or xs.max() == 1023:
            return _raw([])
        return _raw([((xs.min() + xs.max() + 1) / 2, (ys.min() + ys.max() + 1) / 2, 100, 100, 0, 0.9)])

    found = fd.detect_in_tiles(gray, run_tile, 0.3)
    assert len(found) == 1  # seen by two tiles, merged into one
    category, x0, y0, x1, y1, score = found[0]
    assert category == "bed" and abs(score - 0.9) < 1e-6
    assert np.allclose((x0, y0, x1, y1), (900, 500, 1000, 600))


def test_low_scores_are_dropped_and_boxes_clipped_to_the_image():
    gray = np.full((300, 400), 255, dtype=np.uint8)
    found = fd.detect_in_tiles(gray, lambda x: _raw([(390, 100, 40, 40, 6, 0.8), (50, 50, 20, 20, 1, 0.1)]), 0.3)
    assert [f[0] for f in found] == ["toilet"]
    assert found[0][3] == 400.0


def test_nms_keeps_the_best_of_overlapping_boxes_per_class():
    rows = np.array([[0, 0, 10, 10, 0.9, 0], [1, 1, 11, 11, 0.8, 0], [1, 1, 11, 11, 0.7, 2]], dtype=np.float32)
    kept = fd.nms(rows)
    assert np.allclose(sorted(kept[:, 4]), [0.7, 0.9])


def test_no_model_means_no_furniture():
    assert fd.detect_furniture(np.zeros((10, 10), np.uint8), Settings(detector_model_path=None)) == []
    assert fd.detect_furniture(np.zeros((10, 10), np.uint8), Settings(detector_model_path="/nope.onnx")) == []


def test_dark_mode_plans_are_inverted_to_dark_lines_on_white():
    dark = np.full((4, 4), 20, dtype=np.uint8)
    dark[1, 1] = 230  # a light line on a dark background
    paper = fd.as_paper(dark)
    assert paper[0, 0] == 235 and paper[1, 1] == 25
    light = np.full((4, 4), 240, dtype=np.uint8)
    assert fd.as_paper(light) is light


def test_the_bundled_model_is_the_default():
    assert Settings.model_fields["detector_model_path"].default == str(BUNDLED_DETECTOR_MODEL)


@pytest.mark.skipif(not (BUNDLED_DETECTOR_MODEL.is_file() and EXAMPLE.is_file()), reason="needs detector/models/")
def test_the_bundled_model_finds_the_bathrooms_of_the_dark_mode_example():
    settings = Settings(_env_file=None, detector_model_path=str(BUNDLED_DETECTOR_MODEL))
    found = fd.detect_furniture(load_plan_image(EXAMPLE.read_bytes()), settings)
    kinds = Counter(kind for kind, *_box in found)
    assert kinds["toilet"] == 3 and kinds["shower"] == 1 and kinds["sink"] >= 1, kinds
    assert len(found) <= 10, kinds  # 21 before dark plans were inverted, mostly on the room names
