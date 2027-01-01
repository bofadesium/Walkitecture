"""What one sees of a CAD drawing, and what is left of it otherwise: layers that are off or frozen, and dynamic blocks
(ARCHITECTURE.md §4.4)."""

import io
import math

import ezdxf
import pytest
from ezdxf.enums import InsertUnits

from app.schemas.parse import ParseOptions
from app.services.drawing_reader import describe_drawing, read_dxf
from app.services.dxf_parser import parse_dxf
from app.services.layers import layer_patterns
from app.services.visible import block_name

# A house of 8 x 5 m with three rooms: what is solid of its walls (x0, y0, x1, y1), its doors (hinge, end of the closed
# door, end of the open one) and its window.
PIECES = [
    (0.0, 0.0, 1.0, 0.3),
    (1.9, 0.0, 8.0, 0.3),
    (0.0, 4.7, 5.0, 5.0),
    (6.5, 4.7, 8.0, 5.0),
    (0.0, 0.3, 0.3, 4.7),
    (7.7, 0.3, 8.0, 4.7),
    (3.95, 0.3, 4.05, 1.0),
    (3.95, 1.9, 4.05, 3.3),
    (3.95, 4.2, 4.05, 4.7),
    (4.05, 2.45, 7.7, 2.55),
]
DOORS = [
    ((1.0, 0.3), (1.9, 0.3), (1.0, 1.2)),
    ((4.05, 1.0), (4.05, 1.9), (4.95, 1.0)),
    ((4.05, 4.2), (4.05, 3.3), (4.95, 4.2)),
]
WINDOW = (5.0, 4.7, 6.5, 5.0)


def drawing(units=InsertUnits.Meters):
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = int(units)
    return doc, doc.modelspace()


def parse(doc, settings, **options):
    stream = io.StringIO()
    doc.write(stream)
    return parse_dxf(stream.getvalue().encode(), ParseOptions(**options), settings)


def draw_walls(layout, layer="A-WALL", k=1.0, pieces=PIECES):
    """`k`: units of the drawing in a meter."""
    for x0, y0, x1, y1 in pieces:
        corners = [(x0 * k, y0 * k), (x1 * k, y0 * k), (x1 * k, y1 * k), (x0 * k, y1 * k)]
        layout.add_lwpolyline(corners, close=True, dxfattribs={"layer": layer})


def draw_window(layout, layer="A-GLAZ", k=1.0):
    x0, y0, x1, y1 = (v * k for v in WINDOW)
    for y in (y0, (y0 + y1) / 2, y1):
        layout.add_line((x0, y), (x1, y), dxfattribs={"layer": layer})


def draw_door(layout, door, layer="A-DOOR", k=1.0, invisible=0):
    """The open leaf and the arc that its end swings along."""
    hinge, closed, leaf = ((x * k, y * k) for x, y in door)
    angles = [math.degrees(math.atan2(y - hinge[1], x - hinge[0])) % 360 for x, y in (closed, leaf)]
    if (angles[1] - angles[0]) % 360 > 180:
        angles.reverse()
    as_it_is = {"layer": layer, "invisible": invisible}
    layout.add_line(hinge, leaf, dxfattribs=as_it_is)
    layout.add_arc(hinge, math.dist(hinge, leaf), *angles, dxfattribs=as_it_is)


def draw_house(layout, k=1.0):
    draw_walls(layout, k=k)
    draw_window(layout, k=k)
    for door in DOORS:
        draw_door(layout, door, k=k)


def is_the_house(result, doors=DOORS, windows=(WINDOW,)):
    """Every wall, door and window is where it was drawn, and the doors open the way they were drawn."""
    walls = result.building.walls
    x0, y0 = (min(p[k] for w in walls for p in (w.start, w.end)) for k in (0, 1))  # where the middle lines meet

    def at(p):
        return round(p[0] - x0, 2), round(p[1] - y0, 2)

    assert sorted((w.thickness, *sorted((at(w.start), at(w.end)))) for w in walls) == [
        (0.1, (3.85, 0.0), (3.85, 4.7)),
        (0.1, (3.85, 2.35), (7.7, 2.35)),
        (0.3, (0.0, 0.0), (0.0, 4.7)),
        (0.3, (0.0, 0.0), (7.7, 0.0)),
        (0.3, (0.0, 4.7), (7.7, 4.7)),
        (0.3, (7.7, 0.0), (7.7, 4.7)),
    ]
    found = []
    for wall in walls:
        along = [(b - a) / wall.length for a, b in zip(wall.start, wall.end, strict=True)]
        for o in wall.openings:
            middle = at([a + d * (o.offset + o.width / 2) for a, d in zip(wall.start, along, strict=True)])
            towards_hinge = opens_to = (0, 0)
            if o.type == "door":
                towards_hinge = [d * (-1 if o.swing.at_start else 1) for d in along]
                opens_to = -along[1] * o.swing.side, along[0] * o.swing.side
            found.append((o.type, *middle, o.width, *towards_hinge, *opens_to))
    wanted = [("window", (a + c) / 2 - 0.15, 4.7, c - a, 0, 0, 0, 0) for a, _, c, _ in windows]
    for hinge, closed, leaf in doors:
        size = math.dist(hinge, closed)
        x, y = ((a + b) / 2 - 0.15 for a, b in zip(hinge, closed, strict=True))
        middle = (x, 0.0) if y < 0.5 else (3.85, y)
        across, up = ([(b - a) / size for a, b in zip(*ends, strict=True)] for ends in ((closed, hinge), (hinge, leaf)))
        up = [round(v) for v in up]  # also of a door that is drawn half open
        wanted.append(("door", *middle, size, *across, *(0 if a else u for a, u in zip(across, up, strict=True))))
    assert len(found) == len(wanted)
    for one, other in zip(sorted(found), sorted(wanted), strict=True):
        assert one[0] == other[0]
        assert one[1:] == pytest.approx(other[1:], abs=0.03)


