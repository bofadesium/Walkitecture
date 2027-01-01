"""Doors that are drawn as an open leaf, without the arc that it swings along (ARCHITECTURE.md §4.4)."""

import math

import pytest

from app.services.geometry import add, scale, sub
from app.services.half_open import half_open
from tests.test_visible import DOORS, PIECES, draw_door, draw_walls, draw_window, drawing, is_the_house, parse

THICK = 0.045  # m, of a leaf that is drawn with both sides


def ajar(door, degrees=45):
    """Where the leaf of a door ends that is open so far."""
    hinge, closed, leaf = door
    turn = math.radians(degrees)
    return add(hinge, add(scale(sub(closed, hinge), math.cos(turn)), scale(sub(leaf, hinge), math.sin(turn))))


def a_line(layout, door, layer, degrees):
    layout.add_line(door[0], ajar(door, degrees), dxfattribs={"layer": layer})


def a_box(layout, door, layer, degrees):
    """The leaf with both of its sides and its ends."""
    hinge, tip = door[0], ajar(door, degrees)
    away = sub(tip, hinge)
    aside = scale((-away[1], away[0]), THICK / math.hypot(*away))
    corners = [hinge, tip, add(tip, aside), add(hinge, aside)]
    layout.add_lwpolyline(corners, close=True, dxfattribs={"layer": layer})


def a_block(layout, door, layer, degrees):
    block = layout.doc.blocks.new_anonymous_block()
    a_line(block, door, "0", degrees)
    layout.add_blockref(block.name, (0, 0), dxfattribs={"layer": layer})


def in_the_middle_of_the_wall(layout, door, layer, degrees):
    hinge, closed, leaf = door
    into_the_wall = scale(sub(hinge, leaf), (0.15 if hinge[1] == closed[1] else 0.05) / math.dist(hinge, leaf))
    a_line(layout, [add(p, into_the_wall) for p in door], layer, degrees)


def with_a_threshold(layout, door, layer, degrees):
    """Lines from wall to wall, along both faces."""
    a_line(layout, door, layer, degrees)
    hinge, closed, leaf = door
    into_the_wall = scale(sub(hinge, leaf), (0.3 if hinge[1] == closed[1] else 0.1) / math.dist(hinge, leaf))
    for shift in ((0.0, 0.0), into_the_wall):
        layout.add_line(add(hinge, shift), add(closed, shift), dxfattribs={"layer": layer})


LEAVES = [a_line, a_box, a_block, in_the_middle_of_the_wall, with_a_threshold]


@pytest.mark.parametrize("degrees", [30, 45, 60, 90])
@pytest.mark.parametrize("leaf", LEAVES)
def test_open_doors(settings, leaf, degrees):
    """Without an arc, a door was wherever its leaf was: in the wrong wall, or half as wide."""
    doc, msp = drawing()
    draw_walls(msp)
    draw_window(msp)
    for door in DOORS:
        leaf(msp, door, "A-DOOR", degrees)
    is_the_house(parse(doc, settings))


def test_open_doors_with_a_frame(settings):
    """It makes the door narrower than its doorway, on both sides."""
    doc, msp = drawing()
    draw_walls(msp)
    draw_window(msp)
    narrower = []
    for hinge, closed, leaf in DOORS:
        along, away = sub(closed, hinge), sub(leaf, hinge)
        first = add(hinge, scale(along, 0.05))
        narrower.append((first, add(first, scale(along, 0.9)), add(first, scale(away, 0.9))))
        a_line(msp, narrower[-1], "A-DOOR", 45)
    is_the_house(parse(doc, settings), doors=narrower)


@pytest.mark.parametrize("degrees", [45, 90])
@pytest.mark.parametrize("leaf", [a_line, a_box, with_a_threshold])
@pytest.mark.parametrize("layer", ["A-WALL", "0"])
def test_on_the_same_layer_as_the_walls(settings, leaf, layer, degrees):
    """They became short walls that stand in the doorway."""
    doc, msp = drawing()
    draw_walls(msp, layer)
    draw_window(msp)
    for door in DOORS:
        leaf(msp, door, layer, degrees)
    is_the_house(parse(doc, settings))


