"""Walls that a picture shows by their outlines: two lines with nothing or a light color in between (raster_plan.py).

Between the two lines there is a long, narrow area. The glass of a window, the steps of a stair, the leaf of a door and
the back of a sofa are such areas, too. What tells walls apart is that they are joined: an area that goes around corners
and is equally thick everywhere is wall, and so is a straight one that stands on such a wall or is in line with it.
"""

from typing import NamedTuple

import cv2
import numpy as np

from app.services.raster_walls import Widths, level_pieces, runs

THICKEST = 1 / 25  # of the picture's longer side: walls are thinner, and kitchen counters aren't
VERY_THICK = 1 / 14  # of it, when nothing else was found: there is only one room
SHORTEST = 1 / 160  # of the picture's longer side: smaller areas belong to letters and furniture
CRUMB = 1 / 40  # of it: smaller corners of walls are in line with other walls
NARROW = 0.5  # share of an area that has to be as thin as a wall
FULL = 0.95  # share of a straight strip that is free
COVERED = 0.85  # share of an area that its straight strips have to make up
ALIKE = 0.85  # share of its length that is as thick as walls are
HALF = 0.5  # enough for a large area
SOME = 0.2  # enough to find out how thick else walls are
LARGE = 1 / 10  # of the picture's longer side
SMALL = 1 / 12  # of the picture's longer side: a room is larger
FEW = 0.05  # of the length of all walls: less than that doesn't tell how thick they are
THINNER = 0.2  # a partition is at least this thick, compared to the walls that make up most of the plan
SAME = 0.1  # how much the thickness of a wall may differ, and at least a pixel
LONG = 3  # times its thickness
WIDEST = 1 / 4  # of the picture's longer side: no window is wider
MOST = 10000  # narrow areas: a floor with 400 rooms has half as many, and a picture of grass more


class Strip(NamedTuple):
    """A straight part of a free area: from s0 to s1 along, from lo to hi across."""

    level: bool  # it goes from left to right, otherwise up and down
    lo: float
    hi: float
    s0: float
    s1: float

    @property
    def t(self) -> float:
        """How thick it is."""
        return self.hi - self.lo

    @property
    def length(self) -> float:
        """How long it is."""
        return self.s1 - self.s0

    def turned(self) -> "Strip":
        """The same rectangle in the other direction."""
        return Strip(not self.level, self.s0, self.s1, self.lo, self.hi)

    def has(self, x: float, y: float) -> bool:
        """Whether a point is in it, or right beside it."""
        s, c = (x, y) if self.level else (y, x)
        return self.s0 - 1.5 <= s <= self.s1 + 1.5 and self.lo - 1.5 <= c <= self.hi + 1.5

    def as_thick(self, kinds) -> bool:
        """Whether walls are as thick."""
        return any(abs(self.t - t) <= max(SAME * t, 1) for t in kinds)

    def in_line(self, wall: "Strip") -> bool:
        """Whether both have their sides on the same two lines."""
        off = max(1.5, SAME * wall.t)
        return self.level == wall.level and abs(self.lo - wall.lo) <= off and abs(self.hi - wall.hi) <= off


class Outlined(NamedTuple):
    """The walls that were found between their outlines."""

    walls: np.ndarray  # mask
    widths: Widths


