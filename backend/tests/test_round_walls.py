"""Round walls in a drawing become short straight ones (ARCHITECTURE.md §4.4)."""

import io
import math

import ezdxf
import pytest
from ezdxf.enums import InsertUnits

from app.schemas.parse import ParseOptions
from app.services.dxf_parser import parse_dxf
from app.services.geometry import point_segment_distance

WALLS, DOORS, GLASS = ({"layer": name} for name in ("A-WALL", "A-DOOR", "A-GLAZ"))
QUARTER = math.tan(math.pi / 8)  # the "bulge" of a quarter of a circle in a polyline


def _drawing():
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Meters
    return doc, doc.modelspace()


def _walls(doc, settings, **options):
    stream = io.StringIO()
    doc.write(stream)
    return parse_dxf(stream.getvalue().encode(), ParseOptions(**options), settings).building.walls


def _outline(msp, points, drawn="polyline", layer=WALLS):
    """A closed line through (x, y, bulge), as one polyline or as single lines and arcs."""
    line = msp.add_lwpolyline([(*p, 0)[:3] for p in points], format="xyb", close=True, dxfattribs=layer)
    if drawn == "lines":
        line.explode()


def _room(inset, corner=1.5):
    """A room of 8 x 5 m with one round corner: its line `inset` inside of the outer face."""
    low, right, top = inset, 8 - inset, 5 - inset
    return [(low, low), (right, low), (right, 5 - corner, QUARTER), (8 - corner, top), (low, top)]


def _along(points):
    """Points every few centimeters along a closed line through (x, y, bulge)."""
    doc, msp = _drawing()
    line = msp.add_lwpolyline([(*p, 0)[:3] for p in points], format="xyb", close=True)
    return [(v.x, v.y) for v in ezdxf.path.make_path(line).flattening(0.001, segments=40)]


def _far_from(walls, points):
    """How far the point that is farthest from all walls is from the next one."""
    return max(min(point_segment_distance(p, w.start, w.end) for w in walls) for p in points)


def _loose_ends(walls):
    """Ends of walls that touch no other wall."""
    ends = [(w, p) for w in walls for p in (w.start, w.end)]
    return [p for w, p in ends if _far_from([o for o in walls if o is not w], [p]) > 0.03]


def _same_place(points, origin):
    """The points as the plan has them: its origin is at the lower left corner of the drawn walls."""
    return [(x - origin[0], y - origin[1]) for x, y in points]


@pytest.mark.parametrize("corner", [0.45, 0.8, 1.5, 3.0])
@pytest.mark.parametrize("drawn", ["polyline", "lines", "one line"])
def test_a_round_corner_is_a_row_of_short_walls(settings, drawn, corner):
    doc, msp = _drawing()
    if drawn == "one line":
        _outline(msp, _room(0.15, corner), "lines")
    else:
        for inset in (0, 0.3):
            _outline(msp, _room(inset, corner), drawn)
    walls = _walls(doc, settings)
    middle = _along(_room(0.15, corner))
    if drawn == "one line":
        middle = _same_place(middle, (0.15, 0.15))
    assert _far_from(walls, middle) < 0.03 and _loose_ends(walls) == []
    assert sum(w.length for w in walls) == pytest.approx(
        2 * (7.7 + 4.7) - (4 - math.pi) / 2 * (corner - 0.15), rel=0.01
    )
    assert len({w.thickness for w in walls}) == 1 and min(w.length for w in walls) >= 0.15
    assert all(w.length < 0.9 for w in walls if min(abs(w.start[k] - w.end[k]) for k in (0, 1)) > 0.01)


def test_both_faces_of_a_corner_rounded_with_the_same_radius(settings):
    """That gives them two centers: the wall is thicker in the corner than beside it."""
    doc, msp = _drawing()
    for i in (0, 0.3):
        right, top = 8 - i, 5 - i
        _outline(msp, [(i, i), (right, i), (right, top - 1, QUARTER), (right - 1, top), (i, top)], "lines")
    walls = _walls(doc, settings)
    assert _loose_ends(walls) == [] and {round(w.thickness, 2) for w in walls} == {0.3}
    assert _far_from(walls, [(7.85, 2), (7.85 - 1 + math.sqrt(0.5), 4.85 - 1 + math.sqrt(0.5)), (3, 4.85)]) < 0.03
    assert len(walls) > 5


def _arcs(msp, center, radii, start, end, layer=WALLS):
    for radius in radii:
        msp.add_arc(center, radius, start, end, dxfattribs=layer)


