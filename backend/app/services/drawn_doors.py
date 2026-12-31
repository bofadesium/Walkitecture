"""How the doors of a plan are drawn: which way they open, which ones have two leaves, and which doorways have no door.

A leaf's swing is a quarter circle: its middle is the hinge, one end is where the closed leaf ends, and the other one
where the open leaf does. `services/doors.py` hangs the doors of the 3D scene by what is noted here.
"""

import math
from collections.abc import Iterable, Iterator
from itertools import product
from typing import NamedTuple

from app.schemas.building import DoorSwing, Opening, Point2, Wall
from app.services.geometry import SegmentGrid, add, bounding_box, cross, dot, scale, sub, unit

Arc = tuple[Point2, Point2, Point2]  # the hinge and both ends of the quarter circle, in either order

MISS = 0.3  # of a doorway's width: how far from its two sides, and from each other, its leaves may end, all in all
AWAY = 0.3  # of its length: how far an open leaf reaches away from the wall, at least
HALF = 1 / 3  # of a double door's width: its narrower leaf, at least
MOST = 30  # halves of double doors that are looked at in one doorway: a drawing with more isn't one of a door


class _Leaf(NamedTuple):
    """A leaf as it is drawn, seen along its wall."""

    hinge: float  # m from the beginning of the doorway
    latch: float
    side: int  # that it opens to, as in DoorSwing

    @property
    def at_start(self) -> bool:
        return self.hinge < self.latch


def hang_as_drawn(walls: list[Wall], arcs: list[Arc]) -> None:
    """Notes for each door how many leaves it has and which way it opens, if the arcs tell."""
    for wall, opening, near in _doors(walls, [(hinge,) for hinge, _, _ in arcs]):
        leaves = [leaf for k in near for leaf in _leaves(wall, opening, arcs[k])]
        fits = [(_miss(opening, leaf), 1, leaf) for leaf in leaves]
        halves = [leaf for leaf in leaves if abs(leaf.latch - leaf.hinge) <= (1 - HALF + MISS) * opening.width][:MOST]
        for one, other in product(halves, repeat=2):
            if one.at_start and not other.at_start and one.side == other.side:
                fits.append((_miss_of_two(opening, one, other), 2, one))
        miss, count, leaf = min(fits, default=(math.inf, 0, None))
        if miss <= MISS * opening.width:
            opening.leaves, opening.swing = count, DoorSwing(at_start=leaf.at_start, side=leaf.side)


def leave_open(walls: list[Wall], doorways: list[list[Point2]]) -> None:
    """Notes which doorways are drawn without a door. `doorways`: the corners of each of them."""
    for wall, opening, near in _doors(walls, doorways):
        for corners in (doorways[k] for k in near):
            along = _along(wall, opening, corners)
            if along and abs(min(along)) + abs(max(along) - opening.width) <= MISS * opening.width:
                opening.leaves = 0


def _doors(walls: list[Wall], shapes: list[Iterable[Point2]]) -> Iterator[tuple[Wall, Opening, list[int]]]:
    """Every doorway, its wall, and which of the shapes are near it."""
    boxes = [bounding_box(shape) for shape in shapes]
    grid = SegmentGrid([((x0, y0), (x1, y1)) for x0, y0, x1, y1 in boxes], cell=1.0)
    for wall in walls:
        for opening in wall.openings:
            if opening.type == "door" and wall.length > 0:
                d = unit(sub(wall.end, wall.start))
                sides = [add(wall.start, scale(d, t)) for t in (opening.offset, opening.offset + opening.width)]
                yield wall, opening, grid.near(*bounding_box(sides), margin=max(wall.thickness, 0.3))


def _along(wall: Wall, opening: Opening, points: Iterable[Point2]) -> list[float] | None:
    """Where points are along a wall, from the beginning of a doorway in it. None if one of them isn't in the wall."""
    d = unit(sub(wall.end, wall.start))
    if any(abs(cross(d, sub(p, wall.start))) > max(wall.thickness, 0.3) for p in points):
        return None
    return [dot(sub(p, wall.start), d) - opening.offset for p in points]


def _leaves(wall: Wall, opening: Opening, arc: Arc) -> Iterator[_Leaf]:
    """What an arc may be in a wall: either of its ends may be that of the closed leaf."""
    hinge, *ends = arc
    d = unit(sub(wall.end, wall.start))
    for latch, tip in (ends, ends[::-1]):
        away = cross(d, sub(tip, hinge))
        along = _along(wall, opening, (hinge, latch))
        if along and abs(away) >= AWAY * math.dist(hinge, tip):
            yield _Leaf(*along, side=1 if away > 0 else -1)


def _miss(opening: Opening, leaf: _Leaf) -> float:
    """How far a leaf is from filling a doorway: at both sides together."""
    return abs(min(leaf.hinge, leaf.latch)) + abs(max(leaf.hinge, leaf.latch) - opening.width)


def _miss_of_two(opening: Opening, one: _Leaf, other: _Leaf) -> float:
    """The same for the two leaves of a double door. `one` has its hinge where the doorway begins."""
    if min(one.latch - one.hinge, other.hinge - other.latch) < HALF * opening.width:
        return math.inf
    return abs(one.hinge) + abs(other.hinge - opening.width) + abs(one.latch - other.latch)