def notes(result):
    """The warnings about layers that can't be seen."""
    return [warning for warning in result.warnings if "off or frozen" in warning]


def turn_off(doc, name, how):
    getattr(doc.layers.get(name) if name in doc.layers else doc.layers.add(name), how)()


def test_the_house(settings):
    doc, msp = drawing()
    draw_house(msp)
    result = parse(doc, settings)
    is_the_house(result)
    assert not notes(result)


# --- Layers -----------------------------------------------------------------------------------


@pytest.mark.parametrize("how", ["off", "freeze"])
def test_what_was_torn_down(settings, how):
    """Its walls, doors and furniture are still in the drawing, on layers that nobody sees."""
    doc, msp = drawing()
    draw_house(msp)
    draw_walls(msp, "A-WALL-DEMO", pieces=[(2.0, 0.3, 2.1, 2.0), (2.0, 2.9, 2.1, 4.7)])
    draw_door(msp, ((2.1, 2.0), (2.1, 2.9), (3.0, 2.0)), "A-DOOR-DEMO")
    bed = doc.blocks.new("Bed double")
    bed.add_lwpolyline([(0, 0), (1.6, 0), (1.6, 2.0), (0, 2.0)], close=True)
    msp.add_blockref("Bed double", (0.4, 2.6), dxfattribs={"layer": "FURNITURE-OLD"})
    msp.add_blockref("Bed double", (5.4, 0.4), dxfattribs={"layer": "FURNITURE"})
    for name in ("A-WALL-DEMO", "A-DOOR-DEMO", "FURNITURE-OLD"):
        turn_off(doc, name, how)
    result = parse(doc, settings)
    is_the_house(result)
    assert [f.category for f in result.building.furniture] == ["bed"]
    assert result.building.furniture[0].position[0] > 4
    assert notes(result) == [
        "Furniture on layers that are off or frozen in the drawing was left out: FURNITURE-OLD."
    ]  # fmt: skip


@pytest.mark.parametrize("how", ["off", "freeze"])
@pytest.mark.parametrize(
    ("hidden", "says"),
    [
        (["A-WALL"], "The walls are"),
        (["A-DOOR"], "The doors are"),
        (["A-DOOR", "A-GLAZ"], "The doors and windows are"),
        (["A-WALL", "A-DOOR", "A-GLAZ"], "The walls, doors and windows are"),
    ],
)
def test_a_plan_that_was_saved_with_layers_off(settings, how, hidden, says):
    """Nothing else on the drawing shows its walls, doors or windows, so these are read all the same."""
    doc, msp = drawing()
    draw_house(msp)
    for name in hidden:
        turn_off(doc, name, how)
    result = parse(doc, settings)
    is_the_house(result)
    assert notes(result) == [
        f"{says} on layers that are off or frozen in the drawing. They were read all the same."
    ]  # fmt: skip


def test_hidden_walls_without_a_name(settings):
    """All that one sees of some plans are the outlines of rooms and their numbers. Their walls are on layer 0."""
    doc, msp = drawing()
    draw_walls(msp, "0")
    draw_window(msp)
    for door in DOORS:
        draw_door(msp, door)
    for number, (x0, y0, x1, y1) in zip(
        ("101", "102", "103L"), [(0.3, 0.3, 3.95, 4.7), (4.05, 0.3, 7.7, 2.45), (4.05, 2.55, 7.7, 4.7)], strict=True
    ):
        corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        msp.add_lwpolyline(corners, close=True, dxfattribs={"layer": "SP_AREA"})
        msp.add_text(number, height=0.2, dxfattribs={"layer": "RM_NUM", "insert": ((x0 + x1) / 2, (y0 + y1) / 2)})
    turn_off(doc, "0", "off")
    result = parse(doc, settings)
    is_the_house(result)
    assert sorted(room.name for room in result.building.rooms) == ["Room 101", "Room 102", "Room 103L"]
    assert notes(result)


