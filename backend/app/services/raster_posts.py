"""Short pieces of wall that are missing between the others in a picture of a plan (raster_plan.py).

A gap goes from the end of a wall to the next one straight ahead (raster_gaps.py). That isn't always what a door or a
window fills:

- At the end of a hallway, no wall ends beside the door: it fills the whole width.
- Beside a front door, there may be a small window in the same gap.
- Below a watermark, a wall is only gray.

What is drawn there tells where the door ends. A post is added at that place: a very short piece of wall. The rest is a
gap like any other.
"""

import math
from collections.abc import Iterator

import numpy as np

from app.services.raster_gaps import CLOSE, GLASS, OPENINGS, PARALLEL, Gap, Neighbors, Pieces, classify, dashes_of
from app.services.raster_lines import Lines, brightness, cross, dot, on, paper_beside
from app.services.raster_swings import DASHED, PART, evenly, swing
from app.services.raster_walls import Piece

WIDTH = (0.8, 1.8)  # of the other doors' leaves: how far apart the two walls are
STEP = 2  # px: how close to each other the places are that are looked at
ABOUT = np.radians(np.linspace(10, 60, 14))  # a leaf that isn't drawn wide open leaves out the rest
WHOLE = np.radians(np.linspace(10, 80, 30))  # where there are dashes, it is drawn wide open
RADII = (0.8, 0.86, 0.92, 0.98, 1.04)  # of the distance between the walls: how long a leaf may be
LIKELY = 0.7  # share of that arc that is drawn: worth a closer look
LIKE_DASHES = 0.6  # how well it fits the dashes of the other doors: worth one, too
CLEAR = 0.85  # share of the whole swing that is drawn, and of the leaf: no wall ends there, so nothing else tells
SAME = 0.35  # of a leaf's length: doors whose middles are closer to each other are the same
MOST = 400  # places to look at more closely: a plan has a few
POST = CLOSE + 2  # px: how long a post is. A shorter one would only be the end of the wall that it stands at
BESIDE = (1.15, 3.5)  # of the other doors' leaves: how wide a gap with a door and a window in it is
LEAF = (0.6, 1.5)  # and how wide the leaf of that door is
GRAY = 0.5  # times as long as the wall is thick: such a gray area is no blurred end of a wall
OPENING = 2.5  # times as wide as the wall is thick: what is left beside a wall that is only gray
FADED = 90  # how much darker than the paper a wall is, at least, that something light was put over
EVEN = 40  # how much its brightness differs from one side to the other, at most
FULL = 0.85  # share of a gap where that is so, if all of it is wall


def posts(gaps: list[Gap], walls: Neighbors, lines: Lines) -> list[Piece]:
    """The posts that are missing beside doors."""
    leaves = [gap.leaf for gap in gaps if gap.leaves]
    if not leaves:
        return []
    usual = float(np.median(leaves))
    doors = _Doors(gaps, SAME * usual)
    more = [post for gap in gaps if gap.kind != "solid" for post in _beside_window(gap, lines, usual, doors)]
    return more + _between_walls(walls, lines, usual, doors, dashes_of(gaps))


def lengthen(gaps: list[Gap], lines: Lines) -> bool:
    """Makes walls longer that go on as gray areas, such as below a watermark. Returns whether there are any."""
    longer = False
    glass = [gap.details["glass"] >= GLASS for gap in gaps if gap.kind == "window"]
    lined = sum(glass) > len(glass) / 2  # the windows of this plan aren't gray boxes
    for gap in gaps:
        if gap.leaves or gap.kind == "solid":
            continue
        p, q = np.array(gap.p), np.array(gap.q)
        d = (q - p) / gap.width
        start, end = (_faded(lines, side, toward, gap.thick, gap.width) for side, toward in ((p, d), (q, -d)))
        if lined and _is_gray(lines, p, d, gap.thick, gap.width):
            gap.piece.lengthen(gap.p, gap.width)
            longer = True
            continue
        left = gap.width - start - end
        if max(start, end) < GRAY * gap.thick or left < max(OPENING * gap.thick, 0.3 * gap.width):
            continue
        if _part(gap, lines, p + start * d, q - end * d).kind not in ("door", "window"):
            continue
        gap.piece.lengthen(gap.p, start)
        if gap.in_line:
            gap.partner.lengthen(gap.q, end)
        longer = True
    return longer


