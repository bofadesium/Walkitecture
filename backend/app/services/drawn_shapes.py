"""A CAD drawing as one sees it (ARCHITECTURE.md §4.4): its lines, curves and filled areas, whatever their layers and
blocks are called. And the doors in it, which all look alike: an open leaf, and the arc that its end swings along.
"""

import math
from collections.abc import Iterable
from dataclasses import dataclass, field
from functools import lru_cache
from itertools import pairwise
from typing import NamedTuple

import numpy as np
from ezdxf.entities import DXFGraphic
from ezdxf.path import from_hatch

from app.schemas.building import Point2
from app.services.classify import FILLED_TYPES, DrawingClassifier, is_annotation_layer, polyline_points
from app.services.plain_lines import OF_OTHER_PROGRAMS
from app.services.round_walls import arc_through
from app.services.visible import MAX_DEPTH

STEPS = 32  # of a curve: so many short lines are as good as round
CORNERS = 5  # of a line that goes along a circle, at least
ROUND = 0.02  # of the radius: how far they may be from it
MOST = 1_000_000  # lines: more is a file made to hurt. A curve counts as ten
MAX_COPIES = 2000  # of a block that one reference puts in rows
SWING = math.radians(25), math.radians(110)  # how far doors are drawn open
LEAF = 0.8, 1.15  # length of a leaf, compared with the radius of its arc
BESIDE = 0.12  # of the radius: how far the ends of a leaf may be from the hinge and from the end of the arc


class TooMuch(Exception):
    """There is more in a drawing than any building has."""


class Symbol(NamedTuple):
    """An open door in the drawing's coordinates."""

    hinge: Point2
    closed: Point2  # where the closed door ends
    leaf: Point2  # the end of the open leaf

    @property
    def width(self) -> float:
        """Of the doorway, about."""
        return math.dist(self.hinge, self.closed)


@dataclass
class Shapes:
    """What is drawn, in the drawing's coordinates."""

    lines: list[np.ndarray] = field(default_factory=list)  # each (n, 2, 2): from where to where
    curves: list[np.ndarray] = field(default_factory=list)  # each (n, STEPS + 1, 2): points along them
    areas: list[list[np.ndarray]] = field(default_factory=list)  # each the lines around it and around its holes

    @property
    def size(self) -> int:
        """About how much work it is to draw them."""
        return sum(map(len, self.lines)) + 10 * sum(map(len, self.curves)) + 4 * sum(map(len, self.areas))

    def add(self, other: "Shapes", turn: np.ndarray, shift: np.ndarray) -> None:
        """Adds those of a block where it is put in: (points @ turn) + shift."""
        self.lines += [part @ turn + shift for part in other.lines]
        self.curves += [part @ turn + shift for part in other.curves]
        self.areas += [[ring @ turn + shift for ring in area] for area in other.areas]
        if self.size > MOST:
            raise TooMuch

    def in_one_piece(self) -> "Shapes":
        """The same with one array of lines and one of curves, and without what is broken."""
        lines = np.concatenate([np.empty((0, 2, 2)), *self.lines])
        curves = np.concatenate([np.empty((0, STEPS + 1, 2)), *self.curves])
        lines, curves = (part[np.isfinite(part).all(axis=(1, 2))] for part in (lines, curves))
        return Shapes([lines], [curves], [area for area in self.areas if all(np.isfinite(ring).all() for ring in area)])


