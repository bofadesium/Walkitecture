"""Doors that are drawn as an open leaf, without the arc that it swings along (ARCHITECTURE.md §4.4).

Many American plans show doors like that, mostly half open. The leaf begins where a wall ends, and where the wall goes
on is as far from there as the leaf is long. Double doors have two that face each other.
"""

import math
from collections.abc import Callable, Iterator
from typing import NamedTuple

from app.schemas.building import Point2
from app.services.geometry import SegmentGrid, add, bounding_box, cross, dot, point_segment_distance, scale, sub, unit

WIDTH = 0.55, 1.3  # m
REACH = 0.1  # m: from the hinge to where the wall ends, along the wall
IN_WALL = 0.2  # m: and across it, where the leaf is in the middle of a thick wall
GAP = 0.85, 1.25  # between both parts of the wall, compared with the leaf: the frame is in it, too
OPEN = math.cos(math.radians(93)), math.cos(math.radians(15))  # of the angle between the leaf and the closed door
WIDE_OPEN = math.cos(math.radians(80))  # with a larger one, the leaf looks like the end of another wall
THICK = 0.08  # m: how thick a leaf is, at most
A_WALL = 0.048, 1.0  # m: and how thick a wall is. One that ends here has two faces that are as long
SAME = 0.05  # m beside a wall's face: that is still on it

Line = tuple[Point2, Point2]


class HalfOpen(NamedTuple):
    """A door that is drawn half open."""

    hinge: Point2
    closed: Point2  # where the closed door ends
    leaf: Point2  # where the open one does


def half_open(lines: list[Line], walls: list[Line], of_doors: bool = False) -> dict[int, HalfOpen]:
    """Which of some lines are the leaves of doors, and where these are. Each leaf of a double door is one, too.
    `walls`: the lines that walls are drawn with; `lines` may be among them, unless they are known to be `of_doors`."""
    grid = SegmentGrid(walls, cell=1.0)
    leaves = [(k, line) for k, line in enumerate(lines) if WIDTH[0] <= math.dist(*line) <= WIDTH[1]]
    both_ways = [way for _, line in leaves for way in (line, line[::-1])]
    hinges = SegmentGrid([(hinge, hinge) for hinge, _ in both_ways], cell=1.0)

    def facing(at: Point2, margin: float) -> list[Line]:
        """The leaves that may have their hinge near a point."""
        return [both_ways[n] for n in hinges.near(*at, *at, margin=margin)]

    found = {}
    for k, line in leaves:
        for hinge, tip in (line, line[::-1]):
            if door := _door(hinge, tip, walls, grid, facing, of_doors):
                found[k] = door
                break
    return found


def _door(
    hinge: Point2,
    tip: Point2,
    walls: list[Line],
    grid: SegmentGrid,
    facing: Callable[[Point2, float], list[Line]],
    of_doors: bool,
) -> HalfOpen | None:
    """The door whose leaf goes from its hinge to its tip, if there is one."""
    length, away = math.dist(hinge, tip), unit(sub(tip, hinge))

    def around(margin: float) -> list[Line]:
        return [walls[k] for k in grid.near(*bounding_box((hinge, tip)), margin=margin)]

    def without_leaf(near: list[Line]) -> list[Line]:
        return [line for line in near if not of_the_leaf(line, hinge, tip)]

    others = without_leaf(around(length + REACH))
    for line in others:
        beside = of_doors and abs(cross(away, unit(sub(line[1], line[0])))) <= 0.1  # open up to the next wall
        if point_segment_distance(tip, *line) <= THICK and not beside:
            return None
    best = None
    for end, d, size in _wall_ends(hinge, others):
        in_corner, there = not size, sub(hinge, end)
        if not OPEN[0] <= dot(d, away) <= OPEN[1]:
            continue
        # A leaf that is wide open looks like the end of another wall, and one in a corner like a rail along the wall.
        if dot(d, away) < WIDE_OPEN and not of_doors and (in_corner or _is_of_a_wall(hinge, tip, around(A_WALL[1]))):
            continue
        # The end of the wall beside the door is a line, too, and points into the room.
        leaves, (same_line, gap) = 1, _goes_on(end, d, length, others)
        if not gap and _other_leaf(hinge, tip, d, facing):
            leaves, (same_line, gap) = 2, _goes_on(end, d, 2 * length, without_leaf(around(3 * length)))
        if not gap or (in_corner and not same_line and leaves == 1 and not of_doors):
            continue  # nothing tells it from a line across a corner of the room
        fits = not in_corner, same_line, -round(abs(dot(d, there)), 2), size
        if best is None or fits > best[0]:
            # In the middle of the doorway: there may be a frame around it.
            first = add(hinge, scale(d, (gap - leaves * length) / 2 - dot(d, there)))
            best = fits, HalfOpen(first, add(first, scale(d, length)), tip)
    return best[1] if best else None


