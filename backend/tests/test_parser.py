import io
import math

import ezdxf
import pytest
from ezdxf.enums import InsertUnits

from app.schemas.parse import ParseOptions
from app.services.babylon_scene import build_scene
from app.services.dwg_convert import detect_format
from app.services.dxf_parser import ParseError, parse_dxf
from app.services.geometry import validate_building
from app.services.sample_plan import build_demo_dxf


def _dxf_bytes(doc) -> bytes:
    stream = io.StringIO()
    doc.write(stream)
    return stream.getvalue().encode()


def test_demo_plan_parses_to_expected_model(settings):
    result = parse_dxf(build_demo_dxf(), ParseOptions(), settings)
    b = result.building

    assert result.warnings == []
    assert result.stats["detectedUnits"] == "millimeters"
    assert result.stats["extent"] == [10.0, 8.0]
    assert len(b.walls) == 7
    assert result.stats["windowCount"] == 5 and result.stats["doorCount"] == 3
    assert {r.name for r in b.rooms} == {"Living Room", "Bedroom 1", "Bedroom 2"}
    assert validate_building(b) == []

    # Offsets are measured from each wall's start point, including walls drawn right-to-left.
    top = next(w for w in b.walls if w.start == (10.0, 8.0) and w.end == (0.0, 8.0))
    assert [(o.offset, o.width) for o in top.openings] == [(1.4, 1.2), (6.5, 1.5)]

    # Door blocks (leaf + swing arc) become 0.9 m openings on the partition.
    partition = next(w for w in b.walls if w.start == (6.0, 0.0) and w.end == (6.0, 8.0))
    assert [(o.type, o.offset, o.width, o.sill_height) for o in partition.openings] == [
        ("door", 2.5, 0.9, 0.0),
        ("door", 5.0, 0.9, 0.0),
    ]


def test_missing_units_are_guessed_with_warning(settings):
    doc = ezdxf.new()
    doc.header["$INSUNITS"] = 0
    doc.modelspace().add_lwpolyline(
        [(0, 0), (5000, 0), (5000, 4000), (0, 4000)], close=True, dxfattribs={"layer": "WALLS"}
    )
    result = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)
    assert result.stats["extent"] == [5.0, 4.0]
    assert any("doesn't say what its unit is. It was read in millimeters" in w for w in result.warnings)


def test_explicit_scale_overrides_file_units(settings):
    doc = ezdxf.new()
    doc.units = InsertUnits.Millimeters
    doc.modelspace().add_line((0, 0), (300, 0), dxfattribs={"layer": "WALLS"})
    result = parse_dxf(_dxf_bytes(doc), ParseOptions(scale=0.01), settings)
    assert result.building.walls[0].length == pytest.approx(3.0)


def test_falls_back_to_unclassified_lines(settings):
    doc = ezdxf.new()
    doc.units = InsertUnits.Meters
    doc.modelspace().add_lwpolyline([(0, 0), (4, 0), (4, 3), (0, 3)], close=True)  # layer "0"
    result = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)
    assert len(result.building.walls) == 4
    assert any("named after walls" in w and w.endswith("walls: 0.") for w in result.warnings)


def test_no_geometry_raises_parse_error(settings):
    doc = ezdxf.new()
    doc.modelspace().add_circle((0, 0), 1)
    for i in range(30):
        doc.modelspace().add_text("Note", dxfattribs={"layer": f"LAYER {i:02}"})
    with pytest.raises(ParseError, match=r"No wall geometry.*LAYER 01, .*LAYER 18 and 11 more\."):
        parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)


def test_garbage_raises_parse_error(settings):
    with pytest.raises(ParseError):
        parse_dxf(b"definitely not a dxf", ParseOptions(), settings)


def test_double_line_walls_are_paired_joined_and_bridged(settings):
    """A 5 x 4 m room with 0.2 m walls; the south wall is broken by a 1.5 m window."""
    doc = ezdxf.new()
    doc.units = InsertUnits.Meters
    msp = doc.modelspace()
    walls = {"layer": "WALLS"}
    for a, b in [
        ((0, 0), (2, 0)), ((3.5, 0), (5, 0)), ((5, 0), (5, 4)), ((5, 4), (0, 4)), ((0, 4), (0, 0)),  # outer
        ((0.2, 0.2), (2, 0.2)), ((3.5, 0.2), (4.8, 0.2)), ((4.8, 0.2), (4.8, 3.8)),  # inner
        ((4.8, 3.8), (0.2, 3.8)), ((0.2, 3.8), (0.2, 0.2)),
        ((2, 0), (2, 0.2)), ((3.5, 0), (3.5, 0.2)),  # jambs
    ]:  # fmt: skip
        msp.add_line(a, b, dxfattribs=walls)
    for y in (0, 0.1, 0.2):
        msp.add_line((2, y), (3.5, y), dxfattribs={"layer": "WINDOWS"})

    result = parse_dxf(_dxf_bytes(doc), ParseOptions(wall_style="double_line"), settings)
    walls_out = result.building.walls

    assert len(walls_out) == 4
    assert all(w.thickness == pytest.approx(0.2) for w in walls_out)
    corners = {p for w in walls_out for p in (w.start, w.end)}
    assert corners == {(0.1, 0.1), (4.9, 0.1), (4.9, 3.9), (0.1, 3.9)}
    south = next(w for w in walls_out if w.openings)
    assert south.length == pytest.approx(4.8)
    (window,) = south.openings
    assert window.type == "window"
    assert window.width == pytest.approx(1.5)
    assert window.offset == pytest.approx(1.9)


def test_custom_layer_names(settings):
    doc = ezdxf.new()
    doc.units = InsertUnits.Meters
    msp = doc.modelspace()
    msp.add_line((0, 0), (6, 0), dxfattribs={"layer": "MY_WALLS"})
    msp.add_line((1, 0), (2, 0), dxfattribs={"layer": "GLASS"})
    msp.add_line((0, 5), (6, 5), dxfattribs={"layer": "IGNORED"})
    options = ParseOptions(wall_layers=["my_*"], window_layers=["GLASS"])
    result = parse_dxf(_dxf_bytes(doc), options, settings)
    assert len(result.building.walls) == 1
    assert result.building.walls[0].openings[0].width == pytest.approx(1.0)