class Drawn:
    """What one sees of a drawing. What each block looks like is found out only once."""

    def __init__(self, classifier: DrawingClassifier):
        self.classifier = classifier
        self.doc, self.patterns = classifier.doc, classifier.patterns
        self._block = lru_cache(maxsize=None)(self._in_block)
        self._dashed = lru_cache(maxsize=None)(self._has_gaps)

    def _in_block(self, name: str, layer: str, depth: int) -> Shapes:
        """What one sees of a block that is put in on a layer, in the block's own coordinates."""
        block = self.doc.blocks.get(name)
        if block is None or depth > MAX_DEPTH:
            return Shapes()
        return self.seen(block, layer, depth).in_one_piece()

    def seen(self, entities: Iterable[DXFGraphic], inherited: str = "0", depth: int = 0) -> Shapes:
        """What one sees of some entities. Those on layer "0" are on the layer of the block they are in.

        What only says something about the plan is left out: texts, dimensions, the outlines of rooms. So is furniture
        that is known by the name of its block. Raises TooMuch.
        """
        out, lines, curves = Shapes(), [], []
        for entity in entities:
            if isinstance(entity, OF_OTHER_PROGRAMS):
                continue
            layer = entity.dxf.get("layer", "0")
            layer = inherited if layer == "0" else layer
            if self.classifier.hidden.hide(entity, layer):
                continue
            found = self.classifier.classify(entity, layer)
            if found.category == "annotation" or is_annotation_layer(layer) or self.patterns.match(layer) == "room":
                continue
            if entity.dxftype() == "INSERT":
                if found.explode and not found.furniture_category:
                    self._put_in(entity, self._block(entity.dxf.get("name", ""), layer, depth + 1), out)
                continue
            straight, bent, areas = outline(entity)
            if not self._dashed(entity.dxf.get("linetype", "BYLAYER").upper(), layer):
                lines += straight  # dashed ones are above the plan, such as beams, or axes
            curves += bent
            out.areas += areas
        out.lines.append(np.array(lines, dtype=float).reshape(-1, 2, 2))
        out.curves.append(np.array(curves, dtype=float).reshape(-1, STEPS + 1, 2))
        if out.size > MOST:
            raise TooMuch
        return out

    def _put_in(self, insert: DXFGraphic, shapes: Shapes, out: Shapes) -> None:
        for one in insert.multi_insert() if 1 < insert.mcount <= MAX_COPIES else (insert,):
            across, up, shift = (np.array(one.matrix44().get_row(k)[:2]) for k in (0, 1, 3))
            out.add(shapes, np.stack((across, up)), shift)

    def _has_gaps(self, linetype: str, layer: str) -> bool:
        """Whether lines of a type are dashed."""
        if linetype == "BYLAYER" and layer in self.doc.layers:
            linetype = self.doc.layers.get(layer).dxf.get("linetype", "")
        return linetype in self.doc.linetypes and len(self.doc.linetypes.get(linetype).simplified_line_pattern()) > 1


def outline(entity: DXFGraphic) -> tuple[list, list, list]:
    """The straight lines and the curves of an entity, and the areas that it fills, as in Shapes."""
    kind = entity.dxftype()
    try:
        if kind == "LINE":
            return [(entity.dxf.start.vec2, entity.dxf.end.vec2)], [], []
        if kind in ("ARC", "CIRCLE"):
            start, end = (entity.dxf.start_angle, entity.dxf.end_angle) if kind == "ARC" else (0.0, 360.0)
            angles = np.linspace(start, start + ((end - start) % 360 or 360), STEPS + 1)
            return [], [[v.vec2 for v in entity.vertices(angles)]], []
        if kind == "ELLIPSE":
            start, end = entity.dxf.start_param, entity.dxf.end_param
            params = np.linspace(start, start + ((end - start) % math.tau or math.tau), STEPS + 1)
            return [], [[v.vec2 for v in entity.vertices(params)]], []
        if kind == "SPLINE":
            return [], [[v.vec2 for v in entity.construction_tool().approximate(STEPS)]], []
        if kind in FILLED_TYPES:
            return [], [], _filled(entity)
        if kind in ("LWPOLYLINE", "POLYLINE"):
            return _along(entity)
    except Exception:  # noqa: BLE001 - broken entities are left out
        pass
    return [], [], []


def _filled(entity: DXFGraphic) -> list[list[np.ndarray]]:
    """The area that an entity fills. The lines of a pattern fill none."""
    if entity.dxftype() in ("SOLID", "TRACE"):
        rings = [entity.wcs_vertices()]
    elif entity.dxf.get("solid_fill", 0):
        rings = [path.control_vertices() if not path.has_curves else path.approximate(8) for path in from_hatch(entity)]
    else:
        return []
    rings = [np.array([v.vec2 for v in ring], dtype=float) for ring in rings]
    return [[ring for ring in rings if len(ring) > 2]]


