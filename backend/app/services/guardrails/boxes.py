"""Walls, doorways and furniture as oriented boxes, the way the 3D scene renders them, and how they overlap."""

import math
from dataclasses import dataclass

from app.schemas.building import FurnitureItem, Point2, Wall
from app.services.babylon_scene import rendered_footprint, wall_spans
from app.services.geometry import point_segment_distance, sub, unit

TOUCH = 0.01  # m of overlap tolerated everywhere (rounding, models touching a wall)


@dataclass(frozen=True, slots=True)
class Box:
    """Oriented rectangle: center, unit axis u (half extent hu) and v = u rotated +90 deg (half extent hv)."""

    cx: float
    cy: float
    ux: float
    uy: float
    hu: float
    hv: float

    def radius(self, ax: float, ay: float) -> float:
        """Half length of the projection onto the unit axis (ax, ay)."""
        return self.hu * abs(self.ux * ax + self.uy * ay) + self.hv * abs(self.ux * ay - self.uy * ax)

    def bbox(self) -> tuple[float, float, float, float]:
        """Axis-aligned bounding box (x0, y0, x1, y1) of the rotated rectangle."""
        rx, ry = self.radius(1.0, 0.0), self.radius(0.0, 1.0)
        return (self.cx - rx, self.cy - ry, self.cx + rx, self.cy + ry)

    def moved(self, dx: float, dy: float, k: float = 1.0) -> "Box":
        """A copy shifted by (dx, dy) with both half extents scaled by k; the axes stay the same."""
        return Box(self.cx + dx, self.cy + dy, self.ux, self.uy, self.hu * k, self.hv * k)


def penetration(a: Box, b: Box) -> tuple[float, Point2]:
    """How deep `a` and `b` overlap (<= 0: apart) and the unit direction that pushes `a` out of `b`
    (separating axis theorem)."""
    dx, dy = a.cx - b.cx, a.cy - b.cy
    best: tuple[float, Point2] = (math.inf, (0.0, 0.0))
    for ax, ay in ((a.ux, a.uy), (-a.uy, a.ux), (b.ux, b.uy), (-b.uy, b.ux)):
        distance = dx * ax + dy * ay
        overlap = a.radius(ax, ay) + b.radius(ax, ay) - abs(distance)
        if overlap < best[0]:
            sign = 1.0 if distance >= 0 else -1.0
            best = (overlap, (ax * sign, ay * sign))
    return best


def is_clear(a: Box, b: Box, allowed: float) -> bool:
    """Whether two boxes overlap by at most `allowed`: what `penetration` tells, but faster."""
    dx, dy = a.cx - b.cx, a.cy - b.cy
    return any(
        a.radius(ax, ay) + b.radius(ax, ay) - abs(dx * ax + dy * ay) <= allowed
        for ax, ay in ((a.ux, a.uy), (-a.uy, a.ux), (b.ux, b.uy), (-b.uy, b.ux))
    )


def _corners(box: Box) -> list[Point2]:
    """The four corners of a box."""
    vx, vy = -box.uy, box.ux
    return [
        (box.cx + su * box.hu * box.ux + sv * box.hv * vx, box.cy + su * box.hu * box.uy + sv * box.hv * vy)
        for su in (-1, 1)
        for sv in (-1, 1)
    ]


def furniture_box(item: FurnitureItem) -> Box:
    """The footprint the model is rendered with (babylon_scene.rendered_footprint), centered on the item."""
    width, depth = rendered_footprint(item)
    fx, fy = item.facing
    return Box(item.position[0], item.position[1], -fy, fx, width / 2, depth / 2)


def wall_boxes(walls: list[Wall]) -> list[tuple[Wall, Box]]:
    """Every wall as rendered: full thickness, ends extended into the walls they meet, doorways included."""
    out = []
    for wall, (s0, s1) in zip(walls, wall_spans(walls), strict=True):
        if wall.length <= 0:
            continue
        ux, uy = unit(sub(wall.end, wall.start))
        mid = (s0 + s1) / 2
        out.append(
            (wall, Box(wall.start[0] + ux * mid, wall.start[1] + uy * mid, ux, uy, (s1 - s0) / 2, wall.thickness / 2))
        )
    return out


