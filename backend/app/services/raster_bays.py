"""Bay windows in a picture of a plan (raster_plan.py), whose sides are slanted.

Such a side is often one window from end to end. Only lines are drawn there: the two faces of the wall, and the glass
between them. No wall ends straight ahead of another one, as beside other windows (raster_gaps.py). So these sides are
found by their two faces. One after the other, they lead from one wall to the next. At a corner between them there is a
post, as a filled or an outlined shape, or nothing at all.
"""

import math
from dataclasses import dataclass, field
from itertools import combinations

import cv2
import numpy as np

from app.services.raster_gaps import CLOSE, Gap, Pieces, lines_along
from app.services.raster_lines import Lines, cross, dot, on
from app.services.raster_walls import Piece, Widths

# These lengths are compared to how thick the outer walls are.
LENGTH = 1.0  # of a side, at least
WIDEST = 12.0  # of the front of a bay, at most
THICK = (0.4, 1.3)  # how thick such a side is
REACH = 1.5  # how far beyond the end of a side the next wall is, or the corner with the next side
AROUND = 1.5  # and how far around it no other line goes along with it. In a pattern, they do
BESIDE = 0.1  # share of ink beside a side, at most: outside of the building, or else in the room
GLASS = 0.4  # of the length of a side: how much of it has glass, at least
FACES = 0.7  # of the places on the face of a front: so many are drawn, at least
STUB = 1.2  # what is shorter, and in a corner between two sides, is a part of the post there
THINNER = 0.6  # than the sides: such a stub isn't as thick as a wall

SLANTED = 12  # degrees between them and the other walls, at least. Those are level or upright: the picture is straight
PARALLEL = 0.04  # sine of the angle between the two faces, at most
TOGETHER = 0.6  # of the longer face: how long the other one goes along with it, at least
SAME = 3.5  # px: lines that are closer to each other are the same one
STRAIGHT_ON = 0.5  # cosine of the turn between two sides. In a sharper corner, there may be a front between them
MOST = 400  # slanted lines: the largest real plan at hand has 80, doors that are drawn open and stairs included


@dataclass
class _Side:
    """A side of a bay, from one end to the other along its middle."""

    ends: list[np.ndarray]
    t: float
    # How far its posts go on beyond the ends, into the wall or the corner there. None: an end that leads nowhere.
    into: list[float | None] = field(default_factory=lambda: [None, None])
    post: list[float] = field(default_factory=lambda: [2 * CLOSE, 2 * CLOSE])  # and how long they are on this side
    faces: tuple["_Line", ...] = ()

    def toward(self, k: int) -> np.ndarray:
        """The direction that leads on beyond one of its ends."""
        d = self.ends[k] - self.ends[1 - k]
        return d / max(math.hypot(*d), 1e-9)


def with_bays(pieces: list[Piece], lines: Lines, widths: Widths) -> list[Piece]:
    """The pieces of wall, and a short one at each end of the windows in a bay. The gap between those is a window like
    any other."""
    thick = widths.most
    sides = _sides(lines, thick)
    ends = [(side, k) for side in sides for k in (0, 1)]
    pairs = [pair for pair in combinations(ends, 2) if pair[0][0] is not pair[1][0]]
    pairs.sort(key=lambda pair: math.dist(*(side.ends[k] for side, k in pair)))
    corners = [corner for pair in pairs if (corner := _meet(*pair, thick)) is not None]
    whole = [piece for piece in pieces if not _is_small(piece, thick)]
    corners += [side.ends[k] for side, k in ends if _ends_at(side, k, whole, thick)]
    straight = _straight(lines)
    fronts = [front for pair in pairs if (front := _front(*pair, lines, straight, thick)) is not None]
    pieces = _without_stubs(pieces, [*corners, *(end for front in fronts for end in front.ends)], thick)
    for side, k in ends:
        _ends_at(side, k, pieces, thick)
    sides += fronts
    while loose := [side for side in sides if None in side.into]:
        sides = [side for side in sides if None not in side.into]
        for side, k in ((side, k) for side in sides for k in (0, 1)):  # what only leads there is no window either
            if any(math.dist(side.ends[k], end) <= CLOSE for other in loose for end in other.ends):
                side.into[k] = None
    return [*pieces, *(post for side in sides for post in _posts(side, _glass(side, lines)))]


def cut_at_bays(ink: np.ndarray, lines: Lines, widths: Widths) -> np.ndarray | None:
    """The ink of a plan whose walls are only outlines, with a line across them wherever a side of a bay begins or ends.
    These outlines often go on around the bay, and all of it would be one wall. None: there are no such sides."""
    sides = _sides(lines, widths.most)
    cut = ink.astype(np.uint8)
    for side in sides:
        one, other = side.faces
        for p, q in ((one.p, other.p), (one.q, other.q)):
            beyond = (q - p) / max(math.dist(p, q), 1e-9) * (lines.width + 1)
            ends = (tuple(int(v) for v in end) for end in (p - beyond, q + beyond))
            cv2.line(cut, *ends, 1, max(1, round(lines.width)))
    return cut.astype(bool) if sides else None


