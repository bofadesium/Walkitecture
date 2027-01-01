"""The walls of a drawing that shows both faces of each, as most CAD drawings do (ARCHITECTURE.md §4.4).

Which two of the lines on the layers of walls belong together? Those that are farthest apart come first, up to the
usual thickness of a wall, so that one with several layers stays one. What is left over then may be a wall as thick as
in old houses.
"""

import math
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable
from dataclasses import dataclass
from typing import NamedTuple

from app.schemas.building import Point2
from app.services.geometry import (
    MIN_OPENING_WIDTH,
    MIN_WALL_LENGTH,
    SegmentGrid,
    add,
    bounding_box,
    cross,
    dot,
    scale,
    sub,
    unit,
)
from app.services.wall_lines import WallLines

MAX_BRIDGE_GAP = 4.0  # m: largest wall gap an opening may bridge
JAMB_REACH = 0.45  # m: an extended wall end this close to another wall has reached the far jamb
# Floor tiles drawn as 0.25 m line grids on the wall layer used to pair with a real wall's face (ranked
# widest-gap-first they claimed slices of it) and block the real partition. Pairs overlapping less than
# MIN_PAIR_OVERLAP are "short": they rank after all long pairs, and count only when they cover most of both
# lines (a pier's two short faces), not a short line against a long face.
MIN_PAIR_OVERLAP = 0.3
SHORT_PAIR_SHARE = 0.6
# Beside a door or a window, what is left of a wall is often shorter than the wall is thick. The shape of such a stub
# doesn't tell which of its lines are the faces and which the ends, so it counts where it goes on from a longer piece.
MIN_STUB = 0.03
FREE_SHARE = 0.6  # of a pair of lines that another wall may have used a part of: with less, they are no wall
PARALLEL_SIN = math.sin(math.radians(2.0))

Line = tuple[Point2, Point2]
Span = tuple[float, float]  # from where to where along a line


@dataclass
class Centerline:
    """A wall as a center line from a to b with a thickness, before it becomes a Wall."""

    a: Point2
    b: Point2
    thickness: float
    round: bool = False  # a piece of a round wall

    @property
    def length(self) -> float:
        """Length of the center line."""
        return math.dist(self.a, self.b)


class _Pair(NamedTuple):
    """Two lines beside each other. Line j is to the left of line i (`side` 1.0) or to the right of it (-1.0)."""

    i: int
    j: int
    lo: float  # from where to where they are beside each other, along line i
    hi: float
    gap: float
    side: float

    @property
    def length(self) -> float:
        return self.hi - self.lo

    @property
    def is_short(self) -> bool:
        return self.length < MIN_PAIR_OVERLAP or self.length < 1.02 * self.gap


