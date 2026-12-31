"""Rooms' names as they are written on a drawing (services/room_labels.py), and what else a mirrored block may turn."""

import io
import math

import ezdxf
import pytest
from ezdxf.enums import InsertUnits, TextEntityAlignment
from ezdxf.math import Matrix44

from app.schemas.parse import ParseOptions
from app.services.drawing_reader import describe_geometry
from app.services.dxf_parser import parse_dxf
from app.services.room_labels import labels

WALLS, TEXT = {"layer": "A-WALL"}, {"layer": "TEXT"}


def _drawing(*boxes):
    """Walls as two lines around boxes (x0, y0, x1, y1), in meters."""
    doc = ezdxf.new("R2010")
    doc.units = InsertUnits.Meters
    for x0, y0, x1, y1 in boxes:
        corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        doc.modelspace().add_lwpolyline(corners, close=True, dxfattribs=WALLS)
    return doc, doc.modelspace()


def _flat():
    """Three rooms in a row, 8 x 4 m: a bathroom of 1.2 m between two rooms of 3 m."""
    return _drawing((0, 0, 8, 4), (0.3, 0.3, 3.3, 3.7), (3.4, 0.3, 4.6, 3.7), (4.7, 0.3, 7.7, 3.7))


def _rooms(doc, settings):
    stream = io.StringIO()
    doc.write(stream)
    rooms = parse_dxf(stream.getvalue().encode(), ParseOptions(), settings).building.rooms
    return {room.name: room.label_position for room in rooms}


def _write(msp, text, at, height=0.2, **more):
    return msp.add_text(text, height=height, dxfattribs={**TEXT, **more}).set_placement(at)


@pytest.mark.parametrize("kind", ["text", "mtext", "attribute"])
@pytest.mark.parametrize("turn", [0, 90, 30])
def test_rooms_keep_their_names_in_a_mirrored_block(settings, kind, turn):
    """As every other flat of a building is. All names were on the other side of the drawing, and so were left out."""
    doc, msp = _flat()
    flat = doc.blocks.new("FLAT")
    for entity in list(msp):
        msp.move_to_layout(entity, flat)
    tag = doc.blocks.new("ROOMTAG")
    tag.add_attdef("NAME", (0, 0), dxfattribs={"height": 0.2})
    names = {"LIVING ROOM": (0.8, 2.0), "WC": (3.8, 2.0), "BEDROOM": (5.5, 2.0)}
    for name, at in names.items():
        if kind == "text":
            _write(flat, name, at)
        elif kind == "mtext":
            flat.add_mtext(name, dxfattribs={**TEXT, "insert": at, "char_height": 0.2, "attachment_point": 7})
        else:
            flat.add_blockref("ROOMTAG", at, dxfattribs=TEXT).add_auto_attribs({"NAME": name})
    msp.add_blockref("FLAT", (0, 0), dxfattribs={"xscale": -1, "rotation": turn})
    rooms = _rooms(doc, settings)

    c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))
    corners = [(-x * c - y * s, -x * s + y * c) for x, y in ((0, 0), (8, 0), (8, 4), (0, 4))]
    left, low = min(x for x, _ in corners), min(y for _, y in corners)
    assert list(rooms) == list(names)
    for name, (x0, x1) in {"LIVING ROOM": (0.3, 3.3), "WC": (3.4, 4.6), "BEDROOM": (4.7, 7.7)}.items():
        x, y = rooms[name][0] + left, rooms[name][1] + low
        assert x0 < -(x * c + y * s) < x1 and 0.3 < y * c - x * s < 3.7