def take_double_door(result, middle, along, opens_to):
    """There is one double door, and it is here. Takes it out of the plan."""
    walls = result.building.walls
    x0, y0 = (min(p[k] for w in walls for p in (w.start, w.end)) for k in (0, 1))
    ((wall, door),) = [(w, o) for w in walls for o in w.openings if o.leaves == 2]
    d = [(b - a) / wall.length for a, b in zip(wall.start, wall.end, strict=True)]
    there = [a + u * (door.offset + door.width / 2) for a, u in zip(wall.start, d, strict=True)]
    assert (there[0] - x0, there[1] - y0) == pytest.approx(middle, abs=0.03)
    assert [abs(v) for v in d] == pytest.approx(along)
    assert (-d[1] * door.swing.side, d[0] * door.swing.side) == pytest.approx(opens_to)
    wall.openings.remove(door)
    return door.width


@pytest.mark.parametrize("degrees", [45, 90])
@pytest.mark.parametrize("leaf", LEAVES)
def test_double_doors(settings, leaf, degrees):
    """Two leaves that face each other, in the place of the window. They were two doors with a wall between them, or
    walls."""
    doc, msp = drawing()
    draw_walls(msp)
    for door in DOORS:
        leaf(msp, door, "A-DOOR", degrees)
    for hinge in (5.0, 6.5):
        leaf(msp, ((hinge, 4.7), (5.75, 4.7), (hinge, 3.95)), "A-DOOR", degrees)
    result = parse(doc, settings)
    assert take_double_door(result, (5.6, 4.7), (1, 0), (0, -1)) == pytest.approx(1.5, abs=0.02)
    is_the_house(result, windows=())


@pytest.mark.parametrize("layer", ["A-DOOR", "A-WALL"])
@pytest.mark.parametrize("jamb", [0.0, 0.1])
def test_a_double_door_across_a_hallway(settings, layer, jamb):
    """It fills the hallway from wall to wall, or there is a bit of wall at each side."""
    doc, msp = drawing()
    draw_walls(msp, pieces=[(0, 0, 8, 0.2), (0, 0.2, 0.2, 2.2), (7.8, 0.2, 8, 2.2), (0, 2.2, 8, 2.4)])
    if jamb:
        draw_walls(msp, pieces=[(4, 0.2, 4.1, 0.2 + jamb), (4, 2.2 - jamb, 4.1, 2.2)])
    for hinge, way in ((0.2 + jamb, 1), (2.2 - jamb, -1)):
        width = 1.0 - jamb
        a_line(msp, ((4.1, hinge), (4.1, hinge + way * width), (4.1 + width, hinge)), layer, 45)
    result = parse(doc, settings)
    middle = 3.95 if jamb else 4.0  # without a bit of wall, nothing tells how thick the door's own wall is
    assert take_double_door(result, (middle, 1.1), (0, 1), (1, 0)) == pytest.approx(2 - 2 * jamb, abs=0.05)


@pytest.mark.parametrize("layer", ["A-DOOR", "A-WALL"])
def test_a_door_in_a_corner(settings, layer):
    """Its hinge is at the wall across, and nothing is left of its own wall there. It is the same door as with its
    swing."""

    def house(draw):
        doc, msp = drawing()
        draw_walls(msp, pieces=[*PIECES[:6], (3.95, 1.2, 4.05, 3.3), *PIECES[8:]])
        draw_window(msp)
        for door in (DOORS[0], ((4.05, 0.3), (4.05, 1.2), (4.95, 0.3)), DOORS[2]):
            draw(msp, door)
        return parse(doc, settings).building.walls

    walls = house(lambda msp, door: a_line(msp, door, layer, 45))
    assert walls == house(draw_door)
    assert sorted(o.width for wall in walls for o in wall.openings) == [0.9, 0.9, 0.9, 1.5]


# The faces of a wall along the x axis with a doorway from x = 2 to x = 2.9, and those of one beside it.
WALL = [
    ((0.0, 0.0), (2.0, 0.0)),
    ((0.0, 0.2), (2.0, 0.2)),
    ((2.0, 0.0), (2.0, 0.2)),
    ((2.9, 0.0), (5.0, 0.0)),
    ((2.9, 0.2), (5.0, 0.2)),
    ((2.9, 0.0), (2.9, 0.2)),
]
ACROSS = [((2.9, -2.0), (2.9, 3.0)), ((3.0, -2.0), (3.0, 3.0))]