class DoubleLines:
    """The walls that have their faces among `lines`, from `thinnest` to `thickest`.

    A long face may belong to several shorter ones. Lines inside a wall (the inner leaves of cavity walls) belong to
    it, so that they form no thinner one. `no_walls` are the lines that are none of a wall, such as steps. Lines that
    are left over may be the faces of walls up to `most`, as in old houses. `guessed`: nothing says that the lines are
    about walls, so that some may be furniture. `dashed`: which lines have dashes. Such a line is a face only where
    the other one is none of them, as when a wall is drawn up to the middle because its other half is the neighbors'.
    """

    def __init__(
        self,
        lines: list[Line],
        thinnest: float,
        thickest: float,
        most: float = 0.0,
        guessed: bool = False,
        dashed: Collection[int] = (),
    ):
        self.lines, self.thinnest, self.thickest, self._dashed = lines, thinnest, thickest, set(dashed)
        self._directions = [unit(sub(b, a)) for a, b in lines]
        self._beside: list[list[tuple[int, float]]] = [[] for _ in lines]  # (another line, how far to the left of it)
        # Partners lie within `thickest` of each other, so only nearby lines need the exact checks below
        # (all-pairs was ~36M comparisons on a 44k-entity drawing).
        self._grid = SegmentGrid(lines, cell=max(1.0, 2 * thickest))
        pairs, stubs = self._find_pairs()
        self._among = WallLines(lines, self._directions, self._beside, thinnest)
        self.no_walls, self._ends_of_rows = self._among.rows()
        self._pairs = self._in_order([pair for pair in pairs if self._are_faces(pair)])
        self._stubs = sorted((s for s in stubs if self._are_faces(s)), key=lambda s: (-s.gap, -s.length, s))
        self._openings, self._before = _Openings([]), []
        self._thick: tuple[list[_Pair], list[_Pair]] = [], []  # walls that are thicker than usual, and their stubs
        self._choose(solid_only=True)
        if (most > thickest and any(self._find_thick(most, guessed))) or self._dashed:
            self._choose()

    def around(self, openings: list[list[Point2]]) -> list[Centerline]:
        """The walls, when one knows the points of each door and window, too: some outer walls are nothing but windows
        with short piers between them."""
        if left := _Openings(openings).without_wall(self.walls):
            self._openings, self._before = _Openings(left), list(self.walls)
            self._choose()
        return self.walls

    @property
    def left_over(self) -> list[int]:
        """The longer lines that are in no wall."""
        return [
            k
            for k, ((a, b), used) in enumerate(zip(self.lines, self._used, strict=True))
            if not used and k not in self.no_walls and math.dist(a, b) > self.thickest
        ]

    def _pair(self, i: int, j: int) -> _Pair | None:
        """Two lines, if one goes beside the other."""
        (a, b), (c, d), di = self.lines[i], self.lines[j], self._directions[i]
        if abs(cross(di, self._directions[j])) > PARALLEL_SIN:
            return None
        off_c, off_d = cross(di, sub(c, a)), cross(di, sub(d, a))
        if off_c * off_d <= 0 or abs(off_c - off_d) > 0.02:
            return None
        tc, td = dot(sub(c, a), di), dot(sub(d, a), di)
        lo, hi = max(0.0, min(tc, td)), min(math.dist(a, b), max(tc, td))
        offset = (off_c + off_d) / 2
        return _Pair(i, j, lo, hi, abs(offset), math.copysign(1.0, offset)) if hi - lo > 0.01 else None

    def _find_pairs(self) -> tuple[list[_Pair], list[_Pair]]:
        """The pairs of lines that may be the two faces of a wall, and its stubs. Some may be both."""
        pairs, stubs = [], []
        for i, (a, b) in enumerate(self.lines):
            for j in self._grid.near(*bounding_box((a, b)), margin=self.thickest + 0.05):
                pair = self._pair(i, j) if j > i else None
                if not pair or pair.gap > self.thickest:
                    continue
                self._beside[i].append((j, pair.side * pair.gap))
                self._beside[j].append((i, cross(self._directions[j], sub(a, self.lines[j][0]))))
                if pair.gap < self.thinnest or pair.length < MIN_STUB:
                    continue
                # A short line against a long face is pattern work (tiles), not a wall piece.
                longer = max(math.dist(a, b), math.dist(*self.lines[j]))
                pattern = pair.length < MIN_PAIR_OVERLAP and pair.length < SHORT_PAIR_SHARE * longer
                if pattern or pair.length < 1.02 * pair.gap:
                    stubs.append(pair)
                if not pattern and pair.length >= max(MIN_WALL_LENGTH, pair.gap):
                    pairs.append(pair)
        return pairs, stubs

    def _both_ways(self, pair: _Pair) -> tuple[tuple[int, int, float], tuple[int, int, float]]:
        """A pair seen from each of its lines: that one, the other one, and how far to the left of it."""
        i, j, offset = pair.i, pair.j, pair.side * pair.gap
        return (i, j, offset), (j, i, offset * (-1 if dot(self._directions[i], self._directions[j]) > 0 else 1))

    def _are_faces(self, pair: _Pair) -> bool:
        """Whether both lines may be faces of a wall at all."""
        both = {pair.i, pair.j}
        if both & self.no_walls or both <= self._dashed:
            return False
        return not any(self._among.stands_before(*way) for way in self._both_ways(pair))

    def _parts(self, pair: _Pair) -> tuple[tuple[int, Span], tuple[int, Span]]:
        """Which part of each of its lines a pair is about."""
        i, j, a, d = pair.i, pair.j, self.lines[pair.i][0], self._directions[pair.i]
        ends = (add(a, scale(d, t)) for t in (pair.lo, pair.hi))
        return (i, (pair.lo, pair.hi)), (j, _param_range(self.lines[j], self._directions[j], *ends))

    def _in_order(self, pairs: list[_Pair]) -> list[tuple[bool, _Pair]]:
        """The pairs in the order in which they get their faces, and whether each comes after all stubs.

        Long pairs claim their faces first (widest gap first among them, so cavity walls stay whole), then stubs of the
        walls found so far; short pairs (piers beside windows) only get lines nobody else took. Where a line may be the
        face of a wall or belong to something beside it, the wall counts. Of gaps that are as wide, the one beside a
        line without another partner is first: the next one is between walls.
        """
        doubtful = [
            bool({pair.i, pair.j} & self._ends_of_rows)
            or any(self._among.just_ends(*way) for way in self._both_ways(pair))
            for pair in pairs
        ]
        faces: list[list[Span]] = [[] for _ in self.lines]
        for pair, not_sure in zip(pairs, doubtful, strict=True):
            for k, part in () if not_sure else self._parts(pair):
                faces[k].append(part)
        last = [
            pair.is_short
            or bool({pair.i, pair.j} & self._dashed)
            or (not_sure and any(_free(*part, faces[k]) != [part] for k, part in self._parts(pair)))
            for pair, not_sure in zip(pairs, doubtful, strict=True)
        ]
        partners = Counter(k for pair in pairs for k in (pair.i, pair.j))

        def rank(entry: tuple[bool, _Pair]) -> tuple:
            is_last, pair = entry
            return is_last, round(-pair.gap, 3), min(partners[pair.i], partners[pair.j]), -pair.length, pair

        return sorted(zip(last, pairs, strict=True), key=rank)

    def _choose(self, solid_only: bool = False) -> None:
        """Find the walls. `solid_only`: only those with two faces that are no dashed lines."""
        self.walls: list[Centerline] = []
        self._used: list[list[Span]] = [[] for _ in self.lines]
        self._walls_of: list[list[Centerline]] = [[] for _ in self.lines]  # those that a line is a face of
        self._thick_walls: list[Centerline] = []
        self._accept_thick(*self._thick)
        self._thick_walls = list(self.walls)
        at = 0
        for is_last, pair in [*self._pairs, (True, None)]:
            while at < len(self._stubs) and (is_last or self._stubs[at].gap > pair.gap + 0.005):
                self._accept(self._stubs[at], stub=True)
                at += 1
            if pair and not (solid_only and {pair.i, pair.j} & self._dashed):
                self._accept(pair)

    def _free_parts(self, pair: _Pair, used: list[list[Span]]) -> list[_Pair]:
        """The parts of a pair that no wall has a face in."""
        di, dj, c = self._directions[pair.i], self._directions[pair.j], self.lines[pair.j][0]
        there = (tuple(add(c, scale(dj, t)) for t in span) for span in used[pair.j])
        taken = [*used[pair.i], *(_param_range(self.lines[pair.i], di, *ends) for ends in there)]
        return [pair._replace(lo=lo, hi=hi) for lo, hi in _free(pair.lo, pair.hi, taken)]

    def _accept(self, pair: _Pair, stub: bool = False) -> None:
        """Make a wall of a pair of lines, unless one of them belongs to another wall already."""
        free = self._free_parts(pair, self._used)
        if sum(part.length for part in free) < FREE_SHARE * pair.length:
            return
        longest = max(free, key=lambda part: part.length)
        for part in [longest] if stub else free:
            if part is longest or part.length >= max(MIN_PAIR_OVERLAP, pair.gap):
                self._build(part, stub)

    def _build(self, pair: _Pair, stub: bool) -> None:
        """Make a wall of this part of two lines."""
        i, j, lo, hi, gap, side = pair
        a, di, dj = self.lines[i][0], self._directions[i], self._directions[j]
        pa, pb = add(a, scale(di, lo)), add(a, scale(di, hi))
        shift = scale((-di[1], di[0]), side * gap / 2)
        wall = Centerline(add(pa, shift), add(pb, shift), gap)
        if stub and not self._goes_on(wall) and not self._beside_opening(wall):
            return
        if any(_is_a_slice(wall, other) or _is_in(wall, other) for other in self._thick_walls):
            return
        self.walls.append(wall)
        self._walls_of[i].append(wall)
        self._walls_of[j].append(wall)
        self._used[i].append((lo, hi))
        self._used[j].append(_param_range(self.lines[j], dj, pa, pb))
        # Absorb lines strictly inside this band over the accepted interval.
        for k, offset in self._beside[i]:
            if k == j or not 0.005 < offset * side < gap - 0.005:
                continue
            c, d = self.lines[k]
            tk = sorted((dot(sub(c, a), di), dot(sub(d, a), di)))
            olo, ohi = max(lo, tk[0]), min(hi, tk[1])
            if ohi - olo > 0.01:
                ends = add(a, scale(di, olo)), add(a, scale(di, ohi))
                self._used[k].append(_param_range(self.lines[k], self._directions[k], *ends))
        # The lines across its ends are no faces, though such a jamb often has another line beside it.
        for k in self._lines_across(wall):
            self._used[k].append((0.0, math.dist(*self.lines[k])))

    def _lines_across(self, wall: Centerline) -> list[int]:
        """The lines that go across a wall at one of its ends."""
        d = unit(sub(wall.b, wall.a))
        return [
            k
            for end in (wall.a, wall.b)
            for k in self._grid.near(*end, *end, margin=wall.thickness / 2 + 0.01)
            if abs(dot(self._directions[k], d)) < PARALLEL_SIN and all(_within(p, wall, 0.01) for p in self.lines[k])
        ]

    # --- Walls that are thicker than usual ---

    def _find_thick(self, most: float, guessed: bool) -> tuple[list[_Pair], list[_Pair]]:
        """The walls that are thicker than usual: lines that are left over, up to `most` apart, with nothing between
        them. The closest ones first. And what may be a stub of them: it isn't longer than they are thick, or the lines
        of a table look the same."""
        usual = len(self.walls)
        along: list[list[Span]] = [[] for _ in self.lines]  # where there are walls already
        for wall in self.walls:
            if wall.length <= self.thickest:  # it may be only a corner of a thick one
                continue
            d, reach = unit(sub(wall.b, wall.a)), wall.thickness / 2 + 0.02
            for k in self._grid.near(*bounding_box((wall.a, wall.b)), margin=reach):
                is_along = abs(cross(d, self._directions[k])) <= PARALLEL_SIN
                if is_along and all(abs(cross(d, sub(p, wall.a))) <= reach for p in self.lines[k]):
                    along[k].append(_param_range(self.lines[k], self._directions[k], wall.a, wall.b))
        left = [
            k
            for k, line in enumerate(self.lines)
            if k not in self.no_walls | self._dashed
            and any(hi - lo >= MIN_STUB for lo, hi in _free(0.0, math.dist(*line), along[k]))
        ]
        grid = SegmentGrid([self.lines[k] for k in left], cell=1.0)
        found = []
        for n, i in enumerate(left):
            for m in grid.near(*bounding_box(self.lines[i]), margin=most):
                pair = self._pair(i, left[m]) if m > n else None
                if pair and self.thickest < pair.gap <= most:
                    parts = [part for part in self._free_parts(pair, along) if part.length >= MIN_STUB]
                    found += [part for part in parts if self._is_solid(part)]
        partners = Counter(k for pair in found for k in (pair.i, pair.j))
        found.sort(
            key=lambda pair: (
                any(self._among.just_ends(*way) for way in self._both_ways(pair)),
                round(pair.gap, 3),
                min(partners[pair.i], partners[pair.j]),
                -pair.length,
                pair,
            )
        )
        stubs, waiting = [], []
        for pair in found:
            is_stub = pair.length < most or (guessed and self._is_a_box(pair))
            (stubs if is_stub else waiting).append(pair)
        sure: list[_Pair] = []
        while now := self._met(waiting) if guessed else waiting:
            self._accept_thick(now, stubs)
            sure += now
            waiting = [pair for pair in waiting if pair not in set(now)]  # some end at those that were just found
        if len(self.walls) > usual:
            self._thick = sure, stubs + waiting
        return self._thick

    def _accept_thick(self, sure: list[_Pair], stubs: list[_Pair]) -> None:
        """Make walls of these."""
        for pair in sure:
            self._accept(pair)
        found = -1
        while found < len(self.walls):  # one stub may go on from another one
            found = len(self.walls)
            for pair in stubs:
                self._accept(pair, stub=True)

    def _is_solid(self, pair: _Pair) -> bool:
        """Whether nothing is between two lines, neither another line beside them nor the steps of a stair."""
        i, j, lo, hi, gap, side = pair
        a, d = self.lines[i][0], self._directions[i]
        ends = [add(a, scale(d, t)) for t in (lo, hi)]
        far = scale((-d[1], d[0]), side * gap)
        for k in self._grid.near(*bounding_box((*ends, *(add(p, far) for p in ends))), margin=0.0):
            if k in (i, j) or k in self._dashed:
                continue
            along = sorted(dot(sub(p, a), d) for p in self.lines[k])
            across = sorted(cross(d, sub(p, a)) * side for p in self.lines[k])
            is_beside = abs(cross(d, self._directions[k])) <= PARALLEL_SIN
            if is_beside and 0.005 < across[0] and across[1] < gap - 0.005:
                if min(along[1], hi) - max(along[0], lo) > gap + 0.02:  # and not only the end of a wall across
                    return False
            elif (k in self.no_walls or k in self._ends_of_rows) and lo < along[0] and along[1] < hi:
                if min(across[1], gap) - max(across[0], 0.0) > gap / 2:
                    return False
        return True

    def _is_a_box(self, pair: _Pair) -> bool:
        """Whether there are lines from one line to the other at both ends, as around a table."""
        i, _, lo, hi, gap, side = pair
        a, d = self.lines[i][0], self._directions[i]

        def goes_across(k: int, t: float) -> bool:
            """Whether a line goes from one line to the other at `t`, or farther."""
            ends = [sub(p, a) for p in self.lines[k]]
            low, high = sorted(cross(d, p) * side for p in ends)
            return low <= 0.05 and high >= gap - 0.05 and all(abs(dot(p, d) - t) <= 0.05 for p in ends)

        middles = [(t, add(add(a, scale(d, t)), scale((-d[1], d[0]), side * gap / 2))) for t in (lo, hi)]
        return all(any(goes_across(k, t) for k in self._grid.near(*p, *p, margin=0.1)) for t, p in middles)

    def _met(self, pairs: list[_Pair]) -> list[_Pair]:
        """Those that a wall ends at, or between their lines. That hardly happens with the lines of furniture."""
        ends = [(end, wall) for wall in self.walls for end in (wall.a, wall.b)]
        grid = SegmentGrid([(end, end) for end, _ in ends], cell=1.0)

        def is_met(pair: _Pair) -> bool:
            i, _, lo, hi, gap, side = pair
            a, d = self.lines[i][0], self._directions[i]
            across = scale((-d[1], d[0]), side * gap)
            corners = [add(p, by) for p in (add(a, scale(d, lo)), add(a, scale(d, hi))) for by in ((0.0, 0.0), across)]
            for n in grid.near(*bounding_box(corners), margin=self.thickest):
                end, wall = sub(ends[n][0], a), ends[n][1]
                reach = wall.thickness / 2 + 0.05
                is_there = -0.05 <= cross(d, end) * side <= gap + 0.05 and lo - reach <= dot(end, d) <= hi + reach
                if is_there and abs(cross(d, sub(wall.b, wall.a))) > PARALLEL_SIN * wall.length:
                    return True
            return False

        return [pair for pair in pairs if is_met(pair)]

    def _goes_on(self, stub: Centerline) -> bool:
        """Whether a stub is on the same line as a wall found before."""
        far = scale(unit(sub(stub.b, stub.a)), MAX_BRIDGE_GAP)
        near = self._grid.near(*bounding_box((sub(stub.a, far), add(stub.b, far))), margin=stub.thickness)
        return any(_in_line(stub, wall) for k in near for wall in self._walls_of[k])

    def _beside_opening(self, stub: Centerline) -> bool:
        """Whether a stub ends where an opening begins that is in no wall yet. Some drawings have only the glass on the
        layer for windows, and the frame around it elsewhere."""
        near = self._openings.near(stub)
        for end, start in ((stub.a, stub.b), (stub.b, stub.a)) if near else ():
            d = unit(sub(end, start))
            spans = [_span_on(end, d, stub.thickness, points) for points in near]
            if any(span and -0.05 <= span[0] <= 0.3 for span in spans):
                lines = [self.lines[k] for k in self._grid.near(*end, *end, margin=stub.thickness / 2 + 0.05)]
                if any(_closes(end, d, stub.thickness, shape) for shape in (*lines, *near)):
                    return not self._is_end_of_other(stub)
        return False

    def _is_end_of_other(self, stub: Centerline) -> bool:
        """Whether a stub is the last piece of a wall across, between a door and the windows at both sides of it."""
        longer = (wall for wall in self._before if wall.length > max(2 * wall.thickness, MIN_PAIR_OVERLAP))
        return any(_is_a_slice(stub, wall) for wall in longer)


