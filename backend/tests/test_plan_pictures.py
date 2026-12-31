"""Pictures of floor plans in the ways they are drawn (services/raster_plan.py and the raster_*.py beside it).

One flat with thick outer and thin inner walls, drawn with solid, gray, hatched or outlined walls, with windows and
doors in several ways, on paper, as a photo or on a page with a frame: it always has to come out as the same building.
"""

import math
from pathlib import Path

import cv2
import numpy as np
import pytest

from app.config import Settings
from app.schemas.parse import ParseOptions
from app.services import raster_plan
from app.services.dxf_parser import ParseError
from app.services.raster_plan import parse_image

EXAMPLE = Path(__file__).resolve().parents[2] / "examples" / "floor-plan-darkmode.png"
PPM = 60  # px per meter
AROUND = 1.3  # m of paper around the plan
FINE = 3  # times as large as it is saved: for smooth lines

# (x0, y0, x1, y1, thickness) in meters, y up
WALLS = [
    (0, 0, 9, 0, 0.3), (9, 0, 9, 7, 0.3), (9, 7, 0, 7, 0.3), (0, 7, 0, 0, 0.3),  # outside
    (5, 0, 5, 7, 0.1), (0, 3, 5, 3, 0.1), (5, 4, 9, 4, 0.1),  # the kitchen is at the lower left, the bathroom beside it
]  # fmt: skip
# (what, x and y of its middle, width, which way it opens). A door's hinge is at its left or lower end.
OPENINGS = [
    ("door", 0, 5, 0.9, -1),  # the entrance opens outward
    ("door", 5, 5.4, 0.8, 1),
    ("door", 2, 3, 0.8, -1),
    ("door", 5, 1.5, 0.7, 1),
    ("window", 2.4, 0, 1.5, 0),
    ("window", 2.2, 7, 1.8, 0),
    ("window", 9, 5.6, 1.2, 0),
    ("window", 9, 2.6, 0.6, 0),
]
HATCHED = 0.1  # m: the lines of a hatch are joined, and then those of a cupboard close to the wall may be, too
ROOMS = [4.8 * 3.8, 4.8 * 2.8, 3.8 * 2.8, 3.8 * 3.8]  # m²


class Paper:
    """A picture to draw on, in meters."""

    def __init__(self, wide: float, high: float, around: float, ppm: int = PPM, line: float = 0.025) -> None:
        self.around, self.high, self.k, self.line = around, high, ppm * FINE, line
        size = round((high + 2 * around) * self.k), round((wide + 2 * around) * self.k)
        self.pixels = np.full(size, 255, np.uint8)

    def at(self, x: float, y: float) -> tuple[int, int]:
        return round((x + self.around) * self.k), round((self.high + self.around - y) * self.k)

    def lines(self, *points, thick: float | None = None, ink: int = 0) -> None:
        width = max(1, round((thick or self.line) * self.k))
        cv2.polylines(self.pixels, [np.array([self.at(*p) for p in points])], False, ink, width, cv2.LINE_AA)

    def box(self, x0, y0, x1, y1, ink: int | None = None) -> None:
        if ink is None:
            self.lines((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0))
        else:
            cv2.rectangle(self.pixels, self.at(x0, y1), self.at(x1, y0), ink, -1)

    def text(self, x: float, y: float, words: str, size: float = 0.25) -> None:
        cv2.putText(self.pixels, words, self.at(x, y), 0, size * self.k / 22, 0, round(0.03 * self.k), cv2.LINE_AA)

    def picture(self) -> np.ndarray:
        return cv2.resize(self.pixels, None, fx=1 / FINE, fy=1 / FINE, interpolation=cv2.INTER_AREA)


