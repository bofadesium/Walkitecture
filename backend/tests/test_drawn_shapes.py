"""A CAD drawing as one sees it, whatever its layers and blocks are called (ARCHITECTURE.md §4.4)."""

import math

import numpy as np
import pytest
from ezdxf.math import Vec2

from app.services import drawn_shapes
from app.services.classify import DrawingClassifier
from app.services.drawn_shapes import Drawn, TooMuch, doors, swings
from app.services.layers import layer_patterns
from tests.test_visible import drawing, turn_off

LEAF = (0, 0), (0, 0.9)


def around(degrees=90.0, steps=12, radius=0.9):
    return [Vec2.from_deg_angle(degrees * k / steps, radius) for k in range(steps + 1)]


def arc(layout):
    layout.add_arc((0, 0), 0.9, 0, 90)
    layout.add_line(*LEAF)


def mirrored(layout):
    """As some programs do it: with an axis that points down."""
    layout.add_arc((0, 0), 0.9, 90, 180, dxfattribs={"extrusion": (0, 0, -1)})
    layout.add_line(*LEAF)


def one_polyline(layout):
    """The leaf is a box, and the swing goes on from it."""
    bulge = math.tan(math.radians(90) / 4)
    layout.add_lwpolyline([(0, 0), (0.04, 0), (0.04, 0.9), (0, 0.9, 0, 0, -bulge), (0.9, 0)], close=False)


def short_lines(layout):
    """As in drawings that were made of a PDF."""
    layout.add_lwpolyline(around())
    layout.add_lwpolyline([(0, 0), (0.04, 0), (0.04, 0.9), (0, 0.9)], close=True)


def one_line_of_all(layout):
    layout.add_lwpolyline([(0, 0), *around()])
    layout.add_line(*LEAF)


def spline(layout):
    layout.add_spline(fit_points=[(p.x, p.y, 0) for p in around()])
    layout.add_line(*LEAF)


def a_part_of_an_ellipse(layout):
    layout.add_ellipse((0, 0), (0.9, 0), 1.0, 0, math.pi / 2)
    layout.add_line(*LEAF)


def drawn(doc, settings):
    return Drawn(DrawingClassifier(doc, layer_patterns(settings)))


def seen(doc, settings):
    return drawn(doc, settings).seen(doc.modelspace())


LOOKS = [arc, mirrored, one_polyline, short_lines, one_line_of_all, spline, a_part_of_an_ellipse]


@pytest.mark.parametrize("look", LOOKS)
@pytest.mark.parametrize(
    "placed",
    [
        {},
        {"rotation": 30},
        {"xscale": -1},
        {"xscale": 100, "yscale": 100},
        {"xscale": 0.9},
        {"xscale": -1.2, "rotation": 75},
    ],
)
def test_doors_of_any_look(settings, look, placed):
    """Also turned, mirrored, in other units, and stretched to the width of the doorway, which makes an ellipse of the
    swing."""
    doc, msp = drawing()
    look(doc.blocks.new("X1"))
    insert = msp.add_blockref("X1", (5, 3), dxfattribs=placed)
    (door,) = doors(seen(doc, settings))
    corners = [insert.matrix44().transform((x, y, 0)).vec2 for x, y in ((0, 0), (0.9, 0), (0, 0.9))]
    slack = 0.05 * abs(placed.get("xscale", 1))
    assert all(math.dist(p, q) <= slack for p, q in zip(door, corners, strict=True))
    assert door.width == pytest.approx(0.9 * abs(placed.get("xscale", 1)), rel=0.03)


def no_leaf(layout):
    layout.add_arc((0, 0), 0.9, 0, 90)
    layout.add_line((0.9, 0), (3, 0))


def a_leaf_elsewhere(layout):
    layout.add_arc((0, 0), 0.9, 0, 90)
    layout.add_line((0.45, 0), (0.45, 0.9))


def round_corner_of_a_table(layout):
    layout.add_lwpolyline(
        [(0, 0, math.tan(math.radians(90) / 4)), (0.9, 0.9), (0.9, 3), (-3, 3), (-3, 0)], format="xyb"
    )


def half_a_circle(layout):
    layout.add_arc((0, 0), 0.9, 0, 180)
    layout.add_line((0, 0), (0.9, 0))


def a_circle(layout):
    layout.add_circle((0, 0), 0.9)
    layout.add_line((0, 0), (0.9, 0))


def a_zigzag(layout):
    layout.add_lwpolyline([(0.1 * k, 0.1 * (k % 2)) for k in range(12)])


