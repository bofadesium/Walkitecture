"""Synthetic plans with labeled furniture. Run: pip install svgelements cairosvg pillow numpy pytest && pytest detector/tests"""

import random
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import synth_furniture as sf


def _dirs(root: Path) -> Path:
    for split in ("train", "val", "test"):
        (root / "images" / split).mkdir(parents=True, exist_ok=True)
        (root / "labels" / split).mkdir(parents=True, exist_ok=True)
    return root


def _labels(root: Path):
    for label in sorted((root / "labels").rglob("*.txt")):
        image = root / "images" / label.parent.name / f"{label.stem}.png"
        yield image, [ln.split() for ln in label.read_text().splitlines()]


def _ink_bbox(img: Image.Image):
    a = np.asarray(img) < 128
    ys, xs = np.nonzero(a)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


@pytest.mark.parametrize("side", ["top", "bottom", "left", "right"])
@pytest.mark.parametrize("mirror", [False, True])
def test_turning_a_piece_moves_its_boxes_with_the_drawing(side, mirror):
    img = Image.new("L", (60, 30), 255)
    ImageDraw.Draw(img).rectangle((5, 3, 20, 12), fill=0)  # an off-centre object, so every turn moves it
    piece = sf.orient(sf.Piece(img, [("desk", (5, 3, 21, 13))]), side, mirror)
    assert piece.boxes[0][1] == pytest.approx(_ink_bbox(piece.image))


def test_text_is_never_mirrored():
    piece = sf.Piece(Image.new("L", (10, 10), 255), [], mirrorable=False)
    piece.image.putpixel((1, 1), 0)
    assert np.asarray(sf.orient(piece, "top", True).image)[1, 1] == 0


def _boxes_fit_their_drawings(out: Path) -> None:
    for image, lines in _labels(out):
        img = np.asarray(Image.open(image).convert("L"))
        h, w = img.shape
        for cls, cx, cy, bw, bh in lines:
            cx, cy, bw, bh = float(cx) * w, float(cy) * h, float(bw) * w, float(bh) * h
            assert 0 <= cx - bw / 2 and cx + bw / 2 <= w + 1 and 0 <= cy - bh / 2 and cy + bh / 2 <= h + 1
            # a box fits its drawing: the ink inside it reaches all four sides (2 px of slack for line widths)
            x0, y0, x1, y1 = cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2
            cx0, cy0 = max(0, round(x0) - 2), max(0, round(y0) - 2)
            ix0, iy0, ix1, iy1 = _ink_bbox(Image.fromarray(img[cy0 : round(y1) + 2, cx0 : round(x1) + 2]))
            assert (ix0 + cx0, iy0 + cy0, ix1 + cx0, iy1 + cy0) == pytest.approx((x0, y0, x1, y1), abs=3), (
                image.name, sf.CLASSES[int(cls)])  # fmt: skip


def test_generated_plans_label_what_they_draw(tmp_path):
    out = _dirs(tmp_path)
    total = Counter()
    for i in range(12):
        total += sf.make_one(i, str(out), 7, None, 0.0, [], 0.0, 640)
    assert set(sf.NEW) <= set(total)  # all five new classes show up
    assert not set(total) - {"bed", "chair", "desk", "table", "closet", "fridge", "dresser", "nightstand", "bookshelf"}
    assert not list((out / "images" / "test").iterdir())  # the test split stays real
    _boxes_fit_their_drawings(out)


def test_whole_houses_label_their_bathrooms_kitchens_and_dining_tables(tmp_path):
    out = _dirs(tmp_path)
    total = Counter()
    for i in range(10):
        total += sf.make_one(i, str(out), 5, None, 0.0, [], 0.0, 800, whole_house=True)
    assert {"toilet", "sink", "shower", "kitchen", "chair", "table", "bed", "sofa"} <= set(total), total
    assert not list((out / "images" / "test").iterdir())
    _boxes_fit_their_drawings(out)


@pytest.mark.parametrize("seed", range(20))
def test_a_dining_table_has_its_chairs_and_those_under_it_are_labeled_by_what_shows(seed):
    pen = sf.Pen(random.Random(seed), 60)
    pen.house = True
    piece = sf.make_diningset(pen)
    kinds = Counter(c for c, _ in piece.boxes)
    assert kinds["table"] == 1 and 2 <= kinds["chair"] <= 10
    ink = np.asarray(piece.image) < 128
    for cls, (x0, y0, x1, y1) in piece.boxes:
        inside = ink[round(y0) : round(y1) + 1, round(x0) : round(x1) + 1]
        assert inside[:2].any() and inside[-2:].any() and inside[:, :2].any() and inside[:, -2:].any(), cls