def _bay(msp, opening, layer=WALLS):
    """The outer faces of a room of 8 x 5 m with a round bay in its front wall, and an opening of 100° in the bay."""

    def at(radius, angle):
        return 4 + radius * math.cos(math.radians(angle)), 0.15 + radius * math.sin(math.radians(angle))

    _arcs(msp, (4, 0.15), [1.35], 180 + math.degrees(math.asin(0.15 / 1.35)), 220 if opening else 320, layer)
    _arcs(msp, (4, 0.15), [1.05], 180 - math.degrees(math.asin(0.15 / 1.05)), 220 if opening else 320, layer)
    _arcs(msp, (4, 0.15), [1.35], 320, 360 - math.degrees(math.asin(0.15 / 1.35)), layer)
    _arcs(msp, (4, 0.15), [1.05], 320, math.degrees(math.asin(0.15 / 1.05)), layer)
    for angle in (220, 320) if opening else ():
        msp.add_line(at(1.05, angle), at(1.35, angle), dxfattribs=layer)
    outer, inner = math.sqrt(1.35**2 - 0.15**2), math.sqrt(1.05**2 - 0.15**2)
    msp.add_lwpolyline([(4 - outer, 0), (0, 0), (0, 5), (8, 5), (8, 0), (4 + outer, 0)], dxfattribs=layer)
    inside = [(4 - inner, 0.3), (0.3, 0.3), (0.3, 4.7), (7.7, 4.7), (7.7, 0.3), (4 + inner, 0.3)]
    msp.add_lwpolyline(inside, dxfattribs=layer)


def test_a_round_bay_with_a_window(settings):
    doc, msp = _drawing()
    _bay(msp, opening=True)
    _arcs(msp, (4, 0.15), [1.05, 1.2, 1.35], 220, 320, GLASS)
    walls = _walls(doc, settings)
    center = (4, 1.35 * math.sin(math.radians(40)))  # the plan's origin is as low as the walls beside the window
    assert _loose_ends(walls) == []
    windows = [(w, o) for w in walls for o in w.openings]
    assert len(windows) >= 3 and {o.type for _, o in windows} == {"window"}
    assert sum(o.width for _, o in windows) == pytest.approx(1.2 * math.radians(100), rel=0.02)
    for wall, window in windows:
        assert math.dist(center, wall.start) == pytest.approx(1.2, abs=0.01)
        assert window.width == pytest.approx(wall.length, abs=0.02)  # nothing between two parts of the window
    # On both sides of the window, the bay is a wall as far as the front wall
    for angle in (190, 200, 210, 330, 340, 350):
        at = (center[0] + 1.2 * math.cos(math.radians(angle)), center[1] + 1.2 * math.sin(math.radians(angle)))
        beside = min(walls, key=lambda w: point_segment_distance(at, w.start, w.end))
        assert _far_from([beside], [at]) < 0.03 and beside.openings == []


def test_a_very_small_round_corner_is_no_ring(settings):
    """What is missing of a full circle there is shorter than the gap where a wall ends at a round one."""
    doc, msp = _drawing()
    for inset, radius in ((0, 0.15), (0.1, 0.05)):
        low, right, top = inset, 6 - inset, 4 - inset
        points = [(low, low), (right, low), (right, top - radius, QUARTER), (right - radius, top), (low, top)]
        _outline(msp, points, "lines")
    walls = _walls(doc, settings)
    assert _loose_ends(walls) == [] and sum(w.length for w in walls) == pytest.approx(2 * (5.9 + 3.9), abs=0.1)


def test_a_round_corner_in_a_thin_inner_wall(settings):
    """A bathroom as in one of the example drawings: the wall's faces have radii of 45 and 57 cm."""
    doc, msp = _drawing()
    _outline(msp, [(0, 0), (6, 0), (6, 4), (0, 4)])
    _outline(msp, [(0.3, 0.3), (5.7, 0.3), (5.7, 3.7), (0.3, 3.7)])
    for radius in (0.45, 0.57):
        out = radius - 0.45
        msp.add_line((0.3, 1.5 - out), (1.5, 1.5 - out), dxfattribs=WALLS)
        msp.add_arc((1.5, 1.95), radius, 270, 360, dxfattribs=WALLS)
        msp.add_line((1.95 + out, 1.95), (1.95 + out, 3.7), dxfattribs=WALLS)
    walls = _walls(doc, settings)
    thin = [w for w in walls if w.thickness == pytest.approx(0.12, abs=0.005)]
    corner = [(1.5 + 0.51 * math.cos(a), 1.95 + 0.51 * math.sin(a)) for a in (-1.4, -1.1, -0.8, -0.5, -0.2)]
    assert len(thin) >= 4 and _loose_ends(walls) == []
    assert _far_from(thin, [(0.4, 1.44), *corner, (2.01, 3.6)]) < 0.03


