"""How large a CAD drawing is, whatever its header says (ARCHITECTURE.md §4.4)."""

import pytest
from ezdxf.enums import InsertUnits

from app.schemas.parse import ParseOptions
from app.services.drawing_units import FACTORS, NAMES, unit_of
from tests.test_visible import DOORS, draw_door, draw_house, draw_walls, draw_window, drawing, is_the_house
from tests.test_visible import parse as parse_doc

UNITS = {
    "mm": InsertUnits.Millimeters,
    "cm": InsertUnits.Centimeters,
    "m": InsertUnits.Meters,
    "in": InsertUnits.Inches,
    "ft": InsertUnits.Feet,
}
NONE = InsertUnits.Unitless


SIZE = [7.85, 4.85]  # of the house, between the middle lines of its walls


def about_the_unit(result):
    return [warning for warning in result.warnings if "unit is" in warning]


@pytest.mark.parametrize("drawn", UNITS)
@pytest.mark.parametrize("header", [None, *UNITS])
def test_the_doors_know_the_unit(settings, header, drawn):
    """A new drawing in AutoCAD is in inches or in millimeters, whatever is drawn in it then."""
    doc, msp = drawing(UNITS[header] if header else NONE)
    draw_house(msp, 1 / FACTORS[drawn])
    result = parse_doc(doc, settings)
    if (header, drawn) == ("m", "ft"):  # it could also be a building with three gates
        assert result.stats["extent"][0] == pytest.approx(SIZE[0] / 0.3048, abs=0.01)
        return
    is_the_house(result)
    wrong = header != drawn
    assert len(about_the_unit(result)) == wrong
    if wrong:
        (note,) = about_the_unit(result)
        assert f"It was read in {NAMES[drawn]} (8.0 m across), because its doors are 0.90 m wide then." in note
        assert note.startswith("The drawing says that" if header else "The drawing doesn't say what its unit is.")


@pytest.mark.parametrize("drawn", ["mm", "in"])
def test_doors_without_a_name(settings, drawn):
    """They are known by their looks: a leaf and an arc. Here they are on the layer of the walls."""
    doc, msp = drawing(NONE)
    k = 1 / FACTORS[drawn]
    draw_walls(msp, "0", k)
    draw_window(msp, "0", k)
    for number, door in enumerate(DOORS):
        block = doc.blocks.new(f"B{number}")
        draw_door(block, door, "0", k)
        msp.add_blockref(f"B{number}", (0, 0))
    result = parse_doc(doc, settings)
    assert result.stats["extent"] == pytest.approx(SIZE, abs=0.01)
    assert "because its doors are 0.90 m wide then" in about_the_unit(result)[0]


@pytest.mark.parametrize(
    ("header", "says"),
    [
        (NONE, "The drawing doesn't say what its unit is."),
        (UNITS["mm"], "The drawing says that its unit is millimeters, which would make it 0.16 m across."),
    ],
)
def test_a_drawing_as_large_as_its_print(settings, header, says):
    """1:50, in millimeters on the paper: no unit makes a building of that."""
    doc, msp = drawing(header)
    draw_house(msp, 20)
    result = parse_doc(doc, settings)
    assert result.stats["extent"] == pytest.approx([size * 0.8 / 0.9 for size in SIZE], abs=0.01)
    assert about_the_unit(result) == [
        f"{says} It was made so large that its doors are 0.8 m wide, which makes it 7.1 m across."
    ]  # fmt: skip


@pytest.mark.parametrize(("shows", "unit", "across"), [(2, "centimeters", 3.1), (4, "inches", 8.0), (3, "inches", 8.0)])
def test_a_drawing_that_shows_feet_and_inches(settings, shows, unit, across):
    """Its unit is an inch then, also without any doors."""
    doc, msp = drawing(NONE)
    doc.header["$LUNITS"] = shows
    draw_walls(msp, k=1 / 0.0254)
    (note,) = about_the_unit(parse_doc(doc, settings))
    assert f"It was read in {unit} ({across} m across)" in note


@pytest.mark.parametrize(
    ("header", "extent", "doors", "unit"),
    [
        # Nothing but its size tells.
        ({}, 12, [], "m"),
        ({}, 1200, [], "cm"),
        ({}, 12_000, [], "mm"),
        ({}, 80, [], "m"),
        ({}, 250, [], "m"),
        ({"$INSUNITS": 1}, 480, [], "inches"),
        # What the header says is plausible, and too few doors say something else.
        ({"$INSUNITS": 6}, 20, [36, 36], "meters"),
        # Gates: it is right.
        ({"$INSUNITS": 6}, 60, [3, 3, 3, 3.5], "meters"),
        # No unit fits most of the doors, or there are hardly any.
        ({}, 480, [1, 200, 36], "cm"),
        ({"$INSUNITS": 4}, 9000, [5, 5, 5, 5], "millimeters"),
        # Something else that swings.
        ({"$INSUNITS": 4}, 9000, [800, 900, 700, 5, 5], "millimeters"),
        # Not a number, or one that no program knows.
        ({"$INSUNITS": 99}, 12, [], "m"),
        ({"$INSUNITS": None}, 12, [0.9, 0.9, 0.9], "m"),
    ],
)
def test_which_unit_it_is(header, extent, doors, unit):
    found = unit_of(header, ParseOptions(), extent, lambda: doors)
    assert found.name.removesuffix(" (guessed)") == unit
    assert bool(found.note) == ("guessed" in found.name)


def test_the_user_knows_better():
    def nobody_asks():
        raise AssertionError

    assert unit_of({"$INSUNITS": 4}, ParseOptions(units="in"), 100, nobody_asks) == (0.0254, "in", "")
    assert unit_of({"$INSUNITS": 4}, ParseOptions(scale=0.02), 100, nobody_asks) == (0.02, "custom scale", "")


def test_a_drawing_with_half_open_doors(settings):
    """They have no arcs, so only its size tells."""
    doc, msp = drawing(NONE)
    draw_walls(msp)
    for hinge, closed, leaf in DOORS:
        ajar = [h + (c + le - 2 * h) / 2**0.5 for h, c, le in zip(hinge, closed, leaf, strict=True)]
        msp.add_line(hinge, ajar, dxfattribs={"layer": "A-DOOR"})
    result = parse_doc(doc, settings)
    assert result.stats["extent"] == pytest.approx(SIZE, abs=0.01)
    assert "It was read in meters (8.0 m across), because of its size. If that is wrong" in about_the_unit(result)[0]
