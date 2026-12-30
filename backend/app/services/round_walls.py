"""Round walls (ARCHITECTURE.md §4.4): a building has only straight walls, so two arcs around one point become a row of
short straight pieces, and a window in them one window per piece.
"""

import math
from dataclasses import dataclass, field
from itertools import pairwise
from typing import NamedTuple

from app.schemas.building import Point2
from app.services.geometry import MIN_OPENING_WIDTH, SegmentGrid, bounding_box, cross, dot, sub

FLAT = 0.01  # m that an arc is away from the straight line between its ends: less is as good as straight
MAX_SAG = 0.02  # m between the middle of a piece and the round wall
MAX_TURN = math.radians(30)  # from one piece to the next
MIN_PIECE = 0.25  # m
MIN_RADIUS = 0.1  # m, of a wall's middle
FULL_CIRCLE_RADIUS = 1.0  # m: a smaller ring is a column or a table
UNEVEN = 1.6  # the thickest part of a wall between two arcs with different centers, compared with the thinnest
SAME = 0.03  # m: two walls whose centers, radii and thicknesses differ by less are parts of one
SMALL_GAP = 0.5  # m: where another wall ends at a round one, its face has a gap


class Arc(NamedTuple):
    """A part of a circle, counterclockwise from the angle `start` on, in radians."""

    center: Point2
    radius: float
    start: float
    span: float

    def at(self, angle: float) -> Point2:
        """The point on the circle at an angle."""
        return self.center[0] + self.radius * math.cos(angle), self.center[1] + self.radius * math.sin(angle)

    @property
    def length(self) -> float:
        """How long it is, in meters."""
        return self.radius * self.span

    @property
    def ends(self) -> tuple[Point2, Point2]:
        """Where it begins and ends."""
        return self.at(self.start), self.at(self.start + self.span)


@dataclass
class RoundWall:
    """The middle of a round wall, and its thickness. Places on it are angles from its start."""

    middle: Arc
    thickness: float
    cuts: list[float] = field(default_factory=list)  # where one piece ends in any case: beside a door or a window
    doorways: list[tuple[float, float]] = field(default_factory=list)  # each is one straight piece

    def pieces(self) -> list[tuple[float, float]]:
        """The straight pieces: from and to."""
        radius, span = self.middle.radius, self.middle.span
        turn = min(MAX_TURN, 2 * math.acos(max(0.0, 1 - MAX_SAG / radius)))
        turn = max(turn, MIN_PIECE / radius)
        cuts = sorted(cut for cut in self.cuts if 0.01 < cut * radius < self.middle.length - 0.01)
        out = []
        for start, end in pairwise([0.0, *cuts, span]):
            count = 1 if (start, end) in self.doorways else max(1, math.ceil((end - start) / turn - 1e-6))
            out += [(start + (end - start) * k / count, start + (end - start) * (k + 1) / count) for k in range(count)]
        return out

    def line(self, piece: tuple[float, float]) -> tuple[Point2, Point2]:
        """The ends of one piece."""
        return self.middle.at(self.middle.start + piece[0]), self.middle.at(self.middle.start + piece[1])

    def faces(self) -> list[tuple[Point2, Point2]]:
        """Straight lines along both sides of all pieces that have no door in them."""
        out = []
        for piece in self.pieces():
            if piece not in self.doorways:
                (ax, ay), (bx, by) = self.line(piece)
                length = math.dist((ax, ay), (bx, by))
                dx, dy = (v / length * self.thickness / 2 for v in (ay - by, bx - ax))
                out += [((ax + dx * s, ay + dy * s), (bx + dx * s, by + dy * s)) for s in (-1, 1)]
        return out