def outlined_walls(ink: np.ndarray, line: float, thickest: float = THICKEST) -> Outlined | None:
    """The walls of which only the outlines are drawn, or None. `line`: how thick the lines are. `thickest`: how thick
    the walls may be, compared to the picture's longer side."""
    free = ~_without_breaks(ink, line)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(free.astype(np.uint8), connectivity=4)
    areas = _strips(free, labels, stats, max(ink.shape), thickest)
    joined = {k: strips for k, strips in areas.items() if _is_joined(strips)}
    straight = {k: _main(strips) for k, strips in areas.items() if k not in joined}
    crumbs = _crumbs(joined, areas, stats, max(ink.shape))
    joined = {k: strips for k, strips in joined.items() if k not in crumbs and not _is_ring(k, strips, labels, stats)}
    plan = _Plan(labels, stats, line)
    for _ in range(2):  # the second time without furniture
        kinds = _thickness(plan.walls or joined)
        if not kinds:
            return None
        plan = _Plan(labels, stats, line)
        for k, strips in joined.items():
            alike, length = _alike(strips, kinds)
            if alike >= (HALF if alike * length >= LARGE * max(ink.shape) else ALIKE):
                plan.walls[k] = strips
        for k in plan.doubtful_first():
            if plan.lies_along_a_wall(k, plan.walls[k]):
                plan.remove(k)
    usual = max(kinds, key=kinds.get)
    plan.add_straight(
        {
            k: strip
            for k, strip in straight.items()
            if THINNER * usual <= strip.t <= (1 + SAME) * max(kinds) + 1 and not plan.is_pane(strip)
        },
        areas,
        kinds,
    )
    strips = [strip for parts in plan.walls.values() for strip in parts if strip.length >= strip.t]
    if not strips:
        return None
    thick = [strip.t + line for strip in strips]
    chosen = np.zeros(count, bool)
    chosen[list(plan.walls)] = True
    grown = max(1, round(line)) + 1
    mask = cv2.dilate(chosen[labels].astype(np.uint8), np.ones((grown, grown), np.uint8)).astype(bool)
    total = float(sum(strip.length for strip in strips))
    return Outlined(mask, Widths(line, 0.9 * float(min(thick)), usual + line, float(max(thick)), total))


def _without_breaks(ink: np.ndarray, line: float) -> np.ndarray:
    """The ink, with its lines closed where a pixel or two are missing, as in a photo."""
    closed = cv2.morphologyEx(ink.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)).astype(bool)
    added = (closed & ~ink).astype(np.uint8)
    _, labels, stats, _ = cv2.connectedComponentsWithStats(added, connectivity=8)
    small = np.maximum(stats[:, 2], stats[:, 3]) <= 2 * line + 2  # what is longer is between two lines
    small[0] = False
    return ink | small[labels]


def _strips(
    free: np.ndarray, labels: np.ndarray, stats: np.ndarray, long_side: int, thickest: float
) -> dict[int, list[Strip]]:
    """The narrow areas that lines enclose, each as straight strips."""
    h, w = free.shape
    across, down = runs(free), runs(free.T).T
    x, y, wide, high, size = stats.T
    thin = free & (np.minimum(across, down) <= long_side * thickest)
    narrow = np.bincount(labels[thin], minlength=len(stats)) >= NARROW * size
    inside = (x > 0) & (y > 0) & (x + wide < w) & (y + high < h) & (np.maximum(wide, high) >= long_side * SHORTEST)
    inside[0] = False
    mask = (narrow & inside)[labels]
    out: dict[int, list[Strip]] = {}
    for level, part in ((True, mask & (across >= down)), (False, (mask & (across < down)).T)):
        for x0, y0, x1, y1, t in level_pieces(part, 2, long_side * thickest, MOST) or ():
            middle = int((y0 + y1) / 2), int((x0 + x1) / 2)
            k = int(labels[middle if level else middle[::-1]])
            strip = Strip(level, float(y0 + y1 - t) / 2, float(y0 + y1 + t) / 2, float(x0), float(x1))
            inside = part[round(strip.lo) + 1 : round(strip.hi) - 1, int(x0) + 1 : int(x1) - 1]
            if inside.size and inside.mean() < FULL:  # a triangle, or an end is slanted
                whole = np.flatnonzero(inside.mean(axis=0) >= FULL)
                if len(whole) < HALF * inside.shape[1] or inside[:, whole[0] : whole[-1] + 1].mean() < FULL:
                    continue
                strip = strip._replace(s0=float(x0 + whole[0]), s1=float(x0 + whole[-1] + 3))
            out.setdefault(k, []).append(strip)
    return {k: strips for k, strips in out.items() if sum(s.length * s.t for s in strips) >= COVERED * size[k]}


def _main(strips: list[Strip]) -> Strip:
    return max(strips, key=lambda strip: strip.length)


