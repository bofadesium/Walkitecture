"""Outer walls that are only windows, with short pieces of wall between them or none (ARCHITECTURE.md §4.4)."""

import io
import math
from itertools import pairwise

import ezdxf
import pytest
from ezdxf.enums import InsertUnits

from app.schemas.parse import ParseOptions
from app.services.dxf_parser import parse_dxf
from app.services.geometry import point_segment_distance

WALLS, DOORS, GLASS = ({"layer": name} for name in ("A-WALL", "A-DOOR", "A-GLAZ"))
T = 0.3  # m: how thick the outer walls are. The rooms here are 8 x 5 m from outer face to outer face.


def _drawing():
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Meters
    return doc, doc.modelspace()


def _parse(doc, settings, **options):
    stream = io.StringIO()
    doc.write(stream)
    return parse_dxf(stream.getvalue().encode(), ParseOptions(**options), settings)


def _lines(msp, points, layer=WALLS, close=False):
    msp.add_lwpolyline(points, close=close, dxfattribs=layer)


def _box(msp, x0, y0, x1, y1, layer=WALLS):
    _lines(msp, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], layer, close=True)


def _three_walls(msp, corner=T):
    """The left, the upper and the right wall. In front, only `corner` m of a wall are drawn at both ends."""
    c = corner
    _lines(msp, [(c, T), (T, T), (T, 5 - T), (8 - T, 5 - T), (8 - T, T), (8 - c, T), (8 - c, 0), (8, 0)])
    _lines(msp, [(8, 0), (8, 5), (0, 5), (0, 0), (c, 0), (c, T)])


def _window(msp, x0, x1, drawn="block", y0=0.0, y1=T):
    """A window in the front wall, as three lines along it."""
    ys = (y0, (y0 + y1) / 2, y1)
    if drawn == "block":
        block = msp.doc.blocks.new(f"window {len(msp.doc.blocks)}")
        for y in ys:
            block.add_line((0, y), (x1 - x0, y))
        for x in (0, x1 - x0):
            block.add_line((x, y0), (x, y1))
        msp.add_blockref(block.name, (x0, 0), dxfattribs=GLASS)
    elif drawn == "box":
        _box(msp, x0, y0, x1, y1, GLASS)
    elif drawn == "one line":
        msp.add_line((x0, ys[1]), (x1, ys[1]), dxfattribs=GLASS)
    else:
        for y in ys:
            msp.add_line((x0, y), (x1, y), dxfattribs=GLASS)
        for x in (x0, x1) if drawn == "lines and ends" else ():
            msp.add_line((x, y0), (x, y1), dxfattribs=GLASS)


def _front(result):
    """The wall in front, and its openings from left to right: (kind, middle, width)."""
    [wall] = [w for w in result.building.walls if max(w.start[1], w.end[1]) < 0.5]
    out = []
    for o in wall.openings:
        t = (o.offset + o.width / 2) / wall.length
        out.append((o.type, wall.start[0] + t * (wall.end[0] - wall.start[0]), o.width))
    return wall, sorted(out, key=lambda o: o[1])


def _about(*openings):
    """Openings as `_front` gives them, give or take 2 cm."""
    return [(kind, pytest.approx(x, abs=0.02), pytest.approx(width, abs=0.02)) for kind, x, width in openings]


def _is_closed(result):
    """Whether every wall ends in another one."""
    walls = result.building.walls
    ends = [(w, p) for w in walls for p in (w.start, w.end)]
    return all(
        any(point_segment_distance(p, o.start, o.end) <= T / 2 + 0.01 for o in walls if o is not w) for w, p in ends
    )


DRAWN = ["block", "box", "lines", "lines and ends", "one line"]


@pytest.mark.parametrize("drawn", DRAWN)
def test_a_wall_that_is_one_window(settings, drawn):
    """From one side wall to the other, there is nothing but the window."""
    doc, msp = _drawing()
    _three_walls(msp)
    _window(msp, T, 8 - T, drawn)
    result = _parse(doc, settings)
    wall, openings = _front(result)
    assert len(result.building.walls) == 4 and _is_closed(result)
    assert openings == _about(("window", 4.0, 7.4))
    assert wall.length == pytest.approx(7.7) and wall.start[1] == wall.end[1] == pytest.approx(T / 2)
    assert wall.thickness == pytest.approx(0.1 if drawn == "one line" else T)


@pytest.mark.parametrize("drawn", DRAWN)
@pytest.mark.parametrize("post", [0.0, 0.05, 0.2])
def test_a_row_of_windows_side_by_side(settings, drawn, post):
    """Longer than any gap that is closed between two pieces of wall, with posts that no layer for walls has."""
    doc, msp = _drawing()
    _three_walls(msp)
    each = (8 - 2 * T - 2 * post) / 3
    at = [T + k * (each + post) for k in range(3)]
    for x in at:
        _window(msp, x, x + each, drawn)
    result = _parse(doc, settings)
    _, openings = _front(result)
    assert len(result.building.walls) == 4 and _is_closed(result)
    if post:
        assert openings == _about(*(("window", x + each / 2, each) for x in at))
    else:
        assert sum(width for *_, width in openings) == pytest.approx(8 - 2 * T, abs=0.02)


