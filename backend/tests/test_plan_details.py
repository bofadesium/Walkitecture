"""What estate agents and small drawing programs do in their pictures of floor plans (services/raster_plan.py and the
raster_*.py beside it): faint lines, doors that are half open or fill a hallway, a watermark, bay windows. And
patterns, which have many lines that look like something else.

The flat of test_plan_pictures.py again, with one of these at a time. It has to come out as the same building.
"""

import math
from itertools import pairwise

import cv2
import numpy as np
import pytest

from app.services import raster_bays, raster_page, raster_plan
from app.services.raster_gaps import Gap, Neighbors
from app.services.raster_lines import lines_of
from app.services.raster_walls import Piece, Widths
from tests.test_plan_pictures import (
    AROUND,
    OPENINGS,
    PPM,
    ROOMS,
    Paper,
    area,
    assert_as_drawn,
    draw,
    found_openings,
    read,
)

OTHERS = OPENINGS[1:]  # without the entrance


def arc(sheet: Paper, x, y, radius, start, end, **more) -> None:
    """A part of a circle, from one angle to another in degrees."""
    turn = np.radians(np.linspace(start, end, 40))
    sheet.lines(*((x + radius * math.cos(a), y + radius * math.sin(a)) for a in turn), **more)


# --- Lines ----------------------------------------------------------------------------------------------------


def test_lines_that_fade_away_in_places():
    """In a small picture, a thin gray line is darker here and lighter there. It counts up to its ends."""
    sheet = draw(ppm=45, line=0.03)
    for x0, x1, y in ((1.65, 3.15, 0), (1.3, 3.1, 7)):
        sheet.box(x0, y - 0.17, x1, y + 0.17, ink=255)
        for n in (-0.13, 0, 0.13):
            sheet.lines((x0, y + n), (x1, y + n), ink=170)
            for start in (x0 + 0.1, x1 - 0.6):
                sheet.lines((start, y + n), (start + 0.4, y + n), thick=0.05, ink=255)
                sheet.lines((start, y + n), (start + 0.4, y + n), ink=208)
    assert_as_drawn(read(sheet, 45), thicker=0.05)


def test_a_floor_with_a_grain_has_no_doors_in_it():
    """In the grain of wood, there seems to be a bit of every quarter circle. These doorways have no door."""
    picture = draw(doors="nothing", things=False).picture()
    grain = cv2.GaussianBlur(np.random.default_rng(5).normal(0, 1, picture.shape), (0, 0), sigmaX=9, sigmaY=0.9)
    floor = np.clip(205 + 38 * grain / grain.std(), 120, 240).astype(np.uint8)
    inside = np.zeros(picture.shape, bool)
    edge = round((AROUND - 0.15) * PPM)
    inside[edge:-edge, edge:-edge] = True
    result = read(np.where(inside, np.minimum(picture, floor), picture))
    assert_as_drawn(result, thicker=0.05)
    assert leaves(result) == []


def lay(sheet: Paper, room, start, apart, ink, ways=(0, 1)) -> None:
    """A pattern of lines on the floor of a room (x0, y0, x1, y1), below everything else. One of them goes through
    `start`. `ways`: 0 for level lines, 1 for upright ones."""
    floor = np.full_like(sheet.pixels, 255)
    for way in ways:
        across = 1 - way
        for at in start[across] + apart * np.arange(-60, 61):
            if room[across] < at < room[across + 2]:
                ends = [(at, along) if way else (along, at) for along in (room[way], room[way + 2])]
                cv2.line(floor, *(sheet.at(*end) for end in ends), ink, round(0.02 * sheet.k), cv2.LINE_AA)
    sheet.pixels[:] = np.minimum(sheet.pixels, floor)


@pytest.mark.parametrize(("apart", "ink"), [(0.15, 120), (0.3, 190), (0.45, 120)])
def test_a_joint_between_tiles_is_no_door(apart, ink):
    """The wall of a shower ends in the bathroom. A joint leads on from there to the next wall, like the glass of a
    window or a sliding door, and in such a grid, there seems to be a bit of every quarter circle."""
    sheet = draw(extra=[(6.3, 2.2, 9, 2.2, 0.1)], ppm=50)
    lay(sheet, (5.05, 0.15, 8.85, 3.95), (5.1, 2.2), apart, ink)
    result = read(sheet, 50)
    assert len(result.building.rooms) == 4
    assert len(found_openings(result)) == len(OPENINGS)