def _is_joined(strips: list[Strip]) -> bool:
    """Whether an area goes around a corner."""
    return len({strip.level for strip in strips if strip.length >= strip.t}) == 2


def _crumbs(joined: dict[int, list[Strip]], areas, stats: np.ndarray, long_side: int) -> set[int]:
    """The small areas that go around a corner, but aren't in line with any that is larger. A corner of two walls is,
    beyond the next door or window. In the pattern of a floor, there are many that aren't."""
    small = {k for k in areas if max(stats[k, 2:4]) < long_side * CRUMB}
    larger = np.array([strip[:3] for k, strips in areas.items() if k not in small for strip in strips]).reshape(-1, 3)
    sides = {level: larger[larger[:, 0] == level, 1:] for level in (True, False)}

    def is_in_line(strip: Strip) -> bool:
        off = np.abs(sides[strip.level] - (strip.lo, strip.hi)).max(axis=1)
        return bool(np.any(off <= max(1.5, SAME * strip.t)))

    def is_corner(strips: list[Strip]) -> bool:
        return any(is_in_line(strip) for strip in strips if strip.length >= strip.t)

    return {k for k in joined.keys() & small if not is_corner(joined[k])}


def _is_ring(k: int, strips: list[Strip], labels: np.ndarray, stats: np.ndarray) -> bool:
    """Whether an area mostly goes around something small: the pillows of a bed, or a sink."""
    x, y, w, h = stats[k, :4]
    area = np.pad((labels[y : y + h, x : x + w] == k).astype(np.uint8), 1)
    contours, hierarchy = cv2.findContours(area, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    holes = [contour for contour, links in zip(contours, hierarchy[0], strict=True) if links[3] >= 0]
    small = [hole for hole in holes if min(cv2.boundingRect(hole)[2:]) < max(labels.shape) * SMALL]
    return sum(cv2.arcLength(hole, True) for hole in small) >= HALF * sum(strip.length for strip in strips)


def _thickness(joined: dict[int, list[Strip]]) -> dict[float, float]:
    """How thick walls are, and how long all of them are together that are as thick."""
    strips = [strip for parts in joined.values() for strip in parts if strip.length >= LONG * strip.t]
    if not strips:
        return {}
    thick, long = np.array([strip.t for strip in strips]), np.array([strip.length for strip in strips])
    total = (np.abs(thick[:, None] - thick) <= np.maximum(SAME * thick, 1)).T @ long
    kinds: dict[float, float] = {float(thick[np.argmax(total)]): float(total.max())}
    while True:  # what is in one piece with walls is wall, too
        walls = [strip for parts in joined.values() if _alike(parts, kinds)[0] >= SOME for strip in parts]
        thick, long = np.array([strip.t for strip in walls]), np.array([strip.length for strip in walls])
        others = dict.fromkeys(s.t for s in walls if s.length >= LONG * s.t and not s.as_thick(kinds))
        lengths = {t: float(long[np.abs(thick - t) <= np.maximum(SAME * thick, 1)].sum()) for t in others}
        best = max(lengths, key=lengths.get, default=None)
        if best is None or lengths[best] < FEW * sum(kinds.values()):
            return kinds
        kinds[best] = lengths[best]


def _alike(strips: list[Strip], kinds) -> tuple[float, float]:
    """The share of an area's length that is as thick as walls are, and that length."""
    long = [strip for strip in strips if strip.length >= strip.t]
    length = sum(strip.length for strip in long)
    return sum(strip.length for strip in long if strip.as_thick(kinds)) / max(length, 1e-9), length


class _Plan:
    """The free areas of a drawing, and those that are known to be walls."""

    def __init__(self, labels: np.ndarray, stats: np.ndarray, line: float) -> None:
        self.labels, self.stats, self.reach = labels, stats, int(2.5 * line) + 3
        self.walls: dict[int, list[Strip]] = {}
        self._sides: dict[bool, np.ndarray] = {}

    def add(self, k: int, strips: list[Strip]) -> None:
        """An area that is wall."""
        self.walls[k] = strips
        self._sides = {}

    def remove(self, k: int) -> None:
        """An area that is none."""
        del self.walls[k]
        self._sides = {}

    def doubtful_first(self) -> list[int]:
        """The areas that are walls, first those that aren't in line with any others, and the shorter ones before the
        longer ones. Of a sofa and the wall that it stands at, it is the sofa."""
        in_line = {k: False for k in self.walls}
        for level in (True, False):
            lo, hi, *_, owner = self._parallel(level)
            for k, low, high in zip(owner, lo, hi, strict=True):
                off = max(1.5, SAME * (high - low))
                in_line[k] |= bool(np.any((np.abs(lo - low) <= off) & (np.abs(hi - high) <= off) & (owner != k)))
        return sorted(self.walls, key=lambda k: (in_line[k], sum(strip.length for strip in self.walls[k])))

    def _next(self, strip: Strip, side: int) -> list[tuple[int, int, int]]:
        """The first free areas that one gets to from five points of a strip across the line at one of its sides (0 and
        1: the long ones, 2 and 3: its ends), and where that is."""
        k = np.linspace(0.1, 0.9, 5)
        if side < 2:
            along, across = strip.s0 + k * strip.length, np.full(5, (strip.lo, strip.hi - 1)[side])
        else:
            along, across = np.full(5, (strip.s0, strip.s1 - 1)[side - 2]), strip.lo + k * strip.t
        x, y = (along, across) if strip.level else (across, along)
        step = (-1, 1)[side % 2]
        dx, dy = (0, step) if (side < 2) == strip.level else (step, 0)
        out = []
        for px, py in zip(x.astype(int), y.astype(int), strict=True):
            own = self.labels[py, px]
            for _ in range(self.reach):
                px, py = px + dx, py + dy
                if not (0 <= px < self.labels.shape[1] and 0 <= py < self.labels.shape[0]):
                    break
                if (label := int(self.labels[py, px])) not in (0, own):
                    out.append((label, px, py))
                    break
        return out

    def _beside(self, strip: Strip, side: int) -> list[Strip]:
        """The parts of walls behind the line at one side of a strip."""
        return [wall for label, x, y in self._next(strip, side) for wall in self.walls.get(label, ()) if wall.has(x, y)]

    def _in_a_wall(self, k: int, strip: Strip, side: int) -> int:
        """How many of five points behind the line at one of the long sides of a strip of area k are in a wall that goes
        in the same direction, or in an opening of it."""
        count = 0
        for label, x, y in self._next(strip, side):
            if label in self.walls:
                count += any(wall.level == strip.level and wall.has(x, y) for wall in self.walls[label])
                continue
            s, c = (x, y) if strip.level else (y, x)
            lo, hi, s0, s1, owner = self._parallel(strip.level)
            across = (lo <= c) & (c <= hi) & (owner != k)
            count += bool(np.any(across & (s1 <= s)) and np.any(across & (s0 >= s)))
        return count

    def _parallel(self, level: bool) -> np.ndarray:
        """lo, hi, s0 and s1 of all parts of walls that go in a direction, and the numbers of their areas."""
        if level not in self._sides:
            sides = [(*wall[1:], k) for k, parts in self.walls.items() for wall in parts if wall.level == level]
            self._sides[level] = np.array(sides).reshape(-1, 5).T
        return self._sides[level]

    def lies_along_a_wall(self, k: int, strips: list[Strip]) -> bool:
        """Whether a good part of area k has a wall beside it, such as a shelf."""
        long = [strip for strip in strips if strip.length >= strip.t]
        along = [strip for strip in long if max(self._in_a_wall(k, strip, side) for side in (0, 1)) >= 4]
        return sum(strip.length for strip in along) >= 0.3 * sum(strip.length for strip in long)

    def is_pane(self, strip: Strip) -> bool:
        """Whether there is another narrow area beside a strip that is as long: glass, or the steps of a stair."""
        off = max(2.0, 0.3 * strip.t)
        for side in (0, 1):
            for label in {label for label, _, _ in self._next(strip, side)}:
                x, y, w, h = self.stats[label, :4]
                s0, s1, t = (x, x + w, h) if strip.level else (y, y + h, w)
                if abs(s0 - strip.s0) <= off and abs(s1 - strip.s1) <= off and t <= 5 * strip.t:
                    return True
        return False

    def add_straight(self, left: dict[int, Strip], areas: dict[int, list[Strip]], kinds) -> None:
        """Finds out which of the straight areas are walls. Where only a line lies between two areas that are in line,
        one of them is a window, unless another wall ends there: a wall has no line across it otherwise."""
        boxes: set[int] = set()
        left = {k: strip for k, strip in left.items() if not self.lies_along_a_wall(k, [strip])}
        crossing = [strip for k, strips in areas.items() if k in self.walls or k in left for strip in strips]
        crossing = [strip for strip in crossing if strip.as_thick(kinds) and strip.length >= LONG * strip.t]
        while left:
            walls = {}
            for k, strip in left.items():
                what = self._what_is(strip, boxes, kinds, crossing)
                if what == "window":
                    boxes.add(k)
                elif what is not None:
                    walls[k] = what
            known = boxes & left.keys() | walls.keys()
            if not known:  # nothing is beside any of them that is known: the walls are in line with others
                walls = self._in_line(left, areas, boxes, kinds)
                if not walls:
                    return
            for k, wall in walls.items():
                self.add(k, [wall] if wall.level != left[k].level else areas[k])
            left = {k: strip for k, strip in left.items() if k not in known and k not in walls}

    def _in_line(
        self, left: dict[int, Strip], areas: dict[int, list[Strip]], boxes: set[int], kinds
    ) -> dict[int, Strip]:
        """The straight areas that are most likely walls, of those that are as thick as a wall and in line with one:
        those with a corner, or else those with nothing at one of their ends, or the longest one."""
        walls = [wall for parts in self.walls.values() for wall in parts]
        likely = {}
        for k, strip in left.items():
            for way in (strip, strip.turned()) if strip.length < LONG * strip.t else (strip,):
                if way.as_thick(kinds) and any(way.in_line(wall) for wall in walls):
                    likely[k] = way
                    break
        corners = {k: way for k, way in likely.items() if len({strip.level for strip in areas[k]}) == 2}
        if corners or not likely:
            return corners
        narrow = left.keys() | boxes
        ends = {
            k: way for k, way in likely.items()
            if any(not {label for label, _, _ in self._next(way, side)} & narrow for side in (2, 3))
        }  # fmt: skip
        longest = max(likely, key=lambda k: likely[k].length)
        return ends or {longest: likely[longest]}

    def _what_is(self, strip: Strip, boxes: set[int], kinds, crossing: list[Strip]) -> "Strip | str | None":
        """The strip as a wall, "window", or None as long as nothing beside it tells."""
        for way in (strip, strip.turned()) if strip.length < LONG * strip.t else (strip,):
            goes_on, stands_on, beside_window = [], False, False
            for side in (2, 3):
                beside = self._beside(way, side)
                if any(way.in_line(wall) for wall in beside):
                    goes_on.append((way.s0, way.s1)[side - 2])
                elif any(wall.level != way.level for wall in beside):
                    stands_on = True
                elif beside:  # it is thinner than the wall that ends here: a window sill
                    return None
                beside_window |= any(label in boxes for label, _, _ in self._next(way, side))
            if goes_on:
                if way.length > WIDEST * max(self.labels.shape) or any(_ends_at(way, at, crossing) for at in goes_on):
                    return way
                return "window"
            enough = LONG * way.t if way.as_thick(kinds) else LARGE * max(self.labels.shape)
            if (stands_on and way.length >= enough) or (beside_window and way.as_thick(kinds)):
                return way
        return None


def _ends_at(strip: Strip, at: float, crossing: list[Strip]) -> bool:
    """Whether a wall ends at the side of a strip where that has an end, `at` along it."""
    for wall in crossing:
        if wall.level != strip.level and wall.lo - 0.5 * wall.t <= at <= wall.hi + 0.5 * wall.t:
            if min(abs(wall.s0 - strip.hi), abs(wall.s1 - strip.lo)) <= strip.t / 2:
                return True
    return False
