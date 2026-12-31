"""What is in the gaps between the pieces of wall in a picture: doors, windows and doorways (raster_plan.py).

A gap goes from the end of a piece to the next wall straight ahead: one in line with it, or the side of one that
crosses its way.
"""

import math
from dataclasses import dataclass, field
from typing import Literal, NamedTuple

import cv2
import numpy as np

from app.services.raster_walls import Piece, Widths

GapKind = Literal["door", "window", "doorway", "solid", "open"]
OPENINGS = ("door", "window", "doorway")

PARALLEL = 0.05  # sine of the angle between two walls that go in the same direction
CLOSE = 2.0  # px: pieces that are no further apart touch
WHOLE = (0.8, 1.08)  # the leaf of a door, compared to the gap: frames make it narrower
HALF = (0.4, 0.56)  # each leaf of a double door
PART = (0.3, 0.85)  # the leaf of a door that has something else beside it
SEEN = {WHOLE: 0.6, HALF: 0.75, PART: 0.6}  # share of the quarter circle outside of the wall, at least
FRAME = 0.95  # of the gap: where the leaf of a door is narrower, its frame is drawn
SWING = 0.8  # share of a quarter circle that is drawn
WEAK_SWING = 0.55  # enough with a leaf
LEAF = 0.85  # share of an open leaf that is drawn
AJAR = 0.4  # of its length: how far a leaf reaches out of the wall, at least, that isn't drawn wide open
EMPTY = 0.25  # share of ink between such a leaf and the wall, at most
FREE = 0.5  # and beside the quarter circle of a door
LITTLE = 0.2  # of its length in pixels: with fewer thin lines beside a gap, there is no door
AROUND = 0.3  # of its length: how far around that circle are the others that it has to differ from
CLEARLY = 0.4  # so much more is drawn of it than of those, if a part is missing
AWAY = math.radians(30)  # there isn't a wall any more beside that circle, as at its beginning
SURE_SWING = 0.85  # needed where there is a line, too, such as a threshold
WHOLE_SWING = 0.95  # needed where all lines of a window are drawn, too
NARROW = 0.5  # compared to most doors: anything narrower is no door
GLASS = 0.92  # share of a line along the gap that is drawn
PAPER = (3, 6, 10)  # px from a wall: how bright the paper is there. Right beside it may be the line of a sofa
SHADED = (0.85, 20)  # share of the way where a gap is this much darker than what is on both sides of the wall
CROOKED = 0.2, (-0.03, -0.02, -0.01, 0.01, 0.02, 0.03)  # so much of it, and the slopes that are tried then
JOINTS = 0.6  # share that shows of the lines beside it, if it is one of many in the pattern of a floor
TILES = 12  # times as far as the wall is thick: where these are looked for
EVENLY = 2  # px: how much their distances differ


@dataclass
class Gap:
    """A gap between the end of a piece of wall and the next wall, and what fills it."""

    piece: Piece
    at_b: bool  # it begins at piece.b, otherwise at piece.a
    partner: Piece
    in_line: bool  # the partner goes on in the same direction, otherwise it crosses
    p: tuple[float, float]  # at the piece's end
    q: tuple[float, float]  # at the partner
    kind: GapKind = "open"
    leaves: list = field(default_factory=list)  # of an open door: from the hinge to its other end, each
    lines: tuple[bool, bool, bool] = (
        False,
        False,
        False,
    )  # drawn from p to q: on the right, in the middle, on the left
    box: bool = False  # only the two sides of the wall are drawn, and the wall isn't filled
    details: dict = field(default_factory=dict)  # what the kind was decided by
    rooms: tuple[int, int] = (-1, -1)  # the numbers of the rooms on its right and on its left (raster_rooms.py)

    @property
    def width(self) -> float:
        """How wide it is in pixels."""
        return math.dist(self.p, self.q)

    @property
    def thick(self) -> float:
        """How thick the wall is there."""
        return max(self.piece.t, self.partner.t) if self.in_line else self.piece.t

    @property
    def leaf(self) -> float:
        """How wide a leaf is that fills it, or each of the two of a double door."""
        return self.width / max(len(self.leaves), 1)

    @property
    def door(self) -> float:
        """How wide a door is said to be: between the leaf and the gap, if a frame is drawn around the leaf."""
        leaves = sum(math.dist(*leaf) for leaf in self.leaves)
        return (leaves + self.width) / 2 if 0 < leaves < FRAME * self.width else self.width

    @property
    def swings(self) -> list[tuple]:
        """Of each of a door's leaves: its hinge, its latch, and where it ends when it is open."""
        out = []
        for hinge, tip in self.leaves:
            latch = max(self.p, self.q, key=lambda side: math.dist(side, hinge))
            if len(self.leaves) > 1:
                latch = ((self.p[0] + self.q[0]) / 2, (self.p[1] + self.q[1]) / 2)
            out.append((hinge, latch, tip))
        return out

    @property
    def right(self) -> np.ndarray:
        """Unit vector across the wall, to the right side on the way from p to q (y goes down)."""
        return np.array((self.p[1] - self.q[1], self.q[0] - self.p[0])) / max(self.width, 1e-9)


