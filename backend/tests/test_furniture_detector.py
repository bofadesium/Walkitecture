"""Tiling, decoding and merging of furniture detections (services/furniture_detector.py), with a fake model,
and the bundled trained model on the dark-mode example picture and its hand-made boxes (detector/eval/)."""

from pathlib import Path

import numpy as np
import pytest

from app.config import BUNDLED_DETECTOR_MODEL, Settings
from app.schemas.parse import ParseOptions
from app.services import detector_eval
from app.services import furniture_detector as fd
from app.services.raster_plan import load_plan_image, parse_image

EXAMPLE = Path(__file__).resolve().parents[2] / "examples" / "floor-plan-darkmode.png"
LABELS = Path(__file__).resolve().parents[2] / "detector" / "eval" / "floor-plan-darkmode.json"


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


def _sees_dark_parts(x):
    """A fake model that finds every dark rectangle of a tile, as much of it as the tile shows: a "bed", with a
    better score where the tile cuts it (as v4 did on the dark-mode example)."""
    import cv2

    dark = (x[0, 0] < 0.5).astype(np.uint8)
    n, _, stats, _ = cv2.connectedComponentsWithStats(dark)
    found = []
    for x0, y0, w, h, _ in stats[1:n]:
        cut = x0 == 0 or y0 == 0 or x0 + w == fd.TILE or y0 + h == fd.TILE
        found.append((x0 + w / 2, y0 + h / 2, w, h, 0, 0.97 if cut else 0.96))
    return _raw(found)


@pytest.mark.parametrize("top", [360, 380])
def test_a_piece_that_a_tile_cuts_is_one_piece(top):
    """The picture is 1464 px high, so its tiles start at y = 0 and y = 440. The upper one sees the bed whole, the
    lower one its lower part, more surely. Without join_cut, nms keeps the part, which scores better and lies inside
    the whole, so a bed from 360 or from 380 to 500 became its lower half. The other bed, which no tile cuts, stays
    as it is."""
    gray = np.full((1464, 600), 255, dtype=np.uint8)
    gray[top:500, 100:250] = 0
    gray[900:1050, 300:400] = 0
    found = sorted(fd.detect_in_tiles(gray, _sees_dark_parts, 0.3), key=lambda f: f[2])
    assert [f[0] for f in found] == ["bed", "bed"], found
    assert np.allclose(found[0][1:5], (100, top, 250, 500)) and abs(found[0][5] - 0.96) < 1e-6
    assert np.allclose(found[1][1:5], (300, 900, 400, 1050))


def test_a_piece_larger_than_the_overlap_is_one_piece_too():
    """Tiles 0 and 832 overlap by 192 px. A piece from 700 to 1200 is cut by both, at 1024 and at 832."""
    gray = np.full((1856, 500), 255, dtype=np.uint8)
    gray[700:1200, 100:300] = 0
    found = fd.detect_in_tiles(gray, _sees_dark_parts, 0.3)
    assert len(found) == 1 and np.allclose(found[0][1:5], (100, 700, 300, 1200)), found


def test_only_edges_inside_the_picture_cut():
    corner, bottom, right = [0, 0, 50, 50, 0.9, 0], [500, 980, 560, 1024, 0.9, 0], [1000, 100, 1024, 200, 0.9, 0]
    rows = np.array([corner, bottom, right], dtype=np.float32)
    assert fd.cut_by_edges(rows, 0, 0, 2000, 1500).tolist() == [0, 1, 1]
    top, foot, right = [10, 440, 60, 500, 0.9, 0], [100, 1400, 150, 1464, 0.9, 0], [1000, 600, 1024, 700, 0.9, 0]
    rows = np.array([top, foot, right], dtype=np.float32)
    assert fd.cut_by_edges(rows, 0, 440, 2000, 1464).tolist() == [1, 0, 1]  # the foot is the picture's own edge


def test_cut_parts_join_only_pieces_of_their_class_from_another_tile():
    #          x0   y0   x1   y1  score class cut tile
    whole = [100, 380, 250, 500, 0.90, 0, 0, 0]
    part = [100, 440, 250, 500, 0.95, 0, 1, 1]  # the lower tile's part of that bed: joins it
    sofa = [100, 440, 250, 500, 0.80, 2, 1, 1]  # the same part taken for a sofa: another class, stays
    vanity = [400, 600, 500, 650, 0.90, 9, 0, 0]
    basin = [400, 600, 440, 650, 0.80, 9, 1, 0]  # cut, but inside a box of its own tile: stays
    kept = fd.join_cut(np.array([whole, part, sofa, vanity, basin], dtype=np.float32))
    assert sorted(tuple(float(v) for v in r[[5, 0, 1, 2, 3]]) + (round(float(r[4]), 2),) for r in kept) == [
        (0, 100, 380, 250, 500, 0.9),
        (2, 100, 440, 250, 500, 0.8),
        (9, 400, 600, 440, 650, 0.8),
        (9, 400, 600, 500, 650, 0.9),
    ]