@pytest.mark.parametrize(("apart", "ink"), [(0.15, 120), (0.2, 0), (0.3, 120)])
def test_tiles_beside_hatched_walls(apart, ink):
    """To find such a wall, the lines of its hatch are joined. Those of a joint and of a wall beside it aren't."""
    sheet = draw("hatched")
    for room in ((5.05, 0.15, 8.85, 3.95), (0.15, 0.15, 4.95, 2.95)):
        lay(sheet, room, (room[0] + 0.05, room[1] + 0.05), apart, ink)
    result = read(sheet)
    assert len(result.building.rooms) == 4
    assert len(found_openings(result)) == len(OPENINGS)


@pytest.mark.parametrize("walls", ["gray", "outlined"])
@pytest.mark.parametrize(("long", "wide", "ink"), [(0.24, 0.09, 190), (0.24, 0.12, 120)])
def test_a_herringbone_floor(walls, long, wide, ink):
    """Its boards go up and down in turns. Two of them that meet aren't the corner of two walls, and the lines between
    them are no sides of a bay."""
    sheet = draw(walls, ppm=60)
    for x0, y0, x1, y1 in ((5.05, 0.15, 8.85, 3.95), (0.15, 3.05, 4.95, 6.85)):
        floor = np.full_like(sheet.pixels, 255)
        for column, x in enumerate(np.arange(x0, x1, long)):
            up = long * (column % 2 or -1)
            for y in np.arange(y0 - long, y1 + long, wide):
                cv2.line(floor, sheet.at(x, y), sheet.at(x + long, y + up), ink, round(0.012 * sheet.k), cv2.LINE_AA)
            cv2.line(floor, sheet.at(x, y0), sheet.at(x, y1), ink, round(0.012 * sheet.k), cv2.LINE_AA)
        (left, top), (right, bottom) = sheet.at(x0, y1), sheet.at(x1, y0)
        room = np.s_[top : bottom + 1, left : right + 1]
        sheet.pixels[room] = np.minimum(sheet.pixels[room], floor[room])
    result = read(sheet, 60)
    assert len(result.building.rooms) == 4
    assert len(found_openings(result)) == len(OPENINGS)


@pytest.mark.parametrize("way", [0, 1])
@pytest.mark.parametrize("doors", ["swing", "nothing"])
def test_planks_that_go_on_through_the_doorways(way, doors):
    """There, they are no glass. But the lines of a window are, even if they are as close to each other."""
    sheet = draw(doors=doors)
    lay(sheet, (0.15, 0.15, 8.85, 6.85), (5, 3), 0.15, 190, [way])
    assert_as_drawn(read(sheet))


def test_a_bar_with_writing_below_the_plan():
    """It goes from edge to edge, and isn't the plan's outer wall."""
    picture = draw().picture()
    bar = Paper(9, 0.6, 1.3)
    bar.pixels[:] = 255
    bar.text(0, 0.3, "FLOOR PLAN 63 SQ M", 0.5)
    bar = 255 - bar.picture()[round(1.0 * PPM) : round(2.4 * PPM)]
    result = read(np.vstack([picture, bar]))
    assert_as_drawn(result)


def test_a_wall_at_the_edge_of_the_picture_is_no_bar():
    """The plan is cut out right there. No other wall begins at the upper one but those at its two ends."""
    picture = np.full((470, 390), 255, np.uint8)
    for wall in np.s_[:15], np.s_[-15:], np.s_[:, :15], np.s_[:, -15:], np.s_[90:96], np.s_[300:306]:
        picture[wall] = 0
    for window in np.s_[40:70, :15], np.s_[120:180, :15], np.s_[190:250, -15:], np.s_[-15:, 120:200]:
        picture[window] = 255
    assert raster_page.on_white_paper(picture)[:12].max() < 100


# --- Doors ----------------------------------------------------------------------------------------------------