def draw(
    walls="solid",
    windows="lines",
    doors="swing",
    around=AROUND,
    things=True,
    openings=OPENINGS,
    leaf=1.0,
    extra=(),
    hatch=0.08,
    **paper,
):
    """The flat. `walls`: solid, gray (with or without a line around), outlined, hatched. `windows`: lines, a box, one
    line or nothing. `doors`: with their swing, only with their leaf, or nothing. `leaf`: how wide a door is in its
    gap. `extra`: more walls. `hatch`: how far the lines in hatched walls are from each other."""
    sheet = Paper(9, 7, around, **paper)
    solid = np.zeros_like(sheet.pixels)
    on_solid = lambda x0, y0, x1, y1, ink: cv2.rectangle(solid, sheet.at(x0, y1), sheet.at(x1, y0), ink, -1)  # noqa: E731
    for x0, y0, x1, y1, t in [*WALLS, *extra]:
        on_solid(min(x0, x1) - t / 2, min(y0, y1) - t / 2, max(x0, x1) + t / 2, max(y0, y1) + t / 2, 255)
    for _, x, y, width, _ in openings:
        across, along, half = opening(x, y, width)
        on_solid(x - half[0] - 0.001, y - half[1] - 0.001, x + half[0] + 0.001, y + half[1] + 0.001, 0)
    if walls in ("solid", "gray", "plain gray"):
        sheet.pixels[solid > 0] = 0 if walls == "solid" else 160
    if walls == "hatched":
        lines = np.zeros_like(solid)
        for start in range(-lines.shape[0], lines.shape[1], round(hatch * sheet.k)):
            cv2.line(lines, (start, lines.shape[0]), (start + lines.shape[0], 0), 255, round(sheet.k / 80), cv2.LINE_AA)
        sheet.pixels[:] = np.minimum(sheet.pixels, 255 - np.minimum(lines, solid))
    if walls in ("gray", "hatched", "outlined"):
        for outline in cv2.findContours(solid, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)[0]:
            cv2.polylines(sheet.pixels, [outline], True, 0, round(sheet.line * sheet.k), cv2.LINE_AA)

    for what, x, y, width, side in openings:
        (ax, ay), (dx, dy), _ = opening(x, y, width)
        t = thickness(x, y)
        point = lambda s, n, x=x, y=y, d=(dx, dy), a=(ax, ay): (x + d[0] * s + a[0] * n, y + d[1] * s + a[1] * n)  # noqa: E731
        if what == "window":
            for n in {"lines": (-t / 2, 0, t / 2), "box": (-t / 2, t / 2), "line": (0,), "nothing": ()}[windows]:
                sheet.lines(point(-width / 2, n), point(width / 2, n))
            if windows in ("lines", "box"):
                for s in (-width / 2, width / 2):
                    sheet.lines(point(s, -t / 2), point(s, t / 2))
        elif what == "sliding":
            sheet.lines(point(-width / 2, 0.02), point(width / 2, 0.02))
        elif what == "double":
            r, turn = width / 2, np.linspace(0, math.pi / 2, 40)
            for end in (1, -1):
                sheet.lines(point(-end * r, side * t / 2), point(-end * r, side * (t / 2 + r)), thick=0.04)
                sheet.lines(*(point(end * r * (math.cos(a) - 1), side * (t / 2 + r * math.sin(a))) for a in turn))
        elif doors != "nothing":
            r, hinge = width * leaf, -width * leaf / 2
            if leaf < 1:  # a frame
                for s in (-width / 2, width / 2):
                    sheet.lines(point(s, side * t / 2), point(math.copysign(r / 2, s), side * t / 2))
            sheet.lines(point(hinge, side * t / 2), point(hinge, side * (t / 2 + r)), thick=0.04)
            if doors == "swing":
                turn = np.linspace(0, math.pi / 2, 40)
                sheet.lines(*(point(hinge + r * math.cos(a), side * (t / 2 + r * math.sin(a))) for a in turn))
    if things:
        sheet.box(6.5, 5.0, 8.1, 6.84)  # a bed at the wall, with two pillows
        sheet.box(6.6, 6.3, 7.2, 6.75)
        sheet.box(7.4, 6.3, 8.0, 6.75)
        sheet.lines((6.5, 6.2), (8.1, 6.2))
        sheet.box(1.2, 5.9, 3.2, 6.8)  # a sofa below the window
        sheet.box(1.4, 5.9, 3.0, 6.6)
        sheet.box(0.2, 0.2, 0.8, 2.2)  # a kitchen unit
        cv2.circle(sheet.pixels, sheet.at(7.5, 0.6), round(0.2 * sheet.k), 0, round(0.03 * sheet.k), cv2.LINE_AA)
        for x, y, words in ((1.6, 4.4, "LIVING"), (2.2, 1.4, "KITCHEN"), (6.0, 4.5, "BEDROOM"), (6.4, 3.2, "BATH")):
            sheet.text(x, y, words)
        sheet.lines((0, -0.8), (9, -0.8))
        sheet.lines((-0.9, 0), (-0.9, 7))
        sheet.text(4, -0.7, "9.00", 0.2)
    return sheet


def opening(x, y, width):
    """Across its wall, along it, and half of its size with the wall's thickness."""
    level = any(y == y0 == y1 for _, y0, _, y1, _ in WALLS if y0 == y1)
    t = thickness(x, y)
    return ((0, 1), (1, 0), (width / 2, t / 2)) if level else ((1, 0), (0, 1), (t / 2, width / 2))