def _posts(side: _Side, glass: tuple[float, float] = (0.0, 0.0)) -> list[Piece]:
    """The pieces at both ends of a side, up to where its glass begins and ends."""
    out = []
    for k in (0, 1):
        end, d = side.ends[k], side.toward(k)
        first, last = end + d * (side.into[k] or 0.0), end - d * max(side.post[k], glass[k])
        out.append(Piece(tuple(first), tuple(last), side.t, bay=True))
    return out


def _glass(side: _Side, lines: Lines) -> tuple[float, float]:
    """How far the glass is from both ends of a side, if it is a line: posts are often drawn as outlines."""
    d, length = side.toward(1), math.dist(*side.ends)
    n = np.array((-d[1], d[0]))
    beside = np.arange(-side.t / 4, side.t / 4 + 0.1)
    points = side.ends[0] + np.arange(0.5, length)[:, None, None] * d + beside[None, :, None] * n
    best = (0.0, 0.0, 0.0)
    for drawn in on(lines.all, points).T:
        edges = np.flatnonzero(np.diff(np.concatenate(([0], drawn, [0]))))
        if len(edges):
            k = int(np.argmax(edges[1::2] - edges[::2]))
            first, last = float(edges[2 * k]), float(edges[2 * k + 1])
            best = max(best, (last - first, first, length - last))
    return best[1:] if best[0] >= GLASS * length else (0.0, 0.0)


# --- Corners -------------------------------------------------------------------------------------


def _meet(one: tuple[_Side, int], other: tuple[_Side, int], thick: float) -> np.ndarray | None:
    """Lets two sides end in the corner between them, if there is one close to their ends."""
    (side, k), (next_side, j) = one, other
    if side.into[k] is not None or next_side.into[j] is not None:
        return None
    p, q, d, e = side.ends[k], next_side.ends[j], side.toward(k), next_side.toward(j)
    sine = cross(d, e)
    if abs(sine) < 0.1 or (-dot(d, e) < STRAIGHT_ON and math.dist(p, q) > thick):
        return None
    corner = p + d * cross(q - p, e) / sine
    if max(math.dist(corner, p), math.dist(corner, q)) > REACH * thick:
        return None
    side.ends[k] = next_side.ends[j] = corner
    side.into[k] = next_side.into[j] = CLOSE
    side.post[k] = next_side.post[j] = _mitre((side.t + next_side.t) / 2, -dot(d, e))
    return corner


def _ends_at(side: _Side, k: int, pieces: list[Piece], thick: float) -> bool:
    """Lets a side end at the wall that is close ahead, if there is one."""
    if side.into[k] is not None or not pieces:
        return False
    distance = Pieces(pieces).ahead(side.ends[k], side.toward(k), side.t)[0].min()
    if distance > REACH * thick:
        return False
    side.ends[k] = side.ends[k] + side.toward(k) * distance
    side.into[k] = side.t / 4
    return True


def _mitre(t: float, cosine: float) -> float:
    """How far from a corner two walls touch each other, if one turns there. `cosine`: that of the turn."""
    return t / 2 * math.sqrt((1 - cosine) / (1 + cosine)) + CLOSE


def _is_small(piece: Piece, thick: float) -> bool:
    return piece.length < STUB * thick and piece.t < THINNER * thick


def _without_stubs(pieces: list[Piece], corners: list[np.ndarray], thick: float) -> list[Piece]:
    """The pieces of wall that aren't only a part of the post in one of these corners."""

    def is_stub(piece: Piece) -> bool:
        middle = (np.array(piece.a) + piece.b) / 2
        return _is_small(piece, thick) and any(math.dist(middle, corner) < thick for corner in corners)

    return [piece for piece in pieces if not is_stub(piece)]