def _wall_ends(hinge: Point2, walls: list[Line]) -> Iterator[tuple[Point2, Point2, float]]:
    """Where a wall ends beside the hinge of a leaf, which way its doorway goes from there, and how long the wall is.
    In a corner of the room, that is at the face of the wall across, which has a length of 0 here."""
    for line in walls:
        size, along = math.dist(*line), unit(sub(line[1], line[0]))
        for end, d in ((line[1], along), (line[0], scale(along, -1.0))):
            if abs(dot(d, sub(hinge, end))) <= REACH and abs(cross(d, sub(hinge, end))) <= IN_WALL:
                yield end, d, size
        at, off = dot(along, sub(hinge, line[0])), cross(along, sub(hinge, line[0]))
        if SAME < at < size - SAME and abs(off) <= REACH:
            for way in (1.0, -1.0):
                yield add(line[0], scale(along, at)), scale((-along[1], along[0]), way), 0.0


def _is_of_a_wall(hinge: Point2, tip: Point2, lines: list[Line]) -> bool:
    """Whether another line goes beside this one that may be the other face of the same wall."""
    length, away = math.dist(hinge, tip), unit(sub(tip, hinge))
    for line in lines:
        (t0, off0), (t1, off1) = sorted((dot(away, sub(p, hinge)), cross(away, sub(p, hinge))) for p in line)
        beside = abs(off0 - off1) <= 0.02 and off0 * off1 > 0 and A_WALL[0] <= abs(off0) <= A_WALL[1]
        if beside and -A_WALL[1] <= t0 <= length / 2 <= t1 <= length + REACH:
            return True
    return False


def _other_leaf(hinge: Point2, tip: Point2, d: Point2, facing: Callable[[Point2, float], list[Line]]) -> bool:
    """Whether there is another leaf just like this one, which faces it from the other side of the doorway."""
    length = math.dist(hinge, tip)
    along, away = dot(d, sub(tip, hinge)), cross(d, sub(tip, hinge))
    far, reach = add(hinge, scale(d, 2 * length)), 2 * (GAP[1] - 1) * length
    for other, its_tip in facing(far, reach):
        beside = cross(d, sub(other, hinge))
        mirrored = -dot(d, sub(its_tip, other)) - along, cross(d, sub(its_tip, other)) - away
        if (
            GAP[0] <= dot(d, sub(other, hinge)) / (2 * length) <= GAP[1]
            and abs(beside) <= SAME
            and math.hypot(*mirrored) <= 0.15 * length
        ):
            return True
    return False


def of_the_leaf(line: Line, hinge: Point2, tip: Point2) -> bool:
    """Whether a line is the leaf itself, its other side or one of its ends."""
    d, away = unit(sub(line[1], line[0])), unit(sub(tip, hinge))
    aligned = min(abs(cross(d, away)), abs(dot(d, away))) <= 0.1
    return aligned and all(point_segment_distance(p, hinge, tip) <= THICK for p in line)


def _goes_on(end: Point2, d: Point2, length: float, walls: list[Line]) -> tuple[bool, float]:
    """How far it is to where there is a wall again, behind a doorway that is about as wide as its leaves: 0 if there
    is none. And whether that wall goes on along the same line as the one that ends here. If not, it is one across."""
    nearest, along = math.inf, False
    for line in walls:
        (t0, off0), (t1, off1) = ((dot(d, sub(p, end)), cross(d, sub(p, end))) for p in line)
        if max(abs(off0), abs(off1)) <= SAME:  # along the wall's face
            t0, t1 = sorted((t0, t1))
            if t0 >= SAME:
                if t0 <= nearest + SAME:
                    nearest, along = min(nearest, t0), True
            elif t1 > SAME and not GAP[0] * length <= t1 <= GAP[1] * length:  # that isn't a threshold
                return False, 0.0
        elif off0 * off1 <= 0 or min(abs(off0), abs(off1)) <= SAME:
            t = t0 + (t1 - t0) * abs(off0) / (abs(off0) + abs(off1))
            if SAME <= t < nearest - SAME:
                nearest, along = t, False
    return along, nearest if GAP[0] * length <= nearest <= GAP[1] * length else 0.0