def thickness(x, y):
    for x0, y0, x1, y1, t in WALLS:
        if min(x0, x1) <= x <= max(x0, x1) and min(y0, y1) <= y <= max(y0, y1) and (x == x0 == x1 or y == y0 == y1):
            return t
    raise AssertionError("not on a wall")


def read(picture, ppm=PPM, **more):
    if isinstance(picture, Paper):
        picture = picture.picture()
    return parse_image(picture, ParseOptions(), Settings(_env_file=None), pixels_per_meter=ppm, **more)


def found_openings(result):
    """(what, x, y, width) of every door and window, from the outer walls' lower left corner."""
    out = []
    for wall in result.building.walls:
        (x0, y0), (x1, y1) = wall.start, wall.end
        for o in wall.openings:
            s = (o.offset + o.width / 2) / wall.length
            out.append((o.type, x0 + (x1 - x0) * s, y0 + (y1 - y0) * s, o.width))
    return out


def assert_as_drawn(result, openings=OPENINGS, near=0.1, thicker=0.04):
    """The same rooms, walls as thick as drawn, and every door and window where it is."""
    walls = result.building.walls
    assert result.stats["extent"] == pytest.approx([9, 7], abs=near)
    assert sorted(area(r) for r in result.building.rooms) == pytest.approx(sorted(ROOMS), abs=0.8)
    length = sum(w.length for w in walls if w.thickness < 0.2), sum(w.length for w in walls if w.thickness >= 0.2)
    assert length == pytest.approx((7 + 5 + 4, 32), abs=0.7), [(w.length, w.thickness) for w in walls]
    assert all(abs(w.thickness - (0.1 if w.thickness < 0.2 else 0.3)) < thicker for w in walls), walls
    left = found_openings(result)
    for what, x, y, width, _ in openings:
        [one] = [o for o in left if math.dist(o[1:3], (x, y)) < 0.25]
        left.remove(one)
        assert one[0] == ("window" if what == "window" else "door"), (what, x, y)
        assert one[3] == pytest.approx(width, abs=0.13), (what, x, y)
        assert math.dist(one[1:3], (x, y)) < near, (what, x, y, one)
    assert not left


def area(room):
    return abs(raster_plan._signed_area(room.polygon))


# --- Ways to draw ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("walls", ["solid", "gray", "plain gray", "outlined", "hatched"])
def test_walls_in_every_style(walls):
    result = read(draw(walls))
    assert_as_drawn(result, thicker=HATCHED if walls == "hatched" else 0.04)
    assert result.stats["image"]["hollowWalls"] == (walls == "outlined")


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
@pytest.mark.parametrize("doors", ["leaf", "nothing"])
def test_doors_without_a_swing(walls, doors):
    assert_as_drawn(read(draw(walls, doors=doors)))


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
@pytest.mark.parametrize("windows", ["box", "line", "nothing"])
def test_windows_in_every_style(walls, windows):
    assert_as_drawn(read(draw(walls, windows)))


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined", "hatched"])
@pytest.mark.parametrize("ppm", [45, 120])
def test_small_and_large_pictures(walls, ppm):
    assert_as_drawn(read(draw(walls, ppm=ppm), ppm), thicker=HATCHED if walls == "hatched" else 0.05)


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
def test_light_on_dark(walls):
    result = read(255 - draw(walls).picture())
    assert result.stats["image"]["darkMode"]
    assert_as_drawn(result)


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
@pytest.mark.parametrize("degrees", [2.5, -8])
def test_turned_pictures(walls, degrees):
    picture = draw(walls, around=2.5).picture()
    height, width = picture.shape
    turn = cv2.getRotationMatrix2D((width / 2, height / 2), degrees, 1)
    turned = cv2.warpAffine(picture, turn, (width, height), borderValue=255)
    result = read(turned)
    assert abs(result.stats["image"]["rotatedDegrees"]) == pytest.approx(abs(degrees), abs=0.2)
    assert_as_drawn(result)


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
def test_a_photo(walls):
    """Not quite sharp, with noise, darker in one corner, and saved as a small JPEG file."""
    picture = cv2.GaussianBlur(draw(walls).picture(), (0, 0), 0.8).astype(float)
    y, x = np.mgrid[0 : picture.shape[0], 0 : picture.shape[1]]
    picture *= 1 - 0.35 * (x / x.max() + y / y.max()) / 2
    picture += np.random.default_rng(3).normal(0, 5, picture.shape)
    _, jpeg = cv2.imencode(".jpg", np.clip(picture, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 65])
    assert_as_drawn(read(jpeg.tobytes()), near=0.15)