def arc_through(points: list[Point2]) -> Arc | None:
    """The arc through some points that follow each other on it, or None where they are (nearly) on a straight line."""
    a, m, b = points[0], points[len(points) // 2], points[-1]
    d, e = sub(m, a), sub(b, a)
    turn = 2 * cross(d, e)
    if abs(turn) / 2 < FLAT * math.hypot(*e) or not turn:
        return None
    dd, ee = dot(d, d), dot(e, e)
    offset = (e[1] * dd - d[1] * ee) / turn, (d[0] * ee - e[0] * dd) / turn
    center = a[0] + offset[0], a[1] + offset[1]
    first, last = (a, b) if turn > 0 else (b, a)
    start, end = (math.atan2(p[1] - center[1], p[0] - center[0]) for p in (first, last))
    return Arc(center, math.hypot(*offset), start, (end - start) % math.tau)


def round_walls(arcs: list[Arc], min_t: float, max_t: float) -> tuple[list[RoundWall], set[int]]:
    """The walls between two arcs each, and which arcs those are."""
    pairs = []
    grid = SegmentGrid([(arc.center, arc.center) for arc in arcs], cell=max(1.0, max_t))
    for i, arc in enumerate(arcs):
        for j in grid.near(*arc.center, *arc.center, margin=max_t):
            if j > i and (wall := _between(arc, arcs[j], min_t, max_t)):
                pairs.append((-wall.thickness, -wall.middle.length, i, j, wall))
    pairs.sort(key=lambda pair: pair[:4])  # the widest first, as with straight walls: they may have lines inside

    walls: list[RoundWall] = []
    used: list[list[Arc]] = [[] for _ in arcs]
    faces: set[int] = set()
    for _, _, i, j, wall in pairs:
        if any(_overlap(wall.middle, other)[1] > 0.4 * wall.middle.span for k in (i, j) for other in used[k]):
            continue
        walls.append(wall)
        faces |= {i, j}
        radii = sorted((arcs[i].radius, arcs[j].radius))
        for k in grid.near(*wall.middle.center, *wall.middle.center, margin=max_t):
            if k in (i, j) or radii[0] < arcs[k].radius < radii[1]:  # a face, or a line inside the wall
                used[k].append(wall.middle)
                faces.add(k)
    return walls, faces


def _between(a: Arc, b: Arc, min_t: float, max_t: float) -> RoundWall | None:
    """The wall between two arcs that are its faces, or None.

    Their centers are the same, or nearly: whoever rounds both faces of a corner with one radius gets two centers.
    """
    if abs(a.radius - b.radius) > max_t:
        return None
    center = (a.center[0] + b.center[0]) / 2, (a.center[1] + b.center[1]) / 2
    radius = (a.radius + b.radius) / 2
    if radius < max(MIN_RADIUS, FULL_CIRCLE_RADIUS if min(a.span, b.span) > math.tau - 1e-6 else 0.0):
        return None
    seen = [_seen_from(center, arc) for arc in (a, b)]
    start, span = _overlap(*seen)
    if span * radius < MIN_OPENING_WIDTH / 2:
        return None

    def apart(angle: float) -> float:
        """How far one face is outside of the other."""
        return _distance(center, angle, a) - _distance(center, angle, b)

    gaps = [apart(start + span * share) for share in (0.0, 0.5, 1.0)]
    thinnest, thickest = min(map(abs, gaps)), max(map(abs, gaps))
    if gaps[0] * gaps[1] <= 0 or gaps[1] * gaps[2] <= 0 or not min_t <= thinnest <= thickest <= max_t:
        return None
    thickness = (abs(apart(a.start)) + abs(apart(a.start + a.span))) / 2  # as thick as the walls it goes on in
    longest = max(arc.span for arc in seen)
    if thickest > UNEVEN * thinnest or (span * radius < thickness and span < 0.6 * longest):
        return None
    return RoundWall(Arc(center, radius, start, span), thickness)


def _distance(center: Point2, angle: float, arc: Arc) -> float:
    """How far an arc's circle is from a point inside it, in the direction of an angle."""
    away = sub(arc.center, center)
    along = dot(away, (math.cos(angle), math.sin(angle)))
    return along + math.sqrt(max(0.0, arc.radius**2 - dot(away, away) + along**2))


def _seen_from(center: Point2, arc: Arc) -> Arc:
    """An arc by its angles around another point close to its center."""
    if arc.span > math.tau - 1e-6:
        return arc._replace(center=center)
    start, end = (math.atan2(p[1] - center[1], p[0] - center[0]) for p in arc.ends)
    return Arc(center, arc.radius, start, (end - start) % math.tau)


def _overlap(a: Arc, b: Arc) -> tuple[float, float]:
    """The start and span of what two arcs around one point share; the longer part if there are two."""
    best = (a.start, 0.0)
    for turn in (-1, 0, 1, 2):
        ahead = (b.start - a.start) % math.tau + turn * math.tau - math.tau
        lo, hi = max(0.0, ahead), min(a.span, ahead + b.span)
        if hi - lo > best[1]:
            best = (a.start + lo, hi - lo)
    return best


def through_openings(
    walls: list[RoundWall], openings: list[tuple[str, list[Point2]]], max_gap: float
) -> list[RoundWall]:
    """Join the parts of round walls that go on behind a door or a window, at most `max_gap` wide."""
    circles: list[list[RoundWall]] = []
    for wall in walls:
        parts = next((parts for parts in circles if _on_one_circle(parts[0], wall)), None)
        if parts is None:
            circles.append(parts := [])
        parts.append(wall)
    corners = [((x0, y0), (x1, y1)) for x0, y0, x1, y1 in (bounding_box(points) for _, points in openings)]
    grid = SegmentGrid(corners, cell=1.0)

    def join(a: RoundWall, b: RoundWall) -> RoundWall | None:
        """Both as one wall if it goes on between them."""
        gap = _gap(a.middle, b.middle)
        if gap.length > max_gap or gap.span > math.pi:
            return None
        near = grid.near(*bounding_box(gap.ends), margin=gap.length / 2 + a.thickness)
        kinds = {openings[k][0] for k in near if _covers(gap, a.thickness, openings[k][1])}
        closes = gap.length <= SMALL_GAP and gap.span < math.pi / 2  # a small round corner is no ring with a gap
        return _join(a, b, gap.span, kinds) if kinds or closes else None

    out = []
    for parts in circles:
        parts.sort(key=lambda wall: wall.middle.start % math.tau)
        joined = parts[:1]
        for part in parts[1:]:
            if whole := join(joined[-1], part):
                joined[-1] = whole
            else:
                joined.append(part)
        if whole := join(joined[-1], joined[0]):  # around the start: the last with the first, or a ring with itself
            joined = [whole, *joined[1:-1]]
        out += joined
    return out


def _on_one_circle(a: RoundWall, b: RoundWall) -> bool:
    """Whether two round walls can be parts of one."""
    m, n = a.middle, b.middle
    return max(math.dist(m.center, n.center), abs(m.radius - n.radius), abs(a.thickness - b.thickness)) <= SAME


def _gap(a: Arc, b: Arc) -> Arc:
    """The arc from the end of one to the start of the next."""
    gap = (b.start - a.start - a.span) % math.tau
    return a._replace(start=a.start + a.span, span=0.0 if gap > math.tau - 1e-3 else gap)


def _join(a: RoundWall, b: RoundWall, gap: float, kinds: set[str]) -> RoundWall | None:
    """The wall that goes from the start of `a` on to the end of `b`, or once around when it is the same. In the gap
    are openings of these kinds."""
    span = a.middle.span
    end = span + gap
    cuts = [*a.cuts, *((span, end) if kinds else ())]
    doorways = [*a.doorways, *([(span, end)] if "door" in kinds else [])]
    if a is b:
        return RoundWall(a.middle._replace(span=math.tau), a.thickness, cuts, doorways)
    if end + b.middle.span > math.tau + 1e-3:
        return None
    cuts += [end + cut for cut in b.cuts]
    doorways += [(end + start, end + stop) for start, stop in b.doorways]
    return RoundWall(a.middle._replace(span=min(end + b.middle.span, math.tau)), a.thickness, cuts, doorways)


def _covers(gap: Arc, thickness: float, points: list[Point2]) -> bool:
    """Whether a door or window is in the gap of a round wall: over at least half of it, inside the wall."""
    found = _along(gap, thickness, points)
    return found is not None and _overlap(gap, found)[1] > gap.span / 2


def _along(wall: Arc, thickness: float, points: list[Point2]) -> Arc | None:
    """The shortest arc along a round wall (its middle) that has all of the points which are in the wall."""
    away = [sub(p, wall.center) for p in points]
    angles = sorted(math.atan2(y, x) for x, y in away if abs(math.hypot(x, y) - wall.radius) <= thickness / 2 + 0.1)
    if not angles:
        return None
    gaps = [(after - before) % math.tau for before, after in zip(angles, angles[1:] + angles[:1], strict=True)]
    widest = max(range(len(gaps)), key=gaps.__getitem__)  # the arc is on the other side of it
    return wall._replace(start=angles[(widest + 1) % len(angles)], span=(math.tau - gaps[widest]) % math.tau)


def split_windows(
    walls: list[RoundWall], openings: list[tuple[str, list[Point2]]]
) -> dict[int, list[tuple[str, list[Point2]]]]:
    """The windows in round walls, by their number: each in as many parts as the pieces of the wall that it goes over"""
    out = {}
    for k, (kind, points) in enumerate(openings):
        for wall in walls if kind == "window" else ():
            middle, reach = wall.middle, wall.thickness / 2 + 0.1
            if any(abs(math.dist(p, middle.center) - middle.radius) > reach for p in points):
                continue
            start, span = _overlap(middle, _along(middle, wall.thickness, points) or middle._replace(span=0.0))
            start = (start - middle.start) % math.tau
            parts = []
            for piece in wall.pieces():
                lo, hi = max(piece[0], start), min(piece[1], start + span)
                if (hi - lo) * middle.radius >= MIN_OPENING_WIDTH:
                    (ax, ay), (bx, by) = wall.line(piece)
                    shares = [(v - piece[0]) / (piece[1] - piece[0]) for v in (lo, hi)]
                    parts.append((kind, [(ax + (bx - ax) * s, ay + (by - ay) * s) for s in shares]))
            if parts:
                out[k] = parts
                break
    return out
