"""The pages that a floor plan may be on (services/raster_page.py): a blueprint, a scan with black edges, or a sheet of
paper on a table that somebody took a photo of.

The flat of test_plan_pictures.py is on all of them, and always has to come out as it was drawn. Its furniture is found
once the plan is known (furniture_detector.detect_in_plan), so that is checked here, too, with a made-up detector.
"""

import math

import cv2
import numpy as np
import pytest

from app.config import Settings
from app.schemas.parse import ParseOptions
from app.services import furniture_detector, plan_images, raster_page, raster_plan
from tests.test_plan_pictures import AROUND, HATCHED, PPM, Paper, area, assert_as_drawn, draw, found_openings, read

SHARP = 90  # px per meter of a photo
EDGE = 0.15  # m: from the middle of an outer wall to its outer side


def table(kind: str, shape: tuple[int, int]) -> np.ndarray:
    """What a sheet of paper lies on."""
    high, wide = shape
    y, x = np.mgrid[0:high, 0:wide]
    noise = np.random.default_rng(1)
    if kind == "cloth":
        shade = 130 + 50 * np.sign(np.sin(x / 9) * np.sin(y / 9))
    elif kind == "stone":
        spots = noise.normal(0, 60, (high // 10 + 1, wide // 10 + 1))
        shade = 115 + cv2.resize(spots, (wide, high), interpolation=cv2.INTER_CUBIC)
    else:
        grain = 12 * np.sin(y / 7 + 3 * np.sin(x / 150)) if "wood" in kind else 0
        shade = {"black": 18, "dark wood": 70, "light wood": 175}[kind] + grain
    return np.clip(shade + noise.normal(0, 3, shape), 0, 255)


def photo(picture: np.ndarray, on: str = "dark wood", down: float = 0, across: float = 0, bent: float = 0):
    """What a phone sees of a sheet of paper on a table. `down`, `across`: how many degrees it isn't held level.
    `bent`: how far a line in the middle of the sheet is from where it would be, as a share of the sheet's height."""
    high, wide = picture.shape
    if bent:
        y, x = np.mgrid[0:high, 0:wide].astype(np.float32)
        y += bent * high * (1 - (2 * x / wide - 1) ** 2)
        picture = cv2.remap(picture, x, y, cv2.INTER_LINEAR, borderValue=255)
    room = 0.1 * max(high, wide)
    size = round(wide + 2 * room), round(high + 2 * room)
    away = 0.9 * max(high, wide)
    a, b = math.radians(down), math.radians(across)
    turn = np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])
    turn = turn @ [[math.cos(b), 0, math.sin(b)], [0, 1, 0], [-math.sin(b), 0, math.cos(b)]]
    corners = np.float32([(0, 0), (wide, 0), (wide, high), (0, high)])
    x, y, z = turn @ np.vstack([corners[:, 0] - wide / 2, corners[:, 1] - high / 2, np.zeros(4)])
    there = np.float32([away * x / (away + z) + size[0] / 2, away * y / (away + z) + size[1] / 2]).T
    view = cv2.getPerspectiveTransform(corners, there)
    paper = cv2.warpPerspective(np.ones(picture.shape, np.float32), view, size)
    seen = cv2.warpPerspective(picture.astype(np.float32), view, size) + table(on, size[::-1]) * (1 - paper)
    light = np.linspace(0.92, 0.75, size[0]) + np.random.default_rng(2).normal(0, 0.01, size[::-1])
    return np.clip(seen * light, 0, 255).astype(np.uint8)


def read_photo(picture: np.ndarray):
    """The plan in a photo. How many pixels a meter has in it is known only once it is seen from above."""
    guess = read(picture, None).stats
    return read(picture, guess["pixelsPerMeter"] * guess["extent"][0] / 9)


# --- Paper that isn't white -----------------------------------------------------------------------------------


@pytest.mark.parametrize("walls", ["solid", "outlined"])
@pytest.mark.parametrize("page", [60, 120])
def test_a_blueprint(walls, page):
    """White lines on blue paper. In the lighter one, most of the page is neither black nor white."""
    ink = 255 - draw(walls).picture().astype(float)
    result = read((page + ink * (255 - page) / 255).astype(np.uint8))
    assert result.stats["image"]["darkMode"]
    assert_as_drawn(result)


