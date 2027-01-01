"""Shaded copies of line-drawn plans, and mixed datasets.

Run: pip install opencv-python-headless numpy pytest && pytest detector/tests
"""

import random
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import mix_dataset as md  # noqa: E402
import shade_aug as sa  # noqa: E402

BED = (300, 200, 420, 360)  # x0, y0, x1, y1
CHAIR = (160, 400, 200, 440)
TOILET = (520, 120, 560, 170)


def _plan() -> tuple[np.ndarray, list]:
    """A one-room house with 6 px walls and a doorway, a bed with two pillows, an open chair, a toilet."""
    img = np.full((600, 800), 255, np.uint8)
    cv2.rectangle(img, (60, 60), (740, 540), 0, 6)
    img[537:544, 380:430] = 255  # a doorway, 50 px: narrower than two chairs
    x0, y0, x1, y1 = BED
    cv2.rectangle(img, (x0, y0), (x1 - 1, y1 - 1), 0, 2)
    cv2.rectangle(img, (x0 + 10, y0 + 8), (x0 + 55, y0 + 40), 0, 1)
    cv2.rectangle(img, (x1 - 56, y0 + 8), (x1 - 11, y0 + 40), 0, 1)
    x0, y0, x1, y1 = CHAIR  # three sides of a square: lines that enclose nothing
    cv2.line(img, (x0, y0), (x0, y1 - 1), 0, 2)
    cv2.line(img, (x0, y1 - 1), (x1 - 1, y1 - 1), 0, 2)
    cv2.line(img, (x1 - 1, y0), (x1 - 1, y1 - 1), 0, 2)
    x0, y0, x1, y1 = TOILET
    cv2.ellipse(img, ((x0 + x1) // 2, y0 + 30), (18, 18), 0, 0, 360, 0, 2)
    cv2.rectangle(img, (x0 + 2, y0), (x1 - 3, y0 + 10), 0, 2)
    return img, [("bed", BED), ("chair", CHAIR), ("toilet", TOILET)]


def _inner(box, margin=4):
    x0, y0, x1, y1 = box
    return slice(y0 + margin, y1 - margin), slice(x0 + margin, x1 - margin)


@pytest.mark.parametrize("seed", range(12))
def test_furniture_is_filled_darker_than_the_floor_and_walls_stay_black(seed):
    img, labels = _plan()
    out = sa.shade(img, labels, random.Random(seed))
    assert out.shape == img.shape and out.dtype == np.uint8
    floor = np.median(out[460:520, 560:720])  # empty floor, far from everything
    assert 150 <= floor <= 245
    for _, box in labels:
        assert np.median(out[_inner(box)]) < floor - 20, box
    assert out[60:540, 58:63].max() < 110  # the left wall
    assert np.median(out[5:40, 5:795]) > 235  # paper outside the house stays white


def test_a_doorway_does_not_let_the_floor_out():
    ink = _plan()[0] < 128
    floor, _ = sa.floor_of(ink, 40.0, random.Random(0))
    assert floor[300, 600] and floor[500, 200]
    assert not floor[20, 20] and not floor[570, 400]


def test_open_symbols_are_filled_inside_their_lines():
    ink = _plan()[0] < 128
    x0, y0, x1, y1 = CHAIR
    inside = sa.enclosed_by(ink[y0:y1, x0:x1])
    assert inside.mean() > 0.5


def test_the_parts_of_a_piece_are_found():
    ink = _plan()[0] < 128
    x0, y0, x1, y1 = BED
    inside = sa.enclosed_by(ink[y0:y1, x0:x1])
    n, _ = cv2.connectedComponents(inside.astype(np.uint8))
    assert n - 1 == 3  # the bed and its two pillows
    assert inside.mean() > 0.8


def test_a_bed_drawn_open_at_its_foot_is_filled_whole_not_just_its_pillows():
    img = np.full((200, 160), 255, np.uint8)
    cv2.line(img, (20, 20), (139, 20), 0, 2)  # head
    cv2.line(img, (20, 20), (20, 179), 0, 2)
    cv2.line(img, (139, 20), (139, 179), 0, 2)
    cv2.rectangle(img, (30, 28), (75, 60), 0, 1)  # pillows
    cv2.rectangle(img, (84, 28), (129, 60), 0, 1)
    inside = sa.enclosed_by(img[20:180, 20:140] < 128)
    assert inside.mean() > 0.8


def _two_rooms() -> tuple[np.ndarray, list]:
    """Two rooms with a doorway between them, and a bed against the wall that parts them."""
    img = np.full((600, 800), 255, np.uint8)
    cv2.rectangle(img, (60, 60), (740, 540), 0, 6)
    cv2.line(img, (400, 60), (400, 540), 0, 6)
    img[460:510, 396:405] = 255  # the doorway
    bed = (300, 200, 397, 360)
    cv2.rectangle(img, bed[:2], (bed[2] - 1, bed[3] - 1), 0, 2)
    chairs = [(120, 420, 160, 460), (560, 120, 600, 160)]
    for x0, y0, x1, y1 in chairs:
        cv2.rectangle(img, (x0, y0), (x1 - 1, y1 - 1), 0, 2)
    return img, [("bed", bed)] + [("chair", c) for c in chairs]


def test_a_rug_ends_at_the_walls_of_its_room():
    img, labels = _two_rooms()
    rugs = 0
    for seed in range(40):
        out = sa.shade(img, labels, random.Random(seed)).astype(float)
        far_a, far_b = np.median(out[200:360, 100:200]), np.median(out[200:360, 600:700])
        rugs += np.median(out[210:350, 285:296]) < far_a - 12  # beside the bed: a rug
        assert abs(np.median(out[210:350, 406:416]) - far_b) < 10, seed  # behind the wall: none
    assert rugs >= 3


def test_a_living_rooms_seats_share_one_rug_and_a_bed_beside_them_has_its_own():
    sofa, armchair = ("sofa", (100, 300, 260, 350)), ("sofa", (40, 200, 85, 250))
    table = ("table", (130, 220, 230, 280))
    other_sofa, bed = ("sofa", (100, 150, 260, 200)), ("bed", (300, 150, 380, 300))
    far_table = ("table", (600, 600, 680, 650))
    spots = sa.rug_spots([sofa, bed, armchair, table, other_sofa, far_table], near=30)
    assert sorted(spots) == [("bed", (300, 150, 380, 300)), ("seats", (40, 150, 260, 350)),
                             ("table", (600, 600, 680, 650))]  # fmt: skip


def test_same_seed_same_picture():
    img, labels = _plan()
    a = sa.shade(img, labels, random.Random("x"))
    b = sa.shade(img, labels, random.Random("x"))
    assert np.array_equal(a, b)
    assert not np.array_equal(a, sa.shade(img, labels, random.Random("y")))


def _dataset(root: Path, names: dict[str, list[str]]) -> Path:
    """names: split -> image names; each gets a label with a bed when its name has "bed" in it, else a toilet."""
    img, _ = _plan()
    for split in ("train", "val", "test"):
        (root / "images" / split).mkdir(parents=True, exist_ok=True)
        (root / "labels" / split).mkdir(parents=True, exist_ok=True)
        for name in names.get(split, []):
            cv2.imwrite(str(root / "images" / split / f"{name}.png"), img)
            cls = 0 if "bed" in name else 6
            box = BED if cls == 0 else TOILET
            cx, cy = (box[0] + box[2]) / 2 / 800, (box[1] + box[3]) / 2 / 600
            bw, bh = (box[2] - box[0]) / 800, (box[3] - box[1]) / 600
            (root / "labels" / split / f"{name}.txt").write_text(f"{cls} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}\n")
    return root


def test_shaded_copies_go_first_to_plans_with_beds_and_keep_their_labels(tmp_path):
    src = _dataset(tmp_path / "src", {"train": ["fpc_bed1", "fpc_bed2", "fpc_wc1", "fpc_wc2", "synth_bed3"]})
    chosen = sa.pick(src, "train", 0.5, "fpc_*", 0)
    assert sorted(f.stem for f in chosen) == ["fpc_bed1", "fpc_bed2"]
    out = tmp_path / "out"
    for split in ("train", "val", "test"):
        (out / "images" / split).mkdir(parents=True)
        (out / "labels" / split).mkdir(parents=True)
    assert sa.make_one(str(chosen[0]), str(out), "train", 0) == {"bed": 1}
    shaded = out / "images" / "train" / f"{chosen[0].stem}_shaded.png"
    assert cv2.imread(str(shaded), cv2.IMREAD_GRAYSCALE).shape == (600, 800)
    label = (out / "labels" / "train" / f"{chosen[0].stem}_shaded.txt").read_text()
    assert label == (src / "labels" / "train" / f"{chosen[0].stem}.txt").read_text()


def test_mixing_takes_a_share_of_each_part_and_keeps_the_test_split_real(tmp_path):
    main = _dataset(tmp_path / "main", {
        "train": [f"fpc_{i}" for i in range(10)] + [f"synth_{i}" for i in range(20)],
        "val": ["fpc_v", "synth_v1", "synth_v2"],
        "test": ["fpc_t1", "fpc_t2"],
    })  # fmt: skip
    shaded = _dataset(tmp_path / "shaded", {"train": ["fpc_0_shaded", "synth_1_shaded"], "test": ["fpc_t1_shaded"]})
    out = tmp_path / "mix"
    counts = md.mix(out, [f"{main}:1:fpc_*", f"{main}:0.5:synth*", str(shaded)], None, 0)
    train = (out / "train.txt").read_text().split()
    assert counts["train"] == len(train) == 10 + 10 + 2
    assert sum("/synth_" in t and "shaded" not in t for t in train) == 10
    assert all(Path(t).is_absolute() and Path(t).exists() and "/images/" in t for t in train)
    assert [Path(t).name for t in (out / "test.txt").read_text().split()] == ["fpc_t1.png", "fpc_t2.png"]
    assert "train: train.txt" in (out / "data.yaml").read_text()
    md.mix(tmp_path / "again", [f"{main}:1:fpc_*", f"{main}:0.5:synth*", str(shaded)], None, 0)
    assert (tmp_path / "again" / "train.txt").read_text() == (out / "train.txt").read_text()


def test_a_pattern_with_an_exclamation_mark_leaves_those_out():
    assert md.matches("fpc_a.png", "!synth*") and not md.matches("synth_bg_1.png", "!synth*")
    assert md.parse_part("d:0.5:!synth*") == (Path("d"), 0.5, "!synth*")
    assert md.parse_part("d") == (Path("d"), 1.0, "*")