class Lines(NamedTuple):
    """The ink of a picture, for what is drawn in the gaps."""

    image: np.ndarray  # how bright it is
    walls: np.ndarray
    thin: np.ndarray  # lines, and not walls or other filled shapes; a pixel wider than drawn on each side
    all: np.ndarray  # as wide as drawn
    sums: np.ndarray  # how many pixels of these thin lines are above and to the left of each place
    width: float  # how thick a line is
    hollow: bool  # the walls are two lines each


def lines_of(image: np.ndarray, ink: np.ndarray, walls: np.ndarray, widths: Widths, hollow: bool) -> Lines:
    """The ink apart from the walls."""
    k = max(3, math.ceil(widths.least), math.ceil(widths.line) + 1)
    filled = cv2.morphologyEx(ink.astype(np.uint8), cv2.MORPH_OPEN, np.ones((k, k), np.uint8))
    filled = cv2.dilate(filled | walls.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    thin = cv2.dilate((ink & ~filled).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    return Lines(image, walls, thin, ink, cv2.integral(thin.astype(np.uint8)), widths.line, hollow)


# --- Finding them --------------------------------------------------------------------------------


def mend(pieces: list[Piece], walls: np.ndarray, line: float) -> list[Piece]:
    """The pieces, where a wall that another one crosses or ends at is one again. `line`: how thick a line is that may
    be drawn along a part of a wall, such as the side of a cupboard."""
    pieces = sorted(pieces, key=lambda piece: -piece.length)
    everything, left = Pieces(pieces), np.ones(len(pieces), bool)
    for k in range(len(pieces)):
        left[k], found = False, left[k]  # only the shorter ones can still be a part of it
        while found:
            found = False
            for i in np.flatnonzero(left & everything.in_line(pieces[k], line)):
                if (whole := _joined(pieces[k], pieces[i], walls, line)) is not None:
                    pieces[k], pieces[i], left[i], found = whole, None, False, True
                    break
    pieces = [piece for piece in pieces if piece is not None]
    for k, piece in enumerate(pieces):
        piece.id = k
    return pieces


def _joined(piece: Piece, other: Piece, walls: np.ndarray, line: float) -> Piece | None:
    """Two pieces of the same wall as one, if there is nothing but wall between them."""
    d = piece.d
    off = cross(d, _minus(_middle(other), piece.a))
    s0, s1 = sorted(dot(d, _minus(p, piece.a)) for p in (other.a, other.b))
    if abs(off) < max(piece.t, other.t) / 2 and s0 >= -CLOSE and s1 <= piece.length + CLOSE:
        return piece  # a part of it that something else is drawn along
    thick, thin = max(piece.t, other.t), min(piece.t, other.t)
    if abs(off) > 0.12 * thick + line or thick - thin > 0.2 * thick + 2 * line:
        return None
    lo, hi = (piece.length, s0) if s0 > piece.length / 2 else (s1, 0.0)
    if hi - lo > CLOSE and _share(walls, _at(piece, lo), _at(piece, hi), 0.6 * thin) < 0.95:
        return None
    share = other.length / (piece.length + other.length)
    if thick - thin > 0.15 * thick:  # something is drawn along the thicker one
        share = float(other.t < piece.t)
    n = (-d[1] * off * share, d[0] * off * share)
    a, b = _at(piece, min(0.0, s0)), _at(piece, max(piece.length, s1))
    t = piece.t + (other.t - piece.t) * share
    return Piece((a[0] + n[0], a[1] + n[1]), (b[0] + n[0], b[1] + n[1]), t)


class Pieces:
    """Many pieces as arrays, to compare one with all of them at once."""

    def __init__(self, pieces: list[Piece]) -> None:
        self.a, self.b = (np.array([getattr(piece, end) for piece in pieces], float) for end in "ab")
        self.t = np.array([piece.t for piece in pieces])
        self.length = np.maximum(np.hypot(*(self.b - self.a).T), 1e-9)
        self.d = (self.b - self.a) / self.length[:, None]
        self.middle = (self.a + self.b) / 2

    def in_line(self, piece: Piece, line: float) -> np.ndarray:
        """Those that may be parts of the same wall as a piece: only another wall fits in between."""
        off = np.abs(cross(piece.d, (self.middle - piece.a).T))
        near = off <= np.maximum(np.maximum(self.t, piece.t) / 2, 0.12 * np.maximum(self.t, piece.t) + line)
        ends = np.array([dot(piece.d, (p - piece.a).T) for p in (self.a, self.b)])
        near &= np.maximum(ends.min(axis=0) - piece.length, -ends.max(axis=0)) <= 2 * self.t.max()
        return near & (np.abs(cross(piece.d, self.d.T)) <= PARALLEL)

    def ahead(self, end, d, t: float) -> tuple[np.ndarray, np.ndarray]:
        """How far it is from the end of a piece that is `t` thick to each of them, straight ahead in direction d, and
        whether that one is in line with it. 0: the piece ends at the other one. Infinite: that one isn't ahead."""
        sine = cross(d, self.d.T)
        in_line = np.abs(sine) < PARALLEL
        off = np.abs(cross(d, (self.middle - end).T))
        thinner = np.minimum(self.t, t)
        ends = np.array([dot(d, (p - end).T) for p in (self.a, self.b)])
        beside = np.minimum(thinner, (self.t + t) / 2 - off) >= 0.5 * thinner
        straight = np.where(beside & (ends.max(axis=0) > 0), np.maximum(ends.min(axis=0), 0.0), np.inf)
        with np.errstate(divide="ignore", invalid="ignore"):
            to_other = (self.a - end).T
            along = cross(to_other, self.d.T) / sine  # from the end to the other one's middle line
            where = cross(to_other, d) / sine  # from the other one's start to where that is
            half = self.t / 2 / np.abs(sine)
            over = np.maximum(-where, where - self.length)  # how far past its end that is
            touching = (np.abs(along) <= half + CLOSE) & (over <= t / 2 + CLOSE)
            reached = (along > 0) & (over <= max(1.0, 0.5 * t))
            crossing = np.where(touching, 0.0, np.where(reached, along - half, np.inf))
        return np.where(in_line, straight, crossing), in_line


class Ahead(NamedTuple):
    """What is straight ahead of an end of a piece."""

    touching: list[Piece]  # the piece ends at them
    nearest: Piece | None
    distance: float  # to the nearest one
    in_line: bool  # the nearest one goes on in the same direction


class Neighbors:
    """The pieces of wall in a picture, and what is ahead of each of their ends. When some of them turn out to be no
    walls, only the ends that led to them have to be looked at again."""

    def __init__(self, pieces: list[Piece]) -> None:
        self.pieces = pieces
        self._ahead: dict[tuple[int, bool], Ahead] = {}
        self._look([(piece, at_b) for piece in pieces for at_b in (True, False)])

    def _look(self, ends: list[tuple[Piece, bool]]) -> None:
        for k, piece in enumerate(self.pieces):
            piece.id = k
        if not self.pieces:
            return
        everything = Pieces(self.pieces)
        posts, bays = (np.array([getattr(piece, kind) for piece in self.pieces]) for kind in ("post", "bay"))
        for piece, at_b in ends:
            end, d = _end(piece, at_b)
            distance, in_line = everything.ahead(end, d, piece.t)
            distance[posts & ~in_line] = np.inf
            distance[piece.id] = np.inf
            touching = [self.pieces[i] for i in np.flatnonzero(distance <= CLOSE)]
            if piece.bay and at_b:  # what leads on from here is the window, up to its other end
                distance[~(bays & in_line)] = np.inf
            else:  # from the front of a bay, its sides lead back
                distance[bays & ~in_line & (dot(d, everything.d.T) < 0)] = np.inf
            k = int(np.argmin(distance + 1e-6 * in_line))
            nearest = self.pieces[k] if np.isfinite(distance[k]) else None
            self._ahead[id(piece), at_b] = Ahead(touching, nearest, float(distance[k]), bool(in_line[k]))

    def ahead(self, piece: Piece, at_b: bool) -> Ahead:
        """What is ahead of piece.b, or of piece.a."""
        return self._ahead[id(piece), at_b]

    def remove(self, wrong: list[Piece]) -> None:
        """Takes pieces away that are no walls."""
        gone = {id(piece) for piece in wrong}
        self.pieces = [piece for piece in self.pieces if id(piece) not in gone]
        ends = [(piece, at_b) for piece in self.pieces for at_b in (True, False)]
        for piece, at_b in ends:
            ahead = self.ahead(piece, at_b)
            if any(id(other) in gone for other in ahead.touching):
                touching = [other for other in ahead.touching if id(other) not in gone]
                self._ahead[id(piece), at_b] = ahead._replace(touching=touching)
        self._look([end for end in ends if id(self.ahead(*end).nearest) in gone])

    def add(self, more: list[Piece] = ()) -> None:
        """Puts in more pieces of wall. The others may be longer than before."""
        self.pieces = [*self.pieces, *more]
        self._look([(piece, at_b) for piece in self.pieces for at_b in (True, False)])

    def gaps(self, widest: float) -> list[Gap]:
        """The gap at every end of a piece that doesn't end at another wall."""
        gaps: list[Gap] = []
        known: set[tuple[int, int]] = set()  # in line: from which piece to which one
        for piece in self.pieces:
            for at_b in (True, False):
                _, nearest, distance, in_line = self.ahead(piece, at_b)
                if nearest is None or distance > widest or (distance <= 0 and not in_line):
                    continue
                if in_line:
                    if (nearest.id, piece.id) in known:
                        continue
                    known.add((piece.id, nearest.id))
                end, d = _end(piece, at_b)
                q = (end[0] + d[0] * distance, end[1] + d[1] * distance)
                gaps.append(Gap(piece, at_b, nearest, in_line, end, q))
        return gaps


def _end(piece: Piece, at_b: bool) -> tuple[tuple[float, float], tuple[float, float]]:
    """An end of a piece, and the direction that leads on from there."""
    return (piece.b, piece.d) if at_b else (piece.a, (-piece.d[0], -piece.d[1]))


# --- What is in them -----------------------------------------------------------------------------


def classify(gap: Gap, lines: Lines) -> None:
    """Sets the gap's kind: solid, a door, a window, or a doorway or open where nothing is drawn."""
    g = gap.width
    t = gap.thick
    if g <= max(CLOSE, 0.12 * t) or _share(lines.walls, gap.p, gap.q, 0.6 * min(gap.piece.t, t)) >= 0.85:
        gap.kind = "solid"
        return
    d = np.array(((gap.q[0] - gap.p[0]) / g, (gap.q[1] - gap.p[1]) / g))
    n = gap.right
    jambs = (np.array(gap.p), d), (np.array(gap.q), -d)
    single = max((swing(lines, *jamb, n * side, g, t, WHOLE) for jamb in jambs for side in (1, -1)), key=Swing.drawn)
    halves = max(
        ([swing(lines, *jamb, n * side, g, t, HALF) for jamb in jambs] for side in (1, -1)),
        key=lambda pair: min(half.drawn() for half in pair),
    )
    double = min(half.drawn() for half in halves)
    glass, gap.lines = lines_along(gap, lines)
    gap.details = {"swing": single.arc, "leaf": single.leaf, "double": double, "glass": glass}
    leaves = [single] if single.drawn() >= double else halves
    is_door = max(single.drawn(), double) >= 1
    if glass >= GLASS:
        gap.box = lines.hollow and gap.lines == (True, False, True)
        # The lines of a bed beside a window may look like a swing. A door with a line on its threshold has a good one.
        arc, leaf = (min(values) for values in zip(*(leaf[:2] for leaf in leaves), strict=True))
        is_door &= leaf >= LEAF and arc >= (WHOLE_SWING if all(gap.lines) else SURE_SWING)
        is_door &= not any(leaf.ajar for leaf in leaves)
    if is_door:
        gap.kind, gap.leaves = "door", [leaf.line for leaf in leaves]
    elif glass >= GLASS:
        gap.kind = "solid" if gap.box else "window"
    elif gap.in_line and _shaded(lines, gap.p, d, g, t):
        gap.kind = "window"
    else:
        gap.kind = "doorway" if gap.in_line else "open"


def no_small_doors(gaps: list[Gap], thick: float) -> None:
    """What is much narrower than the other doors is none: a letter, for example. Nor is what is narrower than most
    walls are `thick`."""
    for gap in gaps:
        if gap.leaves and gap.width < thick:
            gap.kind, gap.leaves = "open", []
    widths = [gap.leaf for gap in gaps if gap.leaves]
    for gap in gaps:
        if gap.leaves and gap.width < NARROW * np.median(widths):
            gap.kind, gap.leaves = "open", []


class Swing(NamedTuple):
    """How much of an open door is drawn: the shares of its quarter circle and of its leaf."""

    arc: float = 0.0
    leaf: float = 0.0
    line: tuple = ()  # the leaf, from the hinge to its other end
    ajar: bool = False  # it isn't drawn wide open

    def drawn(self) -> float:
        """At least 1 for a door."""
        return max(self.arc / SWING, min(self.arc / WEAK_SWING, self.leaf / LEAF)) * (1.0 if self.leaf >= LEAF else 0.9)


def swing(lines: Lines, jamb, toward, away, g: float, t: float, radii: tuple[float, float]) -> Swing:
    """The best quarter circle around a hinge at this jamb, from the other jamb to the open leaf that points away from
    the wall. The hinge is near either face of the wall, or in between. What is inside the wall doesn't count: there may
    be the lines of a window."""
    radius = np.arange(radii[0] * g, radii[1] * g + 0.01, max(1.0, g / 80))
    angles = np.radians(np.linspace(8, 82, int(np.clip(g, 16, 60))))
    turn = np.cos(angles)[:, None] * toward + np.sin(angles)[:, None] * away  # (angles, 2)
    inset = np.array((0.0, 0.03, 0.06)) * g
    best = Swing()
    reach = radius[-1] + inset[-1] + 1
    if _amount(lines, jamb + away * t / 2, jamb + toward * reach + away * (t / 2 + reach)) < LITTLE * radius[0]:
        return best
    for off in np.linspace(t / 2, -t / 2, 5 if t >= 16 else 3):
        out = off + radius[:, None] * np.sin(angles) > t / 2 + 2  # (radii, angles)
        if out[-1].mean() < SEEN[radii]:
            continue
        hinges = jamb + inset[:, None] * toward + away * off  # (insets, 2)
        points = hinges[:, None, None] + radius[None, :, None, None] * turn  # (insets, radii, angles, 2)
        seen = on(lines.thin, points) & out
        share = seen.sum(axis=2) / np.maximum(out.sum(axis=1), 1)
        i, r = np.unravel_index(int(np.argmax(share)), share.shape)
        if share[i, r] >= WEAK_SWING:
            r = int(np.median(np.flatnonzero(share[i] >= share[i, r] - 0.02)))  # the line is a few pixels thick
            hinge, length = hinges[i], float(radius[r])
            leaf = float(_leaf(lines, hinge, away, toward, length))
            found = Swing(float(share[i, r]), leaf, (tuple(hinge), tuple(hinge + away * length)))
            free = turn[out[r] & (angles >= AWAY)]
            if found.drawn() > best.drawn() and _is_a_line(lines, hinge, length, free, found.arc):
                best = found
        if best.leaf < LEAF:
            far = off + radius[:, None] * np.sin(angles) - t / 2 >= AJAR * radius[:, None]
            best = max(best, _ajar(lines, hinges, radius, turn, seen, out, far), key=Swing.drawn)
    return best


def _amount(lines: Lines, one: np.ndarray, other: np.ndarray) -> int:
    """How many pixels of thin lines there are in the box between two corners."""
    first, last, size = np.floor(np.minimum(one, other)), np.ceil(np.maximum(one, other)), lines.thin.shape[::-1]
    (x0, y0), (x1, y1) = np.clip(np.stack((first, last)), 0, size).astype(int)
    return int(lines.sums[y1, x1]) - int(lines.sums[y0, x1]) - int(lines.sums[y1, x0]) + int(lines.sums[y0, x0])


def _is_a_line(lines: Lines, hinge: np.ndarray, length: float, turn: np.ndarray, share: float) -> bool:
    """Whether a quarter circle is a line, with nothing on both sides of it. In a pattern or in a gray area, any circle
    seems to be drawn. `share`: how much of this one is."""
    beside = lines.width / 2 + 4
    if any(on(lines.all, hinge + (length + side) * turn).mean() > FREE for side in (-beside, beside)):
        return False
    if share >= SWING:
        return True
    others = np.arange(-AROUND * length, AROUND * length, 2)
    others = others[np.abs(others) >= beside]
    return not len(others) or share - on(lines.thin, hinge + (length + others)[:, None, None] * turn).mean() >= CLEARLY


def _ajar(lines: Lines, hinges, radius, turn, seen, out, far) -> Swing:
    """The best swing of a door that isn't drawn wide open. The circle ends where the leaf does, so both have to be
    there. `seen`: which points of the circles are drawn, `out`: which ones are outside of the wall, `far`: which ones
    are far enough from it for the end of a leaf."""
    score = np.where(far, np.cumsum(np.where(seen, 1, -2) * out, axis=2), 0)  # (insets, radii, angles)
    best = Swing()
    for hinge, drawn, scores in zip(hinges, seen, score, strict=True):
        r, end = np.unravel_index(int(np.argmax(scores)), scores.shape)
        share = drawn[r, : end + 1].sum() / max(int(out[r, : end + 1].sum()), 1)
        if scores[r, end] <= 0 or share < SWING:
            continue
        length = float(radius[r])
        inside = hinge + (np.arange(0.4, 0.86, 0.05) * length)[:, None, None] * turn[end // 4 : end * 3 // 4 + 1]
        if on(lines.all, inside).mean() > EMPTY:
            continue
        about = turn[max(end - 4, 0) : end + 5]
        leaves = _leaf(lines, hinge, about, about[:, ::-1] * (-1, 1), length)
        k = int(np.argmax(leaves))
        if leaves[k] > max(best.leaf, LEAF):
            best = Swing(float(share), float(leaves[k]), (tuple(hinge), tuple(hinge + about[k] * length)), True)
    return best


def _leaf(lines: Lines, hinge: np.ndarray, n: np.ndarray, u: np.ndarray, length: float) -> np.ndarray:
    """How much of an open leaf is drawn: a line from the hinge in direction n. `u` is at a right angle to that. There
    may be many of both."""
    along = np.linspace(0.15, 0.95, int(np.clip(length / 2, 8, 40))) * length
    beside = np.arange(-0.08 * length - 1, 0.08 * length + 1.01)
    points = hinge + along[:, None, None] * n[..., None, None, :] + beside[None, :, None] * u[..., None, None, :]
    return on(lines.all, points).mean(axis=-2).max(axis=-1)


def _glass(lines: Lines, p, d, g: float, t: float) -> tuple[float, float]:
    """How much is drawn of the line from one end of the gap to the other that shows best: glass, or a sill. And its
    slope, compared to the wall: a sheet of paper isn't always flat in a photo."""
    beside = np.arange(-t / 2 - 1, t / 2 + 1.01, 0.5)
    best = float(_along(lines, p, d, g, beside).max()), 0.0
    if CROOKED[0] <= best[0] < GLASS:
        best = max([best, *((float(_along(lines, p, d, g, beside, slope).max()), slope) for slope in CROOKED[1])])
    return best


def _in_pattern(lines: Lines, p, d, g: float, t: float, slope: float) -> bool:
    """Whether the line along a gap is one of many in the pattern of a floor, such as a joint between tiles. They go on
    at equal distances on both sides of the wall, with nothing in between."""
    beside = np.arange(-TILES * t, TILES * t + 0.01, 0.5)
    drawn = _along(lines, p, d, g, beside, slope)
    free = int(lines.width + 6)  # so far beside a joint, there is much less: half pixels
    around = np.pad(drawn, free, constant_values=1.0)
    joints = (drawn >= JOINTS) & (np.maximum(around[: -2 * free], around[2 * free :]) <= drawn / 2)
    edges = np.flatnonzero(np.diff(np.concatenate(([0], joints, [0]))))
    middles = (beside[edges[::2]] + beside[edges[1::2] - 1]) / 2
    if len(middles) < 4:
        return False
    best = beside[np.argmax(np.where(np.abs(beside) <= t / 2 + 1, drawn, -1.0))]
    first = last = int(np.argmin(np.abs(middles - best)))
    apart = np.diff(middles)
    if abs(middles[first] - best) > lines.width / 2 + EVENLY or not 0 < first < len(apart):
        return False
    if abs(apart[first] - apart[first - 1]) > EVENLY:
        return False
    equal = np.abs(apart - (apart[first] + apart[first - 1]) / 2) <= EVENLY
    while first > 0 and equal[first - 1]:
        first -= 1
    while last < len(apart) and equal[last]:
        last += 1
    outside = [int(np.count_nonzero(side * middles[first : last + 1] > t / 2 + 2)) for side in (1, -1)]
    return min(outside) >= 1 and sum(outside) >= 3


def lines_along(gap: Gap, lines: Lines, both: bool = False) -> tuple[float, tuple[bool, bool, bool]]:
    """How much is drawn of the best line from one end of a gap to the other. And if that is enough: whether there is
    one along the right side of the wall, one between its sides, and one along its left side. `both`: it is only asked
    whether there are lines along both sides."""
    p, g, t = gap.p, gap.width, gap.thick
    d = np.array(((gap.q[0] - p[0]) / g, (gap.q[1] - p[1]) / g))
    glass, slope = _glass(lines, p, d, g, t)
    if glass < GLASS:
        return glass, (False, False, False)
    line = lines.width / 2 + 1 + abs(slope) * g / 2
    sides = [_along(lines, p, d, g, np.arange(-line, line + 0.01, 0.5) + side * t / 2, slope).max() for side in (1, -1)]
    if (both and min(sides) < GLASS) or _in_pattern(lines, p, d, g, t, slope):  # this takes long
        return 0.0, (False, False, False)
    inside = np.arange(line - t / 2 + 0.5, t / 2 - line - 0.49, 0.5)
    middle = inside.size > 0 and _along(lines, p, d, g, inside, slope).max() >= GLASS
    return glass, (bool(sides[0] >= GLASS), bool(middle), bool(sides[1] >= GLASS))


def _shaded(lines: Lines, p, d, g: float, t: float) -> bool:
    """Whether a gap is filled with gray. Its lines may be hardly darker than that."""
    n = np.array((-d[1], d[0]))
    along = np.array(p) + np.linspace(0.04, 0.96, max(8, int(g)))[:, None, None] * g * np.array(d)
    inside = brightness(lines.image, along + np.linspace(-0.25, 0.25, 5)[None, :, None] * t * n).max(axis=1)
    paper = paper_beside(lines, along, t * n).min(axis=1)
    return bool((inside <= paper - SHADED[1]).mean() >= SHADED[0])


def _along(lines: Lines, p, d, g: float, beside: np.ndarray, slope: float = 0.0) -> np.ndarray:
    """How much is drawn of the lines from one end of the gap to the other, so far beside its middle."""
    n = np.array((-d[1], d[0]))
    along = np.linspace(0.04, 0.96, max(8, int(g))) * g
    off = beside[None, :] + slope * (along[:, None] - g / 2)
    points = np.array(p) + along[:, None, None] * np.array(d) + off[..., None] * n
    return on(lines.all, points).mean(axis=0)


def join(pieces: list[Piece], gaps: list[Gap]) -> tuple[list[Piece], list[tuple[str, tuple, tuple]]]:
    """Whole walls, from the pieces and what is in the gaps between them, and the doors and windows in them."""
    whole = list(range(len(pieces)))

    def root(k: int) -> int:
        while whole[k] != k:
            whole[k] = whole[whole[k]]
            k = whole[k]
        return k

    ends: dict[tuple[int, bool], tuple[float, float]] = {}
    openings = []
    for gap in gaps:
        if gap.kind == "open":
            continue
        piece, partner = gap.piece, gap.partner
        if gap.in_line and abs(piece.t - partner.t) <= max(0.35 * max(piece.t, partner.t), CLOSE):
            whole[root(piece.id)] = root(partner.id)
        elif gap.in_line and (piece.t > partner.t) != (gap.kind == "window"):  # a door is in the thinner wall
            near_b = math.dist(partner.b, gap.q) < math.dist(partner.a, gap.q)
            ends[(partner.id, near_b)] = gap.p
        else:
            ends[(piece.id, gap.at_b)] = gap.q
        if gap.kind in OPENINGS:
            openings.append((gap.kind, gap.p, gap.q))
    for (k, at_b), end in ends.items():
        piece = pieces[k]
        along = dot(piece.d, _minus(end, piece.a))
        if at_b:
            piece.b = _at(piece, along)
        else:
            piece.a = _at(piece, along)
    members: dict[int, list[Piece]] = {}
    for piece in pieces:
        members.setdefault(root(piece.id), []).append(piece)
    walls = []
    for parts in members.values():
        base = max(parts, key=lambda part: part.length)
        spans = [dot(base.d, _minus(p, base.a)) for part in parts for p in (part.a, part.b)]
        t = sum(part.t * part.length for part in parts) / max(sum(part.length for part in parts), 1e-6)
        walls.append(Piece(_at(base, min(spans)), _at(base, max(spans)), t, len(walls)))
    return walls, openings


# --- Points and shares ---------------------------------------------------------------------------


def on(mask: np.ndarray, points: np.ndarray) -> np.ndarray:
    """Whether the mask is set at each of the points (x, y in the last axis). Outside of the picture it isn't."""
    x, y = np.floor(points[..., 0]).astype(int), np.floor(points[..., 1]).astype(int)
    inside = (x >= 0) & (y >= 0) & (x < mask.shape[1]) & (y < mask.shape[0])
    out = np.zeros(x.shape, bool)
    out[inside] = mask[y[inside], x[inside]]
    return out


def brightness(image: np.ndarray, points: np.ndarray) -> np.ndarray:
    """How bright the picture is at each of the points (x, y in the last axis)."""
    x, y = (np.clip(points[..., k].astype(int), 0, image.shape[1 - k] - 1) for k in (0, 1))
    return image[y, x].astype(float)


def paper_beside(lines: Lines, along: np.ndarray, across: np.ndarray) -> np.ndarray:
    """How bright the paper is on both sides of a wall, at each place along its middle. `across`: from one face of the
    wall to the other."""
    beside = np.array([across / 2 + across / math.hypot(*across) * k for k in PAPER])
    sides = (brightness(lines.image, along + side * beside).max(axis=1) for side in (1, -1))
    return np.stack(list(sides), axis=1)


def _share(mask: np.ndarray, p, q, width: float) -> float:
    """How much of the strip from p to q is set in the mask."""
    length = math.dist(p, q)
    if length < 1:
        return 1.0
    d = np.array(((q[0] - p[0]) / length, (q[1] - p[1]) / length))
    n = np.array((-d[1], d[0]))
    along = np.arange(0.5, length, max(1.0, length / 200))
    beside = np.linspace(-width / 2, width / 2, max(3, int(width / 2)))
    return float(on(mask, np.array(p) + along[:, None, None] * d + beside[None, :, None] * n).mean())


def cross(a, b) -> float:
    return a[0] * b[1] - a[1] * b[0]


def dot(a, b) -> float:
    return a[0] * b[0] + a[1] * b[1]


def _minus(a, b) -> tuple[float, float]:
    return a[0] - b[0], a[1] - b[1]


def _middle(piece: Piece) -> tuple[float, float]:
    return (piece.a[0] + piece.b[0]) / 2, (piece.a[1] + piece.b[1]) / 2


def _at(piece: Piece, along: float) -> tuple[float, float]:
    d = piece.d
    return piece.a[0] + d[0] * along, piece.a[1] + d[1] * along