class _Openings:
    """The points of doors and windows, to look up those near a wall."""

    def __init__(self, openings: list[list[Point2]]):
        self.openings = openings
        boxes = [bounding_box(points) for points in openings]
        self.grid = SegmentGrid([((x0, y0), (x1, y1)) for x0, y0, x1, y1 in boxes], cell=1.0)

    def near(self, wall: Centerline) -> list[list[Point2]]:
        """Those that may be in a wall, or beside its ends."""
        margin = wall.thickness / 2 + JAMB_REACH
        return [self.openings[k] for k in self.grid.near(*bounding_box((wall.a, wall.b)), margin=margin)]

    def without_wall(self, walls: list[Centerline]) -> list[list[Point2]]:
        """Those that no wall goes through, and that don't have a piece of one at each side."""
        ways: dict[int, list[Point2]] = defaultdict(list)  # from an opening to the walls on its line
        for wall in walls:
            d = unit(sub(wall.b, wall.a))
            for points in self.near(wall):
                if not (span := _span_on(wall.a, d, wall.thickness, points)):
                    continue
                lo, hi = span
                middle = (lo + hi) / 2
                if min(hi, wall.length) - max(lo, 0.0) > (hi - lo) / 2:
                    ways[id(points)] += [d, scale(d, -1.0)]
                elif middle < 0.0 and hi >= -JAMB_REACH:
                    ways[id(points)].append(d)
                elif middle > wall.length and lo <= wall.length + JAMB_REACH:
                    ways[id(points)].append(scale(d, -1.0))
        return [points for points in self.openings if all(dot(d, ways[id(points)][0]) > 0 for d in ways[id(points)])]