class _Doors:
    """The doors that are known. `apart`: those whose middles are closer to each other are the same."""

    def __init__(self, gaps: list[Gap], apart: float) -> None:
        self._apart = apart
        self._middles = [middle for gap in gaps for middle in self._of(gap)]

    @staticmethod
    def _of(gap: Gap) -> list[np.ndarray]:
        """The middle of the quarter circle that each leaf of a door swings through."""
        swings = [np.array(swing) for swing in gap.swings]
        return [hinge + 0.42 * (latch + tip - 2 * hinge) for hinge, latch, tip in swings]

    def is_new(self, gap: Gap) -> bool:
        """Whether a door isn't known yet. Now it is."""
        middles = self._of(gap)
        new = all(math.dist(one, other) >= self._apart for one in middles for other in self._middles)
        if new:
            self._middles += middles
        return new


# --- In a gap ------------------------------------------------------------------------------------


def _beside_window(gap: Gap, lines: Lines, usual: float, known: _Doors) -> Iterator[Piece]:
    """The post between a door and a window that fill a gap together."""
    if gap.leaves or not BESIDE[0] * usual <= gap.width <= BESIDE[1] * usual:
        return
    p, q = np.array(gap.p), np.array(gap.q)
    d = (q - p) / gap.width
    jambs = (p, d), (q, -d)
    doors = [
        (swing(lines, *jamb, gap.right * side, gap.width, gap.thick, PART), *jamb) for jamb in jambs for side in (1, -1)
    ]
    door, jamb, toward = max(doors, key=lambda found: found[0].rank())
    if min(door.arc, door.leaf) < CLEAR or not LEAF[0] * usual <= math.dist(*door.line) <= LEAF[1] * usual:
        return
    latch = jamb + toward * (dot(np.array(door.line[0]) - jamb, toward) + math.dist(*door.line) + 1)
    post = Piece(tuple(latch), tuple(latch + toward * POST), gap.thick, post=True)
    other = q if jamb is p else p
    beside, part = _part(gap, lines, post.b, other), _part(gap, lines, jamb, latch)
    if beside.kind in ("window", "door", "solid") and part.leaves and known.is_new(part):
        yield post


def _part(gap: Gap, lines: Lines, p, q) -> Gap:
    """A part of a gap, from p to q."""
    part = Gap(gap.piece, gap.at_b, gap.partner, gap.in_line, tuple(p), tuple(q))
    if part.width > CLOSE:
        classify(part, lines)
    return part


def _faded(lines: Lines, end: np.ndarray, d: np.ndarray, t: float, g: float) -> float:
    """How far a wall goes on beyond its end as an area that is only gray, such as below a watermark."""
    n = np.array((-d[1], d[0]))
    along = np.arange(0.5, g, 1.0)[:, None, None] * d
    inside = brightness(lines.image, end + along + np.linspace(-0.4, 0.4, 9)[None, :, None] * t * n)
    paper = paper_beside(lines, end + along, t * n).max(axis=1)
    gray = (inside <= paper[:, None] - FADED).mean(axis=1) >= 0.75
    so_far = np.flatnonzero(gray & (np.cumsum(gray) >= 0.8 * np.arange(1, len(gray) + 1)))
    return float(so_far[-1] + 1) if len(so_far) else 0.0


def _is_gray(lines: Lines, end: np.ndarray, d: np.ndarray, t: float, g: float) -> bool:
    """Whether a gap is evenly gray, all the way. Between the lines of a window it is brighter."""
    n = np.array((-d[1], d[0]))
    along = end + np.arange(0.5, g, 1.0)[:, None, None] * d
    inside = brightness(lines.image, along + np.linspace(-0.3, 0.3, 7)[None, :, None] * t * n)
    lightest, darkest = inside.max(axis=1), inside.min(axis=1)
    paper = paper_beside(lines, along, t * n).max(axis=1)
    return bool(((lightest <= paper - FADED) & (lightest <= darkest + EVEN)).mean() >= FULL)


# --- Between two walls ---------------------------------------------------------------------------