def _sides_have_ink(piece) -> None:
    ink = np.asarray(piece.image) < 128
    for cls, (x0, y0, x1, y1) in piece.boxes:
        inside = ink[round(y0) : round(y1) + 1, round(x0) : round(x1) + 1]
        assert inside[:2].any() and inside[-2:].any() and inside[:, :2].any() and inside[:, -2:].any(), cls


@pytest.mark.parametrize("seed", range(20))
def test_a_sofa_group_has_its_sofa_and_its_boxes_fit(seed):
    pen = sf.Pen(random.Random(seed), 50)
    pen.house = True
    piece = sf.make_sofagroup(pen)
    kinds = Counter(c for c, _ in piece.boxes)
    assert kinds["sofa"] >= 1 and set(kinds) <= {"sofa", "table"}
    _sides_have_ink(piece)


@pytest.mark.parametrize("seed", range(10))
def test_a_sofa_against_the_wall_is_one_box_with_its_chaise(seed):
    pen = sf.Pen(random.Random(seed), 50)
    pen.house = True
    piece = sf.make_piece("sofa", pen, sf.Symbols(None), 0.0)
    assert [c for c, _ in piece.boxes] == ["sofa"]
    _sides_have_ink(piece)


def test_armchairs_stand_square_or_at_45_degrees():
    """As presentation plans draw them; they are labeled sofa, which the app makes an armchair up to 1.3 m."""
    ppm, armchairs, turned = 50, 0, 0
    for seed in range(100):
        pen = sf.Pen(random.Random(seed), ppm)
        pen.house = True
        for cls, (x0, y0, x1, y1) in sf.make_sofagroup(pen).boxes:
            if cls == "sofa" and max(x1 - x0, y1 - y0) <= 1.35 * ppm:
                armchairs += 1
                turned += min(x1 - x0, y1 - y0) >= 1.0 * ppm  # wider than an armchair standing square
    assert armchairs >= 40 and turned >= 10, (armchairs, turned)


@pytest.mark.parametrize("seed", range(10))
def test_a_vanity_is_one_sink_the_whole_counter(seed):
    """As detector/eval counts it: a double vanity is one sink."""
    pen = sf.Pen(random.Random(seed), 60)
    pen.house = True
    piece = sf.make_vanity(pen)
    [(cls, box)] = piece.boxes
    assert cls == "sink" and box == pytest.approx(_ink_bbox(piece.image), abs=2)


def test_living_rooms_have_sofas_and_bathrooms_a_toilet_a_sink_and_a_shower_or_tub():
    rooms = Counter()
    for i in range(40):
        rng = random.Random(i)
        pen = sf.Pen(rng, rng.uniform(35, 100))
        pen.house = True
        page = sf.draw_plan(rng, (1024, 768), pen, sf.Symbols(None), 0.0, True)
        for rm in page.rooms:
            inside = Counter(c for c, (x0, y0, x1, y1) in page.labels
                             if rm.x0 <= (x0 + x1) / 2 <= rm.x1 and rm.y0 <= (y0 + y1) / 2 <= rm.y1)  # fmt: skip
            rooms[rm.kind] += 1
            rooms["living, with a sofa"] += rm.kind == "living" and inside["sofa"] > 0
            rooms["bath, with all"] += rm.kind == "bath" and all(
                (inside["toilet"], inside["sink"], inside["shower"] + inside["bathtub"]))  # fmt: skip
    assert rooms["living, with a sofa"] == rooms["living"] >= 30, rooms
    assert rooms["bath, with all"] >= 0.85 * rooms["bath"] and rooms["bath"] >= 60, rooms


def test_round_ends_less_than_2_px_apart_are_drawn():
    """Pillow fails on them ("x1 must be greater than or equal to x0"), as an oval dining table did on the Jetson."""
    d = sf._Draw(Image.new("L", (60, 60), 255))
    for w in range(2, 30):
        for h in range(2, 30):
            for radius in (side / 2 - delta for side in (w, h) for delta in (0.05, 0.3, 0.45, 0.7)):
                for kw in ({"outline": 0, "width": 1}, {"fill": 0}, {"outline": 0, "width": 3}):
                    d.rounded_rectangle((10.3, 10.3, 10.3 + w, 10.3 + h), radius=radius, **kw)


def test_sizes_in_feet_as_american_plans_write_them():
    assert sf.feet(3.5) == "11-6"  # 11.48 ft
    assert sf.feet(3.05) == "10"


def test_a_house_has_one_kitchen_a_living_room_and_bathrooms():
    rng = random.Random(8)
    for _ in range(400):
        areas = [rng.uniform(4, 49) for _ in range(rng.randint(3, 26))]
        kinds = sf.house_kinds(rng, areas)
        n = Counter(kinds)
        assert n["kitchen"] == 1 and n["dining"] <= 1 and n["living"] in ((1, 2) if len(areas) >= 10 else (1,))
        assert n["bath"] >= max(1, round(len(areas) / 5))
        largest = sorted(areas, reverse=True)[:2]
        assert any(areas[i] in largest for i, k in enumerate(kinds) if k == "living")


