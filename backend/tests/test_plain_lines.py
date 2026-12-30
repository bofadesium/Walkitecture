"""Walls that aren't drawn as lines: multilines, objects of other programs, filled areas and thick lines
(ARCHITECTURE.md §4.4)."""

import io
import struct

import ezdxf
import pytest
from ezdxf.enums import InsertUnits

from app.schemas.parse import ParseOptions
from app.services.drawing_reader import describe_drawing, read_dxf
from app.services.dxf_parser import ParseError, parse_dxf
from app.services.layers import layer_patterns

WALLS, DOORS, GLASS = ({"layer": name} for name in ("A-WALL", "A-DOOR", "A-GLAZ"))
# A house with two rooms, 8 x 5 m from outer face to outer face: the middle lines of its walls and how thick they are.
# There is a window in front, and a door between the rooms.
RING = [(0.15, 0.15), (7.85, 0.15), (7.85, 4.85), (0.15, 4.85)]
WINDOW, DOOR = (1.5, 3.0), (1.0, 1.9)
LINES = [
    ((0.15, 0.15), (1.5, 0.15), 0.3),
    ((3.0, 0.15), (7.85, 0.15), 0.3),
    ((7.85, 0.15), (7.85, 4.85), 0.3),
    ((7.85, 4.85), (0.15, 4.85), 0.3),
    ((0.15, 4.85), (0.15, 0.15), 0.3),
    ((4.0, 0.3), (4.0, 1.0), 0.1),
    ((4.0, 1.9), (4.0, 4.7), 0.1),
]
AREAS = [  # the same, as what is solid in the plan: x0, y0, x1, y1
    (0.0, 0.0, 1.5, 0.3),
    (3.0, 0.0, 8.0, 0.3),
    (0.0, 4.7, 8.0, 5.0),
    (0.0, 0.3, 0.3, 4.7),
    (7.7, 0.3, 8.0, 4.7),
    (3.95, 0.3, 4.05, 1.0),
    (3.95, 1.9, 4.05, 4.7),
]


def _drawing(units=InsertUnits.Meters):
    doc = ezdxf.new("R2010")
    doc.units = units
    return doc, doc.modelspace()


def _text(doc):
    stream = io.StringIO()
    doc.write(stream)
    return stream.getvalue()


def _parse(doc, settings):
    return parse_dxf(_text(doc).encode(), ParseOptions(), settings)


