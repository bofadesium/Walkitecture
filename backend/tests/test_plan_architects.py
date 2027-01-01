"""What architects do in their pictures of floor plans (services/raster_plan.py and the raster_*.py beside it): doors
with a dashed swing, thresholds, and hatched walls with other lines around them.

The flat of test_plan_pictures.py again, with one of these at a time. It has to come out as the same building.
"""

import math

import numpy as np
import pytest

from app.services.raster_gaps import Gap, classify, lines_along, measure
from app.services.raster_lines import lines_of
from app.services.raster_walls import Piece, Widths
from tests.test_plan_details import arc, lay, leaves
from tests.test_plan_pictures import HATCHED, Paper, assert_as_drawn, draw, found_openings, read

DASH, APART = 0.14, 0.28  # m: how long a dash is, and how far it is from one to the next, as in the sample office
# The doors of the flat: hinge, length of the leaf, and the angles (degrees) of the closed and of the open leaf.
SWINGS = [(-0.15, 4.55, 0.9, 90, 180), (5.05, 5.0, 0.8, 90, 0), (1.6, 2.95, 0.8, 0, -90), (5.05, 1.15, 0.7, 90, 0)]


def swing(sheet: Paper, x, y, length, shut, opened) -> None:
    """An open door with a dashed quarter circle around its hinge."""
    turn = math.radians(opened)
    sheet.lines((x, y), (x + length * math.cos(turn), y + length * math.sin(turn)), thick=0.04)
    way = math.copysign(1, opened - shut)
    for start in np.arange(0, 90, math.degrees(APART / length)):
        end = min(start + math.degrees(DASH / length), 90)
        arc(sheet, x, y, length, shut + way * start, shut + way * end)


def draw_dashed(walls, thresholds=False, **more) -> Paper:
    """The flat with such doors. `thresholds`: there are lines along both faces of the wall, too."""
    sheet = draw(walls, doors="nothing", **more)
    for door in SWINGS:
        swing(sheet, *door)
    if thresholds:
        for x, width, y0, y1 in ((0, 0.3, 4.55, 5.45), (5, 0.1, 5.0, 5.8), (5, 0.1, 1.15, 1.85)):
            for side in (-width / 2, width / 2):
                sheet.lines((x + side, y0), (x + side, y1))
        for y in (2.95, 3.05):
            sheet.lines((1.6, y), (2.4, y))
    return sheet


# --- Doors ----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("walls", ["solid", "gray", "outlined", "hatched"])
@pytest.mark.parametrize("thresholds", [False, True])
def test_dashed_swings(walls, thresholds):
    """A bit less than half of such a swing is drawn. With lines across the doorway, that looked like a window."""
    result = read(draw_dashed(walls, thresholds))
    assert_as_drawn(result, thicker=HATCHED if walls == "hatched" else 0.04)
    assert len(leaves(result)) == 4


@pytest.mark.parametrize("walls", ["solid", "outlined"])
def test_a_dashed_door_that_fills_a_hallway(walls):
    """No wall ends beside it, so only its dashes tell where it is. They are like those of the other doors."""
    sheet = draw_dashed(walls, extra=[(3.9, 3, 3.9, 7, 0.1)])
    swing(sheet, 3.95, 4.4, 1.0, 0, -90)
    result = read(sheet)
    assert [what for what, x, y, _ in found_openings(result) if math.dist((x, y), (4.45, 4.4)) < 0.25] == ["door"]
    assert len(result.building.rooms) == 6


# --- Hatched walls ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize(("ppm", "apart", "ink"), [(45, 0.15, 120), (60, 0.1, 0), (60, 0.2, 120)])
def test_planks_beside_hatched_walls(ppm, apart, ink):
    """To find a hatched wall, the gaps between its lines are closed, and so are those between the planks of a floor.
    But only the lines in walls are slanted."""
    sheet = draw("hatched", ppm=ppm)
    for room in ((5.05, 0.15, 8.85, 3.95), (5.05, 4.05, 8.85, 6.85)):
        lay(sheet, room, (room[0] + 0.05, room[1] + 0.05), apart, ink, ways=(0,))
    assert_as_drawn(read(sheet, ppm), thicker=HATCHED)


def test_a_wide_hatch():
    """Its lines are farther from each other than the inner walls are thick."""
    assert_as_drawn(read(draw("hatched", hatch=0.16)), thicker=HATCHED)


# --- One gap ----------------------------------------------------------------------------------------------------


def look_at(draw_in_gap, wide=100, thick=20, between=(200, 300)):
    """A wall across a picture with a gap in it, and what `draw_in_gap` draws there: the gap, and the lines."""
    paper = Paper(5, 4, 0, ppm=100, line=0.02)
    faces = [y / 100 for y in (200 - thick / 2, 200 + thick / 2)]
    for x0, x1 in ((0, between[0]), (between[1], 500)):
        paper.box(x0 / 100, faces[0], x1 / 100, faces[1], ink=0)
    walls = paper.picture() < 128
    draw_in_gap(paper)
    picture = paper.picture()
    lines = lines_of(picture, picture < 128, walls, Widths(2.0, 10.0, thick, thick, 400.0), hollow=False)
    left, right = Piece((0, 200), (between[0], 200), thick), Piece((between[1], 200), (500, 200), thick)
    gap = Gap(left, True, right, True, left.b, right.a)
    assert gap.width == wide
    return gap, lines


def test_a_threshold_is_no_line_in_the_middle():
    """Its lines are inside of the wall's faces, where these are the outer edges of what is black."""

    def threshold(paper: Paper):
        for y in (1.92, 2.08):
            paper.lines((2, y), (3, y), thick=0.03)

    def window(paper: Paper):
        threshold(paper)
        paper.lines((2, 2), (3, 2))

    assert lines_along(*look_at(threshold)) == (1.0, (True, False, True))
    assert lines_along(*look_at(window)) == (1.0, (True, True, True))


@pytest.mark.parametrize("thick", [10, 20, 30])
@pytest.mark.parametrize("frame", [0, 0.06, 0.1, 0.14])
def test_how_long_a_leaf_is(thick, frame):
    """The scale depends on it. The frame on both sides of the door is drawn, too, so its hinge isn't at the wall."""
    length, face = 1 - 2 * frame, 2 + thick / 200

    def door(paper: Paper):
        x = 2 + frame
        paper.box(x, face, x + 0.04, face + length)
        arc(paper, x, face, length, 0, 90)
        for x0, x1 in ((2, x), (3 - frame, 3)):
            paper.box(x0, 2 - thick / 200, x1, face)

    gap, lines = look_at(door, thick=thick)
    classify(gap, lines)
    assert gap.kind == "door"
    measure([gap], lines)
    [(hinge, tip)] = gap.leaves
    assert math.dist(hinge, tip) == pytest.approx(100 * length, abs=1)
    assert hinge == pytest.approx((200 + 100 * frame, 200 - thick / 2), abs=1)