def _door(msp, x, width=0.9, y=0.0, layer=DOORS):
    """A door in the front wall that opens inwards: its leaf and its arc, from the hinge at x to the right."""
    block = msp.doc.blocks.new(f"door {len(msp.doc.blocks)}")
    block.add_lwpolyline([(0, 0), (0, width), (0.04, width), (0.04, 0)], close=True)
    block.add_arc((0, 0), width, 0, 90)
    msp.add_blockref(block.name, (x, y), dxfattribs=layer)


@pytest.mark.parametrize("overlap", [0.0, 0.002, 0.05])
@pytest.mark.parametrize("drawn", DRAWN)
def test_a_balcony_door_between_two_windows(settings, drawn, overlap):
    """They touch, or are drawn with their frames one on the other. The door was left out, or the window."""
    doc, msp = _drawing()
    _three_walls(msp)
    _window(msp, T, 3 + overlap, drawn)
    _door(msp, 3)
    _window(msp, 3.9 - overlap, 8 - T, drawn)
    result = _parse(doc, settings)
    _, openings = _front(result)
    assert len(result.building.walls) == 4 and _is_closed(result) and result.warnings == []
    assert openings == _about(("window", 1.65, 2.7), ("door", 3.45, 0.9), ("window", 5.8, 3.8))


def test_a_door_in_a_glass_front(settings):
    """The glass is drawn from side to side, and the door on it."""
    doc, msp = _drawing()
    _three_walls(msp)
    _window(msp, T, 8 - T)
    _door(msp, 3)
    _, openings = _front(_parse(doc, settings))
    assert openings == _about(("window", 1.65, 2.7), ("door", 3.45, 0.9), ("window", 5.8, 3.8))


def _bay(msp, points, drawn):
    """Windows from point to point, 10 cm thick."""
    for a, b in pairwise(points):
        d = ((b[0] - a[0]) / math.dist(a, b), (b[1] - a[1]) / math.dist(a, b))
        faces = [[(x - d[1] * side, y + d[0] * side) for x, y in (a, b)] for side in (-0.05, 0.05)]
        if drawn == "box":
            _lines(msp, [*faces[0], *reversed(faces[1])], GLASS, close=True)
            continue
        lines = [*faces, (a, b)] + ([] if drawn == "lines" else [ends for ends in zip(*faces, strict=True)])
        block = msp if drawn.startswith("lines") else msp.doc.blocks.new(f"bay {len(msp.doc.blocks)}")
        for line in lines:
            block.add_line(*line, dxfattribs=GLASS)
        if block is not msp:
            msp.add_blockref(block.name, (0, 0), dxfattribs=GLASS)


@pytest.mark.parametrize("drawn", ["block", "box", "lines", "lines and ends"])
@pytest.mark.parametrize("angle", [30, 45, 60, 90])
def test_a_bay_window(settings, drawn, angle):
    """Three windows, one after the other, with the same turn between them. Nothing else is there, and the wall behind
    them stays open: it was closed from side to side."""
    doc, msp = _drawing()
    _three_walls(msp, corner=2.5)
    x, y = 2.5 + 1.2 * math.cos(math.radians(angle)), 0.15 - 1.2 * math.sin(math.radians(angle))
    _bay(msp, [(2.5, 0.15), (x, y), (8 - x, y), (5.5, 0.15)], drawn)
    result = _parse(doc, settings)
    walls = result.building.walls
    windows = [(w, o) for w in walls for o in w.openings]
    assert len(walls) == 8 and _is_closed(result)
    assert sorted(round(o.width, 1) for _, o in windows) == sorted([1.2, 1.2, round(8 - 2 * x, 1)])
    assert {o.type for _, o in windows} == {"window"} and all(w.length - o.width < 0.1 for w, o in windows)


def _pieces(msp, *spans, y0=0.0, y1=T):
    """Pieces of the front wall between two windows, as closed lines."""
    for a, b in spans:
        _box(msp, a, y0, b, y1)


@pytest.mark.parametrize("drawn", DRAWN)
@pytest.mark.parametrize("pier", [0.05, 0.15, 0.29])
def test_short_pieces_of_wall_between_windows(settings, drawn, pier):
    """No piece of the wall is as long as it is thick. They were no wall, and the windows in no wall."""
    doc, msp = _drawing()
    _three_walls(msp)
    each = (8 - 2 * T - 3 * pier) / 4
    at = [T + k * (each + pier) for k in range(4)]
    _pieces(msp, *((x + each, x + each + pier) for x in at[:3]))
    for x in at:
        _window(msp, x, x + each, drawn)
    result = _parse(doc, settings)
    wall, openings = _front(result)
    assert len(result.building.walls) == 4 and _is_closed(result) and wall.thickness == pytest.approx(T)
    assert openings == _about(*(("window", x + each / 2, each) for x in at))