def leaf(length=0.9, degrees=45.0, hinge=(2.0, 0.2)):
    turn = math.radians(degrees)
    return hinge, add(hinge, (length * math.cos(turn), length * math.sin(turn)))


@pytest.mark.parametrize(
    "line", [leaf(), leaf()[::-1], leaf(0.85), leaf(0.95, 35), leaf(0.9, 75), leaf(hinge=(2.03, 0.22))]
)
@pytest.mark.parametrize("walls", [WALL, WALL[:3] + ACROSS])
def test_the_leaf_of_a_door(line, walls):
    """The closed door is in the middle of the doorway."""
    (door,) = half_open([line], walls).values()
    hinge, tip = line if line[0][1] < 0.3 else line[::-1]
    assert door.leaf == tip
    assert door.hinge == pytest.approx((2.45 - math.dist(*line) / 2, hinge[1]))
    assert door.closed == pytest.approx((2.45 + math.dist(*line) / 2, hinge[1]))


@pytest.mark.parametrize(
    ("line", "walls"),
    [
        (leaf(0.5), WALL),  # too short
        (leaf(1.4), WALL),  # too long
        (leaf(0.7), WALL),  # the doorway is much wider
        (leaf(1.2), WALL),  # much narrower
        (leaf(0.9, 5), WALL),  # as good as shut
        (leaf(0.9, 88), [*WALL, ((1.9, 0.2), leaf(0.9, 88, (1.9, 0.2))[1])]),  # another wall ends here
        (leaf(0.9, 100), WALL),  # it can't open so far
        (leaf(hinge=(1.0, 0.2)), WALL),  # in the middle of a wall
        (leaf(hinge=(2.0, 1.0)), WALL),  # in the middle of the room
        (leaf(), WALL[:3]),  # nothing on the other side
        (leaf(), [*WALL, ((1.0, 0.2 + 0.9 * math.sin(math.pi / 4)), (4.0, 0.2 + 0.9 * math.sin(math.pi / 4)))]),
        (leaf(), [((0.0, 0.0), (5.0, 0.0)), ((0.0, 0.2), (5.0, 0.2)), WALL[2], WALL[5]]),  # the wall goes on
    ],
)
def test_no_leaf(line, walls):
    """Such as the slanted side of a bay window, the first step of a stair, or a brace."""
    assert not half_open([line], [line, *walls])


@pytest.mark.parametrize("degrees", [30, 45, 90])
@pytest.mark.parametrize("across", [False, True])
def test_the_leaves_of_a_double_door(degrees, across):
    """Each is a door of its own, and both meet in the middle. `across`: one hinge is in a corner."""
    walls = [*WALL[:3], *(((a + 0.9, y), (b + 0.9, z)) for (a, y), (b, z) in WALL[3:])]
    if across:
        walls = [*walls[3:], ((2.0, -2.0), (2.0, 3.0)), ((1.8, -2.0), (1.8, 3.0))]
    one = leaf(0.9, degrees)
    other = tuple((5.8 - x, y) for x, y in one)
    found = half_open([one, other], walls, of_doors=True)
    assert found[0] == (pytest.approx((2.0, 0.2)), pytest.approx((2.9, 0.2)), one[1])
    assert found[1] == (pytest.approx((3.8, 0.2)), pytest.approx((2.9, 0.2)), other[1])
    assert not half_open([one], walls)  # half as wide as its doorway
    assert not half_open([one, leaf(0.9, 180 - degrees - 30, (3.8, 0.2))], walls)  # they aren't alike


def test_the_other_sides_of_a_leaf(settings):
    """A door that is a wall for the rest of the lines isn't one for itself."""
    hinge, tip = leaf()
    aside = scale((-1.0, 1.0), THICK / math.sqrt(2))
    sides = [(hinge, tip), (add(hinge, aside), add(tip, aside)), (tip, add(tip, aside)), (hinge, add(hinge, aside))]
    found = half_open(sides, sides + WALL)
    assert set(found) == {0, 1}
    assert all(math.dist(door.leaf, tip) < 0.05 for door in found.values())
