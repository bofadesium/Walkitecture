"""Scoring the furniture detector on hand-labeled pictures (detector/eval/*.json)."""

from pathlib import Path

import pytest

from app.schemas.parse import FURNITURE_CATEGORIES
from app.services import detector_eval as ev
from app.services import plan_image

ROOT = Path(__file__).resolve().parents[2]
LABELS = sorted((ROOT / "detector" / "eval").glob("*.json"))

BED = ev.Labeled("bed", (0, 0, 100, 60))
ARMCHAIR = ev.Labeled("chair", (200, 0, 240, 40), ("sofa",))
ISLAND = ev.Labeled(None, (300, 0, 400, 50))


def test_a_detection_counts_once_for_one_object_of_its_class_or_of_an_also_class():
    s = ev.score(
        [
            ("bed", 2, 1, 98, 61, 0.9),  # right
            ("bed", 0, 0, 100, 60, 0.5),  # the same bed again: wrong
            ("sofa", 201, 0, 240, 41, 0.7),  # an armchair may come out as a sofa: right
            ("table", 310, 5, 390, 45, 0.8),  # on the kitchen island: neither right nor wrong
            ("toilet", 500, 500, 520, 520, 0.6),  # on nothing: wrong
        ],
        [BED, ARMCHAIR, ISLAND],
    )
    assert dict(s.right) == {"bed": 1, "chair": 1}
    assert dict(s.wrong) == {"bed": 1, "toilet": 1}
    assert s.ignored == 1 and not sum(s.missed.values())
    assert s.precision == pytest.approx(0.5) and s.recall == 1.0


def test_a_box_of_the_wrong_class_or_too_far_off_is_wrong_and_the_object_missed():
    s = ev.score([("table", 0, 0, 100, 60, 0.9), ("bed", 60, 0, 160, 60, 0.9)], [BED])
    assert dict(s.wrong) == {"table": 1, "bed": 1}
    assert dict(s.missed) == {"bed": 1} and s.missed_objects == [BED]
    assert s.summary()["classes"]["bed"] == {"objects": 1, "right": 0, "missed": 1, "wrong": 1}


def test_iou_and_share_inside():
    assert ev.iou((0, 0, 10, 10), (5, 0, 15, 10)) == pytest.approx(50 / 150)
    assert ev.share_inside((0, 0, 10, 10), (5, 0, 100, 100)) == pytest.approx(0.5)


@pytest.mark.parametrize("path", LABELS, ids=lambda p: p.stem)
def test_label_files_fit_their_pictures(path):
    image, objects = ev.load_labels(path)
    gray = plan_image.load((ROOT / image).read_bytes())
    h, w = gray.shape
    assert objects and any(o.category for o in objects)
    for o in objects:
        x0, y0, x1, y1 = o.box
        assert 0 <= x0 < x1 <= w and 0 <= y0 < y1 <= h, o
        assert o.category is None or o.category in FURNITURE_CATEGORIES
        assert all(c in FURNITURE_CATEGORIES for c in o.also)