def _front(
    one: tuple[_Side, int], other: tuple[_Side, int], lines: Lines, straight: list[np.ndarray], thick: float
) -> _Side | None:
    """The window between two sides of a bay. It is level or upright, and may begin a bit beyond their ends."""
    (side, k), (next_side, j) = one, other
    p, q, d, e = side.ends[k], next_side.ends[j], side.toward(k), next_side.toward(j)
    off = int(np.argmin(np.abs(q - p)))  # across the window: 0 or 1
    if side.into[k] is not None or next_side.into[j] is not None or d[off] * e[off] <= 0:
        return None
    if not LENGTH * thick <= math.dist(p, q) <= WIDEST * thick:
        return None
    least = -lines.width - CLOSE
    t = (side.t + next_side.t) / 2
    posts = [_mitre(t, abs(toward[1 - off])) for toward in (d, e)]
    starts = p + d * np.arange(least, REACH * thick + 1)[:, None]
    ends = q + e * (starts[:, off] - q[off])[:, None] / e[off]
    beyond = (ends - q) @ e
    likely = (beyond >= least) & (beyond <= REACH * thick)
    likely &= _have_faces(starts, ends, off, t, posts, straight[off], lines.width)
    places = zip(starts[likely], ends[likely], strict=True)
    fronts = [_Side(list(place), t, [CLOSE, CLOSE], posts) for place in places]
    found = [front for front in fronts if _is_window(front, lines)]
    if not found:
        return None
    front = found[len(found) // 2]
    side.ends[k], next_side.ends[j] = front.ends
    side.into[k] = next_side.into[j] = CLOSE
    side.post[k], next_side.post[j] = posts
    return front


def _straight(lines: Lines) -> list[np.ndarray]:
    """What is upright, and what is level. The patterns of floors are often slanted."""
    ink, run = lines.all.astype(np.uint8), max(8, round(4 * lines.width))
    boxes = ((run, 1), (1, run))
    return [cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones(box, np.uint8)).astype(bool) for box in boxes]


def _have_faces(starts, ends, off: int, t: float, posts: list[float], drawn: np.ndarray, line: float) -> np.ndarray:
    """Which of many fronts may be windows for `_is_window`. That looks at every pixel of both faces, and this only at a
    few. `off`: the direction across the fronts, 0 or 1."""
    along = ends[0] - starts[0]
    along, across = along / math.hypot(*along), np.eye(2)[off]
    first, last = starts + posts[0] * along, ends - posts[1] * along
    reach = math.ceil(line / 2 + 1)
    places = first + np.linspace(0.1, 0.9, 13)[:, None, None] * (last - first)
    places = places + np.arange(-reach, reach + 1)[:, None, None, None] * across
    faces = (on(drawn, places + side * t / 2 * across).any(axis=0).mean(axis=0) for side in (1, -1))
    return np.all([(last - first) @ along > CLOSE, *(share >= FACES for share in faces)], axis=0)


def _is_window(front: _Side, lines: Lines) -> bool:
    """Whether both faces of a front are drawn, all the way from corner to corner. If there is no glass between them, it
    may still be the outline of a wall."""
    one, other = _posts(front)
    gap = Gap(one, True, other, True, one.b, other.b)
    _, (right, _, left) = lines_along(gap, lines, both=True) if gap.width > CLOSE else (0.0, (False, False, False))
    return right and left


# --- Sides ---------------------------------------------------------------------------------------


def _sides(lines: Lines, thick: float) -> list[_Side]:
    """The slanted sides, as far as both of their faces are drawn."""
    found: list[_Side] = []
    slanted = _slanted_lines(lines.thin, LENGTH * thick)
    for one, other in combinations(slanted, 2):
        d, n = one.d, np.array((-one.d[1], one.d[0]))
        apart = dot(n, other.middle - one.middle)
        faces = [(-one.length / 2, one.length / 2), sorted(dot(d, end - one.middle) for end in (other.p, other.q))]
        together = min(face[1] for face in faces) - max(face[0] for face in faces)
        shorter, longer = sorted((one.length, other.length))
        if (
            not THICK[0] * thick <= abs(apart) <= THICK[1] * thick
            or abs(dot(n, other.d)) > max(PARALLEL, 3 / shorter)
            or together < TOGETHER * longer
        ):
            continue
        middle = one.middle + n * apart / 2  # in a corner, one face is longer than the other
        ends = [middle + d * (faces[0][k] + faces[1][k]) / 2 for k in (0, 1)]
        side = _Side(ends, abs(apart), faces=(one, other))
        if not _in_pattern(slanted, side, AROUND * thick) and _stands_free(side, lines, thick):
            found.append(side)
    out: list[_Side] = []
    for side in sorted(found, key=lambda one: -one.t):  # its glass may be two lines, too
        if all(math.dist(sum(side.ends) / 2, sum(other.ends) / 2) > thick / 2 for other in out):
            out.append(side)
    return out


