"""Lines that are no faces of walls, though they are on the same layer (ARCHITECTURE.md §4.4): the steps of stairs, the
joints between tiles, and what stands in front of a wall, such as a handrail. Most drawings have layers for them, but in
some, everything is on one.
"""

import math
from functools import cached_property

from app.schemas.building import Point2
from app.services.geometry import SegmentGrid, bounding_box, cross, dot, sub

STEP = 0.1, 0.5  # m, from one line to the next
ROW = 5  # such lines, at least
STAIR = 0.6, 2.5  # m: how wide a stair is. Then, one line less is enough if all begin and end beside each other
EVENLY = 0.06  # of a step: how much longer or shorter the next one may be
TOGETHER = 0.6  # of the shorter one of two lines: so much of it is beside the other one
FAR_ON = 0.05  # m: the face of a wall goes on at both sides of what stands in front of it
INTO_THE_ROOM = 0.3  # m: so long is the next wall, at least, where one ends at a corner
LONGER = 1.5  # than a step: a wall across, and not the side of a tile
DOORWAY = 1.5  # m: the next piece of a face is at most as far away
SAME_LINE = 0.01  # m
TOUCHING = 0.02  # m
PARALLEL = math.sin(math.radians(2.0))

Line = tuple[Point2, Point2]


class WallLines:
    """Lines on the layers of walls. `beside`: for each one the lines beside it, and how far to the left of it.
    `thinnest`: how thick walls are, at least."""

    def __init__(
        self, lines: list[Line], directions: list[Point2], beside: list[list[tuple[int, float]]], thinnest: float
    ):
        self.lines, self.directions, self.beside, self.thinnest = lines, directions, beside, thinnest

    @cached_property
    def _grid(self) -> SegmentGrid:
        return SegmentGrid(self.lines, cell=DOORWAY)

    def _along(self, i: int, k: int) -> tuple[float, float]:
        """From where to where line k goes, along line i."""
        a = self.lines[i][0]
        return tuple(sorted(dot(sub(p, a), self.directions[i]) for p in self.lines[k]))  # type: ignore[return-value]

    def rows(self) -> tuple[set[int], set[int]]:
        """Lines with others at both sides that are as far away, such as the steps of a stair. And the first and the
        last ones of these rows, which may be faces after all: a floor of tiles begins at a wall. If that is as thick
        as a tile is long, its other face is the first one, and this one can be told by the corners of the room."""
        nearby: list[list[tuple[int, float]]] = []  # for each line those that may be the next one, in both directions
        for i, others in enumerate(self.beside):
            length, near = math.dist(*self.lines[i]), []
            for k, offset in others:
                if STEP[0] <= abs(offset) <= STEP[1]:
                    lo, hi = self._along(i, k)
                    if min(hi, length) - max(lo, 0.0) >= TOGETHER * min(length, hi - lo):
                        near.append((k, offset))
            nearby.append(near)

        def after(i: int, first: int, step: float) -> int | None:
            """The line that comes after line i in a row that begins with another one."""
            turned = math.copysign(1.0, dot(self.directions[i], self.directions[first]))
            fits = [
                (abs(offset * turned - step), k)
                for k, offset in nearby[i]
                if abs(offset * turned - step) <= EVENLY * abs(step)
                and abs(cross(self.directions[k], self.directions[first])) <= PARALLEL
            ]
            return min(fits)[1] if fits else None

        inside: set[int] = set()
        ends: set[int] = set()
        for first, seconds in enumerate(nearby):
            for second, step in seconds:
                if after(first, first, -step) is not None:
                    continue  # it isn't the first one
                row = [first, second]
                while (following := after(row[-1], first, step)) is not None and following not in row:
                    row.append(following)
                steps_of_a_stair = STAIR[0] <= math.dist(*self.lines[first]) <= STAIR[1] and all(
                    self._alike(first, k) for k in row
                )
                if len(row) >= ROW - steps_of_a_stair:
                    inside.update(k for k in row[1:-1] if not self._is_a_face(k, abs(step)))
                    ends.update((first, row[-1]))
        return inside, ends - inside

    def _across(self, end: Point2, i: int) -> list[float]:
        """How far the lines go that begin at a point, across line i and to the left of it."""
        d = self.directions[i]
        return [
            cross(d, sub(q, p))
            for n in self._grid.near(*end, *end, margin=TOUCHING)
            for p, q in (self.lines[n], self.lines[n][::-1])
            if math.dist(p, end) <= TOUCHING and abs(cross(d, sub(q, p))) > TOUCHING
        ]

    def _is_a_face(self, k: int, step: float) -> bool:
        """Whether a line in a row looks like the face of a wall: at each end, the next wall begins, or the line that
        ends this one. A tile or a step has a side there, too, but so has the next one, on the other side."""
        for end in self.lines[k]:
            sides = self._across(end, k)
            both = any(side > 0 for side in sides) and any(side < 0 for side in sides)
            if not sides or (both and max(map(abs, sides)) < LONGER * step):
                return False
        return True

    def _alike(self, i: int, k: int) -> bool:
        """Whether two lines begin and end beside each other."""
        lo, hi = self._along(i, k)
        return max(abs(lo), abs(hi - math.dist(*self.lines[i]))) <= SAME_LINE

    def stands_before(self, i: int, k: int, offset: float) -> bool:
        """Whether line k, which goes beside line i, is something in front of a wall that has its face between them,
        such as a handrail."""
        lo, hi = self._along(i, k)
        side = math.copysign(1.0, offset)
        for face, off in self.beside[i]:
            if self.thinnest <= off * side < abs(offset) - 0.005:
                start, end = self._along(i, face)
                if start <= lo - FAR_ON and end >= hi + FAR_ON:
                    return self.just_ends(i, k, offset)
        return False

    def just_ends(self, i: int, k: int, offset: float) -> bool:
        """Whether line k, which goes beside line i, just ends at both sides. The face of a wall ends where another one
        begins that goes into the room, or a line that goes through the wall to its other face i. Or it goes on, maybe
        behind a door."""
        a, d, side = self.lines[i][0], self.directions[i], math.copysign(1.0, offset)
        for end in self.lines[k]:
            here = cross(d, sub(end, a)) * side
            if any(on * side <= TOUCHING - here or on * side >= INTO_THE_ROOM for on in self._across(end, i)):
                return False
        return not self._goes_on(k)

    def _goes_on(self, k: int) -> bool:
        """Whether another line goes on where this one ends, at most a doorway away."""
        a, d, length = self.lines[k][0], self.directions[k], math.dist(*self.lines[k])
        for n in self._grid.near(*bounding_box(self.lines[k]), margin=DOORWAY):
            if n != k and abs(cross(d, self.directions[n])) <= SAME_LINE:
                for p in self.lines[n]:
                    if abs(cross(d, sub(p, a))) <= SAME_LINE and -DOORWAY <= dot(d, sub(p, a)) <= length + DOORWAY:
                        return True
        return False