@pytest.mark.parametrize("mirrored", [False, True])
@pytest.mark.parametrize("turn", [0, 90])
@pytest.mark.parametrize("alignment", [a for a in TextEntityAlignment if a.name not in ("FIT", "ALIGNED")])
def test_the_middle_of_a_text_does_not_depend_on_how_it_is_aligned(alignment, turn, mirrored):
    """The same box around the same words, with the point where they are put in at any side or corner of it."""
    _, msp = _drawing()
    width, height = 7 * 0.8 * 0.2, 0.2
    vertical, _, side = alignment.name.rpartition("_")
    across = {"LEFT": 0, "RIGHT": width}.get(side, width / 2)
    up = {"TOP": height, "MIDDLE": height / 2}.get(vertical or side, 0)
    c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))
    at = (10 + across * c - up * s, 5 + across * s + up * c)
    text = msp.add_text("KITCHEN", height=height, rotation=turn).set_placement(at, align=alignment)
    if alignment != TextEntityAlignment.LEFT:
        text.dxf.insert = (0, 0)  # says nothing then: a program may write anything
    if mirrored:
        text.transform(Matrix44.scale(-1, 1, 1))
    (label,) = labels([(text, False)])
    want = (10 + width / 2 * c - height / 2 * s, 5 + width / 2 * s + height / 2 * c)
    assert label.middle == pytest.approx((-want[0] if mirrored else want[0], want[1]), abs=1e-6)


@pytest.mark.parametrize("point", range(1, 10))
def test_the_middle_of_a_text_with_lines(point):
    _, msp = _drawing()
    row, column = divmod(point - 1, 3)
    at = (10 + column * 0.56, 5 - row * 0.2 * (1 + 5 / 3) / 2)
    text = msp.add_mtext("KITCHEN\\P12 m2", dxfattribs={"insert": at, "char_height": 0.2, "attachment_point": point})
    (label,) = labels([(text, False)])
    assert label.middle == pytest.approx((10.56, 5 - 0.2 * (1 + 5 / 3) / 2), abs=1e-6)


def test_a_name_that_is_wider_than_its_room(settings):
    """It is written across the room, and begins in the next one. That one had two names, and the bathroom none."""
    doc, msp = _flat()
    _write(msp, "BATHROOM", (3.28, 2.0), 0.23)
    _write(msp, "BEDROOM", (0.8, 1.0))
    rooms = _rooms(doc, settings)
    assert 3.4 < rooms["BATHROOM"][0] < 4.6 and 0.3 < rooms["BEDROOM"][0] < 3.3


def test_a_name_that_begins_in_its_room_and_ends_in_a_wall(settings):
    """Its middle is in the wall then, and where it begins is not."""
    doc, msp = _flat()
    _write(msp, "LIVING", (2.87, 2.0))
    assert _rooms(doc, settings)["LIVING"] == pytest.approx((2.87, 2.0), abs=0.01)


@pytest.mark.parametrize(
    ("lines", "names"),
    [
        (["LIVING", "ROOM"], ["LIVING ROOM"]),
        (["MASTER", "BEDROOM", "2"], ["MASTER BEDROOM 2"]),
        (["CUARTO DE", "BAÑO"], ["CUARTO DE BAÑO"]),
        (["SALLE À", "MANGER"], ["SALLE À MANGER"]),
        (["STANZA DA", "LETTO"], ["STANZA DA LETTO"]),
        (["BAGNO", "DI SERVIZIO"], ["BAGNO DI SERVIZIO"]),
        (["LIVING /", "DINING"], ["LIVING / DINING"]),
        (["DINING ROOM", "12'-0\" x 14'-0\""], ["DINING ROOM"]),
        (["KITCHEN", "TILE FLOOR"], ["KITCHEN"]),
        (["OFFICE", "101"], ["OFFICE"]),
        (["LIVING", "KITCHEN", "BATH", "HALL"], ["LIVING", "KITCHEN", "BATH", "HALL"]),  # a list
    ],
)
def test_a_name_in_two_lines(settings, lines, names):
    """Each line is a text of its own on most drawings, and "LIVING" and "ROOM" became two rooms."""
    doc, msp = _flat()
    for k, line in enumerate(lines):
        _write(msp, line, (0.8, 2.5 - k * 0.33))
    assert list(_rooms(doc, settings)) == names


def test_two_small_rooms_with_names_under_each_other(settings):
    doc, msp = _drawing((0, 0, 4, 4), (0.2, 0.2, 3.8, 1.9), (0.2, 2.0, 3.8, 3.8))
    _write(msp, "HALL", (1.5, 2.05))
    _write(msp, "BATH", (1.5, 1.65))
    assert list(_rooms(doc, settings)) == ["HALL", "BATH"]


def test_a_digit_below_a_name_in_one_text(settings):
    doc, msp = _flat()
    msp.add_mtext("BEDROOM\\P2\\P12.5 m2", dxfattribs={**TEXT, "insert": (0.8, 2.5), "char_height": 0.2})
    assert list(_rooms(doc, settings)) == ["BEDROOM 2"]