def _span_on(start: Point2, d: Point2, thickness: float, opening: list[Point2]) -> Span | None:
    """From where to where an opening goes along the line of a wall, or None if it lies beside it or across."""
    offsets = [sub(p, start) for p in opening]
    ts, across = [dot(q, d) for q in offsets], [cross(d, q) for q in offsets]
    inside = [t for t, off in zip(ts, across, strict=True) if abs(off) <= thickness / 2 + 0.02]
    if not inside:
        return None
    lo, hi = min(inside), max(inside)
    # Its sill may stick out of the wall.
    least = max(MIN_OPENING_WIDTH, 0.8 * (max(ts) - min(ts)))
    fits = max(across) - min(across) <= max(hi - lo, thickness + 0.02)
    return (lo, hi) if fits and hi - lo >= least else None


def _closes(end: Point2, d: Point2, thickness: float, shape: Iterable[Point2]) -> bool:
    """Whether a line or a window goes from face to face at the end of a wall."""
    side = scale((-d[1], d[0]), thickness / 2)
    return all(any(math.dist(p, corner) <= 0.05 for p in shape) for corner in (add(end, side), sub(end, side)))


def _in_line(stub: Centerline, wall: Centerline) -> bool:
    """Whether a stub is on the same line as another piece of wall and as thick, at most an opening away."""
    if abs(stub.thickness - wall.thickness) > 0.02:
        return False
    d = unit(sub(wall.b, wall.a))
    ts = [dot(sub(p, wall.a), d) for p in (stub.a, stub.b)]
    return (
        all(abs(cross(d, sub(p, wall.a))) <= 0.02 for p in (stub.a, stub.b))
        and max(ts) >= -MAX_BRIDGE_GAP
        and min(ts) <= wall.length + MAX_BRIDGE_GAP
    )