def leaves(result) -> list[tuple[float, float, float, float]]:
    """Where the hinge of every door is that has a leaf, and where the leaf ends when it is wide open."""
    out = []
    for wall in result.building.walls:
        (x0, y0), (x1, y1) = wall.start, wall.end
        dx, dy = (x1 - x0) / wall.length, (y1 - y0) / wall.length
        for door in wall.openings:
            if door.swing:
                s = door.offset + (0 if door.swing.at_start else door.width)
                n = door.swing.side * door.width
                out.append((x0 + dx * s, y0 + dy * s, x0 + dx * s - dy * n, y0 + dy * s + dx * n))
    return sorted(out)


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
@pytest.mark.parametrize("degrees", [35, 50, 65])
def test_doors_that_are_drawn_half_open(walls, degrees):
    """The leaf stands at an angle, and its quarter circle ends where the leaf does."""
    sheet = draw(walls, doors="nothing")
    doors = [(-0.15, 4.55, 0.9, 90, 1), (5.05, 5.0, 0.8, 90, -1), (1.6, 2.95, 0.8, 0, -1), (5.05, 1.15, 0.7, 90, -1)]
    for x, y, r, start, side in doors:
        end = start + side * degrees
        sheet.lines((x, y), (x + r * math.cos(math.radians(end)), y + r * math.sin(math.radians(end))), thick=0.04)
        arc(sheet, x, y, r, start, end)
    result = read(sheet)
    assert_as_drawn(result)
    wide_open = [(0, 4.55, -0.9, 4.55), (5, 5, 5.8, 5), (1.6, 3, 1.6, 2.2), (5, 1.15, 5.7, 1.15)]
    assert leaves(result) == [pytest.approx(leaf, abs=0.12) for leaf in sorted(wide_open)]


@pytest.mark.parametrize("walls", ["solid", "outlined"])
def test_a_door_that_fills_a_hallway(walls):
    """No wall ends beside it: it goes from one side of the hallway to the other."""
    sheet = draw(walls, extra=[(3.9, 3, 3.9, 7, 0.1)])
    sheet.lines((3.95, 4.4), (3.95, 3.4), thick=0.04)
    arc(sheet, 3.95, 4.4, 1.0, 0, -90)
    result = read(sheet)
    [door] = [o for o in found_openings(result) if math.dist(o[1:3], (4.45, 4.4)) < 0.25]
    assert door[0] == "door" and door[3] == pytest.approx(1.0, abs=0.1)
    assert pytest.approx((3.95, 4.4, 3.95, 3.4), abs=0.12) in leaves(result)
    assert len(result.building.rooms) == 6


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined"])
def test_a_door_right_beside_a_corner(walls):
    """Its quarter circle ends in the wall that it shuts at, a bit behind the face of that wall."""
    openings = [("door", 5, 6.56, 0.7, 1) if one == ("door", 5, 5.4, 0.8, 1) else one for one in OPENINGS]
    result = read(draw(walls, openings=openings, things=False, ppm=45, line=0.04), 45)
    assert_as_drawn(result, openings, thicker=0.06)


def test_a_front_door_with_a_window_beside_it():
    """Both are in the same gap, with no wall between them."""
    sheet = draw(openings=OTHERS)
    sheet.box(-0.16, 4.45, 0.16, 5.85, ink=255)
    sheet.lines((-0.15, 4.45), (-1.05, 4.45), thick=0.04)
    arc(sheet, -0.15, 4.45, 0.9, 90, 180)
    for x in (-0.14, 0, 0.14):
        sheet.lines((x, 5.35), (x, 5.85))
    sheet.lines((-0.15, 5.35), (0.15, 5.35))
    assert_as_drawn(read(sheet), [("door", 0, 4.9, 0.9, -1), ("window", 0, 5.6, 0.5, 0), *OTHERS])


def test_a_circle_in_front_of_a_window_is_no_door():
    """There is no leaf: it is the edge of a round rug."""
    sheet = draw(windows="line")
    arc(sheet, 8.85, 5.0, 1.2, 90, 180)
    assert_as_drawn(read(sheet))


def test_the_next_wall_may_end_beside_the_way():
    """A door beside a corner: the wall that crosses there only begins where the first one's face is."""

    def ahead(y):
        wall, other = Piece((0, 0), (100, 0), 20), Piece((200, y), (200, 100), 20)
        return Neighbors([wall, other]).ahead(wall, True)

    assert ahead(0).distance == ahead(10).distance == 90
    assert ahead(12).nearest is None