def _between_walls(walls: Neighbors, lines: Lines, usual: float, known: _Doors, dashes: float) -> list[Piece]:
    """The posts of doors between two walls that face each other. The swing of its leaf tells where such a door is.
    `dashes`: how far these are from each other in the swings of the other doors, if there are any."""
    found = []
    everything = Pieces(walls.pieces)
    thin = float(np.quantile(everything.t, 0.25))
    places = []
    for piece in walls.pieces:
        d, right = np.array(piece.d), np.array((-piece.d[1], piece.d[0]))
        apart = dot(right, (everything.middle - piece.a).T) - (everything.t + piece.t) / 2
        ends = np.array([dot(d, (p - piece.a).T) for p in (everything.a, everything.b)])
        first, last = np.maximum(ends.min(axis=0), 0), np.minimum(ends.max(axis=0), piece.length)
        near = (apart >= WIDTH[0] * usual) & (apart <= WIDTH[1] * usual) & (last - first >= -thin)
        for k in np.flatnonzero(near & (np.abs(cross(d, everything.d.T)) <= PARALLEL)):
            other, width = walls.pieces[k], float(apart[k])
            along = np.arange(first[k] - thin, last[k] + thin + STEP, STEP)
            here = np.array(piece.a) + right * piece.t / 2 + along[:, None] * d
            there = here + right * width
            t = min(thin, piece.t, other.t)
            for jambs, toward in ((here, right), (there, -right)):
                for side in (1, -1):
                    share = _arcs(lines, jambs, toward, side * d, width, dashes)
                    for best in _peaks(share, LIKE_DASHES if dashes else LIKELY, round(SAME * usual / STEP)):
                        # The hinge is at the side of the wall that the door opens to.
                        middle = np.clip(along[best] - side * t / 2, *sorted((first[k], last[k])))
                        if abs(middle - along[best]) <= t:
                            places.append((float(share[best]), jambs[best] + (middle - along[best]) * d, toward, t))
    for _, jamb, toward, t in sorted(places, key=lambda place: -place[0])[:MOST]:
        post, gap = _post(lines, walls, jamb, toward, t, dashes)
        if gap is None or not gap.leaves or min(gap.details["swing"], gap.details["leaf"]) < CLEAR:
            continue
        if known.is_new(gap):
            found.append(post)
    return found


def _peaks(share: np.ndarray, least: float, apart: int) -> Iterator[int]:
    """The places with the largest shares, if these are large enough. They are more than so far from each other."""
    left = share.copy()
    while left[best := int(np.argmax(left))] >= least:
        yield best
        left[max(best - apart, 0) : best + apart + 1] = 0.0


def _arcs(lines: Lines, jambs: np.ndarray, toward, away, width: float, dashes: float) -> np.ndarray:
    """For each place along a wall: how much is drawn of the best arc around a hinge there, or how well it fits
    dashes that are so far from each other."""
    about = WHOLE if dashes else ABOUT
    turn = np.cos(about)[:, None] * toward + np.sin(about)[:, None] * away
    radii = np.array(RADII) * width
    seen = on(lines.thin, jambs[:, None, None] + radii[None, :, None, None] * turn)  # (places, radii, angles)
    share = seen.mean(axis=2).max(axis=1)
    if dashes:
        likely = share >= DASHED
        share = np.where(share >= CLEAR, share, 0.0)
        if likely.any():
            others = np.broadcast_to(radii * float(about[-1] - about[0]) / dashes, seen[likely].shape[:-1])
            share[likely] = np.maximum(share[likely], evenly(seen[likely], others)[0].max(axis=1))
    return share


def _post(lines: Lines, walls: Neighbors, jamb, toward, t: float, dashes: float) -> tuple[Piece, Gap | None]:
    """A post at one side of a door, and the gap from there to the other wall."""
    end = jamb + toward * POST
    post = Piece(tuple(jamb), tuple(end), t, post=True)
    everything = Pieces(walls.pieces)
    distance, in_line = everything.ahead(end, tuple(toward), t)
    k = int(np.argmin(distance))
    if not np.isfinite(distance[k]) or distance[k] <= 0:
        return post, None
    q = tuple(end + toward * distance[k])
    gap = Gap(post, True, walls.pieces[k], bool(in_line[k]), tuple(end), q)
    classify(gap, lines, dashes)
    return post, gap if gap.kind in OPENINGS else None