def test_low_scores_are_dropped_and_boxes_clipped_to_the_image():
    gray = np.full((300, 400), 255, dtype=np.uint8)
    found = fd.detect_in_tiles(gray, lambda x: _raw([(390, 100, 40, 40, 6, 0.8), (50, 50, 20, 20, 1, 0.1)]), 0.3)
    assert [f[0] for f in found] == ["toilet"]
    assert found[0][3] == 400.0


def test_nms_keeps_the_best_of_overlapping_boxes_per_class():
    rows = np.array([[0, 0, 10, 10, 0.9, 0], [1, 1, 11, 11, 0.8, 0], [1, 1, 11, 11, 0.7, 2]], dtype=np.float32)
    kept = fd.nms(rows)
    assert np.allclose(sorted(kept[:, 4]), [0.7, 0.9])


def test_one_piece_where_two_classes_cover_the_same_spot():
    sofa, bed = [300, 600, 360, 760, 0.68, 2], [300, 601, 360, 762, 0.54, 0]  # one sofa, also seen as a bed
    table, chair = [0, 0, 160, 80, 0.8, 4], [40, 60, 80, 100, 0.7, 1]  # a chair pushed under a table: both stay
    kept = fd.one_per_object(np.array([bed, sofa, table, chair], dtype=np.float32))
    assert sorted(int(c) for c in kept[:, 5]) == [1, 2, 4]


def test_the_model_s_doubts_become_one_piece_of_furniture():
    gray = np.full((300, 400), 255, dtype=np.uint8)
    found = fd.detect_in_tiles(gray, lambda x: _raw([(100, 100, 60, 160, 2, 0.68), (100, 101, 60, 161, 0, 0.54)]), 0.3)
    assert [f[0] for f in found] == ["sofa"]


def test_no_model_means_no_furniture():
    assert fd.detect_furniture(np.zeros((10, 10), np.uint8), Settings(detector_model_path=None)) == []
    assert fd.detect_furniture(np.zeros((10, 10), np.uint8), Settings(detector_model_path="/nope.onnx")) == []


def test_a_piece_at_the_edge_of_a_tile_is_one_piece():
    """The first tile shows only a part of the bed, and looks surer about it."""
    gray = np.full((1000, 1500), 255, dtype=np.uint8)
    gray[400:500, 900:1090] = 0

    def run_tile(x):
        ys, xs = np.nonzero(x[0, 0] < 0.5)
        x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
        return _raw([((x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, 0, 0.9 if x1 == 1024 else 0.6)])

    [(kind, *box, score)] = fd.detect_in_tiles(gray, run_tile, 0.3)
    assert kind == "bed" and np.allclose(box, (900, 400, 1090, 500)) and abs(score - 0.6) < 1e-6


def test_a_box_inside_another_one_of_its_kind_is_the_same_piece():
    whole, part, beside = [0, 0, 60, 40, 0.84, 6], [0, -6, 32, 54, 0.49, 6], [55, 0, 115, 40, 0.5, 6]
    kept = fd.nms(np.array([whole, part, beside, [*part[:5], 2]], dtype=np.float32))
    assert np.allclose(sorted(kept[:, 4]), [0.49, 0.5, 0.84]) and sorted(kept[:, 5]) == [2, 6, 6]


def test_the_bundled_model_is_the_default():
    assert Settings.model_fields["detector_model_path"].default == str(BUNDLED_DETECTOR_MODEL)


@pytest.mark.skipif(not (BUNDLED_DETECTOR_MODEL.is_file() and EXAMPLE.is_file()), reason="needs detector/models/")
def test_the_bundled_model_finds_the_grey_furniture_of_the_dark_mode_example():
    """The example draws its furniture as grey shapes, as plans made to sell a house do. Of its 39 hand-labeled
    pieces, v1 finds 5, none of them beds, sofas, chairs or tables; v3 finds 17 with 2 wrong boxes, and v4 25 with 1
    wrong box, the great room's second sofa taken for a bed. v3 also called the great room's sofa a bed, and a table a
    bed, in the same spot: one_per_object keeps one. v4 saw the primary bed whole in one tile and its lower half in
    another: join_cut makes it one bed."""
    _image, objects = detector_eval.load_labels(LABELS)
    settings = Settings(_env_file=None, detector_model_path=str(BUNDLED_DETECTOR_MODEL))
    gray = load_plan_image(EXAMPLE.read_bytes())
    plan = parse_image(gray, ParseOptions(), settings)
    found = detector_eval.furniture_in(gray, plan, settings)
    score = detector_eval.score(found, objects)
    assert sum(score.right.values()) >= 23 and score.precision >= 0.9, score.table()
    assert score.right["toilet"] == 3 and score.right["sofa"] >= 1 and score.right["nightstand"] >= 5, score.table()
    assert score.right["bed"] == 3 and score.right["chair"] >= 8 and score.right["table"] == 2, score.table()
    beds = [f[1:5] for f in found if f[0] == "bed"]
    assert all(detector_eval.iou(a, b) == 0 for i, a in enumerate(beds) for b in beds[i + 1 :]), beds