# --- Scale ----------------------------------------------------------------------------------------------------


def scale(doors: list[tuple[int, int]], thick: int, others: int = 0) -> float:
    """What the scale is said to be, in pixels per meter. `doors`: how wide each one is, and how long the walls on
    both sides of it are. `others`: how many more walls there are."""
    pieces, gaps = [], []
    for k, (width, beside) in enumerate(doors):
        y, end = 200 * k, beside + width
        walls = Piece((0, y), (beside, y), thick), Piece((end, y), (end + beside, y), thick)
        leaves = [((beside, y), (beside, y + width))]
        gaps.append(Gap(walls[0], True, walls[1], True, (beside, y), (end, y), "door", leaves))
        pieces += walls
    pieces += [Piece((0, -100 * k), (900, -100 * k), thick) for k in range(1, others + 1)]
    return raster_plan._scale(pieces, gaps, None)[0]


def test_small_marks_that_look_like_doors_dont_set_the_scale():
    """In tiles and in words, there are many small quarter circles, between crumbs that look like walls."""
    true = [(80, 300), (90, 200), (80, 150), (70, 400)]
    crumbs = [(16 + k, 10) for k in range(12)]
    assert scale(true + crumbs, 11) == pytest.approx(100, abs=5)
    assert scale(true + [(20, 60)] * 3, 11) == pytest.approx(100, abs=5)  # they can be a bit longer, too


@pytest.mark.parametrize("thick", [5, 12, 25, 45])
def test_a_house_with_unusual_walls_has_usual_doors(thick):
    assert scale([(80, 300), (90, 200), (80, 150)], thick) == pytest.approx(100, abs=5)
    assert scale([(80, 300), (90, 200)], thick, others=10) == pytest.approx(100, abs=5)


def test_the_only_door_and_the_walls_tell_the_scale_together():
    assert scale([(80, 300)], 25, others=20) == pytest.approx(100, abs=12)  # by the walls alone, it's 167


# --- Walls ----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("light", [130, 160])
def test_a_wall_below_a_watermark(light):
    """Something light is written over the plan. A wall is only gray there."""
    picture = draw().picture()
    x0, x1 = (round((AROUND + x) * PPM) for x in (3.1, 4.3))
    y0, y1 = (round((AROUND + 7 - y) * PPM) for y in (3.4, 2.6))
    part = picture[y0:y1, x0:x1]
    part[:] = light + (part.astype(float) * (255 - light) / 255).astype(np.uint8)
    assert_as_drawn(read(picture))


def test_a_window_that_is_a_gray_box():
    sheet = draw()
    sheet.box(1.3, 6.84, 3.1, 7.16, ink=255)
    sheet.box(1.3, 6.86, 3.1, 7.14, ink=205)
    assert_as_drawn(read(sheet))


def test_how_much_of_a_picture_is_drawn_on():
    """Even where everything in it is connected."""
    ink = np.zeros((400, 600), bool)
    ink[100:300, 200:210] = ink[100:110, 200:500] = True
    assert raster_plan._drawn_area(ink) == pytest.approx(200 * 300, rel=0.05)
    ink[350:360, 20:40] = True
    assert raster_plan._drawn_area(ink) == pytest.approx(260 * 480, rel=0.05)


# --- Bay windows ----------------------------------------------------------------------------------------------


def beside(corners: list[tuple], off: float) -> list[np.ndarray]:
    """A line along others, so far to the left of them."""
    points = np.array(corners, float)
    d = np.diff(points, axis=0) / np.linalg.norm(np.diff(points, axis=0), axis=1)[:, None]
    n = np.stack([-d[:, 1], d[:, 0]], axis=1)
    out = [points[0] + off * n[0]]
    for k in range(1, len(d)):
        middle = (n[k - 1] + n[k]) / np.linalg.norm(n[k - 1] + n[k])
        out.append(points[k] + off * middle / (middle @ n[k]))
    return [*out, points[-1] + off * n[-1]]