@pytest.mark.parametrize(
    ("name", "data", "expected"),
    [
        ("a.dwg", b"AC1032\x00\x00rest", "dwg"),
        ("a.dxf", b"  0\nSECTION\n  2\nHEADER\n", "dxf"),
        ("a.bin", b"\xef\xbb\xbf0\r\nSECTION\r\n", "dxf"),
        ("a.dxf", b"AutoCAD Binary DXF\r\n\x1a\x00", "dxf"),
        ("a.png", b"\x89PNG\r\n\x1a\n", "image"),
        ("a.txt", b"just some notes", None),
        ("a.dwg", b"not really a dwg", None),
    ],
)
def test_detect_format(name, data, expected):
    assert detect_format(name, data) == expected


def test_a_window_filling_the_gap_up_to_the_next_wall_extends_its_wall():
    from app.schemas.building import Wall
    from app.services.dxf_parser import _extend_into_openings

    def walls():
        return [
            Wall(id="facade", start=(0, 0), end=(2, 0), thickness=0.2, height=3.0),
            Wall(id="side", start=(5, -1), end=(5, 3), thickness=0.2, height=3.0),
        ]

    glazing = [(2.0, -0.15), (4.9, -0.15), (4.9, 0.15), (2.0, 0.15)]  # 2.9 m window block beyond the facade's end
    extended = walls()
    assert _extend_into_openings(extended, [("window", glazing)]) == 1
    assert extended[0].end == (4.9, 0)
    lonely = walls()[:1]  # no wall on the far side: the window may be anything, leave the wall alone
    assert _extend_into_openings(lonely, [("window", glazing)]) == 0 and lonely[0].end == (2, 0)
    on_wall = walls()
    assert _extend_into_openings(on_wall, [("window", [(0.5, -0.1), (1.5, -0.1), (1.5, 0.1), (0.5, 0.1)])]) == 0


def test_overlapping_pieces_of_one_wall_become_one_wall():
    """Threshold lines across doorways pair into short wall pieces; bridging chains them into walls that
    overlap. Left apart, a door is cut into one and the other still fills the doorway (a sealed room)."""
    from app.services.double_lines import Centerline
    from app.services.dxf_parser import _bridge_gaps

    pieces = [Centerline((0.0, 0.0), (5.0, 0.0), 0.2), Centerline((8.0, 0.0), (3.0, 0.0), 0.2)]
    (wall,) = _bridge_gaps(pieces, [], 0.2)
    assert sorted((wall.a, wall.b)) == [(0.0, 0.0), (8.0, 0.0)]
    beside = [Centerline((0.0, 0.0), (5.0, 0.0), 0.2), Centerline((3.0, 0.3), (8.0, 0.3), 0.2)]
    assert len(_bridge_gaps(beside, [], 0.2)) == 2  # parallel walls side by side stay two walls


def test_floor_tile_lines_cannot_steal_a_partitions_face():
    """A 2 m partition (faces 0.20 m apart) next to a grid of 0.25 m tile edges 0.218 m from one face."""
    from app.services.double_lines import DoubleLines

    faces = [((0.0, 0.0), (0.0, 2.0)), ((0.2, 0.0), (0.2, 2.0))]
    tiles = [((-0.218, y), (-0.218, y + 0.25)) for y in (0.1, 0.5, 0.9, 1.3)]
    (wall,) = DoubleLines(faces + tiles, 0.05, 0.5).walls
    assert wall.thickness == pytest.approx(0.2) and wall.length == pytest.approx(2.0)


def test_short_piers_beside_windows_still_pair():
    from app.services.double_lines import DoubleLines

    (pier,) = DoubleLines([((0, 0), (0.255, 0)), ((0.07, 0.07), (0.255, 0.07))], 0.05, 0.5).walls
    assert pier.thickness == pytest.approx(0.07)


def test_a_door_hangs_on_the_wall_its_swing_starts_from():
    """Door block in the corner gap between wall a (y=0, ends at x=2) and wall b (x=3): its leaf and arc
    touch both walls, but the hinge (2, 0) and the closed-leaf end (2.9, 0) lie on a's line."""
    from app.schemas.building import Wall
    from app.services.dxf_parser import _door_line, _Swing

    walls = [
        Wall(id="a", start=(0.0, 0.0), end=(2.0, 0.0), thickness=0.1, height=3.0),
        Wall(id="b", start=(3.0, 0.0), end=(3.0, 3.0), thickness=0.1, height=3.0),
    ]
    swing = [_Swing(hinge=(2.0, 0.0), closed=(2.9, 0.0), leaf=(2.0, 0.9))]
    points = _door_line(swing, walls)
    assert sorted(points) == [(2.0, 0.0), (2.9, 0.0)]
    assert _door_line([], walls) is None


def test_a_shower_tray_with_a_door_like_name_is_not_a_door():
    from app.config import Settings
    from app.services.classify import DrawingClassifier
    from app.services.layers import layer_patterns

    doc = ezdxf.new()
    for name in ("pd", "p1"):
        doc.blocks.new(name).add_arc((0, 0), 0.6, 0, 90)
    shower = doc.modelspace().add_blockref("pd", (0, 0), dxfattribs={"layer": "SANITARIOS"})
    door = doc.modelspace().add_blockref("p1", (5, 0), dxfattribs={"layer": "CARPINTERIA"})
    classifier = DrawingClassifier(doc, layer_patterns(Settings(_env_file=None), ParseOptions()))
    assert classifier.classify(shower, "SANITARIOS").category != "door"
    assert classifier.classify(door, "CARPINTERIA").category == "door"