def test_mirrored_entities_are_described_where_they_are():
    """The AI reads this. Some programs mirror by turning an entity to its back: its points are from behind then."""
    doc, msp = _drawing()
    doc.blocks.new("CHAIR").add_line((0, 0), (0.5, 0))
    entities = [
        msp.add_circle((3, 1), 0.5),
        msp.add_arc((3, 1), 0.5, 0, 90),
        _write(msp, "HALL", (3, 1)),
        msp.add_blockref("CHAIR", (3, 1)),
    ]
    plain = [describe_geometry(e) for e in entities]
    for entity in entities:
        entity.dxf.extrusion = (0, 0, -1)
    mirrored = [describe_geometry(e) for e in entities]
    for before, now, key in zip(plain, mirrored, ("center", "center", "position", "insert"), strict=True):
        assert before[key] == [3, 1] and now[key] == [-3, 1]
    assert (mirrored[1]["startAngle"], mirrored[1]["endAngle"]) == (90, 180)


@pytest.mark.parametrize("back", [False, True])
def test_furniture_that_is_mirrored_and_turned(settings, back):
    """A block seen from its back turns the other way round."""
    doc, msp = _drawing((0, 0, 8, 8), (0.3, 0.3, 7.7, 7.7))
    doc.blocks.new("BED").add_lwpolyline([(0, 0), (1.6, 0), (1.6, 2), (0, 2)], close=True)
    bed = msp.add_blockref("BED", (4, 3), dxfattribs={"layer": "A-FURN", "rotation": 30})
    if back:
        bed.dxf.insert, bed.dxf.extrusion = (-4, 3), (0, 0, -1)
    stream = io.StringIO()
    doc.write(stream)
    (item,) = parse_dxf(stream.getvalue().encode(), ParseOptions(), settings).building.furniture
    assert (item.width, item.depth) == pytest.approx((1.6, 2.0), abs=0.05)
    angle = math.degrees(math.atan2(item.facing[1], item.facing[0])) % 180
    assert angle == pytest.approx(60 if back else 120, abs=0.1)


def test_rows_of_one_block(settings):
    """One reference to a block can stand for rows of it. Only the first desk was there, or one as large as all."""
    doc, msp = _drawing((0, 0, 12, 8), (0.3, 0.3, 11.7, 7.7))
    doc.blocks.new("DESK").add_lwpolyline([(0, 0), (1.4, 0), (1.4, 0.7), (0, 0.7)], close=True)
    grid = {"column_count": 3, "column_spacing": 3, "row_count": 2, "row_spacing": 3}
    msp.add_blockref("DESK", (1.5, 2), dxfattribs={"layer": "A-FURN", **grid})
    stream = io.StringIO()
    doc.write(stream)
    furniture = parse_dxf(stream.getvalue().encode(), ParseOptions(), settings).building.furniture
    places = sorted((round(f.position[0], 2), round(f.position[1], 2)) for f in furniture)
    assert places == [(x, y) for x in (2.2, 5.2, 8.2) for y in (2.35, 5.35)]
    assert {f.category for f in furniture} == {"desk"}


# --- Numbers --------------------------------------------------------------------------------


def _outlines(msp, layer="A-AREA"):
    """Of the three rooms of the flat."""
    for x0, x1 in ((0.3, 3.3), (3.4, 4.6), (4.7, 7.7)):
        corners = [(x0, 0.3), (x1, 0.3), (x1, 3.7), (x0, 3.7)]
        msp.add_lwpolyline(corners, close=True, dxfattribs={"layer": layer})


def test_rooms_with_a_number_only(settings):
    """As in most plans of offices and universities. They were "Room 1", "Room 2" and "Room 3"."""
    doc, msp = _flat()
    _outlines(msp)
    for text, at in {"101": (1.0, 2.0), "WC": (3.8, 2.5), "102": (3.8, 1.5), "h1009a": (5.5, 2.0)}.items():
        _write(msp, text, at, layer="RM_NUM")
    assert list(_rooms(doc, settings)) == ["Room 101", "WC", "Room H1009A"]