def test_rooms_of_a_house_are_no_longer_than_its_longest_room_may_be():
    rng = random.Random(2)
    for _ in range(200):
        min_side, max_side = rng.uniform(20, 34), rng.uniform(60, 80)
        rooms = sf.split_rooms(rng, (0, 0, rng.uniform(100, 1000), rng.uniform(100, 1000)), min_side, max_side=max_side)
        assert all(max(x1 - x0, y1 - y0) <= max(max_side, 2 * min_side) for x0, y0, x1, y1 in rooms)
        assert all(min(x1 - x0, y1 - y0) >= min_side - 1e-9 for x0, y0, x1, y1 in rooms)


def test_a_house_kitchen_has_its_stove():
    stoves = 0
    for seed in range(30):
        rng = random.Random(seed)
        pen = sf.Pen(rng, 60.0)
        pen.house = True
        page = sf.Page(Image.new("L", (400, 400), 255))
        kitchen = sf.Room(50, 50, 50 + pen.m(3.4), 50 + pen.m(2.8), "kitchen")
        sf.place_counter(rng, page, kitchen, pen, sf.Symbols(None), 0)
        stoves += any(c == "kitchen" for c, _ in page.labels)
    assert stoves >= 27


def test_bold_room_names_keep_their_letters_apart():
    font = sf._font(40)
    img = Image.new("L", (400, 80), 255)
    sf.bold_text(ImageDraw.Draw(img), (200, 40), "COCINA", font, round(40 / min(sf.BOLD)))
    letters = Image.eval(img, lambda v: 255 if v < 128 else 0)
    columns = np.asarray(letters).max(axis=0) > 0
    assert np.count_nonzero(np.diff(columns.astype(int)) == 1) == 6  # six letters, each its own run of ink


def test_room_names_are_written_in_letters_the_font_has():
    """Pillow's own font has no Ñ or Ó: it draws a box in their place, which no real plan has."""
    font = sf._font(40)
    box = bytes(font.getmask("\uffff"))
    names = {name for names in sf.ROOM_NAMES.values() for name in names}
    assert not [name for name in names for c in name if c != " " and bytes(font.getmask(c)) == box]


def test_same_seed_same_plan(tmp_path):
    a, b = _dirs(tmp_path / "a"), _dirs(tmp_path / "b")
    sf.make_one(3, str(a), 1, None, 0.0, [], 0.0, 512)
    sf.make_one(3, str(b), 1, None, 0.0, [], 0.0, 512)
    (la,), (lb,) = list(_labels(a)), list(_labels(b))
    assert la[1] == lb[1]


def test_svg_symbols_are_used_with_their_own_boxes(tmp_path):
    symbols = tmp_path / "symbols"
    symbols.mkdir()
    (symbols / "desk.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="140" viewBox="0 0 150 140">'
        '<path d="M5 5H145V70H5Z" stroke="#2B1D18" stroke-width="2.5" fill="none"/>'
        '<path d="M53 100A22 22 0 1 0 97 100A22 22 0 1 0 53 100Z" stroke="#2B1D18" stroke-width="2" fill="none"/></svg>'
    )
    pen = sf.Pen(random.Random(0), 100)  # 100 px/m: 1 SVG unit (1 cm) = 1 px
    piece = sf.Symbols(symbols).piece("desk", pen)
    assert dict(piece.boxes) == {"desk": (5, 5, 145, 70), "chair": (50, 78, 100, 130)}
    assert piece.image.size == (150, 140)


def test_furniture_is_pasted_only_into_empty_parts_of_real_plans(tmp_path):
    bg = _dirs(tmp_path / "bg")
    img = Image.new("L", (800, 600), 255)
    ImageDraw.Draw(img).rectangle((0, 0, 399, 599), fill=0)  # left half is all ink: nothing may go there
    img.save(bg / "images" / "train" / "plan.png")
    (bg / "labels" / "train" / "plan.txt").write_text("0 0.25 0.5 0.1 0.1\n")
    out = _dirs(tmp_path / "out")
    for i in range(5):
        sf.make_one(i, str(out), 0, None, 0.0, [str(bg / "images" / "train" / "plan.png")], 1.0, 640)
    found = list(_labels(out))
    assert found
    for _, lines in found:
        assert lines[0] == ["0", "0.250000", "0.500000", "0.100000", "0.100000"]  # the plan's own label is kept
        for _, cx, _, bw, _ in lines[1:]:
            assert float(cx) - float(bw) / 2 >= 0.5  # new furniture only on the empty right half