def _is_a_slice(piece: Centerline, wall: Centerline) -> bool:
    """Whether a piece of wall goes across another one's line and is as long as that is thick. Then it isn't a wall of
    its own, but a short piece of the other one between two windows, or what is left open for a window."""
    middle, d = scale(add(piece.a, piece.b), 0.5), unit(sub(piece.b, piece.a))
    side = scale((-d[1], d[0]), piece.thickness / 2)
    return _in_line(Centerline(add(middle, side), sub(middle, side), piece.length), wall)


def _is_in(piece: Centerline, wall: Centerline) -> bool:
    """Whether a piece of wall is a part of another wall, as where the ends of two walls cross at a corner."""
    side = scale(unit(sub(piece.b, piece.a)), piece.thickness / 2)
    side = -side[1], side[0]
    return all(_within(p, wall, 0.02) for end in (piece.a, piece.b) for p in (add(end, side), sub(end, side)))


def _within(p: Point2, wall: Centerline, margin: float) -> bool:
    """Whether a point lies in a wall, or at most `margin` outside."""
    d = unit(sub(wall.b, wall.a))
    along, across = dot(sub(p, wall.a), d), cross(d, sub(p, wall.a))
    return -margin <= along <= wall.length + margin and abs(across) <= wall.thickness / 2 + margin


def _param_range(line: Line, direction: Point2, p: Point2, q: Point2) -> Span:
    """Positions of p and q along `direction` from the line's start, smaller first."""
    start = line[0]
    return tuple(sorted((dot(sub(p, start), direction), dot(sub(q, start), direction))))  # type: ignore[return-value]


def _free(lo: float, hi: float, taken: list[Span]) -> list[Span]:
    """The parts of [lo, hi] that none of the intervals takes. They may reach 1 cm into it."""
    if not any(lo < h - 0.01 and hi > l + 0.01 for l, h in taken):
        return [(lo, hi)]
    parts, at = [(lo, lo)], lo
    for l, h in sorted([*taken, (hi, hi)]):  # noqa: E741
        if min(l, hi) > at:
            parts.append((at, min(l, hi)))
        at = max(at, h)
    return parts