LEAF_DOOR_MAX = 1.2  # m: doors up to this wide get a hinged leaf (doors.SINGLE_DOOR_MAX)
PASSAGE_CLEARANCE = 0.8  # m kept free on each side of a wider door (double door, open passage)


def door_clearances(walls: list[Wall]) -> list[tuple[str, Box]]:
    """The floor that must stay free in front of every door, on both sides: as wide as the door and as deep
    as it is wide (the leaf sweeps a quarter circle that fits in this square, whichever way it opens), or
    PASSAGE_CLEARANCE deep for doors too wide for a leaf. In front of a double door it is as deep as one of
    its leaves is wide, and PASSAGE_CLEARANCE at least. Each box spans the wall's thickness too."""
    out = []
    for wall in walls:
        if wall.length <= 0:
            continue
        ux, uy = unit(sub(wall.end, wall.start))
        for opening in wall.openings:
            if opening.type != "door":
                continue
            depth = opening.width if opening.width <= LEAF_DOOR_MAX else PASSAGE_CLEARANCE
            if opening.leaves == 2:
                depth = max(opening.width / 2, PASSAGE_CLEARANCE)
            s = opening.offset + opening.width / 2
            box = Box(wall.start[0] + ux * s, wall.start[1] + uy * s, ux, uy, opening.width / 2,
                      wall.thickness / 2 + depth)  # fmt: skip
            out.append((f"doorway {opening.id}", box))
    return out


def _solid_wall_boxes(walls: list[Wall]) -> list[Box]:
    """Walls as rendered with their doorways open (windows stay solid)."""
    return [box for _, box in _solid_wall_pieces(walls)]


def _solid_wall_pieces(walls: list[Wall]) -> list[tuple[Wall, Box]]:
    """Each wall as rendered, split into boxes around its doorways (windows stay solid)."""
    out = []
    for wall, (s0, s1) in zip(walls, wall_spans(walls), strict=True):
        if wall.length <= 0:
            continue
        ux, uy = unit(sub(wall.end, wall.start))
        at, pieces = s0, []
        for lo, hi in sorted((o.offset, o.offset + o.width) for o in wall.openings if o.type == "door"):
            if lo > at:
                pieces.append((at, lo))
            at = max(at, hi)
        if s1 > at:
            pieces.append((at, s1))
        for a, b in pieces:
            if b - a > 1e-3:
                mid = (a + b) / 2
                box = Box(wall.start[0] + ux * mid, wall.start[1] + uy * mid, ux, uy, (b - a) / 2, wall.thickness / 2)
                out.append((wall, box))
    return out


def _hull(points: list[Point2]) -> list[Point2]:
    """Convex hull, counter-clockwise (Andrew's monotone chain)."""
    pts = sorted(set(points))
    if len(pts) < 3:
        return pts

    def turn(o: Point2, a: Point2, c: Point2) -> float:
        """Cross product of o->a and o->c: positive for a counter-clockwise turn."""
        return (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0])

    lower: list[Point2] = []
    upper: list[Point2] = []
    for p in pts:
        while len(lower) >= 2 and turn(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and turn(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def _outside_hull(point: Point2, hull: list[Point2]) -> float:
    """How far `point` lies outside the convex polygon (0 when inside or on it)."""
    if len(hull) < 3:
        return 0.0
    n = len(hull)
    inside = all(
        (hull[(i + 1) % n][0] - hull[i][0]) * (point[1] - hull[i][1])
        - (hull[(i + 1) % n][1] - hull[i][1]) * (point[0] - hull[i][0])
        >= 0
        for i in range(n)
    )
    if inside:
        return 0.0
    return min(point_segment_distance(point, hull[i], hull[(i + 1) % n]) for i in range(n))