def _corners(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def _openings(msp, k=1.0):
    """The window and the door, `k` drawing units to the meter."""
    window = msp.doc.blocks.new("window")
    for y in (0, 0.15, 0.3):
        window.add_line((0, y * k), (1.5 * k, y * k))
    msp.add_blockref("window", (WINDOW[0] * k, 0), dxfattribs=GLASS)
    door = msp.doc.blocks.new("door")
    door.add_line((0, 0), (0.9 * k, 0))
    door.add_arc((0, 0), 0.9 * k, 0, 90)
    msp.add_blockref("door", (3.95 * k, DOOR[0] * k), dxfattribs=DOORS)


def _is_the_house(result):
    walls = result.building.walls
    x0, y0 = (min(p[k] for w in walls for p in (w.start, w.end)) for k in (0, 1))  # where the middle lines meet

    def at(p):
        return round(p[0] - x0, 2), round(p[1] - y0, 2)

    assert sorted((w.thickness, *sorted((at(w.start), at(w.end)))) for w in walls) == [
        (0.1, (3.85, 0.0), (3.85, 4.7)),
        (0.3, (0.0, 0.0), (0.0, 4.7)),
        (0.3, (0.0, 0.0), (7.7, 0.0)),
        (0.3, (0.0, 4.7), (7.7, 4.7)),
        (0.3, (7.7, 0.0), (7.7, 4.7)),
    ]
    middles = []
    for wall in walls:
        for o in wall.openings:
            t = (o.offset + o.width / 2) / wall.length
            x, y = (a + t * (b - a) for a, b in zip(wall.start, wall.end, strict=True))
            middles.append((o.type, *(pytest.approx(v, abs=0.02) for v in (x - x0, y - y0, o.width))))
    assert sorted(middles, key=lambda m: m[0]) == [("door", 3.85, 1.3, 0.9), ("window", 2.1, 0.0, 1.5)]


# --- Multilines -----------------------------------------------------------------------------


def _multiline(layout, points, thickness, *, close=False, gaps=None, caps=False):
    """Two lines `thickness` apart, and `gaps` in them as "cut all" makes them: from and to along the first piece."""
    styles, name = layout.doc.mline_styles, f"{thickness} {caps}"
    if name not in styles:
        style = styles.new(name)
        style.elements.append(0.5)
        style.elements.append(-0.5)
        style.dxf.flags = style.START_SQUARE | style.END_SQUARE if caps else 0
    line = layout.add_mline(
        points, close=close, dxfattribs={**WALLS, "style_name": name, "scale_factor": thickness, "justification": 1}
    )
    if gaps:
        first = line.vertices[0]
        params = []
        for offset, *_ in first.line_params:
            # Along the line itself: at a corner, the one inside begins later than the one outside.
            begins = (first.miter_direction * offset).dot(first.line_direction)
            params.append((offset, 0.0, *(at - begins for at in gaps)))
        first.line_params = params


def _as_a_ring(layout, k=1.0):
    ring, (a, b) = [(x * k, y * k) for x, y in RING], (at - 0.15 for at in WINDOW)
    _multiline(layout, ring, 0.3 * k, close=True, gaps=(a * k, b * k))
    _multiline(layout, [(4.0 * k, 0.3 * k), (4.0 * k, 4.7 * k)], 0.1 * k, gaps=[(at - 0.3) * k for at in DOOR])


def _in_pieces(layout, k=1.0):
    """With a short line at both ends of each piece."""
    for a, b, thickness in LINES:
        _multiline(layout, [(a[0] * k, a[1] * k), (b[0] * k, b[1] * k)], thickness * k, caps=True)


@pytest.mark.parametrize("walls", [_as_a_ring, _in_pieces])
@pytest.mark.parametrize(("units", "k"), [(InsertUnits.Meters, 1.0), (InsertUnits.Millimeters, 1000.0)])
def test_walls_that_are_multilines(settings, walls, units, k):
    """A plan with nothing but them had no walls at all."""
    doc, msp = _drawing(units)
    walls(msp, k)
    _openings(msp, k)
    _is_the_house(_parse(doc, settings))


def test_multilines_in_a_block(settings):
    """The plan is a block in meters in a drawing in millimeters."""
    doc, msp = _drawing(InsertUnits.Millimeters)
    plan = doc.blocks.new("PLAN")
    _as_a_ring(plan)
    _openings(plan)
    msp.add_blockref("PLAN", (10_000, 20_000), dxfattribs={"xscale": 1000, "yscale": 1000})
    _is_the_house(_parse(doc, settings))


def test_the_lines_of_a_multiline():
    doc, msp = _drawing()
    _multiline(msp, [(0, 0), (4, 0)], 0.2, gaps=(1, 2))
    _multiline(msp, [(0, 3), (4, 3)], 0.2, caps=True)
    msp.add_mline([(0, 5)], dxfattribs=WALLS)  # a single point is nothing
    lines = [
        tuple(
            sorted(((round(e.dxf.start.x, 6), round(e.dxf.start.y, 6)), (round(e.dxf.end.x, 6), round(e.dxf.end.y, 6))))
        )
        for e in read_dxf(_text(doc).encode()).modelspace().query("LINE")
        if e.dxf.layer == "A-WALL"
    ]
    assert sorted(lines) == [
        ((0, -0.1), (1, -0.1)),
        ((0, 0.1), (1, 0.1)),
        ((0, 2.9), (0, 3.1)),
        ((0, 2.9), (4, 2.9)),
        ((0, 3.1), (4, 3.1)),
        ((2, -0.1), (4, -0.1)),
        ((2, 0.1), (4, 0.1)),
        ((4, 2.9), (4, 3.1)),
    ]


# --- Objects of other programs --------------------------------------------------------------


def _saved_lines(points, broken=False):
    """How a program saves what its object looks like: here, one line through all points."""
    data = struct.pack("<L", len(points)) + b"".join(struct.pack("<3d", x, y, 0.0) for x, y in points)
    broken_part = struct.pack("<2L", 3, 6) if broken else b""
    return bytes(8) + struct.pack("<2L", len(data) + 8, 6) + data + broken_part


def _with_objects(doc, objects):
    """The drawing as text, with objects that only AutoCAD Architecture knows. Those without a picture have None."""
    before, after = _text(doc).split("ENTITIES\n", 1)
    owner, tags = doc.modelspace().layout_key, []
    for k, (kind, layer, picture) in enumerate(objects):
        tags += ["0", kind, "5", f"F{k:02X}", "330", owner, "100", "AcDbEntity", "8", layer]
        if picture is not None:
            tags += ["160", str(len(picture))]
            tags += [tag for at in range(0, len(picture), 127) for tag in ("310", picture[at : at + 127].hex().upper())]
        tags += ["100", "AecDbGeo"]
    return (before + "ENTITIES\n" + "".join(f"{tag}\n" for tag in tags) + after).encode()


@pytest.mark.parametrize("broken", [False, True])
def test_walls_that_are_objects_of_another_program(settings, broken):
    """They come with a picture of themselves. Where it breaks off, what comes before counts."""
    doc, msp = _drawing()
    _openings(msp)
    objects = [("AEC_WALL", "A-WALL", _saved_lines([*_corners(*area), area[:2]], broken)) for area in AREAS]
    objects.append(("AEC_WALL", "A-WALL", None))
    _is_the_house(parse_dxf(_with_objects(doc, objects), ParseOptions(), settings))


def test_an_object_that_nobody_else_can_read(settings):
    """A single one of them made the whole upload fail, whatever else the drawing has."""
    doc, msp = _drawing()
    _solids_with_lines_around(msp)
    _openings(msp)
    data = _with_objects(doc, [("AEC_SPACE", "A-AREA", None), ("AEC_SPACE", "A-AREA", None), ("TCH_TEXT", "0", None)])
    result = parse_dxf(data, ParseOptions(), settings)
    _is_the_house(result)
    assert any("left out: AEC_SPACE (2), TCH_TEXT (1)." in warning for warning in result.warnings)
    assert describe_drawing(data, layer_patterns(settings))["summary"]["byCategory"]["wall"] == len(AREAS)


def test_a_plan_of_nothing_but_such_objects(settings):
    """The message says what to do about it."""
    doc, _ = _drawing()
    data = _with_objects(doc, [("AEC_WALL", "A-WALL", None)])
    with pytest.raises(ParseError, match=r"AEC_WALL \(1\)\. In AutoCAD, the command EXPORTTOAUTOCAD"):
        parse_dxf(data, ParseOptions(), settings)


# --- Filled areas ---------------------------------------------------------------------------


def _hatches(msp):
    for area in AREAS:
        msp.add_hatch(dxfattribs=WALLS).paths.add_polyline_path(_corners(*area), is_closed=True)


def _hatches_with_edges(msp):
    for area in AREAS:
        edges = msp.add_hatch(dxfattribs=WALLS).paths.add_edge_path()
        corners = _corners(*area)
        for a, b in zip(corners, corners[1:] + corners[:1], strict=True):
            edges.add_line(a, b)


def _solids(msp):
    for area in AREAS:
        a, b, c, d = _corners(*area)
        msp.add_solid([a, b, d, c], dxfattribs=WALLS)  # their third and fourth corners are the other way around


def _solids_with_lines_around(msp):
    _solids(msp)
    for area in AREAS:
        msp.add_lwpolyline(_corners(*area), close=True, dxfattribs=WALLS)


@pytest.mark.parametrize("walls", [_hatches, _hatches_with_edges, _solids, _solids_with_lines_around])
def test_walls_that_are_filled_areas(settings, walls):
    doc, msp = _drawing()
    walls(msp)
    _openings(msp)
    _is_the_house(_parse(doc, settings))


def test_areas_that_are_not_on_a_layer_for_walls(settings):
    """The hatching of the floor, and that of the walls on a layer of its own, don't become walls."""
    doc, msp = _drawing()
    for area in AREAS:
        msp.add_lwpolyline(_corners(*area), close=True, dxfattribs=WALLS)
    for layer, area in (("A-FLOR-PATT", (0.3, 0.3, 3.95, 4.7)), ("A-WALL-PATT", (1, 1, 2, 1.2)), ("0", (5, 1, 7, 1.2))):
        msp.add_hatch(dxfattribs={"layer": layer}).paths.add_polyline_path(_corners(*area), is_closed=True)
    _openings(msp)
    _is_the_house(_parse(doc, settings))


def test_a_round_wall_that_is_a_filled_area(settings):
    """A quarter circle around (4, 4) from the left wall to the wall in front."""
    doc, msp = _drawing()
    path = msp.add_hatch(dxfattribs=WALLS).paths.add_edge_path()
    path.add_arc((4, 4), 4.0, 180, 270)
    path.add_line((4, 0), (4, 0.3))
    path.add_arc((4, 4), 3.7, 180, 270, ccw=False)
    path.add_line((0.3, 4), (0, 4))
    for area in ((4, 0, 8, 0.3), (7.7, 0.3, 8, 8), (0, 7.7, 7.7, 8), (0, 4, 0.3, 7.7)):
        msp.add_hatch(dxfattribs=WALLS).paths.add_polyline_path(_corners(*area), is_closed=True)
    walls = _parse(doc, settings).building.walls
    assert {round(w.thickness, 2) for w in walls} == {0.3} and len(walls) > 8
    corner = [p for w in walls for p in (w.start, w.end) if p[0] < 3.9 and p[1] < 3.9]
    assert len(corner) >= 8
    assert all(((x - 4) ** 2 + (y - 4) ** 2) ** 0.5 == pytest.approx(3.85, abs=0.03) for x, y in corner)


# --- Thick lines ----------------------------------------------------------------------------


def _with_one_width(msp, a, b, width):
    msp.add_lwpolyline([a, b], dxfattribs={**WALLS, "const_width": width})


def _with_a_width_at_each_point(msp, a, b, width):
    msp.add_lwpolyline([(*a, width, width), (*b, width, width)], format="xyse", dxfattribs=WALLS)


def _as_an_old_polyline(msp, a, b, width):
    msp.add_polyline2d([(*a, width, width), (*b, width, width)], format="xyse", dxfattribs=WALLS)


@pytest.mark.parametrize("draw", [_with_one_width, _with_a_width_at_each_point, _as_an_old_polyline])
@pytest.mark.parametrize(("units", "k"), [(InsertUnits.Meters, 1.0), (InsertUnits.Millimeters, 1000.0)])
def test_walls_that_are_thick_lines(settings, draw, units, k):
    """All walls were 15 cm thick, whatever the drawing shows."""
    doc, msp = _drawing(units)
    for a, b, width in LINES:
        draw(msp, (a[0] * k, a[1] * k), (b[0] * k, b[1] * k), width * k)
    _openings(msp, k)
    _is_the_house(_parse(doc, settings))


def test_a_thickness_that_is_asked_for_wins(settings):
    doc, msp = _drawing()
    for a, b, width in LINES:
        _with_one_width(msp, a, b, width)
    walls = parse_dxf(_text(doc).encode(), ParseOptions(wall_thickness=0.2), settings).building.walls
    assert {w.thickness for w in walls} == {0.2}
