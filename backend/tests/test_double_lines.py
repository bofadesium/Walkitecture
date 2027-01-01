"""Walls that are drawn as two lines: thick ones as in old houses, niches, and what only looks like them
(ARCHITECTURE.md §4.4)."""

import math

import pytest
from ezdxf.enums import InsertUnits

from tests.test_visible import draw_door, drawing, parse

WIDE, DEEP = 10.0, 7.0  # m: the house from outer face to outer face
WALLS, WINDOWS = "A-WALL", "A-GLAZ"


def lines(layout, *ends, layer=WALLS):
    for a, b in ends:
        layout.add_line(a, b, dxfattribs={"layer": layer})


def face(layout, *points, layer=WALLS, close=True):
    layout.add_lwpolyline(points, close=close, dxfattribs={"layer": layer})


def box(layout, x0, y0, x1, y1, layer=WALLS):
    face(layout, (x0, y0), (x1, y0), (x1, y1), (x0, y1), layer=layer)


def old_house(layout, t, inner=0.1, drawn="faces", layer=WALLS):
    """Outer walls `t` thick, one inside, and a thin one from there to the right. A door in each of them and in the
    front, and two windows that are narrower than the walls are thick."""
    x, w, d = 5.0 + inner, WIDE - t, DEEP - t
    if drawn == "boxes":
        for piece in [
            (0, 0, 2, t),
            (2.9, 0, WIDE, t),
            (0, d, 1.5, DEEP),
            (2.0, d, 7.0, DEEP),
            (7.5, d, WIDE, DEEP),
            (0, t, t, d),
            (w, t, WIDE, d),
            (5, t, x, 1.5),
            (5, 2.4, x, d),
            (x, 3.4, 7, 3.5),
            (7.8, 3.4, w, 3.5),
        ]:
            box(layout, *piece, layer=layer)
    else:
        face(layout, (2, 0), (0, 0), (0, DEEP), (1.5, DEEP), (1.5, d), (t, d), (t, t), (2, t), layer=layer)
        right = [(2.9, 0), (WIDE, 0), (WIDE, DEEP), (7.5, DEEP), (7.5, d), (w, d), (w, 3.5), (7.8, 3.5), (7.8, 3.4)]
        right += [(w, 3.4), (w, t), (x, t), (x, 1.5), (5, 1.5), (5, t), (2.9, t)]
        face(layout, *right, layer=layer)
        middle = [(2.0, DEEP), (7.0, DEEP), (7.0, d), (x, d), (x, 3.5), (7, 3.5), (7, 3.4), (x, 3.4), (x, 2.4)]
        face(layout, *middle, (5, 2.4), (5, d), (2.0, d), layer=layer)
    if layer == WALLS:
        for x0, x1 in ((1.5, 2.0), (7.0, 7.5)):
            lines(layout, *(((x0, y), (x1, y)) for y in (d, d + t / 2, DEEP)), layer=WINDOWS)
    draw_door(layout, ((2.0, t), (2.9, t), (2.0, t + 0.9)), "A-DOOR" if layer == WALLS else layer)
    draw_door(layout, ((x, 1.5), (x, 2.4), (x + 0.9, 1.5)), "A-DOOR" if layer == WALLS else layer)
    draw_door(layout, ((7.8, 3.5), (7.0, 3.5), (7.8, 4.3)), "A-DOOR" if layer == WALLS else layer)


def walls_of(result):
    """Every wall: how thick it is, and from where to where it goes."""
    walls = result.building.walls
    x0, y0 = (min(p[k] for w in walls for p in (w.start, w.end)) for k in (0, 1))  # where the middle lines meet
    return sorted(
        (round(w.thickness, 2), *sorted((round(p[0] - x0, 2), round(p[1] - y0, 2)) for p in (w.start, w.end)))
        for w in walls
    )


def openings_of(result):
    """Kind and width of every door and window, and how thick the wall around it is."""
    return sorted((o.type, round(o.width, 2), round(w.thickness, 2)) for w in result.building.walls for o in w.openings)


def the_old_house(t, inner=0.1):
    """What `old_house` has to become."""
    x, w, d, y = round(5 + inner / 2 - t / 2, 3), round(WIDE - t, 3), round(DEEP - t, 3), round(3.45 - t / 2, 3)
    walls = [
        (inner, (x, 0), (x, d)),
        (0.1, (x, y), (w, y)),
        (t, (0, 0), (0, d)),
        (t, (0, 0), (w, 0)),
        (t, (0, d), (w, d)),
        (t, (w, 0), (w, d)),
    ]
    doors = [("door", 0.9, t), ("door", 0.9, inner), ("door", 0.8, 0.1)]
    return walls, sorted([*doors, ("window", 0.5, t), ("window", 0.5, t)])


