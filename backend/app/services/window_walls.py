"""Walls that are one window from side to side (ARCHITECTURE.md §4.4).

Nothing is drawn of such a wall but its windows, which stand between the walls at both sides. So the wall is where they
are: a row of windows, with the doors among them, becomes one piece of wall.
"""

import math
from collections import defaultdict
from collections.abc import Iterable
from typing import NamedTuple

from app.schemas.building import Point2
from app.services.geometry import SegmentGrid, bounding_box, cross, dot, line_intersection, sub, unit

PARALLEL = math.sin(math.radians(3.0))
POST = 0.5  # m: the widest post between two windows of a row that isn't drawn as a wall
FRAME = 0.25  # m: how far from a window the wall beside it begins at most
BESIDE = 0.3  # m: how far from its wall a window is drawn at most, and a door from the glass beside it
IN_FRONT = 1.0  # m: a single line that is no farther from a wall belongs to it, like one for the curtains
CLOSE = 0.05  # m: lines that are no farther apart are drawn at one place
MIN_LENGTH = 0.5  # m: what is shorter is no window
THINNEST = 0.1  # m: where only the glass is drawn, the wall is thicker
MOST_LINES = 30  # of a window that tell its direction: the longest ones

Line = tuple[Point2, Point2]
Span = tuple[float, float]


class _Strip(NamedTuple):
    """A wall or a window as a rectangle in direction `d`: from where to where it goes along it and across it, to the
    left, both seen from `start`."""

    start: Point2
    d: Point2
    along: Span
    across: Span
    drawn: float = 0.0  # m of lines along it, all together

    @property
    def length(self) -> float:
        """How long it is."""
        return self.along[1] - self.along[0]

    @property
    def thickness(self) -> float:
        """How thick it is."""
        return self.across[1] - self.across[0]

    def at(self, along: float, across: float) -> Point2:
        """A point by its place in the strip."""
        (x, y), (dx, dy) = self.start, self.d
        return x + dx * along - dy * across, y + dy * along + dx * across

    @property
    def is_double(self) -> bool:
        """Whether two lines or more go along it. A single one can be a lot of things: an open window, a curtain."""
        return self.drawn > 1.5 * self.length

    @property
    def ends(self) -> tuple[Point2, Point2]:
        """Where the line along its middle begins and ends."""
        middle = sum(self.across) / 2
        return self.at(self.along[0], middle), self.at(self.along[1], middle)

    @property
    def corners(self) -> list[Point2]:
        """Its four corners."""
        return [self.at(t, n) for t in self.along for n in self.across]

    def seen(self, points: Iterable[Point2]) -> tuple[Span, Span]:
        """From where to where some points go along it and across it."""
        offsets = [sub(p, self.start) for p in points]
        ts, ns = [dot(q, self.d) for q in offsets], [cross(self.d, q) for q in offsets]
        return (min(ts), max(ts)), (min(ns), max(ns))

    def distance(self, p: Point2) -> float:
        """How far a point is from it."""
        along, across = self.seen([p])
        return math.hypot(max(0.0, _gap(self.along, along)), max(0.0, _gap(self.across, across)))

    def is_parallel(self, other: "_Strip") -> bool:
        """Whether another one goes in the same direction, or in the opposite one."""
        return abs(cross(self.d, other.d)) <= PARALLEL


def jambs(windows: list[list[Line]], max_t: float) -> dict[int, int]:
    """Which lines of windows only go across another one, at its end or at a post, both by number.

    Where a window reaches from wall to wall, its end lies along the next wall and would be a window there.
    """
    strips = [_strip(lines) for lines in windows]
    grid = _grid(strips)
    out = {}
    for k, line in enumerate(strips):
        if line.length > max_t + CLOSE:
            continue
        best = None
        for j in grid.near(*bounding_box(line.corners), margin=2 * CLOSE):
            other = strips[j]
            along, across = other.seen(line.corners)
            if other.length < 1.25 * line.length or along[1] - along[0] > line.length / 2:
                continue
            away = max(0.0, _gap(other.along, along))
            if away <= 2 * CLOSE and _gap(other.across, across) <= CLOSE:
                best = min(best or (away, -other.length, j), (away, -other.length, j))
        if best:
            out[k] = best[2]
    return out


def window_walls(
    windows: list[list[Line]], doorways: list[list[Line]], walls: list[tuple[Point2, Point2, float]], max_t: float
) -> list[tuple[Point2, Point2, float]]:
    """The walls that are nothing but `windows`: the middle of each and its thickness, like the `walls` found before."""
    found = [_strip([(a, b)])._replace(across=(-t / 2, t / 2)) for a, b, t in walls if math.dist(a, b) > 0.01]
    grid = _grid(found)

    def beside(row: _Strip) -> list[_Strip]:
        """The walls that a row of windows may be in, or end at."""
        return [found[k] for k in grid.near(*bounding_box(row.corners), margin=IN_FRONT)]

    def is_held(row: _Strip, end: Point2, rows: list[_Strip]) -> bool:
        """Whether a row ends at a wall or at another row, as in a bay window."""
        others = [other for other in rows if other is not row and other.is_double] if row.is_double else []
        return any(other.distance(end) <= FRAME for other in (*beside(row), *others))

    rows = _rows(windows, doorways, max_t)
    missing = [row for row in rows if not any(_is_in(row, wall) for wall in beside(row))]
    while (held := [row for row in missing if all(is_held(row, end, missing) for end in row.ends)]) != missing:
        missing = held
    out = []
    for row in missing:
        near = beside(row)
        in_line = _in_line(row, near) or row._replace(across=_at_least(THINNEST, row.across))
        near += [other for other in missing if other is not row]
        out.append((*(_meeting(in_line, end, near) for end in in_line.ends), in_line.thickness))
    return out