def test_blocks_on_hidden_layers(settings):
    """A frozen layer hides all of a block that was put on it, one that is off only what isn't on another layer."""
    doc, msp = drawing()
    draw_walls(doc.blocks.new("Shell"))
    draw_walls(doc.blocks.new("Wall that was there before"), pieces=[(2.0, 0.3, 2.1, 4.7)])
    draw_window(msp)
    for door in DOORS:
        draw_door(msp, door)
    msp.add_blockref("Shell", (0, 0), dxfattribs={"layer": "NEW"})
    msp.add_blockref("Wall that was there before", (0, 0), dxfattribs={"layer": "OLD"})
    turn_off(doc, "NEW", "off")
    turn_off(doc, "OLD", "freeze")
    result = parse(doc, settings)
    is_the_house(result)
    assert not notes(result)


def test_hidden_parts_of_a_block(settings):
    """Such as the space in front of a door that has to stay free. The door became twice as wide."""
    doc, msp = drawing()
    draw_walls(msp)
    draw_window(msp)
    for k, door in enumerate(DOORS):
        block = doc.blocks.new(f"Door {k}")
        draw_door(block, door, "0")
        (x, y), size = door[0], 1.6
        block.add_lwpolyline(
            [(x - size, y - size), (x + size, y - size), (x + size, y + size), (x - size, y + size)],
            close=True,
            dxfattribs={"layer": "CLEARANCE"},
        )
        msp.add_blockref(f"Door {k}", (0, 0), dxfattribs={"layer": "A-DOOR"})
    turn_off(doc, "CLEARANCE", "off")
    is_the_house(parse(doc, settings))


# --- Dynamic blocks ---------------------------------------------------------------------------


def dynamic_block(doc, name, copy):
    """A block with variants, and the one that AutoCAD makes of it for a reference with another variant."""
    block, other = doc.blocks.new(name), doc.blocks.new(copy)
    for app in ("AcDbDynamicBlockGUID", "AcDbBlockRepBTag"):
        if app not in doc.appids:
            doc.appids.add(app)
    block.block_record.set_xdata("AcDbDynamicBlockGUID", [(1000, "{C7C9F0A2-7F0B-4F4E-9D0D-0A3C4E1B2D3F}")])
    other.block_record.set_xdata("AcDbBlockRepBTag", [(1070, 1), (1005, block.block_record.dxf.handle)])
    return block, other


def test_a_door_that_can_open_to_either_side(settings):
    """All variants are in the block, and one of them is visible."""
    doc, msp = drawing()
    draw_walls(msp)
    draw_window(msp)
    turned = []
    for k, (hinge, closed, leaf) in enumerate(DOORS):
        turned.append((closed, hinge, tuple(c + b - a for a, b, c in zip(hinge, leaf, closed, strict=True))))
        block, other = dynamic_block(doc, f"Door {k} - Imperial", f"*U{k}")
        for variant, shows in ((block, DOORS[k]), (other, turned[k])):
            for door in (DOORS[k], turned[k]):
                draw_door(variant, door, "0", invisible=int(door != shows))
        msp.add_blockref(f"*U{k}", (0, 0))
    is_the_house(parse(doc, settings), doors=turned)


def test_a_dynamic_block_goes_by_its_name(settings):
    """One with a name such as "*U7" is unknown to everybody: to our rules, and to the AI."""
    doc, msp = drawing()
    draw_house(msp)
    for block in dynamic_block(doc, "Desk - Office", "*U7"):
        block.add_lwpolyline([(0, 0), (1.4, 0), (1.4, 0.7), (0, 0.7)], close=True)
    desk = msp.add_blockref("*U7", (5.5, 0.4))
    plain = msp.add_blockref("Desk - Office", (5.5, 3.4))
    assert [block_name(insert, doc) for insert in (desk, plain)] == ["Desk - Office"] * 2
    result = parse(doc, settings)
    assert [(f.category, f.source_block) for f in result.building.furniture] == [("desk", "Desk - Office")] * 2
    turn_off(doc, "A-WALL-DEMO", "off")
    draw_walls(msp, "A-WALL-DEMO", pieces=[(2.0, 0.3, 2.1, 4.7)])

    stream = io.StringIO()
    doc.write(stream)
    description = describe_drawing(stream.getvalue().encode(), layer_patterns(settings))
    assert [(block["name"], block["insertCount"]) for block in description["blocks"]] == [("Desk - Office", 2)]
    assert {e["geometry"]["block"] for e in description["entities"] if e["type"] == "INSERT"} == {"Desk - Office"}
    assert [layer["name"] for layer in description["layers"] if layer.get("hidden")] == ["A-WALL-DEMO"]


def test_what_is_invisible_is_gone():
    doc, msp = drawing()
    msp.add_line((0, 0), (1, 0), dxfattribs={"invisible": 1})
    msp.add_line((0, 1), (1, 1))
    stream = io.StringIO()
    doc.write(stream)
    assert [line.dxf.start.y for line in read_dxf(stream.getvalue().encode()).modelspace()] == [1]