def is_the_old_house(result, t, inner=0.1):
    walls, openings = the_old_house(t, inner)
    found = walls_of(result)
    assert len(found) == len(walls)
    for wall, wanted in zip(found, sorted(walls), strict=True):
        assert [wall[0], *wall[1], *wall[2]] == pytest.approx([wanted[0], *wanted[1], *wanted[2]], abs=0.02)
    assert openings_of(result) == openings


# --- Walls that are thicker than usual ----------------------------------------------------------


@pytest.mark.parametrize("drawn", ["faces", "boxes"])
@pytest.mark.parametrize("t", [0.4, 0.55, 0.7, 0.95])
def test_an_old_house(settings, t, drawn):
    """Walls of stone may be twice as thick as those of today. Its outer walls were missing."""
    doc, msp = drawing()
    old_house(msp, t, drawn=drawn)
    is_the_old_house(parse(doc, settings), t)


@pytest.mark.parametrize("drawn", ["faces", "boxes"])
def test_a_thick_wall_inside(settings, drawn):
    """One that bears the floors above, between usual outer walls and between thick ones."""
    for t in (0.3, 0.65):
        doc, msp = drawing()
        old_house(msp, t, 0.6, drawn=drawn)
        is_the_old_house(parse(doc, settings), t, 0.6)


def test_thick_walls_as_multilines(settings):
    """At a corner, both lines of each wall may go on to the outer face of the other one."""
    doc, msp = drawing()
    t = 0.6
    for (ax, ay), (bx, by) in (
        ((0, 0.3), (10, 0.3)),
        ((9.7, 0), (9.7, 7)),
        ((10, 6.7), (0, 6.7)),
        ((0.3, 7), (0.3, 0)),
    ):
        msp.add_mline([(ax, ay), (bx, by)], dxfattribs={"layer": WALLS, "scale_factor": t, "justification": 1})
    assert walls_of(parse(doc, settings)) == [
        (t, (0, 0), (0, 6.4)),
        (t, (0, 0), (9.4, 0)),
        (t, (0, 6.4), (9.4, 6.4)),
        (t, (9.4, 0), (9.4, 6.4)),
    ]


def test_no_wall_is_thicker_than_asked_for(settings):
    """Whoever says how thick the walls are at most gets no thicker ones."""
    doc, msp = drawing()
    old_house(msp, 0.7)
    assert max(t for t, *_ in walls_of(parse(doc, settings, max_wall_thickness=0.5))) <= 0.5
    is_the_old_house(parse(doc, settings, max_wall_thickness=0.8), 0.7)


# --- What only looks like a thick wall ----------------------------------------------------------


def two_rooms(layout, *between):
    """A house with usual walls, and thin walls inside that go from front to back."""
    box(layout, 0, 0, WIDE, DEEP)
    x = 0.3
    for at in between:
        box(layout, x, 0.3, at, DEEP - 0.3)
        x = at + 0.1
    box(layout, x, 0.3, WIDE - 0.3, DEEP - 0.3)


@pytest.mark.parametrize("deep", [0.55, 0.65, 0.95])
def test_the_space_between_two_walls(settings, deep):
    """Such as a closet or a shaft: what is between two thin walls is no wall."""
    doc, msp = drawing()
    two_rooms(msp, 4.0, 4.1 + deep)
    walls = walls_of(parse(doc, settings))
    assert [t for t, *_ in walls] == [0.1, 0.1, 0.3, 0.3, 0.3, 0.3]


def test_the_sides_of_a_stair(settings):
    """They are as far apart as a stair is wide, and the steps go from one to the other."""
    doc, msp = drawing()
    two_rooms(msp)
    lines(msp, ((3.0, 1.0), (3.0, 4.6)), ((3.9, 1.0), (3.9, 4.6)))
    lines(msp, *(((3.0, 1.0 + 0.3 * n), (3.9, 1.0 + 0.3 * n)) for n in range(13)))
    assert {t for t, *_ in walls_of(parse(doc, settings))} == {0.3}


# --- Dashed lines -------------------------------------------------------------------------------