@pytest.mark.parametrize("walls", ["solid", "outlined"])
def test_an_office_floor(walls):
    """Twelve offices on both sides of two hallways: 50 rooms."""
    width, depth, hallway, many = 3, 4.2, 1.8, 12
    wide, deep = many * width, 2 * depth + hallway
    sheet = Paper(wide, 2 * deep, 1, ppm=45)

    def wall(x0, y0, x1, y1, t=0.12):
        sheet.box(x0 - t / 2, y0 - t / 2, x1 + t / 2, y1 + t / 2, ink=0)

    wall(0, deep, wide, deep)
    for start in (0, deep):
        wall(0, start + depth, wide, start + depth)
        wall(0, start + depth + hallway, wide, start + depth + hallway)
        for k in range(1, many):
            wall(k * width, start, k * width, start + depth)
            wall(k * width, start + depth + hallway, k * width, start + deep)
    for x0, y0, x1, y1 in (
        (0, 0, wide, 0),
        (0, 2 * deep, wide, 2 * deep),
        (0, 0, 0, 2 * deep),
        (wide, 0, wide, 2 * deep),
    ):
        wall(x0, y0, x1, y1, 0.3)
    doors = [
        (k * width + 0.5, start + at, side)
        for k in range(many)
        for start in (0, deep)
        for at, side in ((depth, -1), (depth + hallway, 1))
    ]
    windows = [(k * width + 0.75, y) for k in range(many) for y in (0, 2 * deep)]
    for x, y, _ in doors:
        sheet.box(x, y - 0.07, x + 0.8, y + 0.07, ink=255)
    for x, y in windows:
        sheet.box(x, y - 0.16, x + 1.5, y + 0.16, ink=255)
    if walls == "outlined":
        outlines, _ = cv2.findContours(255 - sheet.pixels, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
        sheet.pixels[:] = 255
        cv2.polylines(sheet.pixels, outlines, True, 0, round(sheet.line * sheet.k), cv2.LINE_AA)
    for x, y, side in doors:
        turn = np.linspace(0, math.pi / 2, 30)
        sheet.lines((x, y), *((x + 0.8 * math.sin(a), y + side * 0.8 * math.cos(a)) for a in turn))
    for x, y in windows:
        for n in (-0.15, 0, 0.15):
            sheet.lines((x, y + n), (x + 1.5, y + n))
    stats = read(sheet, None).stats
    assert (stats["doorCount"], stats["windowCount"], stats["roomCount"]) == (48, 24, 50)
    assert stats["pixelsPerMeter"] == pytest.approx(45, rel=0.05)


# --- The page around the plan --------------------------------------------------------------------------------


def on_a_page(walls, frame):
    """The flat on a page with a frame, a title block and a logo. `frame`: how thick its line is in meters."""
    sheet = draw(walls, around=4)
    sheet.lines((-3.6, -3.6), (12.6, -3.6), (12.6, 10.6), (-3.6, 10.6), (-3.6, -3.6), thick=frame)
    sheet.lines((7.6, -3.6), (7.6, -2.1), (12.6, -2.1), thick=frame)
    sheet.lines((7.6, -2.9), (12.6, -2.9))
    sheet.text(8, -2.6, "GROUND FLOOR 1:100")
    sheet.box(-0.15, 9, 0.15, 10, ink=0)  # points at the left wall
    sheet.box(0.15, 9, 1, 9.25, ink=0)
    sheet.box(1.2, 9, 1.8, 10, ink=0)
    return sheet


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined", "hatched"])
@pytest.mark.parametrize("frame", [0.03, 0.1, 0.2])
def test_the_frame_of_a_page_is_no_wall(walls, frame):
    assert_as_drawn(read(on_a_page(walls, frame)), thicker=HATCHED if walls == "hatched" else 0.04)


def test_a_plan_on_a_page_is_where_the_stats_say():
    """What is measured on a closer look has to fit the whole picture: the detector and the review go by it."""
    sheet = on_a_page("solid", 0.1)
    picture = sheet.picture()
    stats = read(picture).stats
    for x, y in ((0, 0), (9, 0), (9, 7), (0, 7), (5, 3.5)):
        [(u, v)] = raster_plan.in_picture(stats, [(x, y)])
        assert picture[round(v), round(u)] < 100
        assert (u, v) == pytest.approx([value / FINE for value in sheet.at(x, y)], abs=3)
    part = raster_plan.cut_out(picture, stats, (4, 2, 10, 8), 100)
    assert part.shape == (600, 600) and part[100, 250] < 100 and part[450, 100] < 100


def test_a_line_around_an_empty_room_is_no_frame():
    """Four walls without a door are all there is: they stay."""
    sheet = Paper(6, 4, 1)
    sheet.lines((0, 0), (6, 0), (6, 4), (0, 4), (0, 0), thick=0.2)
    result = read(sheet)
    assert result.stats["extent"] == pytest.approx([6, 4], abs=0.1) and len(result.building.rooms) == 1


# --- Doors ----------------------------------------------------------------------------------------------------


def test_a_door_in_a_frame():
    """Its leaf is narrower than the gap in the wall, and there may be a line on its threshold."""
    sheet = draw(leaf=0.88)
    sheet.lines((-0.15, 4.55), (-0.15, 5.45))
    assert_as_drawn(read(sheet))
    # Without a scale: a door that is said to be 80 cm wide isn't much wider than its leaf.
    assert read(sheet, None).stats["pixelsPerMeter"] == pytest.approx(PPM, rel=0.1)


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
def test_double_doors(walls):
    """They have two leaves. Beside them, a much smaller door was none, and when a plan had no other doors, it came out
    half as large, or one and a half times as large."""
    openings = [("double", 0, 5, 1.6, -1), ("double", 5, 5.4, 1.6, 1), ("double", 5, 1.5, 1.6, -1), *OPENINGS[4:]]
    small, wide = ("door", 2, 3, 0.7, -1), ("double", 2, 3, 1.6, -1)
    result = read(draw(walls, openings=[*openings, small]))
    assert_as_drawn(result, [*openings, small])
    doors = [o for wall in result.building.walls for o in wall.openings if o.type == "door"]
    assert sorted((o.leaves, round(o.width, 1)) for o in doors) == [(1, 0.7)] + [(2, 1.6)] * 3

    result = read(draw(walls, openings=[*openings, wide]), None)
    assert result.stats["pixelsPerMeter"] == pytest.approx(PPM, rel=0.08)


def test_sliding_doors_between_rooms():
    """A line across the gap is a door where there is no other way in, and glass in an outer wall."""
    openings = [("sliding", x, y, width, 0) if x == 5 else (what, x, y, width, side)
                for what, x, y, width, side in OPENINGS]  # fmt: skip
    for walls in ("solid", "outlined"):
        assert_as_drawn(read(draw(walls, openings=openings)), openings)


def test_a_doorway_beside_a_wall_that_crosses():
    """Between the end of a wall and another one is a doorway, if the plan has no swings."""
    openings = [*OPENINGS[:2], ("door", 4.5, 3, 0.9, -1), *OPENINGS[3:]]
    result = read(draw(doors="nothing", openings=openings))
    assert_as_drawn(result, openings, near=0.12)


def test_a_bed_below_a_window_is_no_door():
    sheet = draw()
    sheet.box(1.35, 5.0, 3.05, 6.84)
    assert_as_drawn(read(sheet))


# --- What isn't a plan ------------------------------------------------------------------------------------------


def test_a_page_of_text_has_no_walls():
    sheet = Paper(8, 10, 0.5)
    for k in range(18):
        sheet.text(0, 0.5 + k * 0.5, "Lorem ipsum dolor sit amet", 0.3)
    with pytest.raises(ParseError):
        read(sheet, None)


@pytest.mark.parametrize("seed", range(2))
def test_noise_and_scribbles_are_refused_or_read(seed):
    """Whatever is in a picture: an answer, and no crash."""
    random = np.random.default_rng(seed)
    picture = np.full((500, 700), 255, np.uint8)
    if seed % 2:
        picture = random.integers(0, 255, picture.shape, np.uint8)
    for _ in range(60):
        a, b = random.integers(0, 700, 2), random.integers(0, 500, 2)
        cv2.line(picture, (int(a[0]), int(b[0])), (int(a[1]), int(b[1])), 0, int(random.integers(1, 12)))
    try:
        assert read(picture, None).building.walls
    except ParseError as error:
        assert "walls" in str(error).lower()


@pytest.mark.skipif(not EXAMPLE.is_file(), reason="examples/ not present")
def test_every_opening_of_the_example():
    """examples/floor-plan-darkmode.png has nine windows, and five of its sixteen doors are sliding doors."""
    stats = read(EXAMPLE.read_bytes(), None).stats
    assert (stats["doorCount"], stats["windowCount"], stats["roomCount"]) == (16, 9, 12)