def test_numbers_that_are_no_names(settings):
    """On any other layer they are sizes, and nobody knows those that don't look like a number of a room."""
    doc, msp = _flat()
    _outlines(msp)
    _write(msp, "340", (1.0, 2.0))
    _write(msp, "12.5", (3.8, 2.0), layer="RM_NUM")
    _write(msp, "10200", (5.5, 2.0), layer="RM_NUM")
    assert list(_rooms(doc, settings)) == ["Room 1", "Room 2", "Room 3"]


def test_the_name_of_a_room_without_any_is_not_the_number_of_another(settings):
    doc, msp = _flat()
    _outlines(msp)
    _write(msp, "2", (5.5, 2.0), layer="RM_NUM")
    assert list(_rooms(doc, settings)) == ["Room 1", "Room 3", "Room 2"]


def test_only_some_of_the_rooms_have_an_outline(settings):
    doc, msp = _flat()
    msp.add_lwpolyline([(0.3, 0.3), (3.3, 0.3), (3.3, 3.7), (0.3, 3.7)], close=True, dxfattribs={"layer": "A-AREA"})
    for text, at in {"101": (1.0, 2.0), "102": (3.8, 2.0), "103": (5.5, 2.0)}.items():
        _write(msp, text, at, layer="RM_NUM")
    assert list(_rooms(doc, settings)) == ["Room 101", "Room 102", "Room 103"]


@pytest.mark.parametrize("plain", [False, True])
def test_tags_with_a_number_only(settings, plain):
    """What else is in the tag of a room is no number, and that of a door isn't about a room."""
    doc, msp = _flat()
    _outlines(msp)
    for name, at in {"ROOM_TAG": (1.0, 2.0), "SPACE TAG": (5.5, 2.0), "DOOR_TAG": (3.8, 2.0)}.items():
        tag = doc.blocks.new(name)
        tag.add_circle((0, 0), 0.3)
        if plain:
            tag.add_mtext(f"{name[:2]}101\\P250 SF", dxfattribs={"char_height": 0.1})
            msp.add_blockref(name, at)
            continue
        for y, attribute in enumerate(("FINISH", "AREA", "NUMBER")):
            tag.add_attdef(attribute, (0, 0.1 * y), dxfattribs={"height": 0.1})
        msp.add_blockref(name, at).add_auto_attribs({"FINISH": "CPT-1", "AREA": "250", "NUMBER": f"{name[:2]}101"})
    assert list(_rooms(doc, settings)) == ["Room RO101", "Room 2", "Room SP101"]


def test_numbers_without_outlines(settings):
    doc, msp = _flat()
    _write(msp, "101", (1.0, 2.0), layer="RM_NUM")
    _write(msp, "102", (5.5, 2.0), layer="RM_NUM")
    assert list(_rooms(doc, settings)) == ["Room 101", "Room 102"]
    _write(msp, "KITCHEN", (5.5, 2.4), layer="RM_NAME")  # when rooms have names, a number is only a second one
    assert list(_rooms(doc, settings)) == ["KITCHEN"]


@pytest.mark.parametrize(
    "text",
    [
        *("UP", "DN", "DN UP", "UP 14R", "DN. 12 RISERS", "RAMP UP --->", "OPEN", "OPEN ABOVE", "OPEN TO BELOW"),
        *("TO BELOW", "SCIENCE BUILDING FIRST FLOOR", "GROUND FLOOR PLAN", "Revised 05/13", "SCALE 1:50", "SCALE"),
        *("DATE: 5/13", "SHEET NO. 3", "DRAWN BY: XY", "PERIMETER 24.3", "Perímetro 12 m"),
    ],
)
def test_notes_on_the_layer_for_rooms(settings, text):
    """What is written on stairs, holes and the frame of the plan names no room."""
    doc, msp = _flat()
    _write(msp, text, (1.0, 2.0), layer="A-ROOM-IDEN")
    assert not _rooms(doc, settings)


@pytest.mark.parametrize(
    "text", ["OPEN OFFICE", "SECOND FLOOR HALL", "UPSTAIRS", "SHEET METAL SHOP", "RAMP", "DOWNLOADS"]
)
def test_names_that_begin_like_a_note(settings, text):
    doc, msp = _flat()
    _write(msp, text, (1.0, 2.0), layer="A-ROOM-IDEN")
    assert list(_rooms(doc, settings)) == [text]