def _along(entity: DXFGraphic) -> tuple[list, list, list]:
    """A polyline's straight lines and arcs. In drawings that come from a PDF, an arc may be many short lines."""
    if entity.dxftype() == "POLYLINE" and (entity.is_poly_face_mesh or entity.is_polygon_mesh):
        return [], [], []
    if entity.has_arc:
        parts = [outline(part) for part in entity.virtual_entities()]
        return [line for part in parts for line in part[0]], [curve for part in parts for curve in part[1]], []
    points = polyline_points(entity)
    closed = entity.closed if entity.dxftype() == "LWPOLYLINE" else entity.is_closed
    if closed and len(points) > 2:
        points.append(points[0])
    lines, curves, first = [], [], 0
    for last in _ends_of_arcs(np.array(points, dtype=float).reshape(-1, 2)):
        if last - first >= CORNERS - 1 and (arc := arc_through(points[first : last + 1])):
            curves.append([arc.at(angle) for angle in np.linspace(arc.start, arc.start + arc.span, STEPS + 1)])
        else:
            lines += pairwise(points[first : last + 1])
        first = last
    return lines, curves, []


def _ends_of_arcs(points: np.ndarray) -> list[int]:
    """Where each part of a line ends that is straight or goes along a circle: there, it turns by as much at each
    corner, and the corners are as far from each other. The numbers of points, the last one included."""
    if len(points) < CORNERS:
        return [len(points) - 1] if len(points) > 1 else []
    steps = np.diff(points, axis=0)
    lengths, ways = np.hypot(*steps.T), np.arctan2(*steps.T[::-1])
    turns = (np.diff(ways) + math.pi) % math.tau - math.pi
    even = np.abs(np.diff(lengths)) <= 0.1 * lengths[:-1]
    bent = even & (np.abs(turns) > math.radians(1)) & (np.abs(turns) < math.radians(35))
    alike = bent[:-1] & bent[1:] & (np.abs(np.diff(turns)) <= 0.2 * np.abs(turns[:-1]))
    ends = []
    k = 0
    while k < len(alike):
        if not alike[k]:
            k += 1
            continue
        first = k
        while k < len(alike) and alike[k]:
            k += 1
        ends += [first, k + 2]  # the lines before and after these corners belong to the arc
    return sorted({*(end for end in ends if end > 0), len(points) - 1})


def swings(shapes: Shapes) -> list[Symbol]:
    """The arcs that may be the swings of doors. `closed` and `leaf` may be swapped."""
    found = []
    for curve in np.concatenate([np.empty((0, STEPS + 1, 2)), *shapes.curves]):
        size = float(np.ptp(curve, axis=0).max())
        first, quarter, middle, last = (curve[k] for k in (0, STEPS // 4, STEPS // 2, STEPS))
        if not size or np.hypot(*(last - first)) < size / 100:
            continue
        miss = math.inf
        if arc := arc_through([tuple(p) for p in curve]):
            hinge = np.array(arc.center)
            miss = np.abs(np.hypot(*(curve - hinge).T) - arc.radius).max() / arc.radius
        # In a block that was stretched to the width of a door, it is a quarter of an ellipse.
        center = (first + last - math.sqrt(2) * middle) / (2 - math.sqrt(2))
        wanted = 2 * center + 2 * math.cos(math.pi / 8) * (middle - center) - curve[STEPS // 4 * 3]
        if (off := np.hypot(*(quarter - wanted)) / size) < miss - 1e-9:
            hinge, miss = center, off
        elif arc and not SWING[0] <= arc.span <= SWING[1]:
            continue
        if miss <= ROUND:
            found.append(Symbol(tuple(hinge), tuple(first), tuple(last)))
    return found


def doors(shapes: Shapes) -> list[Symbol]:
    """The doors that are drawn with their swing and with their open leaf, or something else beside that."""
    lines = np.concatenate([np.empty((0, 2, 2)), *shapes.lines])
    lines = lines[np.argsort(lines[:, :, 0].mean(axis=1))]
    middles, lengths = lines.mean(axis=1), np.hypot(*(lines[:, 1] - lines[:, 0]).T)
    found = []
    for hinge, *ends in swings(shapes):
        for closed, leaf in (ends, ends[::-1]):
            d, size = np.subtract(leaf, hinge), math.dist(hinge, leaf)
            x, y = np.add(hinge, leaf) / 2
            first, last = np.searchsorted(middles[:, 0], (x - 2 * BESIDE * size, x + 2 * BESIDE * size))
            near = first + np.flatnonzero(np.abs(middles[first:last, 1] - y) <= 2 * BESIDE * size)
            near = near[(lengths[near] >= LEAF[0] * size) & (lengths[near] <= LEAF[1] * size)]
            beside = np.abs((lines[near] - hinge) @ (-d[1], d[0])).max(axis=1, initial=0.0)
            if (beside <= BESIDE * size**2).any():
                found.append(Symbol(hinge, closed, leaf))
                break
    return found