@pytest.mark.parametrize("page", [60, 128])
def test_a_white_building_on_a_dark_page(page):
    picture = draw(around=1.5).picture()
    inside = np.zeros(picture.shape, bool)
    edge = round((1.5 - EDGE) * PPM)
    inside[edge:-edge, edge:-edge] = True
    result = read(np.where(inside, picture, page).astype(np.uint8))
    assert not result.stats["image"]["darkMode"]
    assert_as_drawn(result)


def test_a_blurred_pattern_in_the_walls_does_not_make_the_page_dark():
    picture = cv2.GaussianBlur(draw("hatched").picture(), (0, 0), 0.8)
    result = read(picture)
    assert not result.stats["image"]["darkMode"]
    assert_as_drawn(result, thicker=HATCHED)


# --- What is around it ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
def test_a_plan_that_is_cut_out_at_its_walls(walls):
    """Black walls all along the edge of the picture are no dark page, and no table either."""
    result = read(draw(walls, around=EDGE))
    assert not result.stats["image"]["darkMode"]
    assert_as_drawn(result)


@pytest.mark.parametrize("walls", ["solid", "outlined"])
def test_the_black_edges_of_a_scan(walls):
    picture = draw(walls).picture()
    high, wide = picture.shape
    cv2.fillPoly(picture, [np.array([(0, 0), (wide, 0), (wide, 8), (0, 20)])], 12)
    cv2.fillPoly(picture, [np.array([(0, 0), (22, 0), (9, high), (0, high)])], 12)
    cv2.fillPoly(picture, [np.array([(wide, high), (wide - 25, high), (wide - 12, 0), (wide, 0)])], 12)
    assert_as_drawn(read(picture))


@pytest.mark.parametrize("on", ["black", "dark wood", "light wood", "cloth", "stone"])
def test_a_sheet_of_paper_on_a_table(on):
    result = read_photo(photo(draw(ppm=SHARP).picture(), on))
    assert not result.stats["image"]["darkMode"]
    assert_as_drawn(result)