@pytest.mark.parametrize(
    "look", [no_leaf, a_leaf_elsewhere, round_corner_of_a_table, half_a_circle, a_circle, a_zigzag]
)
def test_no_doors(settings, look):
    doc, msp = drawing()
    look(msp)
    assert not doors(seen(doc, settings))


def test_what_one_sees(settings):
    """Not what only says something about the plan, nor what is hidden, nor what is above the plan."""
    doc, msp = drawing()
    doc.linetypes.add("DASHED", [0.75, 0.5, -0.25])
    doc.layers.add("BEAMS", linetype="DASHED")
    turn_off(doc, "OLD", "off")

    def line(layout, y, **attributes):
        layout.add_line((0, y), (1, y), dxfattribs=attributes)

    line(msp, 1)
    line(msp, 2, layer="LAYER1")
    line(msp, -1, layer="A-DIMS")
    line(msp, -1, layer="A-WALL-IDEN")
    line(msp, -1, layer="A-ROOM")
    line(msp, -1, layer="OLD")
    line(msp, -1, layer="BEAMS")
    line(msp, -1, linetype="DASHED")
    line(msp, 3, layer="BEAMS", linetype="CONTINUOUS")
    msp.add_text("KITCHEN", height=0.2)
    inner, outer = doc.blocks.new("INNER"), doc.blocks.new("OUTER")
    line(inner, 0)
    line(inner, -9, layer="OLD")
    outer.add_blockref("INNER", (0, 0.5))
    outer.add_blockref("INNER", (0, -9), dxfattribs={"layer": "OLD"})
    msp.add_blockref("OUTER", (0, 4), dxfattribs={"row_count": 3, "row_spacing": 1})
    line(doc.blocks.new("Sofa 3 seats"), -9)
    msp.add_blockref("Sofa 3 seats", (0, 0))
    shapes = seen(doc, settings).in_one_piece()
    assert sorted(shapes.lines[0][:, 0, 1]) == [1, 2, 3, 4.5, 5.5, 6.5]
    assert not len(shapes.curves[0]) and not shapes.areas


def test_filled_areas(settings):
    doc, msp = drawing()
    msp.add_solid([(0, 0), (1, 0), (0, 2), (1, 2)])
    ring = msp.add_hatch()
    ring.paths.add_polyline_path([(0, 0), (4, 0), (4, 4), (0, 4)], is_closed=True)
    ring.paths.add_polyline_path([(1, 1), (3, 1), (3, 3), (1, 3)], is_closed=True, flags=16)
    pattern = msp.add_hatch()
    pattern.set_pattern_fill("ANSI31")
    pattern.paths.add_polyline_path([(0, 0), (4, 0), (4, 4), (0, 4)], is_closed=True)
    solid, hatch = seen(doc, settings).in_one_piece().areas
    assert [len(ring) for ring in solid] == [4]
    assert [len(ring) >= 4 for ring in hatch] == [True, True]


def test_broken_shapes_are_left_out(settings):
    doc, msp = drawing()
    msp.add_line((0, 0), (math.nan, 1))
    msp.add_line((0, 0), (1, 1))
    msp.add_lwpolyline([])
    msp.add_lwpolyline([(0, 0)], close=True)
    msp.add_spline()
    msp.add_blockref("NOT THERE", (0, 0))
    shapes = seen(doc, settings).in_one_piece()
    assert (0, 0, 1, 1) in {tuple(line.ravel()) for line in shapes.lines[0]}
    assert np.isfinite(shapes.lines[0]).all() and np.isfinite(shapes.curves[0]).all()
    assert not swings(shapes) and not doors(shapes)


def test_a_block_in_itself(settings):
    doc, msp = drawing()
    snake = doc.blocks.new("SNAKE")
    snake.add_line((0, 0), (1, 0))
    snake.add_blockref("SNAKE", (0, 1))
    msp.add_blockref("SNAKE", (0, 0))
    assert 1 <= len(seen(doc, settings).in_one_piece().lines[0]) < 20


def test_blocks_that_would_take_forever(settings, monkeypatch):
    """Ten of a block in each of ten of a block, and so on: a small file with more lines than any building."""
    monkeypatch.setattr(drawn_shapes, "MOST", 5000)
    doc, msp = drawing()
    doc.blocks.new("B0").add_line((0, 0), (1, 0))
    for level in range(1, 6):
        block = doc.blocks.new(f"B{level}")
        for k in range(10):
            block.add_blockref(f"B{level - 1}", (k, 0))
    msp.add_blockref("B5", (0, 0))
    with pytest.raises(TooMuch):
        seen(doc, settings)