class _Line:
    """A straight line from p to q, from left to right."""

    def __init__(self, p: np.ndarray, q: np.ndarray) -> None:
        self.p, self.q = sorted((p, q), key=tuple)
        self.length = math.dist(p, q)
        self.d = (self.q - self.p) / max(self.length, 1e-9)
        self.middle = (self.p + self.q) / 2

    def fitted(self, thin: np.ndarray) -> "_Line":
        """The line with the direction that it is drawn in. Its ends don't count: other lines may begin there."""
        n = np.array((-self.d[1], self.d[0]))
        along, beside = np.linspace(0.1, 0.9, max(8, int(self.length))) * self.length, np.arange(-SAME, SAME + 0.1)
        points = self.p + along[:, None, None] * self.d + beside[None, :, None] * n
        drawn = on(thin, points)
        here = drawn.any(axis=1)
        if np.count_nonzero(here) < 3:
            return self
        middle = (drawn * beside).sum(axis=1)[here] / drawn.sum(axis=1)[here]
        slope, start = np.polyfit(along[here], middle, 1)
        return _Line(self.p + start * n, self.q + (start + slope * self.length) * n)

    def whole(self, thin: np.ndarray, longest: float) -> "_Line":
        """The line as far as it is drawn."""
        steps = np.arange(-longest, self.length + longest + 1)
        drawn = on(thin, self.p + steps[:, None] * self.d)
        gone = np.flatnonzero(~drawn[:-1] & ~drawn[1:])  # two in a row
        middle = longest + self.length / 2
        first, last = max(gone[gone < middle], default=-2) + 2, min(gone[gone >= middle], default=len(steps)) - 1
        return _Line(self.p + steps[first] * self.d, self.p + steps[last] * self.d) if last > first else self


def _slanted_lines(thin: np.ndarray, shortest: float) -> list[_Line]:
    """The straight lines that are neither level nor upright, each of them once."""
    lines, votes = thin.astype(np.uint8), int(0.4 * shortest)
    size = int(2 * shortest)  # what goes on for so long is level or upright
    straight = [cv2.morphologyEx(lines, cv2.MORPH_OPEN, np.ones(box, np.uint8)) for box in ((1, size), (size, 1))]
    others = lines & ~cv2.dilate(straight[0] | straight[1], np.ones((3, 3), np.uint8))
    depth = cv2.distanceTransform(others, cv2.DIST_L2, 3)  # only the middle of a thick line tells its direction
    middle = others & (depth >= cv2.dilate(depth, np.ones((3, 3), np.uint8)) - 0.3)
    found = cv2.HoughLinesP(middle, 1, np.pi / 360, votes, minLineLength=0.8 * shortest, maxLineGap=6)
    if found is None or len(found) > 10 * MOST:
        return []
    ends = found.reshape(-1, 2, 2) + 0.5
    angles = np.degrees(np.arctan2(*(ends[:, 1] - ends[:, 0]).T[::-1])) % 90
    ends = ends[(angles >= SLANTED) & (angles <= 90 - SLANTED)]
    whole = (_Line(*pair).fitted(thin).whole(thin, 4 * shortest).fitted(thin) for pair in ends)
    slanted: list[_Line] = []
    known = np.zeros((MOST + 1, 5))  # the first end of each, its direction and its length
    for line in sorted(whole, key=lambda one: -one.length):
        if line.length >= shortest and not _is_part(line, known[: len(slanted)]):
            known[len(slanted)] = *line.p, *line.d, line.length
            slanted.append(line)
        if len(slanted) > MOST:  # a pattern
            return []
    return slanted


def _is_part(line: _Line, known: np.ndarray) -> bool:
    """Whether a line is a part of one of the longer ones that are known: thousands of times, only a few are not."""
    x, y, dx, dy, length = known.T
    first, last = ((end[0] - x, end[1] - y) for end in (line.p, line.q))
    off = np.maximum(*(np.abs(u * dy - v * dx) for u, v in (first, last)))
    along = np.minimum(length, last[0] * dx + last[1] * dy) - np.maximum(0.0, first[0] * dx + first[1] * dy)
    return bool(np.any((off <= SAME) & (along >= 0.5 * line.length)))


def _stands_free(side: _Side, lines: Lines, thick: float) -> bool:
    """Whether next to nothing is drawn beside a side of a bay, as outside of the building. In the room, there may be a
    floor with a pattern, and in that pattern there are many short lines that go together like this."""
    d, length = side.toward(1), math.dist(*side.ends)
    n = np.array((-d[1], d[0]))
    along = side.ends[0] + np.linspace(0.1, 0.9, max(8, int(length / 2)))[:, None, None] * length * d
    away = side.t / 2 + lines.width + 2 + np.arange(thick)[None, :, None]
    return min(on(lines.all, along + sign * away * n).mean() for sign in (1, -1)) <= BESIDE


def _in_pattern(slanted: list[_Line], side: _Side, around: float) -> bool:
    """Whether other lines go along with a side outside of it."""
    d, middle, half = side.toward(1), side.ends[0], side.t / 2
    n, length = np.array((-d[1], d[0])), math.dist(*side.ends)
    for line in slanted:
        off = abs(dot(n, line.middle - middle))
        first, last = sorted((dot(d, line.p - middle), dot(d, line.q - middle)))
        along = min(last, length) - max(first, 0.0)
        if abs(dot(n, line.d)) <= 2 * PARALLEL and half + SAME < off <= half + around and along >= 0.5 * length:
            return True
    return False