def test_short_pieces_beside_a_corner(settings):
    """What goes around the corner belongs to the front wall, too, and reaches as far as the window."""
    doc, msp = _drawing()
    _three_walls(msp, corner=T + 0.1)
    _window(msp, T + 0.1, 3.9)
    _pieces(msp, (3.9, 4.1))
    _window(msp, 4.1, 7.6)
    result = _parse(doc, settings)
    _, openings = _front(result)
    assert len(result.building.walls) == 4 and _is_closed(result)
    assert openings == _about(("window", 2.15, 3.5), ("window", 5.85, 3.5))


@pytest.mark.parametrize("drawn", DRAWN)
def test_a_door_in_an_inner_wall_right_beside_the_windows(settings, drawn):
    """The end of the inner wall, between the door and the windows at both sides, is no piece of the outer wall."""
    doc, msp = _drawing()
    _three_walls(msp)
    _box(msp, 3.95, 0, 4.05, 0.4)  # as thick as the outer wall, and 10 cm more to the door
    _box(msp, 3.95, 1.3, 4.05, 5 - T)
    _window(msp, T, 3.95, drawn)
    _window(msp, 4.05, 8 - T, drawn)
    block = doc.blocks.new("door 90")
    block.add_line((0, 0), (0, 0.9))
    block.add_arc((0, 0), 0.9, 0, 90)
    msp.add_blockref("door 90", (3.95, 0.4), dxfattribs=DOORS | {"rotation": 90})
    result = _parse(doc, settings)
    wall, openings = _front(result)
    assert [round(w.thickness, 2) for w in result.building.walls].count(T) == (3 if drawn == "one line" else 4)
    assert openings == _about(("window", 2.125, 3.65), ("window", 5.875, 3.65))


@pytest.mark.parametrize("drawn", ["block", "box", "lines", "lines and ends"])
def test_a_glass_corner(settings, drawn):
    """The front and the right wall are windows that meet at the corner, with no post there."""
    doc, msp = _drawing()
    _lines(msp, [(T, T), (T, 5 - T), (8, 5 - T), (8, 5), (0, 5), (0, 0), (T, 0)], close=True)
    _window(msp, T, 8, drawn)
    ys = (T, 5 - T)
    if drawn == "block":
        block = doc.blocks.new("side")
        for x in (8 - T, 8 - T / 2, 8):
            block.add_line((x, ys[0]), (x, ys[1]))
        for y in ys:
            block.add_line((8 - T, y), (8, y))
        msp.add_blockref("side", (0, 0), dxfattribs=GLASS)
    elif drawn == "box":
        _box(msp, 8 - T, ys[0], 8, ys[1], GLASS)
    else:
        for x in (8 - T, 8 - T / 2, 8):
            msp.add_line((x, ys[0]), (x, ys[1]), dxfattribs=GLASS)
        for y in ys if drawn == "lines and ends" else ():
            msp.add_line((8 - T, y), (8, y), dxfattribs=GLASS)
    result = _parse(doc, settings)
    print(
        *[
            (w.id, w.start, w.end, w.thickness, [(o.type, o.offset, o.width) for o in w.openings])
            for w in result.building.walls
        ],
        sep="\n",
    )
    assert len(result.building.walls) == 4 and _is_closed(result)
    widths = sorted(o.width for w in result.building.walls for o in w.openings)
    assert widths == pytest.approx([5 - 2 * T, 8 - T], abs=0.2)


@pytest.mark.parametrize("into", ["the room", "the garden"])
def test_open_windows_are_no_walls(settings, into):
    """Two halves of a window that are drawn open, at a right angle or slanted, each as one line."""
    doc, msp = _drawing()
    _three_walls(msp, corner=2)
    _window(msp, 2, 4)
    _pieces(msp, (4, 4.2))
    _window(msp, 4.2, 6)
    side = 1 if into == "the room" else -1
    y = T if side > 0 else 0
    for a, b in (
        ((2, y), (2, y + side)),
        ((4, y), (4 - 0.7, y + 0.7 * side)),
        ((4.2, y), (5.1, y + 0.3 * side)),
        ((6, y), (5.1, y + 0.3 * side)),
    ):
        msp.add_line(a, b, dxfattribs=GLASS)
    result = _parse(doc, settings)
    _, openings = _front(result)
    assert len(result.building.walls) == 4 and _is_closed(result)
    assert openings == _about(("window", 3, 2), ("window", 5.1, 1.8))


@pytest.mark.parametrize("drawn", DRAWN)
def test_a_line_for_the_curtains(settings, drawn):
    """It goes from wall to wall, too, but there is one wall."""
    doc, msp = _drawing()
    _three_walls(msp)
    _window(msp, T, 8 - T, drawn)
    msp.add_line((T, 0.8), (8 - T, 0.8), dxfattribs=GLASS)
    result = _parse(doc, settings)
    _, openings = _front(result)
    assert len(result.building.walls) == 4 and _is_closed(result)
    assert openings == _about(("window", 4.0, 7.4))