@pytest.mark.parametrize("drawn", ["two lines", "one line"])
def test_a_round_house(settings, drawn):
    """Nothing but circles, with a wall across, which leaves gaps in the inner face, and a column."""
    doc, msp = _drawing()
    if drawn == "one line":
        msp.add_circle((0, 0), 4, dxfattribs=WALLS)
    else:
        msp.add_circle((0, 0), 4.15, dxfattribs=WALLS)
        _arcs(msp, (0, 0), [3.85], 0.744, 179.256)
        _arcs(msp, (0, 0), [3.85], 180.744, 359.256)
    msp.add_circle((2, 2), 0.2, dxfattribs=WALLS)
    for y in [0] if drawn == "one line" else [-0.05, 0.05]:
        msp.add_line((-3.9, y), (3.9, y), dxfattribs=WALLS)
    walls = _walls(doc, settings)
    ring = [w for w in walls if w.length < 3]
    assert len(walls) == len(ring) + 1 and _loose_ends(walls) == []
    assert sum(w.length for w in ring) == pytest.approx(math.tau * 4, rel=0.01)


@pytest.mark.parametrize("drawn", ["two lines", "one line"])
def test_a_door_in_a_round_wall(settings, drawn):
    """It is as wide as drawn, in one straight piece, and the ring is closed around it."""
    doc, msp = _drawing()
    half = math.degrees(math.asin(0.45 / 4))
    _arcs(msp, (0, 0), [4.0] if drawn == "one line" else [3.85, 4.15], 90 + half, 90 - half)
    hinge = (-0.45, 4 * math.cos(math.radians(half)))
    msp.add_line(hinge, (hinge[0], hinge[1] - 0.9), dxfattribs=DOORS)
    msp.add_arc(hinge, 0.9, 270, 360, dxfattribs=DOORS)
    walls = _walls(doc, settings)
    ((door, wall),) = [(o, w) for w in walls for o in w.openings]
    assert door.type == "door" and door.width == pytest.approx(0.9, abs=0.05)
    assert wall.length == pytest.approx(0.9, abs=0.01) and _loose_ends(walls) == []
    assert sum(w.length for w in walls) == pytest.approx(math.tau * 4, rel=0.01)


@pytest.mark.parametrize("drawn", ["two lines", "one line"])
def test_what_is_round_on_the_walls_layer_but_no_wall(settings, drawn):
    """The swings of doors, a column, a table and a rounded edge stay out, as before."""
    plain, busy = _drawing(), _drawing()
    for _, msp in (plain, busy):
        for inset in [0.15] if drawn == "one line" else [0, 0.3]:
            low, right, top = inset, 8 - inset, 5 - inset
            _outline(msp, [(low, low), (right, low), (right, top), (low, top)], "lines")
        msp.add_line((3, 0.3), (3, 1.2), dxfattribs=WALLS)  # an open door's leaf
    msp = busy[1]
    msp.add_arc((3, 0.3), 0.9, 0, 90, dxfattribs=WALLS)
    msp.add_circle((5, 2), 0.2, dxfattribs=WALLS)
    msp.add_circle((6, 3), 0.6, dxfattribs=WALLS)
    before, now = (_walls(doc, settings) for doc, _ in (plain, busy))
    assert [(w.start, w.end, w.thickness) for w in now] == [(w.start, w.end, w.thickness) for w in before]


def test_an_arc_that_is_nearly_straight_is_a_straight_wall(settings):
    """Some programs write arcs of a kilometer's radius where a line was meant."""
    doc, msp = _drawing()
    for inset in (0, 0.3):
        low, right, top = inset, 8 - inset, 5 - inset
        _outline(msp, [(low, low, 0.001), (right, low), (right, top), (low, top)])
    walls = _walls(doc, settings)
    assert len(walls) == 4 and _loose_ends(walls) == []


def test_round_walls_in_a_mirrored_block(settings):
    """Every other flat of a building is a mirrored block."""
    doc, msp = _drawing()
    flat = doc.blocks.new("FLAT")
    for inset in (0, 0.3):
        _outline(flat, _room(inset), "lines")
    msp.add_blockref("FLAT", (0, 0), dxfattribs={"xscale": -1})
    walls = _walls(doc, settings)
    assert _far_from(walls, [(8 - x, y) for x, y in _along(_room(0.15))]) < 0.03 and _loose_ends(walls) == []