def _rows(windows: list[list[Line]], doorways: list[list[Line]], max_t: float) -> list[_Strip]:
    """Windows that stand side by side as one strip, with the doors among them. Some are drawn as single lines."""
    strips = [_strip(lines) for lines in (*windows, *doorways)]
    grid = _grid(strips)
    pairs = []
    for i, strip in enumerate(strips):
        for j in grid.near(*bounding_box(strip.corners), margin=max(POST, max_t)):
            if j < i and (away := _apart(strip, strips[j], CLOSE if i < len(windows) else BESIDE)) is not None:
                pairs.append((away, i, j))

    group = list(range(len(strips)))
    glass = dict(enumerate(strips[: len(windows)]))  # what is around all windows of a group

    def first(k: int) -> int:
        """The number that a group goes by."""
        while group[k] != k:
            group[k] = group[group[k]]
            k = group[k]
        return k

    for _, i, j in sorted(pairs):  # the lines of one window first, then what is farther away
        i, j = first(i), first(j)
        around = _around(glass[i], glass[j]) if i in glass and j in glass else glass.get(i) or glass.get(j)
        if i == j or (around and around.thickness > max_t + CLOSE):
            continue
        group[i] = j
        glass.pop(i, None)
        if around:
            glass[j] = around
    doors: dict[int, list[Point2]] = defaultdict(list)
    for k in range(len(windows), len(strips)):
        doors[first(k)] += strips[k].corners

    rows = [row._replace(along=row.seen([*row.corners, *doors[k]])[0]) for k, row in glass.items()]
    out: list[_Strip] = []
    for row in sorted(rows, key=lambda row: -row.drawn):
        if row.length < MIN_LENGTH or row.thickness > max_t + CLOSE:
            continue
        # A line from corner to corner in a window is none of its own, and neither is one for the curtains.
        inside = any(all(other.distance(corner) <= 2 * CLOSE for corner in row.corners) for other in out)
        if not inside and not any(_is_in(row, other) for other in out):
            out.append(row)
    return out


def _around(a: _Strip, b: _Strip) -> _Strip:
    """The strip around two others, in the direction of the longer one."""
    if a.length < b.length:
        a, b = b, a
    along, across = a.seen([*a.corners, *b.corners])
    return _Strip(a.start, a.d, along, across, a.drawn + b.drawn)


def _strip(lines: list[Line]) -> _Strip:
    """The strip around some lines, in the direction of the longest ones."""
    turned = sorted(((math.dist(a, b), unit(sub(b, a))) for a, b in lines), reverse=True)[:MOST_LINES]

    def along_it(d: Point2) -> list[float]:
        """How long the lines in one direction are."""
        return [length for length, way in turned if abs(cross(d, way)) <= PARALLEL]

    # The ends of a short window in a thick wall are longer than its glass if one adds them up, but not one by one.
    _, _, d = max((round(sum(length**2 for length in along_it(d)), 3), length, d) for length, d in turned)
    strip = _Strip(lines[0][0], d, (0.0, 0.0), (0.0, 0.0), sum(along_it(d)))
    along, across = strip.seen(p for line in lines for p in line)
    return strip._replace(along=along, across=across)


def _grid(strips: list[_Strip]) -> SegmentGrid:
    """To look up the strips near a place."""
    boxes = [bounding_box(strip.corners) for strip in strips]
    return SegmentGrid([((x0, y0), (x1, y1)) for x0, y0, x1, y1 in boxes], cell=1.0)


def _gap(a: Span, b: Span) -> float:
    """How far two spans are apart. If they overlap, it is less than nothing by what they have in common."""
    return max(a[0], b[0]) - min(a[1], b[1])


def _apart(a: _Strip, b: _Strip, jog: float) -> float | None:
    """How far two strips are apart from side to side, if they may be lines of one window, or openings of one row, which
    are in line but for a small `jog`."""
    if not a.is_parallel(b):
        return None
    if a.length < b.length:
        a, b = b, a
    along, across = a.seen(b.corners)
    away = max(0.0, _gap(a.across, across))
    return away if _gap(a.along, along) <= (POST if away <= jog else -CLOSE) else None


def _is_in(row: _Strip, wall: _Strip) -> bool:
    """Whether a wall goes through a row of windows, or beside it. The row may be one of windows as well."""
    along, across = row.seen(wall.corners)
    goes_along = row.is_parallel(wall) and _gap(row.across, across) <= (BESIDE if row.is_double else IN_FRONT)
    return goes_along and -_gap(row.along, along) > row.length / 2


def _in_line(row: _Strip, walls: list[_Strip]) -> _Strip | None:
    """A row of windows as a part of the wall that goes on from it, if there is one: in its line and as thick."""
    best = None
    for wall in walls:
        along, across = row.seen(wall.corners)
        if row.is_parallel(wall) and _gap(row.along, along) <= BESIDE and _gap(row.across, across) <= BESIDE:
            best = max(best or (wall.length, across), (wall.length, across))
    return row._replace(across=best[1]) if best else None


def _at_least(size: float, span: Span) -> Span:
    """A span, made wider on both sides if it is less than `size`."""
    more = max(0.0, size - (span[1] - span[0])) / 2
    return span[0] - more, span[1] + more


def _meeting(row: _Strip, end: Point2, near: list[_Strip]) -> Point2:
    """Where a row of windows meets the middle of the wall that it ends at."""
    best = None
    for other in near:
        away = other.distance(end)
        if away <= FRAME and abs(cross(row.d, other.d)) > 0.25 and (hit := line_intersection(*row.ends, *other.ends)):
            if math.dist(hit, end) <= other.thickness + FRAME and (best is None or away < best[0]):
                best = (away, hit)
    return best[1] if best else end