@pytest.mark.parametrize(
    ("written", "read"),
    [
        (b"Sal\xf3n", "Salón"),  # one old-style byte in a file that says it is UTF-8
        ("Salón".encode(), "Salón"),
        (b"Sal\\U+00F3n", "Salón"),
        (b"Sal\\U+D800n", "Sal?n"),  # half a character
        (b"Sal\0on", "Salon"),
        (b"%%UKITCHEN%%u", "KITCHEN"),  # underlined
    ],
)
def test_room_names_are_readable_however_they_are_written(settings, written, read):
    building = parse_dxf(build_demo_dxf().replace(b"Living Room", written), ParseOptions(), settings).building
    assert building.rooms[0].name == read


def test_a_file_from_before_utf8_keeps_its_letters(settings):
    old = build_demo_dxf().replace(b"AC1024", b"AC1015").replace(b"Living Room", b"Sal\xf3n\x81")
    assert parse_dxf(old, ParseOptions(), settings).building.rooms[0].name == "Salón?"


# --- What is left of a wall beside a door or a window ------------------------------------------------------------


def _wall_lines(boxes, holes):
    """The lines around walls, as an office draws them: boxes (x0, y0, x1, y1) with holes in them for the openings."""
    xs, ys = (sorted({b[k + n] for b in boxes + holes for n in (0, 2)}) for k in (0, 1))

    def solid(i, j):
        if not (0 <= i < len(xs) - 1 and 0 <= j < len(ys) - 1):
            return False
        x, y = (xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2
        wall, hole = (any(b[0] < x < b[2] and b[1] < y < b[3] for b in group) for group in (boxes, holes))
        return wall and not hole

    def runs(edge, at):
        """(from, to) of neighboring edges, which are one line."""
        start = None
        for k in range(len(at)):
            on = k < len(at) - 1 and edge(k)
            if on and start is None:
                start = at[k]
            if not on and start is not None:
                yield start, at[k]
                start = None

    for j, y in enumerate(ys):
        yield from (((a, y), (b, y)) for a, b in runs(lambda i, j=j: solid(i, j) != solid(i, j - 1), xs))
    for i, x in enumerate(xs):
        yield from (((x, a), (x, b)) for a, b in runs(lambda j, i=i: solid(i, j) != solid(i - 1, j), ys))


def _add_door(msp, hinge, size, along, up, drawn="block"):
    """A door as wide as `size`, closed along one unit vector and open along the other. "arc": without its leaf."""
    turn = math.degrees(math.atan2(along[1], along[0]))
    mirrored = along[0] * up[1] - along[1] * up[0] < 0
    layer = {"layer": "A-DOOR"}
    if drawn == "lines":
        tip = (hinge[0] + size * up[0], hinge[1] + size * up[1])
        msp.add_line(hinge, tip, dxfattribs=layer)
        msp.add_line(*((x + 40 * along[0], y + 40 * along[1]) for x, y in (hinge, tip)), dxfattribs=layer)
        msp.add_arc(hinge, size, turn - 90 * mirrored, turn + 90 * (not mirrored), dxfattribs=layer)
        return
    unit = 1000 if drawn == "stretched" else size  # one block for all doors, scaled to their width
    if (name := f"X{unit}") not in msp.doc.blocks:
        block = msp.doc.blocks.new(name)
        if drawn == "polyline":
            block.add_lwpolyline([(0, 0, 0), (0, unit, -math.tan(math.pi / 8)), (unit, 0, 0)], format="xyb")
        else:
            block.add_arc((0, 0), unit, 0, 90)
        if drawn in ("block", "stretched"):
            block.add_line((0, 0), (0, unit))
    scale = {
        "xscale": size / unit,
        "yscale": (0.9 if drawn == "stretched" else 1) * (-1 if mirrored else 1) * size / unit,
    }
    msp.add_blockref(name, hinge, dxfattribs={**layer, **scale, "rotation": turn})


def _add_double_door(msp, a, b, up, drawn):
    """Two leaves with their hinges at a and b, in one block or as two doors."""
    layout = msp.doc.blocks.new("DOUBLE") if drawn == "one block" else msp
    half = math.dist(a, b) / 2
    along = ((b[0] - a[0]) / (2 * half), (b[1] - a[1]) / (2 * half))
    for hinge, side in ((a, 1), (b, -1)):
        _add_door(layout, hinge, half, (side * along[0], side * along[1]), up, "lines" if layout is not msp else drawn)
    if layout is not msp:
        msp.add_blockref("DOUBLE", (0, 0), dxfattribs={"layer": "A-DOOR"})


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines"])
@pytest.mark.parametrize("opens", ["left", "right"])
@pytest.mark.parametrize(
    ("door", "window"),
    [
        (1700, 3300),  # far from everything
        (200, 3300),  # 5 cm of the partition are left between its door and the front wall
        (3000, 3300),  # the same at its other end
        (1700, 3060),  # 6 cm of the front wall between the partition and the window
        (1700, 3400),  # 25 cm of it between the window and the front door
        (1700, 3600),  # 5 cm
        (200, 3550),  # all of it at once
    ],
)
def test_short_pieces_of_wall_beside_doors_and_windows(settings, door, window, opens, drawn):
    """Two rooms, 6 x 4 m, with outer walls of 30 cm, a partition of 10 cm and doors that open in all ways. The piece
    left between two openings is often shorter than its wall is thick. It got lost, or its ends became a wall across
    the opening, and doors beside a corner hung on the wrong wall."""
    boxes = [(-150, -150, 6150, 150), (-150, 3850, 6150, 4150), (-150, -150, 150, 4150), (5850, -150, 6150, 4150)]
    openings = [(2900, door, 3000, door + 800), (window, -150, window + 1200, 150), (4850, -150, 5750, 150)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines([*boxes, (2900, 0, 3000, 4000)], openings):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    _add_door(msp, (2950, door), 800, (0, 1), (-1, 0) if opens == "left" else (1, 0), drawn)
    _add_door(msp, (4850, 0), 900, (1, 0), (0, 1), drawn)
    x0, y0, x1, y1 = openings[1]
    for a, b in (((x0, -60), (x1, -60)), ((x0, 60), (x1, 60)), ((x0, y0), (x0, y1)), ((x1, y0), (x1, y1))):
        msp.add_line(a, b, dxfattribs={"layer": "A-GLAZ"})

    walls = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.walls
    assert sorted(round(w.thickness, 2) for w in walls) == [0.1, 0.3, 0.3, 0.3, 0.3]
    # From the outer corner: the middle of every opening and its width
    want = [
        ("door", 3.1, door / 1000 + 0.55, 0.8),
        ("door", 5.45, 0.15, 0.9),
        ("window", window / 1000 + 0.75, 0.15, 1.2),
    ]
    for (kind, *place), (wanted, *at) in zip(sorted(_openings_at(walls)), want, strict=True):
        assert kind == wanted and place == pytest.approx(at, abs=0.06)


def _openings_at(walls):
    """Every door and window: (type, x and y of its middle, width)."""
    for w in walls:
        for o in w.openings:
            share = (o.offset + o.width / 2) / w.length
            yield o.type, *(w.start[k] + (w.end[k] - w.start[k]) * share for k in (0, 1)), o.width


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines"])
@pytest.mark.parametrize("along", ["left", "right"])  # the open leaf lies along this wall of the hallway
@pytest.mark.parametrize("doors", ["one", "double"])
def test_a_door_across_a_hallway_gets_a_wall_of_its_own(settings, doors, along, drawn):
    """Nothing but the door is drawn between the walls of the hallway, 1.2 m apart. It became a hole in one of them."""
    boxes = [(0, 0, 200, 4000), (6800, 0, 7000, 4000), (0, 0, 7000, 200), (0, 3800, 7000, 4000)]
    hallway = [(0, 1700, 7000, 1800), (0, 3000, 7000, 3100)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines([*boxes, *hallway], []):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    width, out = 1200 if doors == "one" else 600, (1, 0) if along == "left" else (-1, 0)
    if along == "left" or doors == "double":
        _add_door(msp, (3000, 1800), width, (0, 1), out, drawn)
    if along == "right" or doors == "double":
        _add_door(msp, (3000, 3000), width, (0, -1), out, drawn)

    walls = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.walls
    assert len(walls) == 7 and [w.thickness for w in walls if w.openings] == [0.1]
    [(kind, *place)] = _openings_at(walls)
    assert kind == "door" and place == pytest.approx((3.0, 2.4, 1.2), abs=0.06)
    assert [o.leaves for w in walls for o in w.openings] == [1 if doors == "one" else 2]


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines"])
@pytest.mark.parametrize("inner", [80, 150])
def test_a_door_in_a_thick_outer_wall_beside_an_inner_wall(settings, inner, drawn):
    """The open leaf lies along the inner wall, whose middle is closer to it than that of the outer wall."""
    boxes = [(-300, -300, 6300, 0), (-300, 4000, 6300, 4300), (-300, -300, 0, 4300), (6000, -300, 6300, 4300)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines([*boxes, (3000, 0, 3000 + inner, 4000)], [(3000 + inner, -300, 3900 + inner, 0)]):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    _add_door(msp, (3000 + inner, 0), 900, (1, 0), (0, 1), drawn)

    walls = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.walls
    [(kind, x, y, width)] = _openings_at(walls)
    assert (kind, x, y, width) == ("door", *(pytest.approx(v, abs=0.03) for v in (3.75 + inner / 1000, 0.15, 0.9)))


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines"])
@pytest.mark.parametrize("frame", [10, 60, 100])
def test_a_door_in_a_frame_between_a_thin_wall_and_a_thick_one(settings, frame, drawn):
    """The thin wall ends beside the frame, a few centimeters before the door, which is a bit beside its line, too. The
    open leaf lies along the thick wall, and the door became a hole in that."""
    boxes = [(0, 0, 200, 5000), (6000, 0, 6200, 5000), (0, 0, 6200, 200), (0, 4800, 6200, 5000)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines([*boxes, (200, 2500, 5210 - frame, 2600)], []):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    _add_door(msp, (5960, 2450), 750, (-1, 0), (0, -1), drawn)

    walls = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.walls
    [thin] = [w for w in walls if w.openings]
    assert len(walls) == 5 and thin.thickness == 0.1
    [(kind, *place)] = _openings_at(walls)
    assert kind == "door" and place == pytest.approx((5.585, 2.55, 0.75), abs=0.06)
    assert max(thin.start[0], thin.end[0]) == pytest.approx(6.1, abs=0.01)  # no slit beside the door


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines"])
@pytest.mark.parametrize("wide", [1200, 2400, 3800])
def test_a_wide_opening_between_two_rooms_stays_open(settings, wide, drawn):
    """A door around the corner opens into it, along the wall that isn't there. The opening was walled up."""
    boxes = [(0, 0, 200, 6000), (7800, 0, 8000, 6000), (0, 0, 8000, 200), (0, 5800, 8000, 6000)]
    inner = [(200, 3000, 7800, 3100), (3000, 3000, 3100, 5800)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines([*boxes, *inner], [(3100, 3000, 3100 + wide, 3100), (3000, 3150, 3100, 3950)]):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    _add_door(msp, (3050, 3150), 800, (0, 1), (1, 0), drawn)

    walls = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.walls
    in_line = sorted(sorted((w.start[0], w.end[0])) for w in walls if w.start[1] == w.end[1] == pytest.approx(3.05))
    assert len(walls) == 7 and [x for ends in in_line for x in ends] == pytest.approx(
        [0.1, 3.05, 3.1 + wide / 1000, 7.9], abs=0.06
    )
    [(kind, *place)] = _openings_at(walls)
    assert kind == "door" and place == pytest.approx((3.05, 3.55, 0.8), abs=0.06)


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines"])
def test_a_doorway_that_is_wider_than_its_door(settings, drawn):
    """The door doesn't fill it, with a side panel or a wide frame that no layer for doors has."""
    boxes = [(0, 0, 200, 4000), (5800, 0, 6000, 4000), (0, 0, 6000, 200), (0, 3800, 6000, 4000)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines([*boxes, (3000, 200, 3100, 3800)], [(3000, 1500, 3100, 2900)]):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    _add_door(msp, (3050, 1600), 800, (0, 1), (1, 0), drawn)

    walls = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.walls
    [(kind, *place)] = _openings_at(walls)
    assert len(walls) == 5 and kind == "door" and place == pytest.approx((3.05, 2.0, 0.8), abs=0.06)


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines"])
@pytest.mark.parametrize("opens", [(-1, 0), (1, 0)])
@pytest.mark.parametrize("hinge", ["low", "high"])
@pytest.mark.parametrize("at", [200, 1700, 3000])  # beside a corner, in the middle of the wall, beside the other corner
def test_a_door_opens_as_it_is_drawn(settings, at, hinge, opens, drawn):
    """Every door had its hinge at the side of its doorway that is closer to a corner, wherever it was drawn."""
    boxes = [(0, 0, 200, 4000), (5800, 0, 6000, 4000), (0, 0, 6000, 200), (0, 3800, 6000, 4000)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines([*boxes, (2900, 0, 3000, 4000)], [(2900, at, 3000, at + 800)]):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    at_hinge, along = (at, 1) if hinge == "low" else (at + 800, -1)
    _add_door(msp, (2950, at_hinge), 800, (0, along), opens, drawn)

    [door] = build_scene(parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building).openings
    angle = door.leaf.rotation_y + door.leaf.swing
    assert (door.leaf.hinge[0], door.leaf.hinge[2]) == pytest.approx((2.95, at_hinge / 1000), abs=0.06)
    assert (math.cos(angle), -math.sin(angle)) == pytest.approx(opens, abs=0.05)


@pytest.mark.parametrize("drawn", ["one block", "block", "polyline", "stretched", "lines"])
@pytest.mark.parametrize("opens", [(-1, 0), (1, 0)])
@pytest.mark.parametrize("at", [200, 1200, 2200])  # beside a corner, in the middle of the wall, beside the other corner
def test_a_double_door_has_both_leaves(settings, at, opens, drawn):
    """In 3D, it was a hole in the wall. Two doors that make one could hang on the wall around the corner, too."""
    boxes = [(0, 0, 200, 4000), (5800, 0, 6000, 4000), (0, 0, 6000, 200), (0, 3800, 6000, 4000)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines([*boxes, (2900, 0, 3000, 4000)], [(2900, at, 3000, at + 1600)]):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    _add_double_door(msp, (2950, at), (2950, at + 1600), opens, drawn)

    building = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building
    assert len(building.walls) == 5
    [door] = build_scene(building).openings
    leaves = sorted((door.leaf, door.second_leaf), key=lambda leaf: leaf.hinge[2])
    for leaf, y in zip(leaves, (at, at + 1600), strict=True):
        angle = leaf.rotation_y + leaf.swing
        assert (leaf.hinge[0], leaf.hinge[2], leaf.size[0]) == pytest.approx((2.95, y / 1000, 0.8), abs=0.06)
        assert (math.cos(angle), -math.sin(angle)) == pytest.approx(opens, abs=0.05)


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines", "arc"])
@pytest.mark.parametrize(
    ("doors", "gaps"),
    [
        # into two rooms with a thin wall between them, where the doors meet
        ([((1950, 2950), (1, 0), (0, 1)), ((3650, 2950), (-1, 0), (0, 1))], [(1950, 2750), (2850, 3650)]),
        # the same with their hinges at that wall
        ([((2750, 2950), (-1, 0), (0, 1)), ((2850, 2950), (1, 0), (0, 1))], [(1950, 2750), (2850, 3650)]),
        # beside each other, one in and one out
        ([((1950, 2950), (1, 0), (0, 1)), ((3550, 2950), (-1, 0), (0, -1))], [(1950, 3550)]),
    ],
)
def test_two_doors_beside_each_other_are_no_double_door(settings, doors, gaps, drawn):
    boxes = [(0, 0, 200, 6000), (5800, 0, 6000, 6000), (0, 0, 6000, 200), (0, 5800, 6000, 6000), (0, 2900, 6000, 3000)]
    if len(gaps) == 2:
        boxes.append((2750, 2900, 2850, 6000))
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    for a, b in _wall_lines(boxes, [(x0, 2900, x1, 3000) for x0, x1 in gaps]):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    for hinge, along, up in doors:
        _add_door(msp, hinge, 800, along, up, drawn)

    walls = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.walls
    assert [(kind, round(width, 1)) for kind, _, _, width in _openings_at(walls)] == [("door", 0.8)] * 2
    assert {o.leaves for w in walls for o in w.openings} == {1}


@pytest.mark.parametrize("drawn", ["block", "polyline", "stretched", "lines", "arc"])
def test_two_doors_across_a_hallway_are_no_double_door(settings, drawn):
    """Their open leaves meet in the middle of the hallway, as closed ones do."""
    boxes = [(0, 0, 200, 6000), (5800, 0, 6000, 6000), (0, 0, 6000, 200), (0, 5800, 6000, 6000)]
    hallway = [(0, 2100, 6000, 2200), (0, 3800, 6000, 3900)]
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    msp = doc.modelspace()
    gaps = [(2500, 2100, 3300, 2200), (2500, 3800, 3300, 3900)]
    for a, b in _wall_lines([*boxes, *hallway], gaps):
        msp.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    _add_door(msp, (2500, 2200), 800, (1, 0), (0, 1), drawn)
    _add_door(msp, (2500, 3800), 800, (1, 0), (0, -1), drawn)

    walls = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.walls
    want = [("door", 2.9, 2.15, 0.8), ("door", 2.9, 3.85, 0.8)]
    for (kind, *place), (wanted, *at) in zip(sorted(_openings_at(walls)), want, strict=True):
        assert kind == wanted and place == pytest.approx(at, abs=0.06)
    assert {o.leaves for w in walls for o in w.openings} == {1}


# --- Drawings as offices make them: layer standards, tags, bound drawings ---------------------------------------


def _office_plan(wall="A-WALL", partition="A-WALL", door="A-DOOR", window="A-GLAZ"):
    """A flat of 10 x 8 m with three rooms, walls as two lines and blocks whose names say nothing, so that only the
    layers do. 6 walls, 3 doors of 0.9 m, 2 windows of 1.2 m; no texts."""
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Millimeters
    leaf = doc.blocks.new("D900")
    leaf.add_line((0, 0), (0, 900))
    leaf.add_arc((0, 0), 900, 0, 90)
    pane = doc.blocks.new("X1200")
    for y in (-60, 0, 60):
        pane.add_line((0, y), (1200, y))
    msp = doc.modelspace()

    def two_lines(a, b, thickness, layer):
        along_x = a[1] == b[1]
        for side in (-thickness / 2, thickness / 2):
            dx, dy = (0, side) if along_x else (side, 0)
            msp.add_line((a[0] + dx, a[1] + dy), (b[0] + dx, b[1] + dy), dxfattribs={"layer": layer})

    for a, b in (
        ((0, 0), (1500, 0)), ((2700, 0), (7400, 0)), ((8600, 0), (10000, 0)), ((10000, 0), (10000, 8000)),
        ((10000, 8000), (0, 8000)), ((0, 8000), (0, 1900)), ((0, 1000), (0, 0)),
    ):  # fmt: skip
        two_lines(a, b, 250, wall)
    for a, b in (
        ((6000, 0), (6000, 2500)), ((6000, 3400), (6000, 5000)), ((6000, 5900), (6000, 8000)),
        ((6000, 4000), (10000, 4000)),
    ):  # fmt: skip
        two_lines(a, b, 120, partition)
    for at in ((0, 1000), (6000, 2500), (6000, 5000)):
        msp.add_blockref("D900", at, dxfattribs={"layer": door, "rotation": 90})
    for at in ((1500, 0), (7400, 0)):
        msp.add_blockref("X1200", at, dxfattribs={"layer": window})
    return doc


def _found(result):
    openings = sorted((o.type, round(o.width, 2)) for w in result.building.walls for o in w.openings)
    return len(result.building.walls), openings


OFFICE_PLAN = (6, [("door", 0.9)] * 3 + [("window", 1.2)] * 2)


@pytest.mark.parametrize(
    "layers",
    [
        ("A-WALL-EXTR", "A-WALL-INTR", "A-DOOR", "A-GLAZ"),
        ("Walls Exterior", "Walls Interior", "Doors", "Windows"),
        ("EXTERIOR WALLS", "INTERIOR WALLS", "DOORS & WINDOWS", "DOORS & WINDOWS"),
        ("S-WALL", "I-WALL", "DOORS-WINDOWS", "DOORS-WINDOWS"),
        ("PAREDES", "TABIQUES", "PUERTAS", "VENTANAS"),
        ("ARQ-MUROS", "ARQ-MUROS", "PUERTAS Y VENTANAS", "PUERTAS Y VENTANAS"),
        ("PLAN$0$A-WALL", "PLAN$0$A-WALL", "PLAN$0$A-DOOR", "PLAN$0$A-GLAZ"),  # a drawing bound into this one
        ("MURI", "TRAMEZZI", "PORTE", "FINESTRE"),
        ("MURATURA - walls", "MURATURA - walls", "PORTE - doors", "VETRATE - windows"),
        ("MURI PORTANTI", "MURI", "SERRAMENTI", "SERRAMENTI"),
        ("MURS EXTERIEURS", "CLOISONS", "PORTES", "FENÊTRES"),
        ("MURS PORTEURS", "MURS", "MENUISERIES", "MENUISERIES"),
        ("AUSSENWÄNDE", "INNENWÄNDE", "TÜREN", "FENSTER"),
        ("MAUERWERK", "WAND", "TUEREN", "FENSTER"),
        ("ALVENARIA", "ALVENARIA", "PORTAS", "JANELAS"),
        ("PAREDES", "PAREDES", "ESQUADRIAS", "ESQUADRIAS"),
        ("PARETS", "ENVANS", "PORTES", "FINESTRES"),
    ],
)
def test_layers_named_as_offices_do(settings, layers):
    doc = _office_plan(*layers)
    msp = doc.modelspace()
    for k in range(8):  # steps, which would pass for thin walls if the wall layers weren't known
        msp.add_line((1000 + 280 * k, 6500), (1000 + 280 * k, 7600), dxfattribs={"layer": "STAIRS"})
    msp.add_line((0, -800), (10000, -800), dxfattribs={"layer": "DIMENSIONS"})
    result = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)
    assert _found(result) == OFFICE_PLAN
    assert not any("named after walls" in w for w in result.warnings)


@pytest.mark.parametrize("layer", ["MURO-PROY", "MUROS PROYECCION", "A-WALL-HEAD", "WALLS ABOVE", "MURI PROIEZIONE"])
def test_a_doorway_without_a_door_is_open(settings, layer):
    """Drawings that show the wall above every opening do so there, too. Its lines became a wall that closed it."""
    doc = _office_plan()
    msp = doc.modelspace()
    for x, y0, y1, half in ((0, 1000, 1900, 125), (6000, 2500, 3400, 60), (6000, 5000, 5900, 60)):
        for side in (x - half, x + half):
            msp.add_line((side, y0), (side, y1), dxfattribs={"layer": layer})
    [door] = [e for e in msp.query("INSERT") if tuple(e.dxf.insert)[:2] == (6000, 5000)]
    msp.delete_entity(door)
    result = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)
    assert _found(result) == OFFICE_PLAN
    doors = [o for o in build_scene(result.building).openings if o.type == "door"]
    assert [(round(o.position[2], 1), o.width) for o in doors if o.leaf is None] == [(5.6, 0.9)]


@pytest.mark.parametrize("layer", ["MURO PROY", "WALLS PROJECT", "MUROS PROYECTO"])
def test_walls_that_are_to_be_built_are_no_doorways(settings, layer):
    """Such a layer can hold walls, too: those that are new."""
    result = parse_dxf(_dxf_bytes(_office_plan(partition=layer)), ParseOptions(), settings)
    assert _found(result) == OFFICE_PLAN


@pytest.mark.parametrize("distance", [250, 500, 700])
@pytest.mark.parametrize(
    ("names", "layers"),
    [
        (("T1", "T2", "T3"), ("A-DOOR-IDEN", "A-GLAZ-IDEN", "A-WALL-IDEN")),  # as Revit exports them
        (("DOOR TAG", "WINDOW TAG", "WALL TAG"), ("0", "0", "0")),
        (("Aec7_Door_Tag", "WIN-NO", "WALLTAG"), ("A-DOOR", "A-GLAZ", "A-WALL")),
    ],
)
def test_the_numbers_of_doors_and_windows_are_no_openings(settings, names, layers, distance):
    """A circle or hexagon with a number beside every door, window and wall. They became more windows, wider doors
    and six short walls."""
    doc = _office_plan()
    msp = doc.modelspace()
    for name, corners in zip(names, (24, 6, 6), strict=True):
        ring = [
            (225 * math.cos(math.tau * i / corners), 225 * math.sin(math.tau * i / corners)) for i in range(corners)
        ]
        block = doc.blocks.new(name)
        block.add_lwpolyline(ring, close=True)
        block.add_text("101", height=150)
    for x, y in ((0, 2050), (6000, 3550), (6000, 6050)):
        msp.add_blockref(names[0], (x + distance, y), dxfattribs={"layer": layers[0]})
    for x in (3000, 8900):
        msp.add_blockref(names[1], (x, distance), dxfattribs={"layer": layers[1]})
    msp.add_blockref(names[2], (3000, 4000), dxfattribs={"layer": layers[2]})
    for k in range(5):  # hatching drawn line by line
        msp.add_line((3500 + 40 * k, -125), (3750 + 40 * k, 125), dxfattribs={"layer": "A-WALL-PATT"})
    result = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)
    assert _found(result) == OFFICE_PLAN
    assert result.building.furniture == [] and result.building.rooms == []


def test_a_layer_given_by_its_full_name_counts_whatever_it_is_called(settings):
    doc = _office_plan(wall="WALL HATCH", partition="WALL HATCH")
    chosen = ParseOptions(wall_layers=["WALL HATCH"])
    assert _found(parse_dxf(_dxf_bytes(doc), chosen, settings)) == OFFICE_PLAN


@pytest.mark.parametrize("layer", ["PORTATA SOLAIO", "TESTI MURI", "QUOTE PORTE", "COTES MURS", "BEMASSUNG WÄNDE"])
def test_what_is_written_about_walls_is_no_wall(settings, layer):
    doc = _office_plan()
    doc.modelspace().add_line((1000, 6000), (5000, 6000), dxfattribs={"layer": layer})
    assert _found(parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)) == OFFICE_PLAN


@pytest.mark.parametrize(
    ("block", "arc", "doors"),
    [
        ("Porta 80", True, 4), ("PORTA_80", True, 4), ("Zimmertür", False, 4), ("Porte 83", False, 4),
        ("D800", True, 4), ("DR-36", True, 4), ("D800", False, 3), ("D7 LAMP", True, 3),
        ("PORTA ROLLOS", False, 3), ("Porte-serviettes", False, 3), ("PORTEMANTEAU", False, 3), ("STÜRZE", False, 3),
        ("WC DOOR", True, 4), ("PORTE_WC", True, 4), ("CLOSET DOOR 48", False, 4), ("Porte placard", False, 4),
        ("Küchentür", False, 4), ("BATH DOOR", False, 4), ("WARDROBE DOOR", False, 3), ("SHOWER DOOR", False, 3),
        ("DOORMAT", False, 3),
    ],
)  # fmt: skip
def test_blocks_named_after_doors(settings, block, arc, doors):
    """A "porta" is a door, but a "porta rollos" holds toilet paper. A door may be named after the room behind it."""
    doc = _office_plan()
    shape = doc.blocks.new(block)
    shape.add_line((0, 0), (0, 800))
    if arc:
        shape.add_arc((0, 0), 800, 0, 90)
    doc.modelspace().add_blockref(block, (8000, 4000), dxfattribs={"layer": "0", "rotation": 90})
    _, openings = _found(parse_dxf(_dxf_bytes(doc), ParseOptions(), settings))
    assert sum(kind == "door" for kind, _ in openings) == doors


@pytest.mark.parametrize(
    "names",
    [
        ("SOGGIORNO", "CAMERA 1", "BAGNO"), ("SÉJOUR", "CHAMBRE 1", "SDB"), ("WOHNZIMMER", "SCHLAFZIMMER", "BAD"),
        ("SALA", "QUARTO 1", "BANHEIRO"), ("SALA D'ESTAR", "HABITACIÓ 1", "BANY"), ("客厅", "卧室", "卫生间"),
    ],
)  # fmt: skip
def test_rooms_with_names_in_other_languages(settings, names):
    """On a layer for all kinds of text, where only what names a room becomes one."""
    doc = _office_plan()
    for name, at in zip(names, ((3000, 4000), (8000, 2000), (8000, 6000)), strict=True):
        doc.modelspace().add_text(name, height=200, dxfattribs={"layer": "TEXT", "insert": at})
    doc.modelspace().add_text("SCALA 1:50", height=200, dxfattribs={"layer": "TEXT", "insert": (3000, 1000)})
    rooms = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.rooms
    assert [room.name for room in rooms] == list(names)


ROOMS = {"LIVING ROOM": (3000, 4000), "BEDROOM": (8000, 2000), "FOYER": (8000, 6000)}


@pytest.mark.parametrize("layer", ["A-AREA-IDEN", "A-FLOR-IDEN", "ROOM NAMES", "0"])
@pytest.mark.parametrize(
    ("block", "name_tag"), [("ROOM TAG", "ROOM_NAME"), ("RMTAG", "NAME"), ("Aec_Room_Tag", "ROOMOBJECTS:NAME")]
)
def test_rooms_are_named_by_their_tags(settings, layer, block, name_tag):
    """The name is one of the tag's attributes. Rooms were called "Room 1", with the tag's frame as their outline."""
    doc = _office_plan()
    tag = doc.blocks.new(block)
    tag.add_lwpolyline([(-600, -250), (600, -250), (600, 250), (-600, 250)], close=True)
    for y, attribute in enumerate(("FINISH", "ROOM_NO", name_tag, "AREA")):
        tag.add_attdef(attribute, (0, 100 * y), dxfattribs={"height": 90})
    for number, (name, at) in enumerate(ROOMS.items()):
        insert = doc.modelspace().add_blockref(block, at, dxfattribs={"layer": layer})
        insert.add_auto_attribs({"FINISH": "CARPET", "ROOM_NO": f"10{number}", name_tag: name, "AREA": "250 SQ FT"})
    rooms = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.rooms
    assert {r.name: tuple(round(v * 1000 - 125, -3) for v in r.label_position) for r in rooms} == ROOMS
    assert all(not r.polygon for r in rooms)


def test_room_tags_with_plain_text(settings):
    """As Revit exports them: name, number and area under each other in the block."""
    doc = _office_plan()
    for number, (name, at) in enumerate(ROOMS.items()):
        block = doc.blocks.new(f"Room Tag - Room Tag With Area-3105{number}-Level 1")
        block.add_mtext(f"{name}\\P10{number}\\P250 SF", dxfattribs={"insert": (0, 0), "char_height": 150})
        doc.modelspace().add_blockref(block.name, at, dxfattribs={"layer": "A-AREA-IDEN"})
    rooms = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.rooms
    assert [r.name for r in rooms] == list(ROOMS)


def test_a_plan_in_a_block_with_a_name_attribute_is_still_read(settings):
    """Only a tag is nothing but its text."""
    doc = _office_plan()
    sheet = doc.blocks.new("SHEET1")
    for entity in list(doc.modelspace()):
        doc.modelspace().move_to_layout(entity, sheet)
    sheet.add_attdef("SHEET_NAME", (500, 500))
    doc.modelspace().add_blockref("SHEET1", (0, 0)).add_auto_attribs({"SHEET_NAME": "OFFICE"})
    result = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)
    assert _found(result) == OFFICE_PLAN
    assert [r.name for r in result.building.rooms] == ["OFFICE"]


@pytest.mark.parametrize(
    ("text", "name"),
    [
        ("BEDROOM 2\n12'-0\" x 11'-6\"\n9'-0\" CLG.", "BEDROOM 2"),
        ("MASTER\nBEDROOM", "MASTER BEDROOM"),
        ("FAMILY ROOM\n(CATHEDRAL CEILING)\n320 SQ. FT.", "FAMILY ROOM"),
        ("Dormitorio\n3.5m x 4.2m\nSup. 14,7 m2", "Dormitorio"),
        ("WC", "WC"),  # two letters, and a room all the same
        ("W.C.\n1.2mx0.9m", "W.C."),
        ("ALL PARTITIONS SHALL BE 5/8 GYP.", None),  # a "hall" only in "shall"
        ("PROVIDE A 2 HOUR FIRE RATED WALL AT GARAGE", None),
        ("12'-0\" x 11'-6\"", None),
    ],
)
def test_only_names_become_rooms(settings, text, name):
    """On a layer that says nothing, as most texts are."""
    doc = _office_plan()
    doc.modelspace().add_mtext(
        text.replace("\n", "\\P"), dxfattribs={"insert": (2000, 4000), "char_height": 200, "layer": "NOTES"}
    )
    rooms = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings).building.rooms
    assert [r.name for r in rooms] == ([name] if name else [])


@pytest.mark.parametrize(
    "block",
    ["INDOOR UNIT", "AC_OUTDOOR_UNIT", "SOPORTE TV", "IMPORTED_1", "VENTILADOR", "VENTILACION", "PARKING",
     "CAMARA CCTV", "TABLERO ELECTRICO", "PROFILE HEA200", "PORTABLE_HEATER"],
)  # fmt: skip
def test_words_that_only_contain_a_door_or_a_bed(settings, block):
    """The outdoor unit of an air conditioner cut a doorway into the wall it hangs on."""
    doc = _office_plan()
    doc.blocks.new(block).add_lwpolyline([(0, 0), (900, 0), (900, 250), (0, 250)], close=True)
    doc.modelspace().add_blockref(block, (3500, 7600))
    result = parse_dxf(_dxf_bytes(doc), ParseOptions(), settings)
    assert _found(result) == OFFICE_PLAN and result.building.furniture == []


@pytest.mark.parametrize("block", ["MAINDOOR", "SLIDING_DOOR_36", "PLAN$0$DOOR-36", "PORTE 90", "PUERTA80"])
def test_doors_by_their_block_name(settings, block):
    doc = _office_plan()
    doc.blocks.new(block).add_lwpolyline([(0, 0), (900, 0), (900, 50), (0, 50)], close=True)
    doc.modelspace().add_blockref(block, (3500, 7975))
    walls, openings = _found(parse_dxf(_dxf_bytes(doc), ParseOptions(), settings))
    assert (walls, openings) == (6, [("door", 0.9)] * 4 + [("window", 1.2)] * 2)