def with_dashes(doc, period=0.5):
    """`period`: how far it is from one dash to the same one again."""
    doc.linetypes.add("DASHED", [0.75, 0.5, -0.25])
    doc.linetypes.add("DASHDOT", [1.0, 0.5, -0.25, 0.0, -0.25])
    doc.header["$LTSCALE"] = period / 0.75


def passage(layout, walls, **drawn):
    """Two houses with a roof from one to the other, which two dashed lines show at each side of it."""
    for x in (0.0, 8.0):
        box(layout, x, 0, x + 5, 5, layer=walls)
        box(layout, x + 0.3, 0.3, x + 4.7, 4.7, layer=walls)
    for y in (0.0, 0.3, 4.7, 5.0):
        layout.add_line((5, y), (8, y), dxfattribs=drawn)


@pytest.mark.parametrize("by", ["line", "layer"])
@pytest.mark.parametrize("walls", [WALLS, "0"])
def test_dashed_lines_show_what_is_above(settings, by, walls):
    """They became walls that closed the way between two houses."""
    doc, msp = drawing()
    with_dashes(doc)
    if by == "layer":
        doc.layers.add(f"{walls}-2", linetype="DASHED")
        passage(msp, walls, layer=f"{walls}-2")
    else:
        passage(msp, walls, layer=walls, linetype="DASHED")
    result = parse(doc, settings)
    assert len(result.building.walls) == 8
    assert not [w for w in result.building.walls if min(w.start[0], w.end[0]) < 5.5 and max(w.start[0], w.end[0]) > 7]
    assert "Dashed lines that are no walls, because they usually show what is above: 4." in result.warnings


@pytest.mark.parametrize(("period", "k"), [(9.5, 1000), (0.02, 1), (30, 1)])
def test_dashes_that_nobody_has_ever_seen(settings, period, k):
    """9.5 mm in a drawing in millimeters, for example. On the screen, such lines are as solid as the others."""
    doc, msp = drawing(InsertUnits.Millimeters if k == 1000 else InsertUnits.Meters)
    with_dashes(doc, period)
    for x0, y0, x1, y1 in ((0, 0, 13, 5), (0.3, 0.3, 4.7, 4.7), (8.3, 0.3, 12.7, 4.7), (5.0, 0.3, 8.0, 4.7)):
        box(msp, x0 * k, y0 * k, x1 * k, y1 * k)
    for line in list(msp)[2:]:
        line.dxf.linetype = "DASHED"
    assert len(parse(doc, settings).building.walls) == 6


def test_a_drawing_with_nothing_but_dashed_walls(settings):
    """Then that says nothing about them."""
    doc, msp = drawing()
    with_dashes(doc)
    old_house(msp, 0.3)
    for entity in msp.query(f'*[layer=="{WALLS}"]'):
        entity.dxf.linetype = "DASHED"
    is_the_old_house(parse(doc, settings), 0.3)


def test_half_of_a_wall_is_the_neighbors(settings):
    """It is drawn up to its middle, where a line of dots and dashes shows how far the flat goes."""
    doc, msp = drawing()
    with_dashes(doc)
    lines(msp, ((0, 0), (0, 5)), ((8, 0), (8, 5)), ((0.3, 0), (0.3, 5)), ((7.7, 0), (7.7, 5)))
    lines(msp, ((0.3, 0.1), (7.7, 0.1)), ((0.3, 4.9), (7.7, 4.9)))
    for y in (0, 5):
        msp.add_line((-0.5, y), (8.5, y), dxfattribs={"layer": WALLS, "linetype": "DASHDOT"})
    assert walls_of(parse(doc, settings)) == [
        (0.1, (0, 0), (7.7, 0)),
        (0.1, (0, 4.9), (7.7, 4.9)),
        (0.3, (0, 0), (0, 4.9)),
        (0.3, (7.7, 0), (7.7, 4.9)),
    ]


@pytest.mark.parametrize("t", [0.3, 0.6])
def test_the_middle_of_a_wall(settings, t):
    """Many drawings show it with dots and dashes. It doesn't cut the wall in two."""
    doc, msp = drawing()
    with_dashes(doc)
    old_house(msp, t)
    for a, b in (((0, t / 2), (WIDE, t / 2)), ((t / 2, 0), (t / 2, DEEP)), ((WIDE - t / 2, 0), (WIDE - t / 2, DEEP))):
        msp.add_line(a, b, dxfattribs={"layer": WALLS, "linetype": "DASHDOT"})
    is_the_old_house(parse(doc, settings), t)