def with_bay(walls: str, corners: list[tuple], post: float) -> Paper:
    """The flat with a bay in the living room's outer wall. `post`: how long the posts in its corners are, along each
    side."""
    sheet = draw(walls, openings=[one for one in OPENINGS if one[1:3] != (2.2, 7)], things=False)
    ink = 0 if walls == "solid" else 255

    def filled(points) -> None:
        shape = np.array([sheet.at(*p) for p in points])
        cv2.fillPoly(sheet.pixels, [shape], ink)
        cv2.polylines(sheet.pixels, [shape], True, 0, round(sheet.line * sheet.k), cv2.LINE_AA)

    ends = [(corners[0][0] - 0.4, 7), (corners[-1][0] + 0.4, 7)]
    chain = [ends[0], *corners, ends[1]]
    outer, inner = beside(chain, 0.15), beside(chain, -0.15)
    sheet.box(ends[0][0], 6.83, ends[1][0], 7.17, ink=255)
    for line in (outer, inner, corners):
        sheet.lines(*line)
    for k in range(1, len(corners) - 1) if post else ():
        here, along = np.array(corners[k]), [np.array(corners[k + side], float) - corners[k] for side in (-1, 1)]
        shape = [here + d / np.linalg.norm(d) * post for d in along]
        filled([*beside([shape[0], here, shape[1]], 0.15), *beside([shape[0], here, shape[1]], -0.15)[::-1]])
    for k in (0, -2):  # the walls beside it
        first, second = (outer[k], outer[k + 1]), (inner[k], inner[k + 1])
        if walls == "solid":
            filled([*first, *second[::-1]])
    return sheet


THREE = [(1.1, 7), (1.75, 7.8), (2.95, 7.8), (3.6, 7)]
FIVE = [(0.7, 7), (0.95, 7.65), (1.6, 8.05), (3.1, 8.05), (3.75, 7.65), (4.0, 7)]


@pytest.mark.parametrize("walls", ["solid", "outlined"])
@pytest.mark.parametrize("post", [0.0, 0.13])
@pytest.mark.parametrize("corners", [THREE, FIVE], ids=["three sides", "five sides"])
def test_a_bay_window(walls, post, corners):
    """The sides of a bay are slanted, and each of them is a window. With it, the living room is a closed room."""
    result = read(with_bay(walls, corners, post))
    windows = [o[1:3] for o in found_openings(result) if o[0] == "window"]
    for one, other in pairwise(corners):
        middle = (one[0] + other[0]) / 2, (one[1] + other[1]) / 2
        assert min(math.dist(middle, window) for window in windows) < 0.15, middle
    assert len(windows) == len(corners) - 1 + 3
    bay = sum((b[0] - a[0]) * (a[1] + b[1] - 14) / 2 for a, b in pairwise(beside(corners, -0.15)))
    assert max(area(room) for room in result.building.rooms) == pytest.approx(ROOMS[0] + bay, abs=1.2)
    assert len(result.building.rooms) == 4


def test_a_hall_with_many_slanted_lines_doesnt_take_minutes(monkeypatch):
    """Any two of the slanted lines on its floor and its shelves may be sides of a bay, with a window between them. In a
    large picture, there are thousands of places for that one, and only a few of them are worth a closer look."""
    size, looked = 2400, []
    hall = np.full((size, size), 255, np.uint8)
    for k in range(-size, size, 80):
        cv2.line(hall, (k, 0), (k + size, size), 0)
        cv2.line(hall, (k + size, 0), (k, size), 0)
    hall[:, np.arange(size) // 300 % 2 == 0] = 255
    for x in range(30, size - 200, 600):
        for y in range(100, size - 400, 380):
            cv2.rectangle(hall, (x, y), (x + 200, y + 360), 0, 2)
            cv2.line(hall, (x, y), (x + 100, y + 360), 0, 2)
            cv2.line(hall, (x + 100, y), (x + 200, y + 360), 0, 2)
    ink, widths = hall < 128, Widths(2.0, 40.0, 100.0, 150.0, 20000.0)
    lines = lines_of(hall, ink, np.zeros_like(ink), widths, hollow=True)
    assert len(raster_bays._sides(lines, 150.0)) > 20
    monkeypatch.setattr(raster_bays, "_is_window", lambda *_: bool(looked.append(1)))
    assert raster_bays.with_bays([], lines, widths) == []
    assert len(looked) < 100