def test_the_shadow_of_a_hand():
    """It covers the middle of the sheet from its lower edge on, and its own edge is sharp."""
    picture = draw(ppm=SHARP).picture().astype(float)
    high, wide = picture.shape
    shadow = np.zeros(picture.shape)
    cv2.line(shadow, (wide // 2, high), (round(wide * 0.6), high // 2), 1, wide // 5)
    assert_as_drawn(read((picture * (1 - 0.4 * cv2.GaussianBlur(shadow, (0, 0), 3))).astype(np.uint8), SHARP))


# --- From the side --------------------------------------------------------------------------------------------


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
@pytest.mark.parametrize(("down", "across"), [(12, -7), (-5, 10)])
def test_a_photo_from_the_side(walls, down, across):
    result = read_photo(photo(draw(walls, ppm=SHARP).picture(), down=down, across=across))
    assert result.stats["image"]["tiltedDegrees"] == pytest.approx(math.hypot(down, across), abs=3)
    assert any("from the side" in warning for warning in result.warnings)
    assert_as_drawn(result)


def test_a_plan_seen_from_above_stays_as_it_is():
    assert raster_page.find_tilt(draw().picture()) is None
    assert read(draw()).stats["straightView"] is None


def test_windows_on_bent_paper():
    """Their lines don't go from one end of the gap to the other at the angle of the wall. They became doors."""
    result = read_photo(photo(draw(ppm=SHARP).picture(), bent=0.012))
    assert sorted(what for what, *_ in found_openings(result)) == ["door"] * 4 + ["window"] * 4


# --- Small plans, and lines that hardly show ------------------------------------------------------------------


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
@pytest.mark.parametrize("around", [EDGE, AROUND])
def test_a_plan_with_a_single_room(walls, around):
    """Its walls are much thicker, compared to the picture, than those of a flat."""
    room = [(0, 0, 4, 0), (4, 0, 4, 3), (4, 3, 0, 3), (0, 3, 0, 0)]
    sheet = Paper(4, 3, around)
    solid = np.zeros_like(sheet.pixels)
    for x0, y0, x1, y1 in room:
        low, high = sheet.at(min(x0, x1) - EDGE, max(y0, y1) + EDGE), sheet.at(max(x0, x1) + EDGE, min(y0, y1) - EDGE)
        cv2.rectangle(solid, low, high, 255, -1)
    cv2.rectangle(solid, sheet.at(1, 0.2), sheet.at(1.9, -0.2), 0, -1)  # a door
    cv2.rectangle(solid, sheet.at(1.2, 3.2), sheet.at(2.8, 2.8), 0, -1)  # a window
    if walls != "outlined":
        sheet.pixels[solid > 0] = 0 if walls == "solid" else 160
    if walls != "solid":
        for outline in cv2.findContours(solid, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)[0]:
            cv2.polylines(sheet.pixels, [outline], True, 0, round(sheet.line * sheet.k), cv2.LINE_AA)
    sheet.lines((1, EDGE), (1, EDGE + 0.9), thick=0.04)
    sheet.lines(*((1 + 0.9 * math.cos(a), EDGE + 0.9 * math.sin(a)) for a in np.linspace(0, math.pi / 2, 40)))
    sheet.box(1.2, 3 - EDGE, 2.8, 3 + EDGE)
    sheet.lines((1.2, 3), (2.8, 3))
    result = read(sheet)
    assert result.stats["extent"] == pytest.approx([4, 3], abs=0.1)
    assert [area(r) for r in result.building.rooms] == pytest.approx([3.7 * 2.7], abs=0.6)
    [door] = [o for o in found_openings(result) if o[0] == "door"]
    [window] = [o for o in found_openings(result) if o[0] == "window"]
    assert door[1:] == pytest.approx((1.45, 0, 0.9), abs=0.1) and window[1:] == pytest.approx((2, 3, 1.6), abs=0.1)


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
@pytest.mark.parametrize("around", [EDGE, AROUND])
def test_a_plan_with_nothing_but_walls(walls, around):
    """No letter, no line, no furniture, only empty gaps. One of those in the outer walls is as wide as a door and leads
    to the living room, and the other ones are windows. All of them were doors."""
    assert_as_drawn(read(draw(walls, "nothing", "nothing", around, things=False)))


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
def test_thin_lines_that_turned_gray(walls):
    """A line that is thinner than a pixel is as gray as the part of the pixel that it covers. A drawing that is saved
    as a small picture has only such lines."""
    picture = draw(walls, line=0.011, ppm=40).picture()
    thin = draw("solid", line=0.011, ppm=40).picture()[:, 40 * 5]
    assert picture.shape == (round(9.6 * 40), round(11.6 * 40)) and np.sort(np.unique(thin))[1] > 100
    assert_as_drawn(read(picture, 40), thicker=0.06)


def test_lines_that_are_lighter_than_the_walls():
    """In a photo, thin lines are not as dark as walls. So the darkest ink may be walls alone, and none of its strokes
    are the lines of the drawing."""
    picture = draw().picture()
    walls = draw(windows="nothing", doors="nothing", things=False).picture() < 128
    assert_as_drawn(read(np.where(walls, picture, np.maximum(picture, 110)).astype(np.uint8)))


# --- Furniture ------------------------------------------------------------------------------------------------


@pytest.fixture
def black_squares(monkeypatch):
    """A detector that finds every black square as a bed. Returns the pictures that it was shown."""
    shown = []

    def detect(gray, _settings):
        shown.append(gray)
        squares = cv2.morphologyEx((gray < 80).astype(np.uint8), cv2.MORPH_OPEN, np.ones((50, 50), np.uint8))
        count, _, stats, _ = cv2.connectedComponentsWithStats(squares)
        return [("bed", x, y, x + w, y + h, 0.9) for x, y, w, h, _ in stats[1:count].astype(float)]

    monkeypatch.setattr(furniture_detector, "detect_furniture", detect)
    return shown


def furnished(**more) -> np.ndarray:
    """The flat with a black square of 1 m in the bathroom."""
    sheet = draw("outlined", **more)
    sheet.box(7.1, 1.4, 8.1, 2.4, ink=0)
    return sheet.picture()


@pytest.mark.parametrize("ppm", [35, 60, 150])
def test_the_detector_sees_every_plan_at_the_same_size(black_squares, ppm):
    """It only knows furniture that is as large as in the pictures that it learned from. In a picture with 40 pixels per
    meter, the first model found 2 of 60 pieces, and 30 of them in a larger one."""
    result = read(furnished(ppm=ppm), ppm)
    [(kind, *box, _)] = furniture_detector.detect_in_plan(
        furnished(ppm=ppm), result.building, result.stats, Settings(_env_file=None)
    )
    assert kind == "bed" and box == pytest.approx([7.1, 1.4, 8.1, 2.4], abs=0.08)
    [seen] = black_squares
    margin, seen_at = 2 * plan_images.MARGIN, furniture_detector.SEEN_AT
    assert seen.shape == pytest.approx((seen_at * (7 + margin), seen_at * (9 + margin)), abs=12)


def test_what_is_seen_in_a_wall_is_no_furniture(monkeypatch):
    """The third model takes a dark end of a wall beside a window for a shelf or a nightstand. It was pushed out of the
    wall, and stood in the room or outside of the house."""
    sheet = draw()
    plan = read(sheet)
    left, _, _, top = plan_images.crop_to(plan.building)
    seen = {"bookshelf": (3.4, -0.15, 4.4, 0.15), "nightstand": (8.85, 1.2, 9.15, 1.6), "bed": (6.0, 0.05, 7.6, 2.1)}
    boxes = [
        (kind, *(furniture_detector.SEEN_AT * at for at in (x0 - left, top - y1, x1 - left, top - y0)), 0.9)
        for kind, (x0, y0, x1, y1) in seen.items()
    ]
    monkeypatch.setattr(furniture_detector, "detect_furniture", lambda *_: boxes)
    settings = Settings(_env_file=None)
    [(kind, *box, _)] = furniture_detector.detect_in_plan(sheet.picture(), plan.building, plan.stats, settings)
    assert kind == "bed" and box == pytest.approx(seen["bed"], abs=0.02)


@pytest.mark.parametrize("dark", [False, True])
def test_furniture_in_a_photo_from_the_side(black_squares, dark):
    """The detector sees it from above, dark on white, and without the table."""
    picture = photo(furnished(ppm=SHARP), down=10, across=-8)
    picture = 255 - picture if dark else picture
    result = read_photo(picture)
    [(_, *box, _)] = furniture_detector.detect_in_plan(picture, result.building, result.stats, Settings(_env_file=None))
    assert box == pytest.approx([7.1, 1.4, 8.1, 2.4], abs=0.12)
    seen = black_squares[-1]
    assert np.median(seen) > 240 and np.median(seen[:10]) > 240


def test_where_the_plan_is_in_a_photo_from_the_side():
    """From the plan back to the picture: the corners of the outer walls are dark, and there is paper beside them."""
    picture = photo(draw(ppm=SHARP).picture(), down=10, across=-8)
    result = read_photo(picture)
    corners = [(0, 0), (9, 0), (9, 7), (0, 7)]
    for x, y in raster_plan.in_picture(result.stats, corners):
        assert picture[round(y), round(x)] < 60
    for x, y in raster_plan.in_picture(result.stats, [(-0.35, -0.35), (9.35, 7.35)]):
        assert picture[round(y), round(x)] > 150


def test_the_review_sees_the_drawing_and_the_model_at_the_same_place():
    """There is no paper beyond the walls in the picture, but there is in the model's. Both were stretched to the same
    size, which moved the walls."""
    gray = draw(around=EDGE).picture()
    result = parse(gray)
    crop = plan_images.crop_to(result.building)
    drawing = cv2.imdecode(np.frombuffer(raster_plan.render_source(gray, result.stats, crop, 1000), np.uint8), 0)
    high, wide = drawing.shape
    per_meter = wide / (crop[2] - crop[0])
    assert max(high, wide) == 1000 and per_meter == pytest.approx(high / (crop[3] - crop[1]), rel=0.01)
    for x, y in ((0, 0), (9, 0), (9, 7), (0, 7), (5, 3.5)):
        assert drawing[round((crop[3] - y) * per_meter), round((x - crop[0]) * per_meter)] < 100, (x, y)
    assert drawing[5].min() > 240 and drawing[:, 5].min() > 240


def parse(picture):
    return raster_plan.parse_image(picture, ParseOptions(), Settings(_env_file=None), pixels_per_meter=PPM)