# --- Drawings where no layer is named after walls -----------------------------------------------


def furniture(layout, t):
    """A closet, a counter, a sofa and a table: at the walls, 1 cm away from them, or free."""
    top = DEEP - t
    for x0, y0, x1, y1 in (
        (t, 3.0, t + 0.6, 5.0),
        (2.2, top - 0.61, 4.0, top - 0.01),
        (6.4, t + 0.01, 8.4, t + 0.91),
        (6.0, 4.3, 7.6, 5.1),
    ):
        box(layout, x0, y0, x1, y1, layer="0")
    lines(layout, ((t + 0.5, 3.0), (t + 0.5, 5.0)), ((6.4, t + 0.25), (8.4, t + 0.25)), layer="0")


def test_furniture_on_the_only_layer(settings):
    """A closet or a table is as deep as a thick wall."""
    doc, msp = drawing()
    old_house(msp, 0.3, layer="0")
    furniture(msp, 0.3)
    assert max(t for t, *_ in walls_of(parse(doc, settings))) <= 0.5


@pytest.mark.parametrize("apart", [0.6, 1.0])
def test_a_frame_around_the_sheet(settings, apart):
    """It has two lines, and it is on the only layer, too."""
    doc, msp = drawing()
    old_house(msp, 0.3, layer="0")
    for by in (3.0, 3.0 + apart):
        box(msp, -by, -by, WIDE + by, DEEP + by, layer="0")
    assert max(t for t, *_ in walls_of(parse(doc, settings))) <= 0.5


def test_an_old_house_on_the_only_layer(settings):
    """Its thick walls are where others end. No wall ends at a table. What stands right at a wall may leave a gap."""
    doc, msp = drawing()
    old_house(msp, 0.7, layer="0")
    furniture(msp, 0.7)
    thick = [wall for wall in walls_of(parse(doc, settings)) if wall[0] > 0.5]
    assert {t for t, *_ in thick} == {0.7}
    for k, at in ((0, 0), (0, WIDE - 0.7), (1, 0), (1, DEEP - 0.7)):  # left, right, front and back
        side = [math.dist(a, b) for _, a, b in thick if a[k] == b[k] == pytest.approx(at, abs=0.02)]
        assert sum(side) > 4


# --- Niches -------------------------------------------------------------------------------------


@pytest.mark.parametrize("t", [0.3, 0.6])
@pytest.mark.parametrize("at_the_back", [True, False])
def test_a_door_in_a_niche(settings, t, at_the_back):
    """The wall with the door in it is thinner than the one around it, and at one of its faces. The thicker one went
    on across the niche, right behind the door."""
    doc, msp = drawing()
    y0, y1 = (t - 0.1, t) if at_the_back else (0, 0.1)
    outside = [(4.2, 0), (0, 0), (0, DEEP), (WIDE, DEEP), (WIDE, 0), (6.0, 0)]
    inside = [(4.2, t), (t, t), (t, DEEP - t), (WIDE - t, DEEP - t), (WIDE - t, t), (6.0, t)]
    face(msp, *outside, *reversed(inside))
    box(msp, 4.2, y0, 4.6, y1)
    box(msp, 5.6, y0, 6.0, y1)
    draw_door(msp, ((4.6, y1), (5.6, y1), (4.6, y1 + 1.0)))
    result = parse(doc, settings)
    assert openings_of(result) == [("door", 1.0, 0.1)]
    beside = [(a[0], b[0]) for thick, a, b in walls_of(result) if thick == t and a[1] == b[1] < 1]
    assert sorted(beside) == [(0, pytest.approx(4.2 - t / 2)), (pytest.approx(6 - t / 2), pytest.approx(WIDE - t))]


def test_a_wall_goes_on_beyond_the_one_that_meets_it(settings):
    """As far as it is drawn, up to a front of glass that isn't on the layer of the walls. It was cut off there."""
    doc, msp = drawing()
    t = 0.45
    corners = [(0, DEEP - t), (WIDE - t, DEEP - t), (WIDE - t, t), (0, t), (0, 0), (WIDE, 0), (WIDE, DEEP), (0, DEEP)]
    face(msp, *corners)
    box(msp, 0.35, t, 0.45, DEEP - t)
    along = [math.dist(a, b) for _, a, b in walls_of(parse(doc, settings)) if a[1] == b[1]]
    assert along == pytest.approx([WIDE - t / 2] * 2, abs=0.02)
