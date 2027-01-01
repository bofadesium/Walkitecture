"""Lines on the layer of the walls that are no walls: steps, tiles and what stands in front of a wall
(ARCHITECTURE.md §4.4)."""

import pytest

from tests.test_visible import PIECES, draw_door, draw_house, draw_walls, draw_window, drawing, is_the_house, parse


def lines(layout, *ends):
    for a, b in ends:
        layout.add_line(a, b, dxfattribs={"layer": "A-WALL"})


def box(layout, x0, y0, x1, y1):
    layout.add_lwpolyline([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], close=True, dxfattribs={"layer": "A-WALL"})


def steps(layout, x0, x1, y, deep=0.28, count=9):
    lines(layout, *(((x0, y + n * deep), (x1, y + n * deep)) for n in range(count)))


@pytest.mark.parametrize("deep", [0.23, 0.28, 0.33])
@pytest.mark.parametrize("count", [4, 5, 9])
def test_the_steps_of_a_stair(settings, deep, count):
    """Two steps that follow each other look like the faces of a wall as thick as a step is deep."""
    doc, msp = drawing()
    draw_house(msp)
    steps(msp, 1.5, 2.6, 1.6, deep, count)
    is_the_house(parse(doc, settings))


def test_a_stair_from_wall_to_wall(settings):
    """Between the outer wall and the one inside, with a line that shows that it goes on above, and with handrails."""
    doc, msp = drawing()
    draw_house(msp)
    steps(msp, 0.3, 3.95, 2.0, count=6)
    lines(msp, *(((0.3, 3.68 + n * 0.28), (3.3 - n, 3.68 + n * 0.28)) for n in range(3)), ((0.3, 4.4), (3.9, 3.6)))
    box(msp, 0.4, 1.9, 0.44, 3.5)
    is_the_house(parse(doc, settings))


@pytest.mark.parametrize("size", [0.2, 0.3, 0.4])
def test_a_floor_of_tiles(settings, size):
    """In the room at the right below: its lines begin at the faces of the walls and end there."""
    doc, msp = drawing()
    draw_house(msp)
    (x0, y0), (x1, y1) = (4.05, 0.3), (7.7, 2.45)
    lines(msp, *(((x0 + n * size, y0), (x0 + n * size, y1)) for n in range(1, int((x1 - x0) / size))))
    lines(msp, *(((x0, y0 + n * size), (x1, y0 + n * size)) for n in range(1, int((y1 - y0) / size))))
    is_the_house(parse(doc, settings))


@pytest.mark.parametrize(
    "rail",
    [
        (0.4, 1.5, 0.44, 3.0),
        (0.4, 0.7, 0.44, 4.3),  # nearly as long as the room
        (7.56, 3.0, 7.6, 3.5),
        (4.15, 2.3, 7.0, 2.34),  # at a thin wall
        (1.0, 4.56, 3.0, 4.6),
    ],
)
def test_what_stands_in_front_of_a_wall(settings, rail):
    """Such as a handrail: together with the wall's other face, it looked like a thicker wall. That left a gap in the
    real one at both sides, or no wall at all."""
    doc, msp = drawing()
    draw_house(msp)
    box(msp, *rail)
    is_the_house(parse(doc, settings))


def walls_of(result):
    return sorted((w.thickness, *(round(v, 2) for v in (*w.start, *w.end))) for w in result.building.walls)


def test_a_wall_goes_on_at_both_sides_of_a_thicker_part(settings):
    """Such as a chimney that is drawn over it. What was left of the wall was too short for one, compared with all
    of it."""
    doc, msp = drawing()
    box(msp, 0, 0, 8, 5)
    box(msp, 0.3, 0.3, 7.7, 4.7)
    box(msp, 3, 4.55, 5, 5)
    walls = [w for w in parse(doc, settings).building.walls if min(w.start[1], w.end[1]) > 4]
    along = sorted((min(w.start[0], w.end[0]), max(w.start[0], w.end[0]), w.thickness) for w in walls)
    assert [t for *_, t in along] == [0.3, 0.45, 0.3]
    assert along[0][0] == pytest.approx(0.15, abs=0.02) and along[-1][1] == pytest.approx(7.85, abs=0.02)
    assert [b[0] - a[1] for a, b in zip(along, along[1:], strict=False)] == pytest.approx([0, 0], abs=0.02)


def test_cavity_walls_are_as_thick_as_they_are(settings):
    """The lines between their faces go on farther than the face in the room, because there are other walls at its
    ends."""
    doc, msp = drawing()
    for t in (0.0, 0.12, 0.2, 0.32):
        corners = [(t, t), (8 - t, t), (8 - t, 5 - t), (t, 5 - t)]
        msp.add_lwpolyline(corners, close=True, dxfattribs={"layer": "A-WALL"})
    result = parse(doc, settings)
    assert {w.thickness for w in result.building.walls} == {0.32}
    assert len(result.building.walls) == 4


def test_two_walls_with_a_shaft_between_them(settings):
    """As wide as the walls are thick, but longer than a stair is wide."""
    doc, msp = drawing()
    draw_walls(msp, pieces=PIECES[:6])
    draw_window(msp)
    draw_door(msp, ((1.0, 0.3), (1.9, 0.3), (1.0, 1.2)))
    for x in (3.0, 3.6):
        box(msp, x, 0.3, x + 0.3, 4.7)
    walls = walls_of(parse(doc, settings))
    assert [(0.3, 3.15, 0.15), (0.3, 3.75, 0.15)] == [w[:3] for w in walls if round(w[1], 1) in (3.1, 3.2, 3.7, 3.8)]
